//! Generated images.
//!
//! The gallery is ComfyUI's output folder itself (`<Documents>/LatentStudio/Image` or the folder the user
//! chose, see `crate::output`; mounted into the container as `/app/output`), so images made by the app's own ComfyUI are never copied. Images from another
//! ComfyUI (one the app does not run) are written there once; a file that is already there with the
//! same content is not written again.
//!
//! The app keeps a cache in `<local app data>/gallery/`: `index.json` (what each file says about its
//! parameters, by path, size and time) and `thumbs/`; and in `<app data>/gallery/` the settings
//! (`settings.json`) and favorites (`favorites.json`).

mod commands;
pub(crate) mod meta;

use std::collections::{HashMap, HashSet};
use std::path::{Component, Path, PathBuf};
use std::sync::{Arc, Mutex, RwLock};
use std::time::UNIX_EPOCH;

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

pub use commands::*;
pub use meta::ImageMeta;

const IMAGE_EXTENSIONS: [&str; 4] = ["png", "jpg", "jpeg", "webp"];
const THUMBNAIL_SIZE: u32 = 320;
/// Non-image extension so Windows Explorer does not generate previews for cached thumbnails
const THUMBNAIL_EXT: &str = "thumb";

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GalleryImage {
    /// Relative to the output folder, `/` separated (ComfyUI's subfolder + file name)
    pub path: String,
    /// Absolute path
    pub file: String,
    pub size: u64,
    /// Milliseconds since 1970
    pub modified: i64,
    /// Marked as a favorite in this app (kept in `gallery/favorites.json`)
    pub favorite: bool,
    #[serde(flatten)]
    pub meta: ImageMeta,
}

/// Lightweight image info returned by `gallery_list` for grid rendering, filtering and sorting.
/// Full `ImageMeta` (params JSON, A1111 text, ComfyUI graph params) is loaded on demand via `gallery_item_meta`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GalleryImageSummary {
    pub path: String,
    pub file: String,
    pub size: u64,
    pub modified: i64,
    pub favorite: bool,
    pub width: u32,
    pub height: u32,
    pub source: String,
    pub kind: Option<String>,
    pub prompt: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub raw_prompt: Option<String>,
    pub negative_prompt: String,
    pub model: String,
    pub seed: Option<i64>,
    pub steps: Option<u64>,
    pub cfg: Option<f64>,
    pub has_params: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GalleryList {
    pub dir: String,
    /// Folders below the output folder (`/` separated), including empty ones; hidden folders are skipped
    pub folders: Vec<String>,
    /// Newest first
    pub images: Vec<GalleryImageSummary>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StoreResult {
    pub image: GalleryImage,
    /// False when the file was already in the output folder (made by the app's own ComfyUI)
    pub written: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RenamedImage {
    pub old_path: String,
    pub image: GalleryImage,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct IndexEntry {
    size: u64,
    modified: i64,
    meta: ImageMeta,
}

#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(default)]
struct Index {
    version: u32,
    /// The output folder the entries are for
    output: String,
    entries: HashMap<String, IndexEntry>,
}

/// 2: graph settings (`comfyParams`) and JPEG / WebP EXIF are read
const INDEX_VERSION: u32 = 2;

pub struct Gallery {
    output_dir: RwLock<PathBuf>,
    /// Index and thumbnails (local app data)
    cache_dir: PathBuf,
    /// Settings and favorites (app data)
    data_dir: PathBuf,
    index: Mutex<Option<Index>>,
    favorites: Mutex<Option<HashSet<String>>>,
    /// Serializes free-name selection and file writes in `store`
    store_lock: Mutex<()>,
    watcher: Mutex<Option<notify::RecommendedWatcher>>,
    pub(crate) suppress: Arc<crate::watch::WatchSuppress>,
}

/// Emitted when files in the output folder change
pub const CHANGED_EVENT: &str = "gallery-changed";

fn is_image(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| IMAGE_EXTENSIONS.contains(&e.to_ascii_lowercase().as_str()))
}

fn modified_ms(metadata: &std::fs::Metadata) -> i64 {
    metadata
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map_or(0, |d| d.as_millis() as i64)
}

/// A relative path with only normal, non-hidden parts
fn checked_relative(path: &str) -> Result<PathBuf, String> {
    let path = path.replace('\\', "/");
    let mut out = PathBuf::new();
    for part in Path::new(&path).components() {
        match part {
            Component::Normal(name) if !name.to_string_lossy().starts_with('.') => out.push(name),
            _ => return Err(format!("Not a path in the output folder: {path}")),
        }
    }
    if out.as_os_str().is_empty() {
        return Err("Empty path".into());
    }
    Ok(out)
}

fn relative_name(path: &Path) -> String {
    path.components().map(|c| c.as_os_str().to_string_lossy()).collect::<Vec<_>>().join("/")
}

const MAX_WALK_DEPTH: usize = 32;

/// Files under `dir`, skipping hidden entries and symlink cycles; the folders go to `folders`
fn walk(
    dir: &Path,
    base: &Path,
    depth: usize,
    check_canon: bool,
    visited: &mut HashSet<PathBuf>,
    out: &mut Vec<(String, PathBuf, std::fs::Metadata)>,
    folders: &mut Vec<String>,
) {
    if depth > MAX_WALK_DEPTH {
        return;
    }
    if check_canon {
        if let Ok(canon) = std::fs::canonicalize(dir) {
            if !visited.insert(canon) {
                return;
            }
        }
    }
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    for entry in entries.flatten() {
        if entry.file_name().to_string_lossy().starts_with('.') {
            continue;
        }
        let path = entry.path();
        let Ok(metadata) = entry.metadata() else { continue };
        if metadata.is_dir() {
            if let Ok(rel) = path.strip_prefix(base) {
                folders.push(relative_name(rel));
            }
            let is_link = entry.file_type().is_ok_and(|ft| ft.is_symlink());
            walk(&path, base, depth + 1, is_link, visited, out, folders);
        } else if metadata.is_file() && is_image(&path) {
            if let Ok(rel) = path.strip_prefix(base) {
                out.push((relative_name(rel), path.clone(), metadata));
            }
        }
    }
}

fn thumb_key(path: &str, size: u64, modified: i64) -> String {
    let digest = Sha256::digest(format!("{path}|{size}|{modified}").as_bytes());
    digest[..12].iter().map(|b| format!("{b:02x}")).collect()
}

/// Variables of the file name format; the frontend fills them in
pub const NAME_VARIABLES: [&str; 8] = ["seed", "model_hash", "date", "time", "prompt", "model", "width", "height"];
pub const DEFAULT_NAME_FORMAT: &str = "{date}_{time}_{seed}";
/// Variables of the folder format (folders below the output folder)
pub const FOLDER_VARIABLES: [&str; 4] = ["date", "year", "month", "day"];
pub const DEFAULT_FOLDER_FORMAT: &str = "Output";
const MAX_STEM_CHARS: usize = 120;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct GallerySettings {
    /// Name of saved images without the extension, e.g. `{date}_{time}_{seed}`
    pub file_name_format: String,
    /// Folders below the output folder for new images, `/` separated, e.g. `Output` or `Output/{date}`
    pub folder_format: String,
}

impl Default for GallerySettings {
    fn default() -> Self {
        Self { file_name_format: DEFAULT_NAME_FORMAT.into(), folder_format: DEFAULT_FOLDER_FORMAT.into() }
    }
}

/// Checks that braces hold only known variables
fn check_variables(format: &str, known: &[&str], example: &str) -> Result<(), String> {
    let mut rest = format;
    loop {
        let open = rest.find('{');
        let close = rest.find('}');
        match (open, close) {
            (None, None) => return Ok(()),
            (Some(start), Some(end)) if start < end => {
                let var = &rest[start + 1..end];
                if !known.contains(&var) {
                    return Err(format!("Unknown variable {{{var}}}"));
                }
                rest = &rest[end + 1..];
            }
            _ => return Err(format!("Braces must enclose a variable, like {example}")),
        }
    }
}

impl GallerySettings {
    pub fn validate(&self) -> Result<(), String> {
        let format = self.file_name_format.trim();
        if format.is_empty() {
            return Err("The file name format is empty".into());
        }
        check_variables(format, &NAME_VARIABLES, "{seed}")?;
        let folder = self.folder_format.trim();
        if folder.split('/').any(|part| part.trim().is_empty() || part.trim() == "." || part.trim() == "..") {
            return Err("Each folder of the folder format needs a name".into());
        }
        if folder.contains('\\') {
            return Err("Separate folders with /".into());
        }
        check_variables(folder, &FOLDER_VARIABLES, "{date}")
    }
}

/// A file name (without extension) that Windows and Linux accept
pub fn sanitize_file_stem(name: &str) -> String {
    let mut out: String = name
        .chars()
        .map(|c| if c.is_control() || "<>:\"/\\|?*".contains(c) { '_' } else { c })
        .take(MAX_STEM_CHARS)
        .collect();
    while out.ends_with(['.', ' ']) {
        out.pop();
    }
    let out = out.trim_start_matches(['.', ' ']).to_string();
    const RESERVED: [&str; 22] = [
        "CON", "PRN", "AUX", "NUL", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8", "COM9", "LPT1",
        "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
    ];
    let base = out.split('.').next().unwrap_or("").to_ascii_uppercase();
    if RESERVED.contains(&base.as_str()) {
        return format!("{out}_");
    }
    out
}

enum Slot {
    /// A file with the same content already has this name
    Same(PathBuf),
    Free(PathBuf),
}

/// Whether `a` and `b` refer to the same file on disk (handling Windows case-insensitivity).
fn same_path_entry(a: &Path, b: &Path) -> bool {
    if a == b {
        return true;
    }
    if cfg!(windows) && a.to_string_lossy().eq_ignore_ascii_case(&b.to_string_lossy()) {
        return true;
    }
    if !a.exists() || !b.exists() {
        return false;
    }
    match (std::fs::canonicalize(a), std::fs::canonicalize(b)) {
        (Ok(ca), Ok(cb)) => ca == cb,
        _ => false,
    }
}

/// `stem.ext`, or `stem-1.ext`, `stem-2.ext`, ... for the first name that is free or already holds
/// these bytes. `skip` is the file being renamed.
fn free_name(dir: &Path, stem: &str, ext: &str, bytes: &[u8], skip: Option<&Path>) -> Slot {
    for n in 0.. {
        let name = if n == 0 { format!("{stem}.{ext}") } else { format!("{stem}-{n}.{ext}") };
        let path = dir.join(name);
        if skip.is_some_and(|s| same_path_entry(s, &path)) {
            return Slot::Free(path);
        }
        if !path.exists() {
            return Slot::Free(path);
        }
        if same_content(&path, bytes) {
            return Slot::Same(path);
        }
    }
    unreachable!()
}

/// Like `free_name`, but reads `source` bytes lazily only if a candidate target already exists.
fn free_name_lazy(dir: &Path, stem: &str, ext: &str, source: &Path) -> Result<Slot, String> {
    let mut cached_bytes: Option<Vec<u8>> = None;
    for n in 0.. {
        let name = if n == 0 { format!("{stem}.{ext}") } else { format!("{stem}-{n}.{ext}") };
        let path = dir.join(name);
        if same_path_entry(&path, source) {
            return Ok(Slot::Free(path));
        }
        if !path.exists() {
            return Ok(Slot::Free(path));
        }
        let bytes = match &cached_bytes {
            Some(b) => b.as_slice(),
            None => {
                let b = std::fs::read(source).map_err(|e| e.to_string())?;
                cached_bytes = Some(b);
                cached_bytes.as_deref().unwrap()
            }
        };
        if same_content(&path, bytes) {
            return Ok(Slot::Same(path));
        }
    }
    unreachable!()
}

/// A file directly in `dir` with exactly these bytes (checks file size via DirEntry metadata first).
fn same_content_in(dir: &Path, bytes: &[u8]) -> Option<PathBuf> {
    let target_len = bytes.len() as u64;
    for entry in std::fs::read_dir(dir).ok()?.flatten() {
        let name = entry.file_name();
        if name.to_string_lossy().starts_with('.') {
            continue;
        }
        let path = entry.path();
        if !is_image(&path) {
            continue;
        }
        let Ok(meta) = entry.metadata() else { continue };
        if !meta.is_file() || meta.len() != target_len {
            continue;
        }
        if std::fs::read(&path).is_ok_and(|existing| existing == bytes) {
            return Some(path);
        }
    }
    None
}

/// Parses key/value pairs from an A1111 settings line (`Steps: 20, CFG scale: 7, ...`).
fn parse_a1111_settings(line: &str) -> HashMap<String, String> {
    let mut out = HashMap::new();
    let bytes = line.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        while i < bytes.len() && (bytes[i] == b',' || bytes[i].is_ascii_whitespace()) {
            i += 1;
        }
        if i >= bytes.len() {
            break;
        }
        let key_start = i;
        while i < bytes.len() && bytes[i] != b':' && bytes[i] != b',' {
            i += 1;
        }
        if i >= bytes.len() || bytes[i] != b':' {
            while i < bytes.len() && bytes[i] != b',' {
                i += 1;
            }
            continue;
        }
        let key = line[key_start..i].trim().to_ascii_lowercase();
        i += 1; // skip ':'
        while i < bytes.len() && bytes[i].is_ascii_whitespace() {
            i += 1;
        }
        let value = if i < bytes.len() && bytes[i] == b'"' {
            let val_start = i;
            i += 1;
            let mut escaped = false;
            while i < bytes.len() {
                if escaped {
                    escaped = false;
                } else if bytes[i] == b'\\' {
                    escaped = true;
                } else if bytes[i] == b'"' {
                    i += 1;
                    break;
                }
                i += 1;
            }
            let raw = &line[val_start..i];
            serde_json::from_str::<String>(raw).unwrap_or_else(|_| raw.trim_matches('"').to_string())
        } else {
            let val_start = i;
            while i < bytes.len() && bytes[i] != b',' {
                i += 1;
            }
            line[val_start..i].trim().to_string()
        };
        if !key.is_empty() {
            out.insert(key, value);
        }
    }
    out
}

struct ParameterSummary {
    prompt: String,
    negative_prompt: String,
    model: String,
    seed: Option<i64>,
    steps: Option<u64>,
    cfg: Option<f64>,
}

/// Extracts lightweight summary fields from A1111 / Forge `parameters` text.
fn summarize_parameters(text: &str) -> ParameterSummary {
    let normalized = text.replace("\r\n", "\n");
    let lines: Vec<&str> = normalized.split('\n').collect();
    let settings_idx = lines.iter().rposition(|l| {
        let trimmed = l.trim_start();
        trimmed
            .strip_prefix("Steps:")
            .is_some_and(|rest| rest.trim_start().chars().next().is_some_and(|c| c.is_ascii_digit()))
    });
    let body = match settings_idx {
        Some(idx) => &lines[..idx],
        None => &lines[..],
    };
    let neg_idx = body.iter().position(|l| l.starts_with("Negative prompt:"));
    let prompt = match neg_idx {
        Some(idx) => body[..idx].join("\n").trim().to_string(),
        None => body.join("\n").trim().to_string(),
    };
    let negative_prompt = match neg_idx {
        Some(idx) => {
            let mut parts = Vec::with_capacity(body.len() - idx);
            parts.push(body[idx].strip_prefix("Negative prompt:").unwrap_or(""));
            parts.extend_from_slice(&body[idx + 1..]);
            parts.join("\n").trim().to_string()
        }
        None => String::new(),
    };
    let Some(idx) = settings_idx else {
        return ParameterSummary {
            prompt,
            negative_prompt,
            model: String::new(),
            seed: None,
            steps: None,
            cfg: None,
        };
    };
    let s = parse_a1111_settings(lines[idx]);
    let model = s.get("model").cloned().unwrap_or_default();
    let seed = s.get("seed").and_then(|v| v.parse::<i64>().ok());
    let steps = s.get("steps").and_then(|v| v.parse::<u64>().ok());
    let cfg = s.get("cfg scale").and_then(|v| v.parse::<f64>().ok()).filter(|n| n.is_finite());
    ParameterSummary { prompt, negative_prompt, model, seed, steps, cfg }
}

fn summarize_image(
    path: String,
    file: String,
    size: u64,
    modified: i64,
    favorite: bool,
    meta: &ImageMeta,
) -> GalleryImageSummary {
    let default_prompt = meta.comfy_texts.first().cloned().unwrap_or_default();
    let default_neg = meta.comfy_texts.get(1).cloned().unwrap_or_default();

    if let Some(ls) = meta.latent_studio.as_ref().and_then(|v| v.as_object()) {
        if let Some(params) = ls.get("params").and_then(|v| v.as_object()) {
            let kind = match ls.get("kind").and_then(|v| v.as_str()) {
                Some("imageToImage") => Some("imageToImage".to_string()),
                _ => Some("textToImage".to_string()),
            };
            let params_prompt = params.get("prompt").and_then(|v| v.as_str()).unwrap_or("").to_string();
            let params_neg = params.get("negativePrompt").and_then(|v| v.as_str()).unwrap_or("").to_string();
            let expanded = ls.get("expanded").and_then(|v| v.as_object());
            let exp_prompt = expanded.and_then(|e| e.get("prompt")).and_then(|v| v.as_str());
            let exp_neg = expanded.and_then(|e| e.get("negativePrompt")).and_then(|v| v.as_str());
            let prompt = exp_prompt.map(str::to_string).unwrap_or_else(|| params_prompt.clone());
            let raw_prompt = (exp_prompt.is_some() && prompt != params_prompt).then_some(params_prompt);
            let negative_prompt = exp_neg.map(str::to_string).unwrap_or(params_neg);
            let model = params.get("model").and_then(|v| v.as_str()).unwrap_or("").to_string();
            let seed = params.get("seed").and_then(|v| v.as_i64());
            let steps = params.get("steps").and_then(|v| v.as_u64());
            let cfg = params.get("cfg").and_then(|v| v.as_f64()).filter(|n| n.is_finite());
            return GalleryImageSummary {
                path,
                file,
                size,
                modified,
                favorite,
                width: meta.width,
                height: meta.height,
                source: "latentStudio".into(),
                kind,
                prompt,
                raw_prompt,
                negative_prompt,
                model,
                seed,
                steps,
                cfg,
                has_params: true,
            };
        }
    }

    if let Some(text) = meta.parameters.as_deref().filter(|t| !t.is_empty()) {
        let p = summarize_parameters(text);
        return GalleryImageSummary {
            path,
            file,
            size,
            modified,
            favorite,
            width: meta.width,
            height: meta.height,
            source: "parameters".into(),
            kind: None,
            prompt: p.prompt,
            raw_prompt: None,
            negative_prompt: p.negative_prompt,
            model: p.model,
            seed: p.seed,
            steps: p.steps,
            cfg: p.cfg,
            has_params: true,
        };
    }

    if meta.comfy_graph {
        let cp = meta.comfy_params.as_ref().and_then(|v| v.as_object());
        let prompt = cp.and_then(|m| m.get("prompt")).and_then(|v| v.as_str()).map(str::to_string).unwrap_or(default_prompt);
        let negative_prompt =
            cp.and_then(|m| m.get("negativePrompt")).and_then(|v| v.as_str()).map(str::to_string).unwrap_or(default_neg);
        let model = cp.and_then(|m| m.get("model")).and_then(|v| v.as_str()).unwrap_or("").to_string();
        let seed = cp.and_then(|m| m.get("seed")).and_then(|v| v.as_i64());
        let steps = cp.and_then(|m| m.get("steps")).and_then(|v| v.as_u64());
        let cfg = cp.and_then(|m| m.get("cfg")).and_then(|v| v.as_f64()).filter(|n| n.is_finite());
        let has_params = cp.is_some_and(|m| !m.is_empty());
        return GalleryImageSummary {
            path,
            file,
            size,
            modified,
            favorite,
            width: meta.width,
            height: meta.height,
            source: "comfyui".into(),
            kind: None,
            prompt,
            raw_prompt: None,
            negative_prompt,
            model,
            seed,
            steps,
            cfg,
            has_params,
        };
    }

    GalleryImageSummary {
        path,
        file,
        size,
        modified,
        favorite,
        width: meta.width,
        height: meta.height,
        source: "none".into(),
        kind: None,
        prompt: default_prompt,
        raw_prompt: None,
        negative_prompt: default_neg,
        model: String::new(),
        seed: None,
        steps: None,
        cfg: None,
        has_params: false,
    }
}

/// Decodes `%XX` escapes (header values are ASCII; the frontend escapes with encodeURIComponent)
fn percent_decode(value: &str) -> String {
    let bytes = value.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            let hex = std::str::from_utf8(&bytes[i + 1..i + 3]).ok();
            if let Some(b) = hex.and_then(|h| u8::from_str_radix(h, 16).ok()) {
                out.push(b);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// Writes through a unique hidden temporary file, cleaning it up on failure so half-written files never appear
fn write_atomic(dir: &Path, target: &Path, bytes: &[u8]) -> Result<(), String> {
    use std::sync::atomic::{AtomicU64, Ordering};
    static NEXT_TMP: AtomicU64 = AtomicU64::new(0);

    std::fs::create_dir_all(dir).map_err(|e| format!("Cannot create {}: {e}", dir.display()))?;
    let id = NEXT_TMP.fetch_add(1, Ordering::Relaxed);
    let tmp = dir.join(format!(
        ".{}.{}.{id}.tmp",
        target.file_name().unwrap_or_default().to_string_lossy(),
        std::process::id(),
    ));
    if let Err(e) = std::fs::write(&tmp, bytes) {
        let _ = std::fs::remove_file(&tmp);
        return Err(format!("Cannot save {}: {e}", target.display()));
    }
    if let Err(e) = std::fs::rename(&tmp, target) {
        let _ = std::fs::remove_file(&tmp);
        return Err(e.to_string());
    }
    Ok(())
}

/// Ensures `target` (or its deepest existing ancestor when creating new entries) resolves inside `output`.
fn ensure_inside_output(output: &Path, target: &Path) -> Result<(), String> {
    let Ok(output_canon) = std::fs::canonicalize(output) else {
        return Err("Output folder not found".into());
    };
    let mut cur = target;
    let check_path = loop {
        if cur.exists() {
            break cur;
        }
        match cur.parent() {
            Some(p) => cur = p,
            None => return Err("Path is outside the output folder".into()),
        }
    };
    let target_canon = std::fs::canonicalize(check_path).map_err(|e| e.to_string())?;
    if !target_canon.starts_with(&output_canon) {
        return Err("Path is outside the output folder".into());
    }
    Ok(())
}

fn same_content(path: &Path, bytes: &[u8]) -> bool {
    std::fs::metadata(path).is_ok_and(|m| m.len() == bytes.len() as u64)
        && std::fs::read(path).is_ok_and(|existing| existing == bytes)
}

impl Gallery {
    pub fn new(output_dir: PathBuf, cache_dir: PathBuf, data_dir: PathBuf) -> Self {
        Self {
            output_dir: RwLock::new(output_dir),
            cache_dir,
            data_dir,
            index: Mutex::new(None),
            favorites: Mutex::new(None),
            store_lock: Mutex::new(()),
            watcher: Mutex::new(None),
            suppress: Arc::new(crate::watch::WatchSuppress::default()),
        }
    }

    pub fn output(&self) -> PathBuf {
        self.output_dir.read().unwrap().clone()
    }

    /// Uses another output folder: the index starts over (thumbnails of files that are not there
    /// are pruned by the next list). Favorites stay, by path in the folder.
    pub fn set_output(&self, dir: PathBuf) {
        let mut index = self.index.lock().unwrap();
        *self.output_dir.write().unwrap() = dir.clone();
        let fresh = Index { version: INDEX_VERSION, output: dir.to_string_lossy().into_owned(), entries: HashMap::new() };
        self.save_index(&fresh);
        *index = Some(fresh);
    }

    fn index_file(&self) -> PathBuf {
        self.cache_dir.join("index.json")
    }

    fn thumbs_dir(&self) -> PathBuf {
        self.cache_dir.join("thumbs")
    }

    fn with_index<T>(&self, f: impl FnOnce(&mut Index) -> T) -> T {
        let mut guard = self.index.lock().unwrap();
        let index = guard.get_or_insert_with(|| {
            let output = self.output().to_string_lossy().into_owned();
            std::fs::read_to_string(self.index_file())
                .ok()
                .and_then(|t| serde_json::from_str::<Index>(&t).ok())
                .filter(|i| i.version == INDEX_VERSION && i.output == output)
                .unwrap_or(Index { version: INDEX_VERSION, output, entries: HashMap::new() })
        });
        f(index)
    }

    fn save_index(&self, index: &Index) {
        if let Ok(text) = serde_json::to_string(index) {
            let _ = write_atomic(&self.cache_dir, &self.index_file(), text.as_bytes());
        }
    }

    /// Reads a file's parameters, from the cache when the file has not changed
    fn image(&self, index: &mut Index, rel: &str, path: &Path, metadata: &std::fs::Metadata) -> (GalleryImage, bool) {
        let size = metadata.len();
        let modified = modified_ms(metadata);
        let cached = index.entries.get(rel).filter(|e| e.size == size && e.modified == modified);
        let (meta, changed) = match cached {
            Some(entry) => (entry.meta.clone(), false),
            None => {
                // Unreadable files are still listed, without parameters
                let meta = meta::read(path).unwrap_or_default();
                index.entries.insert(rel.to_string(), IndexEntry { size, modified, meta: meta.clone() });
                (meta, true)
            }
        };
        let image = GalleryImage {
            path: rel.to_string(),
            file: path.to_string_lossy().into_owned(),
            size,
            modified,
            favorite: self.with_favorites(|f| f.contains(rel)),
            meta,
        };
        (image, changed)
    }

    #[cfg(test)]
    pub fn list(&self) -> GalleryList {
        self.list_with_prune(false)
    }

    pub fn list_with_prune(&self, force_prune: bool) -> GalleryList {
        let mut files = Vec::new();
        let mut folders = Vec::new();
        let output = self.output();
        let mut visited = HashSet::new();
        walk(&output, &output, 0, true, &mut visited, &mut files, &mut folders);
        folders.sort();
        let favorites = self.with_favorites(|f| f.clone());
        let (cached_hits, missing) = self.with_index(|index| {
            let mut hits = Vec::with_capacity(files.len());
            let mut missing = Vec::new();
            for (rel, path, metadata) in &files {
                let size = metadata.len();
                let modified = modified_ms(metadata);
                if let Some(entry) = index.entries.get(rel).filter(|e| e.size == size && e.modified == modified) {
                    hits.push(summarize_image(
                        rel.clone(),
                        path.to_string_lossy().into_owned(),
                        size,
                        modified,
                        favorites.contains(rel),
                        &entry.meta,
                    ));
                } else {
                    missing.push((rel.clone(), path.clone(), size, modified));
                }
            }
            (hits, missing)
        });
        let computed: Vec<(String, PathBuf, u64, i64, meta::ImageMeta)> = missing
            .into_iter()
            .map(|(rel, path, size, modified)| {
                let meta = meta::read(&path).unwrap_or_default();
                (rel, path, size, modified, meta)
            })
            .collect();
        let (mut images, removed) = self.with_index(|index| {
            let mut changed = !computed.is_empty();
            let mut images = cached_hits;
            for (rel, path, size, modified, meta) in computed {
                images.push(summarize_image(
                    rel.clone(),
                    path.to_string_lossy().into_owned(),
                    size,
                    modified,
                    favorites.contains(&rel),
                    &meta,
                ));
                index.entries.insert(rel, IndexEntry { size, modified, meta });
            }
            let present: HashSet<&str> = files.iter().map(|(rel, ..)| rel.as_str()).collect();
            let before = index.entries.len();
            index.entries.retain(|k, _| present.contains(k.as_str()));
            let removed = index.entries.len() < before;
            changed |= removed;
            if changed {
                self.save_index(index);
            }
            (images, removed)
        });
        if force_prune || removed {
            self.prune_thumbnails(&images);
        }
        images.sort_by(|a, b| b.modified.cmp(&a.modified).then_with(|| b.path.cmp(&a.path)));
        GalleryList { dir: output.to_string_lossy().into_owned(), folders, images }
    }

    /// Returns full metadata for a single image (from the in-memory index, or by reading the file if uncached).
    pub fn item_meta(&self, rel: &str) -> Result<ImageMeta, String> {
        let rel_buf = checked_relative(rel)?;
        let rel_str = relative_name(&rel_buf);
        let output = self.output();
        let path = output.join(&rel_buf);
        if !is_image(&path) || !path.is_file() {
            return Err(format!("No such image: {rel}"));
        }
        ensure_inside_output(&output, &path)?;
        let metadata = std::fs::metadata(&path).map_err(|e| e.to_string())?;
        let size = metadata.len();
        let modified = modified_ms(&metadata);
        Ok(self.with_index(|index| {
            if let Some(entry) = index.entries.get(&rel_str).filter(|e| e.size == size && e.modified == modified) {
                return entry.meta.clone();
            }
            let meta = meta::read(&path).unwrap_or_default();
            index.entries.insert(rel_str, IndexEntry { size, modified, meta: meta.clone() });
            self.save_index(index);
            meta
        }))
    }

    fn prune_thumbnails(&self, images: &[GalleryImageSummary]) {
        let keep: HashSet<String> =
            images.iter().map(|i| format!("{}.{THUMBNAIL_EXT}", thumb_key(&i.path, i.size, i.modified))).collect();
        let Ok(entries) = std::fs::read_dir(self.thumbs_dir()) else { return };
        for entry in entries.flatten() {
            if !keep.contains(&*entry.file_name().to_string_lossy()) {
                let _ = std::fs::remove_file(entry.path());
            }
        }
    }

    /// Removes all gallery cache files (`index.json` and everything in `thumbs/`).
    /// Keeps user data (`settings.json`, `favorites.json`). Returns the number of removed thumbnail files.
    pub fn clear_cache(&self) -> Result<usize, String> {
        {
            let mut guard = self.index.lock().unwrap();
            *guard = None;
        }
        match std::fs::remove_file(self.index_file()) {
            Ok(()) => {}
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => return Err(format!("Could not remove gallery index: {e}")),
        }
        let mut removed = 0usize;
        let thumbs_dir = self.thumbs_dir();
        if thumbs_dir.is_dir() {
            let entries = std::fs::read_dir(&thumbs_dir)
                .map_err(|e| format!("Could not read {}: {e}", thumbs_dir.display()))?;
            for entry in entries.flatten() {
                let path = entry.path();
                let res = if path.is_dir() {
                    std::fs::remove_dir_all(&path)
                } else {
                    std::fs::remove_file(&path)
                };
                match res {
                    Ok(()) => removed += 1,
                    Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
                    Err(e) => return Err(format!("Could not remove {}: {e}", path.display())),
                }
            }
        }
        Ok(removed)
    }

    /// An image in the output folder, by its relative path
    fn resolve(&self, rel: &str) -> Result<PathBuf, String> {
        let output = self.output();
        let path = output.join(checked_relative(rel)?);
        if !is_image(&path) || !path.is_file() {
            return Err(format!("No such image: {rel}"));
        }
        ensure_inside_output(&output, &path)?;
        Ok(path)
    }

    /// Copies an image of the output folder to `dest` (a path the user chose), unchanged
    pub fn export(&self, rel: &str, dest: &Path) -> Result<(), String> {
        let source = self.resolve(rel)?;
        if source == dest {
            return Ok(());
        }
        std::fs::copy(&source, dest).map(|_| ()).map_err(|e| format!("Cannot save to {}: {e}", dest.display()))
    }

    /// Ensures the cached thumbnail exists on disk (JPEG bytes with `.thumb` extension so file
    /// managers do not show previews) and returns its absolute path for the asset protocol.
    pub fn thumbnail(&self, rel: &str) -> Result<String, String> {
        let path = self.resolve(rel)?;
        let metadata = std::fs::metadata(&path).map_err(|e| e.to_string())?;
        let thumbs_dir = self.thumbs_dir();
        let thumb = thumbs_dir.join(format!(
            "{}.{THUMBNAIL_EXT}",
            thumb_key(&relative_name(&checked_relative(rel)?), metadata.len(), modified_ms(&metadata))
        ));
        if !thumb.is_file() {
            let source = std::fs::read(&path).map_err(|e| e.to_string())?;
            let bytes = crate::models::store::make_thumbnail(&source, THUMBNAIL_SIZE)?;
            write_atomic(&thumbs_dir, &thumb, &bytes)?;
        }
        Ok(thumb.to_string_lossy().into_owned())
    }

    pub fn read(&self, rel: &str) -> Result<Vec<u8>, String> {
        std::fs::read(self.resolve(rel)?).map_err(|e| e.to_string())
    }

    /// Puts an image that ComfyUI returned into the output folder, in ComfyUI's subfolder, named
    /// `name` (the file name format, already filled in; ComfyUI's own name when None).
    ///
    /// - The app's own ComfyUI already wrote the file: it is renamed, not copied.
    /// - Otherwise (another ComfyUI, or a cached result that was renamed before): a file in that
    ///   folder with the same content is used as it is; if there is none, the image is written once.
    /// - A name that is taken by another image gets `-1`, `-2`, ... added.
    ///
    /// `parameters` (A1111 style text) is added to a PNG as its `parameters` text chunk, so other
    /// tools can read the settings. The app's own ComfyUI's file is then replaced by that PNG.
    pub fn store(
        &self,
        subfolder: &str,
        filename: &str,
        name: Option<&str>,
        bytes: &[u8],
        parameters: Option<&str>,
    ) -> Result<StoreResult, String> {
        if filename.contains(['/', '\\']) {
            return Err(format!("Not a file name: {filename}"));
        }
        let rel = if subfolder.is_empty() {
            checked_relative(filename)?
        } else {
            checked_relative(&format!("{subfolder}/{filename}"))?
        };
        if !is_image(&rel) {
            return Err(format!("Not an image file: {filename}"));
        }
        let output = self.output();
        std::fs::create_dir_all(&output).map_err(|e| format!("Cannot create {}: {e}", output.display()))?;
        let source = output.join(&rel);
        ensure_inside_output(&output, &source)?;
        let dir = source.parent().ok_or("No folder")?.to_path_buf();
        let ext = source.extension().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
        let source_stem = source.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
        let stem = name.map(sanitize_file_stem).filter(|s| !s.is_empty()).unwrap_or(source_stem.clone());

        let is_png = ext.eq_ignore_ascii_case("png");
        let with_parameters = match parameters.filter(|p| is_png && !p.trim().is_empty()) {
            Some(text) => Some(meta::with_text_chunk(bytes, "parameters", text)?),
            None => None,
        };
        let final_bytes: &[u8] = with_parameters.as_deref().unwrap_or(bytes);

        let (target, written) = {
            let _store_guard = self.store_lock.lock().unwrap();
            self.suppress.suppress(&source);
            if with_parameters.is_some() && same_content(&source, bytes) {
                // The app's own ComfyUI wrote it: replace that file by the one with the parameters
                match free_name(&dir, &stem, &ext, final_bytes, Some(&source)) {
                    Slot::Same(existing) => {
                        if !same_path_entry(&source, &existing) {
                            let _ = std::fs::remove_file(&source);
                        }
                        (existing, false)
                    }
                    Slot::Free(target) => {
                        self.suppress.suppress(&target);
                        write_atomic(&dir, &target, final_bytes)?;
                        if !same_path_entry(&target, &source) {
                            let _ = std::fs::remove_file(&source);
                        }
                        (target, false)
                    }
                }
            } else if same_content(&source, bytes) {
                if stem == source_stem {
                    (source, false)
                } else {
                    match free_name(&dir, &stem, &ext, bytes, Some(&source)) {
                        Slot::Same(existing) => {
                            // The same image is already there under the wanted name
                            if !same_path_entry(&source, &existing) {
                                let _ = std::fs::remove_file(&source);
                            }
                            (existing, false)
                        }
                        Slot::Free(target) => {
                            self.suppress.suppress(&target);
                            std::fs::rename(&source, &target).map_err(|e| format!("Cannot rename {}: {e}", source.display()))?;
                            (target, false)
                        }
                    }
                }
            } else if let Some(existing) = same_content_in(&dir, final_bytes) {
                (existing, false)
            } else {
                match free_name(&dir, &stem, &ext, final_bytes, None) {
                    Slot::Same(existing) => (existing, false),
                    Slot::Free(target) => {
                        self.suppress.suppress(&target);
                        write_atomic(&dir, &target, final_bytes)?;
                        (target, true)
                    }
                }
            }
        };
        let rel = relative_name(target.strip_prefix(&output).map_err(|e| e.to_string())?);
        let metadata = std::fs::metadata(&target).map_err(|e| e.to_string())?;
        let image = self.with_index(|index| {
            let (image, changed) = self.image(index, &rel, &target, &metadata);
            if changed {
                self.save_index(index);
            }
            image
        });
        Ok(StoreResult { image, written })
    }

    fn favorites_file(&self) -> PathBuf {
        self.data_dir.join("favorites.json")
    }

    fn with_favorites<T>(&self, f: impl FnOnce(&mut HashSet<String>) -> T) -> T {
        let mut guard = self.favorites.lock().unwrap();
        let set = guard.get_or_insert_with(|| {
            std::fs::read_to_string(self.favorites_file())
                .ok()
                .and_then(|t| serde_json::from_str::<Vec<String>>(&t).ok())
                .map(|v| v.into_iter().collect())
                .unwrap_or_default()
        });
        f(set)
    }

    fn save_favorites(&self, set: &HashSet<String>) -> Result<(), String> {
        let mut list: Vec<&String> = set.iter().collect();
        list.sort();
        let text = serde_json::to_string(&list).map_err(|e| e.to_string())?;
        write_atomic(&self.data_dir, &self.favorites_file(), text.as_bytes())
    }

    /// Marks images as favorites, or clears the mark
    pub fn set_favorite(&self, paths: &[String], favorite: bool) -> Result<(), String> {
        for rel in paths {
            self.resolve(rel)?;
        }
        self.with_favorites(|set| {
            for rel in paths {
                if favorite {
                    set.insert(rel.clone());
                } else {
                    set.remove(rel);
                }
            }
            self.save_favorites(set)
        })
    }

    /// Creates a folder below the output folder (`/` separated). Returns its relative path.
    pub fn create_folder(&self, rel: &str) -> Result<String, String> {
        let rel = checked_relative(rel.trim())?;
        let output = self.output();
        std::fs::create_dir_all(&output).map_err(|e| format!("Cannot create {}: {e}", output.display()))?;
        let path = output.join(&rel);
        ensure_inside_output(&output, &path)?;
        if path.exists() {
            return Err(format!("{} already exists", relative_name(&rel)));
        }
        self.suppress.suppress(&path);
        std::fs::create_dir_all(&path).map_err(|e| format!("Cannot create {}: {e}", relative_name(&rel)))?;
        Ok(relative_name(&rel))
    }

    /// Renames a folder below the output folder (in place, within its parent). Updates index and favorites.
    pub fn rename_folder(&self, rel: &str, name: &str) -> Result<String, String> {
        let old_buf = checked_relative(rel.trim())?;
        let old_rel = relative_name(&old_buf);
        let output = self.output();
        let source = output.join(&old_buf);
        if !source.is_dir() {
            return Err(format!("No such folder: {rel}"));
        }
        ensure_inside_output(&output, &source)?;
        let trimmed = name.trim();
        if trimmed.is_empty() || trimmed.contains(['/', '\\']) || trimmed.starts_with('.') {
            return Err("Invalid folder name".into());
        }
        let clean = sanitize_file_stem(trimmed);
        if clean.is_empty() {
            return Err("Invalid folder name".into());
        }
        let new_buf = match old_buf.parent() {
            Some(parent) if !parent.as_os_str().is_empty() => parent.join(&clean),
            _ => PathBuf::from(&clean),
        };
        let new_rel = relative_name(&new_buf);
        if new_rel == old_rel {
            return Ok(new_rel);
        }
        let target = output.join(&new_buf);
        let same_case_only = cfg!(windows) && old_rel.eq_ignore_ascii_case(&new_rel);
        if target.exists() && !same_case_only {
            return Err(format!("{new_rel} already exists"));
        }
        self.suppress.suppress(&source);
        self.suppress.suppress(&target);
        std::fs::rename(&source, &target).map_err(|e| format!("Cannot rename {old_rel}: {e}"))?;
        let old_prefix = format!("{old_rel}/");
        let new_prefix = format!("{new_rel}/");
        self.with_index(|index| {
            let moved_keys: Vec<(String, IndexEntry)> = index
                .entries
                .keys()
                .filter(|k| k.starts_with(&old_prefix))
                .cloned()
                .collect::<Vec<_>>()
                .into_iter()
                .filter_map(|k| index.entries.remove(&k).map(|v| (k, v)))
                .collect();
            if !moved_keys.is_empty() {
                for (k, v) in moved_keys {
                    index.entries.insert(format!("{new_prefix}{}", &k[old_prefix.len()..]), v);
                }
                self.save_index(index);
            }
        });
        self.with_favorites(|set| {
            let moved_favs: Vec<String> = set.iter().filter(|k| k.starts_with(&old_prefix)).cloned().collect();
            if !moved_favs.is_empty() {
                for k in moved_favs {
                    set.remove(&k);
                    set.insert(format!("{new_prefix}{}", &k[old_prefix.len()..]));
                }
                let _ = self.save_favorites(set);
            }
        });
        Ok(new_rel)
    }

    /// Moves a folder below the output folder to the recycle bin.
    pub fn delete_folder(&self, rel: &str) -> Result<(), String> {
        self.delete_folder_with(rel, |p| {
            trash::delete(p).map_err(|e| format!("Could not move to the recycle bin: {e}"))
        })
    }

    fn delete_folder_with(&self, rel: &str, remove: impl FnOnce(&Path) -> Result<(), String>) -> Result<(), String> {
        let rel_buf = checked_relative(rel.trim())?;
        let rel_str = relative_name(&rel_buf);
        let output = self.output();
        let path = output.join(&rel_buf);
        if !path.is_dir() {
            return Err(format!("No such folder: {rel}"));
        }
        ensure_inside_output(&output, &path)?;
        self.suppress.suppress(&path);
        remove(&path)?;
        let prefix = format!("{rel_str}/");
        self.with_index(|index| {
            let before = index.entries.len();
            index.entries.retain(|k, _| !k.starts_with(&prefix));
            if index.entries.len() != before {
                self.save_index(index);
            }
        });
        self.with_favorites(|set| {
            let before = set.len();
            set.retain(|k| !k.starts_with(&prefix));
            if set.len() != before {
                let _ = self.save_favorites(set);
            }
        });
        Ok(())
    }

    /// Opens a folder below the output folder (or the output folder itself when empty) in the file manager.
    pub fn open_folder(&self, rel: &str) -> Result<(), String> {
        let output = self.output();
        let path = if rel.trim().is_empty() {
            output.clone()
        } else {
            output.join(checked_relative(rel.trim())?)
        };
        if !path.is_dir() {
            return Err(format!("No such folder: {rel}"));
        }
        ensure_inside_output(&output, &path)?;
        crate::open_in_file_manager(&path)
    }

    /// Moves images to a folder below the output folder (`""`: the output folder itself), keeping their names;
    /// a name that is taken gets `-1`, ... Favorites move with the images. Returns the moved images.
    pub fn move_to(&self, paths: &[String], folder: &str) -> Result<Vec<GalleryImage>, String> {
        let output = self.output();
        let dir = if folder.trim().is_empty() { output.clone() } else { output.join(checked_relative(folder)?) };
        if !dir.is_dir() {
            return Err(format!("No such folder: {folder}"));
        }
        ensure_inside_output(&output, &dir)?;
        let mut moved = Vec::new();
        let mut errors = Vec::new();
        for rel in paths {
            let source = self.resolve(rel)?;
            if source.parent() == Some(dir.as_path()) {
                continue;
            }
            let stem = source.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
            let ext = source.extension().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
            let target = (0..)
                .map(|n| dir.join(if n == 0 { format!("{stem}.{ext}") } else { format!("{stem}-{n}.{ext}") }))
                .find(|p| !p.exists())
                .expect("a free name");
            self.suppress.suppress(&source);
            self.suppress.suppress(&target);
            // Inside one folder tree a rename is enough; copy and delete when the folder is on another drive
            let result = std::fs::rename(&source, &target).or_else(|_| {
                std::fs::copy(&source, &target).and_then(|_| std::fs::remove_file(&source))
            });
            match result {
                Ok(()) => moved.push((relative_name(&checked_relative(rel)?), target)),
                Err(e) => errors.push(format!("{rel}: {e}")),
            }
        }
        let pairs: Vec<(String, String, PathBuf)> = moved
            .into_iter()
            .filter_map(|(old_rel, target)| {
                let rel = target.strip_prefix(&output).ok()?;
                Some((old_rel, relative_name(rel), target))
            })
            .collect();
        self.with_favorites(|set| {
            let mut fav_changed = false;
            for (old_rel, new_rel, _) in &pairs {
                if set.remove(old_rel) {
                    set.insert(new_rel.clone());
                    fav_changed = true;
                }
            }
            if fav_changed {
                let _ = self.save_favorites(set);
            }
        });
        let images = self.with_index(|index| {
            let mut images = Vec::with_capacity(pairs.len());
            for (old_rel, new_rel, target) in &pairs {
                let prev = index.entries.remove(old_rel);
                if let Ok(metadata) = std::fs::metadata(target) {
                    if let Some(entry) = prev {
                        if entry.size == metadata.len() && entry.modified == modified_ms(&metadata) {
                            index.entries.insert(new_rel.clone(), entry);
                        }
                    }
                    images.push(self.image(index, new_rel, target, &metadata).0);
                }
            }
            self.save_index(index);
            images
        });
        if !errors.is_empty() && images.is_empty() {
            return Err(format!("Could not move: {}", errors.join("; ")));
        }
        Ok(images)
    }

    /// Renames one file on disk, returning `(old_rel, new_rel, target_path)`.
    fn rename_on_disk(&self, rel: &str, name: &str) -> Result<(String, String, PathBuf), String> {
        let source = self.resolve(rel)?;
        let stem = sanitize_file_stem(name);
        if stem.is_empty() {
            return Err("The new name is empty".into());
        }
        let dir = source.parent().ok_or("No folder")?.to_path_buf();
        let ext = source.extension().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
        let target = match free_name_lazy(&dir, &stem, &ext, &source)? {
            Slot::Free(target) => target,
            Slot::Same(existing) => {
                let existing = relative_name(existing.strip_prefix(self.output()).map_err(|e| e.to_string())?);
                return Err(format!("The same image is already saved as {existing}"));
            }
        };
        if target != source {
            self.suppress.suppress(&source);
            self.suppress.suppress(&target);
            std::fs::rename(&source, &target).map_err(|e| format!("Cannot rename {rel}: {e}"))?;
        }
        let new_rel = relative_name(target.strip_prefix(self.output()).map_err(|e| e.to_string())?);
        let old_rel = relative_name(&checked_relative(rel)?);
        Ok((old_rel, new_rel, target))
    }

    /// Renames an image in its folder (the extension stays). A name that is taken gets `-1`, ...
    pub fn rename(&self, rel: &str, name: &str) -> Result<GalleryImage, String> {
        let (old_rel, new_rel, target) = self.rename_on_disk(rel, name)?;
        self.with_favorites(|set| {
            if set.remove(&old_rel) {
                set.insert(new_rel.clone());
                let _ = self.save_favorites(set);
            }
        });
        let metadata = std::fs::metadata(&target).map_err(|e| e.to_string())?;
        Ok(self.with_index(|index| {
            let prev = index.entries.remove(&old_rel);
            if let Some(entry) = prev {
                if entry.size == metadata.len() && entry.modified == modified_ms(&metadata) {
                    index.entries.insert(new_rel.clone(), entry);
                }
            }
            let (image, _) = self.image(index, &new_rel, &target, &metadata);
            self.save_index(index);
            image
        }))
    }

    /// Renames multiple images in a single batch, updating `favorites.json` and `index.json` once.
    /// If a later item fails, already-renamed items are still committed to favorites and the index.
    pub fn rename_batch(&self, renames: &[(String, String)]) -> Result<Vec<RenamedImage>, String> {
        let mut done = Vec::with_capacity(renames.len());
        let mut first_error: Option<String> = None;
        for (rel, name) in renames {
            match self.rename_on_disk(rel, name) {
                Ok(entry) => done.push(entry),
                Err(e) => {
                    first_error = Some(e);
                    break;
                }
            }
        }
        if !done.is_empty() {
            self.with_favorites(|set| {
                let mut fav_changed = false;
                for (old_rel, new_rel, _) in &done {
                    if old_rel != new_rel && set.remove(old_rel) {
                        set.insert(new_rel.clone());
                        fav_changed = true;
                    }
                }
                if fav_changed {
                    let _ = self.save_favorites(set);
                }
            });
        }
        let results = if done.is_empty() {
            Vec::new()
        } else {
            self.with_index(|index| {
                let mut out = Vec::with_capacity(done.len());
                let mut index_changed = false;
                for (old_rel, new_rel, target) in done {
                    let prev = if old_rel != new_rel { index.entries.remove(&old_rel) } else { None };
                    if let Ok(metadata) = std::fs::metadata(&target) {
                        if let Some(entry) = prev {
                            if entry.size == metadata.len() && entry.modified == modified_ms(&metadata) {
                                index.entries.insert(new_rel.clone(), entry);
                                index_changed = true;
                            }
                        }
                        let (image, c) = self.image(index, &new_rel, &target, &metadata);
                        index_changed |= c || old_rel != new_rel;
                        out.push(RenamedImage { old_path: old_rel, image });
                    }
                }
                if index_changed {
                    self.save_index(index);
                }
                out
            })
        };
        if let Some(err) = first_error {
            return Err(err);
        }
        Ok(results)
    }

    fn settings_file(&self) -> PathBuf {
        self.data_dir.join("settings.json")
    }

    pub fn settings(&self) -> GallerySettings {
        std::fs::read_to_string(self.settings_file())
            .ok()
            .and_then(|t| serde_json::from_str(&t).ok())
            .unwrap_or_default()
    }

    pub fn save_settings(&self, settings: &GallerySettings) -> Result<(), String> {
        settings.validate()?;
        let text = serde_json::to_string_pretty(settings).map_err(|e| e.to_string())?;
        write_atomic(&self.data_dir, &self.settings_file(), text.as_bytes())
    }

    /// Moves images to the recycle bin. Returns the paths that were removed.
    pub fn delete(&self, paths: &[String]) -> Result<Vec<String>, String> {
        let mut files = Vec::new();
        for rel in paths {
            files.push((rel.clone(), self.resolve(rel)?));
        }
        let mut removed = Vec::new();
        let mut errors = Vec::new();
        for (rel, path) in files {
            self.suppress.suppress(&path);
            match trash::delete(&path) {
                Ok(()) => removed.push(rel),
                Err(e) => errors.push(format!("{rel}: {e}")),
            }
        }
        self.with_index(|index| {
            for rel in &removed {
                index.entries.remove(rel);
            }
            self.save_index(index);
        });
        self.with_favorites(|set| {
            let before = set.len();
            for rel in &removed {
                set.remove(rel);
            }
            if set.len() != before {
                let _ = self.save_favorites(set);
            }
        });
        if !errors.is_empty() && removed.is_empty() {
            return Err(format!("Could not move to the recycle bin: {}", errors.join("; ")));
        }
        Ok(removed)
    }
}

#[cfg(test)]
mod tests;
