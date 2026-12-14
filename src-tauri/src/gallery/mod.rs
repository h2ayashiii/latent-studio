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
use std::sync::{Mutex, RwLock};
use std::time::UNIX_EPOCH;

use base64::Engine;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

pub use commands::*;
pub use meta::ImageMeta;

const IMAGE_EXTENSIONS: [&str; 4] = ["png", "jpg", "jpeg", "webp"];
const THUMBNAIL_SIZE: u32 = 320;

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

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GalleryList {
    pub dir: String,
    /// Folders below the output folder (`/` separated), including empty ones; hidden folders are skipped
    pub folders: Vec<String>,
    /// Newest first
    pub images: Vec<GalleryImage>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StoreResult {
    pub image: GalleryImage,
    /// False when the file was already in the output folder (made by the app's own ComfyUI)
    pub written: bool,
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
    watcher: Mutex<Option<notify::RecommendedWatcher>>,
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

/// Files under `dir`, skipping hidden entries; the folders go to `folders`
fn walk(dir: &Path, base: &Path, out: &mut Vec<(String, PathBuf, std::fs::Metadata)>, folders: &mut Vec<String>) {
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
            walk(&path, base, out, folders);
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

/// `stem.ext`, or `stem-1.ext`, `stem-2.ext`, ... for the first name that is free or already holds
/// these bytes. `skip` is the file being renamed.
fn free_name(dir: &Path, stem: &str, ext: &str, bytes: &[u8], skip: Option<&Path>) -> Slot {
    for n in 0.. {
        let name = if n == 0 { format!("{stem}.{ext}") } else { format!("{stem}-{n}.{ext}") };
        let path = dir.join(name);
        if skip.is_some_and(|s| s == path) {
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

/// A file directly in `dir` with exactly these bytes
fn same_content_in(dir: &Path, bytes: &[u8]) -> Option<PathBuf> {
    std::fs::read_dir(dir).ok()?.flatten().map(|e| e.path()).find(|p| {
        is_image(p)
            && !p.file_name().is_some_and(|n| n.to_string_lossy().starts_with('.'))
            && same_content(p, bytes)
    })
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

/// Writes through a hidden temporary file, so a half-written image never shows up
fn write_atomic(dir: &Path, target: &Path, bytes: &[u8]) -> Result<(), String> {
    std::fs::create_dir_all(dir).map_err(|e| format!("Cannot create {}: {e}", dir.display()))?;
    let tmp = dir.join(format!(".{}.tmp", target.file_name().unwrap_or_default().to_string_lossy()));
    std::fs::write(&tmp, bytes).map_err(|e| format!("Cannot save {}: {e}", target.display()))?;
    std::fs::rename(&tmp, target).map_err(|e| e.to_string())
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
            watcher: Mutex::new(None),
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
        let _ = std::fs::create_dir_all(&self.cache_dir);
        if let Ok(text) = serde_json::to_string(index) {
            let tmp = self.index_file().with_extension("json.tmp");
            if std::fs::write(&tmp, text).is_ok() {
                let _ = std::fs::rename(&tmp, self.index_file());
            }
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

    pub fn list(&self) -> GalleryList {
        let mut files = Vec::new();
        let mut folders = Vec::new();
        let output = self.output();
        walk(&output, &output, &mut files, &mut folders);
        folders.sort();
        let mut images = self.with_index(|index| {
            let mut changed = false;
            let mut images = Vec::with_capacity(files.len());
            for (rel, path, metadata) in &files {
                let (image, c) = self.image(index, rel, path, metadata);
                changed |= c;
                images.push(image);
            }
            let present: HashSet<&str> = files.iter().map(|(rel, ..)| rel.as_str()).collect();
            let before = index.entries.len();
            index.entries.retain(|k, _| present.contains(k.as_str()));
            if changed || index.entries.len() != before {
                self.save_index(index);
            }
            images
        });
        self.prune_thumbnails(&images);
        images.sort_by(|a, b| b.modified.cmp(&a.modified).then_with(|| b.path.cmp(&a.path)));
        GalleryList { dir: output.to_string_lossy().into_owned(), folders, images }
    }

    fn prune_thumbnails(&self, images: &[GalleryImage]) {
        let keep: HashSet<String> =
            images.iter().map(|i| format!("{}.jpg", thumb_key(&i.path, i.size, i.modified))).collect();
        let Ok(entries) = std::fs::read_dir(self.thumbs_dir()) else { return };
        for entry in entries.flatten() {
            if !keep.contains(&*entry.file_name().to_string_lossy()) {
                let _ = std::fs::remove_file(entry.path());
            }
        }
    }

    /// An image in the output folder, by its relative path
    fn resolve(&self, rel: &str) -> Result<PathBuf, String> {
        let path = self.output().join(checked_relative(rel)?);
        if !is_image(&path) || !path.is_file() {
            return Err(format!("No such image: {rel}"));
        }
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

    pub fn thumbnail(&self, rel: &str) -> Result<String, String> {
        let path = self.resolve(rel)?;
        let metadata = std::fs::metadata(&path).map_err(|e| e.to_string())?;
        let thumb = self
            .thumbs_dir()
            .join(format!("{}.jpg", thumb_key(&relative_name(&checked_relative(rel)?), metadata.len(), modified_ms(&metadata))));
        let bytes = match std::fs::read(&thumb) {
            Ok(bytes) => bytes,
            Err(_) => {
                let source = std::fs::read(&path).map_err(|e| e.to_string())?;
                let bytes = crate::models::store::make_thumbnail(&source, THUMBNAIL_SIZE)?;
                let _ = std::fs::create_dir_all(self.thumbs_dir());
                let _ = std::fs::write(&thumb, &bytes);
                bytes
            }
        };
        Ok(format!("data:image/jpeg;base64,{}", base64::engine::general_purpose::STANDARD.encode(bytes)))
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
        let source = self.output().join(&rel);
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

        let (target, written) = if with_parameters.is_some() && same_content(&source, bytes) {
            // The app's own ComfyUI wrote it: replace that file by the one with the parameters
            match free_name(&dir, &stem, &ext, final_bytes, Some(&source)) {
                Slot::Same(existing) => {
                    let _ = std::fs::remove_file(&source);
                    (existing, false)
                }
                Slot::Free(target) => {
                    write_atomic(&dir, &target, final_bytes)?;
                    if target != source {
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
                        let _ = std::fs::remove_file(&source);
                        (existing, false)
                    }
                    Slot::Free(target) => {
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
                    write_atomic(&dir, &target, final_bytes)?;
                    (target, true)
                }
            }
        };
        let rel = relative_name(target.strip_prefix(self.output()).map_err(|e| e.to_string())?);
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
        std::fs::create_dir_all(&self.data_dir).map_err(|e| e.to_string())?;
        std::fs::write(self.favorites_file(), serde_json::to_string(&list).map_err(|e| e.to_string())?)
            .map_err(|e| e.to_string())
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
        let path = self.output().join(&rel);
        if path.exists() {
            return Err(format!("{} already exists", relative_name(&rel)));
        }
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
        if target.exists() && !old_rel.eq_ignore_ascii_case(&new_rel) {
            return Err(format!("{new_rel} already exists"));
        }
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
        let path = self.output().join(&rel_buf);
        if !path.is_dir() {
            return Err(format!("No such folder: {rel}"));
        }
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
        let path = if rel.trim().is_empty() {
            self.output()
        } else {
            self.output().join(checked_relative(rel.trim())?)
        };
        if !path.is_dir() {
            return Err(format!("No such folder: {rel}"));
        }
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
            // Inside one folder tree a rename is enough; copy and delete when the folder is on another drive
            let result = std::fs::rename(&source, &target).or_else(|_| {
                std::fs::copy(&source, &target).and_then(|_| std::fs::remove_file(&source))
            });
            match result {
                Ok(()) => moved.push((relative_name(&checked_relative(rel)?), target)),
                Err(e) => errors.push(format!("{rel}: {e}")),
            }
        }
        let images = self.with_index(|index| {
            let mut images = Vec::new();
            for (old_rel, target) in &moved {
                let prev = index.entries.remove(old_rel);
                let Ok(rel) = target.strip_prefix(&output) else { continue };
                let new_rel = relative_name(rel);
                self.with_favorites(|set| {
                    if set.remove(old_rel) {
                        set.insert(new_rel.clone());
                        let _ = self.save_favorites(set);
                    }
                });
                if let Ok(metadata) = std::fs::metadata(target) {
                    if let Some(entry) = prev {
                        if entry.size == metadata.len() && entry.modified == modified_ms(&metadata) {
                            index.entries.insert(new_rel.clone(), entry);
                        }
                    }
                    images.push(self.image(index, &new_rel, target, &metadata).0);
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

    /// Renames an image in its folder (the extension stays). A name that is taken gets `-1`, ...
    pub fn rename(&self, rel: &str, name: &str) -> Result<GalleryImage, String> {
        let source = self.resolve(rel)?;
        let stem = sanitize_file_stem(name);
        if stem.is_empty() {
            return Err("The new name is empty".into());
        }
        let dir = source.parent().ok_or("No folder")?.to_path_buf();
        let ext = source.extension().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
        let bytes = std::fs::read(&source).map_err(|e| e.to_string())?;
        let target = match free_name(&dir, &stem, &ext, &bytes, Some(&source)) {
            Slot::Free(target) => target,
            Slot::Same(existing) => {
                let existing = relative_name(existing.strip_prefix(self.output()).map_err(|e| e.to_string())?);
                return Err(format!("The same image is already saved as {existing}"));
            }
        };
        if target != source {
            std::fs::rename(&source, &target).map_err(|e| format!("Cannot rename {rel}: {e}"))?;
        }
        let new_rel = relative_name(target.strip_prefix(self.output()).map_err(|e| e.to_string())?);
        let old_rel = relative_name(&checked_relative(rel)?);
        self.with_favorites(|set| {
            if set.remove(&old_rel) {
                set.insert(new_rel.clone());
                let _ = self.save_favorites(set);
            }
        });
        let metadata = std::fs::metadata(&target).map_err(|e| e.to_string())?;
        Ok(self.with_index(|index| {
            index.entries.remove(&old_rel);
            let (image, _) = self.image(index, &new_rel, &target, &metadata);
            self.save_index(index);
            image
        }))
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
        std::fs::create_dir_all(&self.data_dir).map_err(|e| e.to_string())?;
        let text = serde_json::to_string_pretty(settings).map_err(|e| e.to_string())?;
        std::fs::write(self.settings_file(), text).map_err(|e| e.to_string())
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
