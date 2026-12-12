//! Generated images.
//!
//! The gallery is ComfyUI's output folder itself (`<app data>/output` or the folder the user
//! chose, see `crate::output`; mounted into the container as `/app/output`), so images made by the app's own ComfyUI are never copied. Images from another
//! ComfyUI (one the app does not run) are written there once; a file that is already there with the
//! same content is not written again.
//!
//! The app keeps a cache in `<local app data>/gallery/`: `index.json` (what each file says about its
//! parameters, by path, size and time) and `thumbs/`; and in `<app data>/gallery/` the settings
//! (`settings.json`) and favorites (`favorites.json`).

mod meta;

use std::collections::{HashMap, HashSet};
use std::path::{Component, Path, PathBuf};
use std::sync::{Arc, Mutex, RwLock};
use std::time::UNIX_EPOCH;

use base64::Engine;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Manager, State};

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
                index.entries.remove(old_rel);
                let Ok(rel) = target.strip_prefix(&output) else { continue };
                let new_rel = relative_name(rel);
                self.with_favorites(|set| {
                    if set.remove(old_rel) {
                        set.insert(new_rel.clone());
                        let _ = self.save_favorites(set);
                    }
                });
                if let Ok(metadata) = std::fs::metadata(target) {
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

pub struct GalleryHandle(pub Arc<Gallery>);

pub fn create(app: &AppHandle, output_dir: PathBuf) -> Result<Gallery, String> {
    let data_dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    let local_dir = app.path().app_local_data_dir().map_err(|e| e.to_string())?;
    // Full-size images are shown with the asset protocol, limited to this folder
    app.asset_protocol_scope().allow_directory(&output_dir, true).map_err(|e| e.to_string())?;
    let gallery = Gallery::new(output_dir.clone(), local_dir.join("gallery"), data_dir.join("gallery"));
    *gallery.watcher.lock().unwrap() = crate::watch::watch(app, &output_dir, CHANGED_EVENT);
    Ok(gallery)
}

/// The output folder: where it is, and the default
#[tauri::command]
pub fn gallery_output(output: State<'_, crate::output::OutputHandle>) -> crate::output::OutputInfo {
    output.0.info()
}

/// Changes the output folder (None: the default). Images already saved stay where they are.
#[tauri::command]
pub async fn gallery_set_output(
    app: AppHandle,
    gallery: State<'_, GalleryHandle>,
    output: State<'_, crate::output::OutputHandle>,
    path: Option<String>,
) -> Result<crate::output::OutputInfo, String> {
    let (gallery, output) = (gallery.0.clone(), output.0.clone());
    let dir = {
        let output = output.clone();
        tokio::task::spawn_blocking(move || output.set(path.as_deref())).await.map_err(|e| e.to_string())??
    };
    if dir != gallery.output() {
        app.asset_protocol_scope().allow_directory(&dir, true).map_err(|e| e.to_string())?;
        gallery.set_output(dir.clone());
        *gallery.watcher.lock().unwrap() = crate::watch::watch(&app, &dir, CHANGED_EVENT);
    }
    Ok(output.info())
}

async fn blocking<T: Send + 'static>(
    gallery: &State<'_, GalleryHandle>,
    f: impl FnOnce(&Gallery) -> T + Send + 'static,
) -> Result<T, String> {
    let gallery = gallery.0.clone();
    tokio::task::spawn_blocking(move || f(&gallery)).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn gallery_list(gallery: State<'_, GalleryHandle>) -> Result<GalleryList, String> {
    blocking(&gallery, |g| g.list()).await
}

#[tauri::command]
pub async fn gallery_thumbnail(gallery: State<'_, GalleryHandle>, path: String) -> Result<String, String> {
    blocking(&gallery, move |g| g.thumbnail(&path)).await?
}

#[tauri::command]
pub async fn gallery_read(gallery: State<'_, GalleryHandle>, path: String) -> Result<tauri::ipc::Response, String> {
    blocking(&gallery, move |g| g.read(&path)).await?.map(tauri::ipc::Response::new)
}

/// The image bytes are the request body. Headers (percent-encoded): `x-subfolder` and `x-filename`
/// name ComfyUI's file, `x-name` is the name to save it under (optional), `x-parameters-length`
/// the length of the parameters text at the start of the body (optional).
#[tauri::command]
pub async fn gallery_store(
    gallery: State<'_, GalleryHandle>,
    request: tauri::ipc::Request<'_>,
) -> Result<StoreResult, String> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("Expected the image bytes".into());
    };
    let header = |name: &str| {
        request.headers().get(name).and_then(|v| v.to_str().ok()).map(percent_decode)
    };
    let (subfolder, filename) = (header("x-subfolder").unwrap_or_default(), header("x-filename").unwrap_or_default());
    let name = header("x-name").filter(|n| !n.is_empty());
    // The body starts with that many bytes of A1111 style parameters text (UTF-8), then the image
    let text_len: usize = header("x-parameters-length").and_then(|v| v.parse().ok()).unwrap_or(0);
    if text_len > bytes.len() {
        return Err("Bad x-parameters-length".into());
    }
    let parameters = (text_len > 0).then(|| String::from_utf8_lossy(&bytes[..text_len]).into_owned());
    let image = bytes[text_len..].to_vec();
    blocking(&gallery, move |g| g.store(&subfolder, &filename, name.as_deref(), &image, parameters.as_deref())).await?
}

/// Moves images to a folder below the output folder (`""`: the output folder itself)
#[tauri::command]
pub async fn gallery_move(
    gallery: State<'_, GalleryHandle>,
    paths: Vec<String>,
    folder: String,
) -> Result<Vec<GalleryImage>, String> {
    blocking(&gallery, move |g| g.move_to(&paths, &folder)).await?
}

#[tauri::command]
pub async fn gallery_create_folder(gallery: State<'_, GalleryHandle>, path: String) -> Result<String, String> {
    blocking(&gallery, move |g| g.create_folder(&path)).await?
}

/// The parameters of an image file dropped on the window (its bytes are the request body)
#[tauri::command]
pub async fn image_metadata(request: tauri::ipc::Request<'_>) -> Result<meta::ImageMeta, String> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("Expected the image bytes".into());
    };
    let bytes = bytes.clone();
    tokio::task::spawn_blocking(move || meta::read_bytes(&bytes)).await.map_err(|e| e.to_string())?
}

/// Saves a copy of an image of the output folder where the user chose (the file is copied unchanged)
#[tauri::command]
pub async fn gallery_export(gallery: State<'_, GalleryHandle>, path: String, dest: String) -> Result<(), String> {
    blocking(&gallery, move |g| g.export(&path, Path::new(&dest))).await?
}

/// Saves an image that is not in the output folder (this session only). The bytes are the request body and
/// the header `x-dest` (percent-encoded) is the path the user chose in the save dialog.
#[tauri::command]
pub async fn gallery_export_bytes(request: tauri::ipc::Request<'_>) -> Result<(), String> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("Expected the image bytes".into());
    };
    let dest = request
        .headers()
        .get("x-dest")
        .and_then(|v| v.to_str().ok())
        .map(percent_decode)
        .filter(|d| !d.is_empty())
        .ok_or("Missing x-dest")?;
    let bytes = bytes.clone();
    tokio::task::spawn_blocking(move || {
        std::fs::write(&dest, bytes).map_err(|e| format!("Cannot save to {dest}: {e}"))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn gallery_settings(gallery: State<'_, GalleryHandle>) -> GallerySettings {
    gallery.0.settings()
}

#[tauri::command]
pub fn gallery_save_settings(gallery: State<'_, GalleryHandle>, settings: GallerySettings) -> Result<(), String> {
    gallery.0.save_settings(&settings)
}

#[tauri::command]
pub async fn gallery_set_favorite(
    gallery: State<'_, GalleryHandle>,
    paths: Vec<String>,
    favorite: bool,
) -> Result<(), String> {
    blocking(&gallery, move |g| g.set_favorite(&paths, favorite)).await?
}

#[tauri::command]
pub async fn gallery_rename(gallery: State<'_, GalleryHandle>, path: String, name: String) -> Result<GalleryImage, String> {
    blocking(&gallery, move |g| g.rename(&path, &name)).await?
}

#[tauri::command]
pub async fn gallery_delete(gallery: State<'_, GalleryHandle>, paths: Vec<String>) -> Result<Vec<String>, String> {
    blocking(&gallery, move |g| g.delete(&paths)).await?
}

#[cfg(test)]
mod tests {
    use super::meta::tests::png_with_text;
    use super::*;

    fn setup() -> (tempfile::TempDir, Gallery) {
        let dir = tempfile::tempdir().unwrap();
        let gallery = Gallery::new(dir.path().join("output"), dir.path().join("cache"), dir.path().join("data"));
        std::fs::create_dir_all(dir.path().join("output")).unwrap();
        (dir, gallery)
    }

    #[test]
    fn moves_images_to_folders() {
        let (dir, gallery) = setup();
        let out = dir.path().join("output");
        std::fs::create_dir_all(out.join("Output")).unwrap();
        std::fs::write(out.join("Output/a.png"), png_with_text(2, 2, &[])).unwrap();
        std::fs::write(out.join("Output/b.png"), png_with_text(3, 3, &[])).unwrap();
        gallery.set_favorite(&["Output/a.png".into()], true).unwrap();
        assert_eq!(gallery.create_folder("Keep").unwrap(), "Keep");
        assert!(gallery.create_folder("Keep").is_err());
        assert!(gallery.create_folder("../x").is_err());
        std::fs::write(out.join("Keep/a.png"), png_with_text(1, 1, &[])).unwrap();

        let moved = gallery.move_to(&["Output/a.png".into(), "Output/b.png".into()], "Keep").unwrap();
        let paths: Vec<_> = moved.iter().map(|i| i.path.as_str()).collect();
        assert_eq!(paths, ["Keep/a-1.png", "Keep/b.png"]);
        assert!(moved[0].favorite);
        assert!(!out.join("Output/a.png").exists());
        let list = gallery.list();
        assert_eq!(list.folders, ["Keep", "Output"]);
        assert_eq!(list.images.len(), 3);
        // To the output folder itself, and refusals
        assert_eq!(gallery.move_to(&["Keep/b.png".into()], "").unwrap()[0].path, "b.png");
        assert!(gallery.move_to(&["b.png".into()], "Missing").is_err());
        assert!(gallery.move_to(&["b.png".into()], "../x").is_err());
    }

    #[test]
    fn exports_a_copy() {
        let (dir, gallery) = setup();
        let out = dir.path().join("output");
        let bytes = png_with_text(2, 2, &[("parameters", "a cat")]);
        std::fs::write(out.join("img.png"), &bytes).unwrap();
        let dest = dir.path().join("saved.png");
        gallery.export("img.png", &dest).unwrap();
        assert_eq!(std::fs::read(&dest).unwrap(), bytes);
        assert!(gallery.export("../saved.png", &dir.path().join("x.png")).is_err());
        assert!(gallery.export("missing.png", &dir.path().join("x.png")).is_err());
    }

    #[test]
    fn lists_and_caches() {
        let (dir, gallery) = setup();
        let out = dir.path().join("output");
        std::fs::create_dir_all(out.join("LatentStudio/2026-12-10")).unwrap();
        std::fs::create_dir_all(out.join(".hidden")).unwrap();
        std::fs::write(
            out.join("LatentStudio/2026-12-10/img_00001_.png"),
            png_with_text(4, 4, &[(meta::LATENT_STUDIO_KEY, r#"{"version":1}"#)]),
        )
        .unwrap();
        std::fs::write(out.join("other.png"), png_with_text(2, 2, &[])).unwrap();
        std::fs::write(out.join(".hidden/x.png"), png_with_text(2, 2, &[])).unwrap();
        std::fs::write(out.join("notes.txt"), "x").unwrap();
        std::fs::write(out.join("broken.png"), "not a png").unwrap();

        let list = gallery.list();
        let paths: HashSet<_> = list.images.iter().map(|i| i.path.as_str()).collect();
        assert_eq!(paths, HashSet::from(["LatentStudio/2026-12-10/img_00001_.png", "other.png", "broken.png"]));
        let ours = list.images.iter().find(|i| i.path.starts_with("LatentStudio")).unwrap();
        assert_eq!(ours.meta.latent_studio.as_ref().unwrap()["version"], 1);
        assert_eq!(ours.meta.width, 4);
        assert!(dir.path().join("cache/index.json").exists());

        // A fresh instance reads the cache; removed files drop out of it
        std::fs::remove_file(out.join("other.png")).unwrap();
        let again = Gallery::new(out.clone(), dir.path().join("cache"), dir.path().join("data"));
        assert_eq!(again.list().images.len(), 2);
        let index: Index = serde_json::from_str(&std::fs::read_to_string(dir.path().join("cache/index.json")).unwrap()).unwrap();
        assert_eq!(index.entries.len(), 2);
    }

    #[test]
    fn store_does_not_duplicate() {
        let (dir, gallery) = setup();
        let out = dir.path().join("output");
        let bytes = png_with_text(4, 4, &[("prompt", "{}")]);

        // Another ComfyUI: written once
        let first = gallery.store("LatentStudio/day", "img_00001_.png", None, &bytes, None).unwrap();
        assert!(first.written);
        assert_eq!(first.image.path, "LatentStudio/day/img_00001_.png");
        assert!(first.image.meta.comfy_graph);
        let again = gallery.store("LatentStudio/day", "img_00001_.png", None, &bytes, None).unwrap();
        assert!(!again.written);

        // The app's own ComfyUI already wrote the file: nothing is written
        std::fs::write(out.join("own_00001_.png"), &bytes).unwrap();
        let own = gallery.store("", "own_00001_.png", None, &bytes, None).unwrap();
        assert!(!own.written);
        assert_eq!(own.image.path, "own_00001_.png");

        // A different image with a name that is taken gets a new name
        let other = png_with_text(2, 2, &[]);
        let renamed = gallery.store("LatentStudio/day", "img_00001_.png", None, &other, None).unwrap();
        assert!(renamed.written);
        assert_eq!(renamed.image.path, "LatentStudio/day/img_00001_-1.png");
        assert!(!gallery.store("LatentStudio/day", "img_00001_.png", None, &other, None).unwrap().written);

        let files: Vec<_> = std::fs::read_dir(out.join("LatentStudio/day")).unwrap().flatten().collect();
        assert_eq!(files.len(), 2);
        assert_eq!(gallery.list().images.len(), 3);
    }

    #[test]
    fn store_renames_to_the_format() {
        let (dir, gallery) = setup();
        let out = dir.path().join("output");
        let day = out.join("LatentStudio/day");
        std::fs::create_dir_all(&day).unwrap();
        let a = png_with_text(4, 4, &[("prompt", "{}")]);
        let b = png_with_text(2, 2, &[]);

        // The app's own ComfyUI wrote both images of a batch: they are renamed, not copied
        std::fs::write(day.join("img_00001_.png"), &a).unwrap();
        std::fs::write(day.join("img_00002_.png"), &b).unwrap();
        let first = gallery.store("LatentStudio/day", "img_00001_.png", Some("2026-12-11_10-00-00_42"), &a, None).unwrap();
        let second = gallery.store("LatentStudio/day", "img_00002_.png", Some("2026-12-11_10-00-00_42"), &b, None).unwrap();
        assert!(!first.written && !second.written);
        assert_eq!(first.image.path, "LatentStudio/day/2026-12-11_10-00-00_42.png");
        assert_eq!(second.image.path, "LatentStudio/day/2026-12-11_10-00-00_42-1.png");
        let mut names: Vec<_> = std::fs::read_dir(&day).unwrap().flatten().map(|e| e.file_name().into_string().unwrap()).collect();
        names.sort();
        assert_eq!(names, ["2026-12-11_10-00-00_42-1.png", "2026-12-11_10-00-00_42.png"]);

        // ComfyUI returns a cached result whose file was renamed: the renamed file is used
        let cached = gallery.store("LatentStudio/day", "img_00001_.png", Some("2026-12-11_10-05-00_42"), &a, None).unwrap();
        assert!(!cached.written);
        assert_eq!(cached.image.path, "LatentStudio/day/2026-12-11_10-00-00_42.png");

        // Another ComfyUI: written once under the name; characters Windows refuses are replaced
        let c = png_with_text(3, 3, &[]);
        let ext = gallery.store("LatentStudio/day", "img_00001_.png", Some("a:b/c?"), &c, None).unwrap();
        assert!(ext.written);
        assert_eq!(ext.image.path, "LatentStudio/day/a_b_c_.png");
        assert_eq!(std::fs::read_dir(&day).unwrap().count(), 3);
    }

    #[test]
    fn names_and_settings() {
        assert_eq!(sanitize_file_stem("  .hidden name. "), "hidden name");
        assert_eq!(sanitize_file_stem("con"), "con_");
        assert_eq!(sanitize_file_stem("猫_42"), "猫_42");
        assert_eq!(sanitize_file_stem(&"x".repeat(300)).len(), 120);
        assert_eq!(percent_decode("%E7%8C%AB_%7Bseed%7D%"), "猫_{seed}%");

        let ok = |f: &str| GallerySettings { file_name_format: f.into(), ..Default::default() }.validate();
        assert!(ok("{date}_{time}_{seed}").is_ok());
        assert!(ok("img-{model_hash}-{seed}").is_ok());
        assert!(ok("{model}_{prompt}_{width}x{height}").is_ok());
        assert!(ok("plain").is_ok());
        assert!(ok("").is_err());
        assert!(ok("{nope}").is_err());
        assert!(ok("{seed").is_err());
        assert!(ok("seed}").is_err());
        let folder = |f: &str| GallerySettings { folder_format: f.into(), ..Default::default() }.validate();
        assert!(folder("{year}/{month}").is_ok());
        assert!(folder("{date}").is_ok());
        assert!(folder("all").is_ok());
        assert!(folder("").is_err());
        assert!(folder("{year}//x").is_err());
        assert!(folder("../x").is_err());
        assert!(folder("{seed}").is_err());

        let (_dir, gallery) = setup();
        assert_eq!(gallery.settings().file_name_format, DEFAULT_NAME_FORMAT);
        assert_eq!(gallery.settings().folder_format, DEFAULT_FOLDER_FORMAT);
        gallery.save_settings(&GallerySettings { file_name_format: "{seed}".into(), ..Default::default() }).unwrap();
        assert_eq!(gallery.settings().file_name_format, "{seed}");
        assert!(gallery.save_settings(&GallerySettings { file_name_format: "{x}".into(), ..Default::default() }).is_err());
    }

    #[test]
    fn store_adds_a1111_parameters() {
        let (dir, gallery) = setup();
        let day = dir.path().join("output/day");
        std::fs::create_dir_all(&day).unwrap();
        let a = png_with_text(4, 4, &[("prompt", "{}")]);
        let text = "a cat\nNegative prompt: blurry\nSteps: 20, Seed: 42";

        // The app's own ComfyUI: its file is replaced by one with the parameters, under the new name
        std::fs::write(day.join("img_00001_.png"), &a).unwrap();
        let own = gallery.store("day", "img_00001_.png", Some("x_42"), &a, Some(text)).unwrap();
        assert!(!own.written);
        assert_eq!(own.image.path, "day/x_42.png");
        assert_eq!(own.image.meta.parameters.as_deref(), Some(text));
        assert!(own.image.meta.comfy_graph);
        assert_eq!(std::fs::read_dir(&day).unwrap().count(), 1);

        // A cached result of the same prompt: the saved file is used, nothing is written
        let cached = gallery.store("day", "img_00001_.png", Some("x_43"), &a, Some(text)).unwrap();
        assert_eq!(cached.image.path, "day/x_42.png");
        assert_eq!(std::fs::read_dir(&day).unwrap().count(), 1);

        // Another ComfyUI: written once, with the parameters
        let b = png_with_text(2, 2, &[]);
        let ext = gallery.store("day", "img_00002_.png", Some("y"), &b, Some(text)).unwrap();
        assert!(ext.written);
        assert_eq!(ext.image.meta.parameters.as_deref(), Some(text));
        assert!(!gallery.store("day", "img_00002_.png", Some("y"), &b, Some(text)).unwrap().written);
    }

    #[test]
    fn favorites_and_renames() {
        let (dir, gallery) = setup();
        gallery.store("day", "a.png", None, &png_with_text(2, 2, &[]), None).unwrap();
        gallery.store("day", "b.png", None, &png_with_text(3, 3, &[]), None).unwrap();
        gallery.set_favorite(&["day/a.png".into()], true).unwrap();
        assert!(gallery.set_favorite(&["../x.png".into()], true).is_err());
        let fav = |g: &Gallery, p: &str| g.list().images.iter().find(|i| i.path == p).map(|i| i.favorite);
        assert_eq!(fav(&gallery, "day/a.png"), Some(true));
        assert_eq!(fav(&gallery, "day/b.png"), Some(false));

        // Renaming keeps the mark; a taken name gets a suffix; the extension stays
        let renamed = gallery.rename("day/a.png", "b").unwrap();
        assert_eq!(renamed.path, "day/b-1.png");
        assert!(renamed.favorite);
        let fresh = Gallery::new(dir.path().join("output"), dir.path().join("cache"), dir.path().join("data"));
        assert_eq!(fav(&fresh, "day/b-1.png"), Some(true));
        assert_eq!(gallery.rename("day/b-1.png", "b-1").unwrap().path, "day/b-1.png");
        assert!(gallery.rename("day/b.png", " ").is_err());

        gallery.set_favorite(&["day/b-1.png".into()], false).unwrap();
        assert_eq!(fav(&gallery, "day/b-1.png"), Some(false));
    }

    #[test]
    fn rejects_paths_outside() {
        let (_dir, gallery) = setup();
        let bytes = png_with_text(2, 2, &[]);
        assert!(gallery.store("../x", "a.png", None, &bytes, None).is_err());
        assert!(gallery.store("", "../a.png", None, &bytes, None).is_err());
        assert!(gallery.store("/abs", "a.png", None, &bytes, None).is_err());
        assert!(gallery.store("", "a.exe", None, &bytes, None).is_err());
        assert!(gallery.store("", ".a.png", None, &bytes, None).is_err());
        assert!(gallery.read("../cache/index.json").is_err());
        assert!(gallery.thumbnail("missing.png").is_err());
        assert!(gallery.delete(&["../x.png".into()]).is_err());
    }

    #[test]
    fn changes_the_output_folder() {
        let (dir, gallery) = setup();
        gallery.store("", "a.png", None, &png_with_text(2, 2, &[]), None).unwrap();
        gallery.set_favorite(&["a.png".into()], true).unwrap();
        assert_eq!(gallery.list().images.len(), 1);

        let other = dir.path().join("other");
        std::fs::create_dir_all(other.join("LatentStudio")).unwrap();
        std::fs::write(other.join("LatentStudio/b.png"), png_with_text(2, 2, &[])).unwrap();
        gallery.set_output(other.clone());
        let list = gallery.list();
        assert_eq!(list.dir, other.to_string_lossy());
        assert_eq!(list.images.iter().map(|i| i.path.as_str()).collect::<Vec<_>>(), vec!["LatentStudio/b.png"]);
        // New images go to the new folder; the old ones stay
        gallery.store("", "c.png", None, &png_with_text(3, 3, &[]), None).unwrap();
        assert!(other.join("c.png").is_file());
        assert!(dir.path().join("output/a.png").is_file());
        // The index is for the new folder, also after a restart
        let again = Gallery::new(other.clone(), dir.path().join("cache"), dir.path().join("data"));
        assert_eq!(again.list().images.len(), 2);
        let back = Gallery::new(dir.path().join("output"), dir.path().join("cache"), dir.path().join("data"));
        let images = back.list().images;
        assert_eq!(images.len(), 1);
        // Favorites are kept by path
        assert!(images[0].favorite);
        // Settings and favorites are in the data folder, the index and thumbnails in the cache
        assert!(dir.path().join("data/favorites.json").is_file());
        assert!(dir.path().join("cache/index.json").is_file());
        assert!(!dir.path().join("cache/favorites.json").exists());
    }

    #[test]
    fn thumbnails() {
        let (dir, gallery) = setup();
        gallery.store("", "a.png", None, &png_with_text(600, 300, &[]), None).unwrap();
        let url = gallery.thumbnail("a.png").unwrap();
        assert!(url.starts_with("data:image/jpeg;base64,"));
        assert_eq!(std::fs::read_dir(dir.path().join("cache/thumbs")).unwrap().count(), 1);
        // Thumbnails of removed files are pruned
        std::fs::remove_file(dir.path().join("output/a.png")).unwrap();
        gallery.list();
        assert_eq!(std::fs::read_dir(dir.path().join("cache/thumbs")).unwrap().count(), 0);
    }

    #[test]
    fn deletes_to_trash() {
        let (dir, gallery) = setup();
        // Use a trash folder inside the test folder (freedesktop trash on Linux)
        if !cfg!(target_os = "linux") {
            return;
        }
        std::env::set_var("XDG_DATA_HOME", dir.path().join("xdg"));
        gallery.store("", "a.png", None, &png_with_text(2, 2, &[]), None).unwrap();
        gallery.list();
        let removed = gallery.delete(&["a.png".into()]).unwrap();
        assert_eq!(removed, vec!["a.png"]);
        assert!(!dir.path().join("output/a.png").exists());
        assert!(gallery.list().images.is_empty());
    }

    /// Reads a real ComfyUI output folder after `npm run test:integration`:
    /// `LATENT_STUDIO_COMFY_OUTPUT=<ComfyUI>/output cargo test --lib comfy_output -- --ignored`
    #[test]
    #[ignore]
    fn comfy_output() {
        let dir = PathBuf::from(std::env::var("LATENT_STUDIO_COMFY_OUTPUT").expect("LATENT_STUDIO_COMFY_OUTPUT"));
        let cache = tempfile::tempdir().unwrap();
        let list = Gallery::new(dir, cache.path().to_path_buf(), cache.path().join("data")).list();
        let ours = list.images.iter().find(|i| i.meta.latent_studio.is_some()).expect("an image with parameters");
        assert_eq!(ours.meta.latent_studio.as_ref().unwrap()["params"]["prompt"], "a red square");
        assert!(ours.meta.comfy_graph);
        println!("{} images, read {}", list.images.len(), ours.path);

        // A PNG that ComfyUI wrote keeps its chunks and decodes after the parameters are added
        let bytes = std::fs::read(&ours.file).unwrap();
        let copy = tempfile::tempdir().unwrap();
        let gallery = Gallery::new(copy.path().join("out"), copy.path().join("cache"), copy.path().join("data"));
        let stored = gallery.store("x", "a.png", Some("named"), &bytes, Some("a red square\nSteps: 2, Seed: 1")).unwrap();
        assert_eq!(stored.image.meta.parameters.as_deref(), Some("a red square\nSteps: 2, Seed: 1"));
        assert_eq!(stored.image.meta.latent_studio, ours.meta.latent_studio);
        assert!(image::load_from_memory(&gallery.read(&stored.image.path).unwrap()).is_ok());
    }
}
