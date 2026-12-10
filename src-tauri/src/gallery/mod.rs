//! Generated images.
//!
//! The gallery is ComfyUI's output folder itself (`<app data>/output`, mounted into the container
//! as `/app/output`), so images made by the app's own ComfyUI are never copied. Images from another
//! ComfyUI (one the app does not run) are written there once; a file that is already there with the
//! same content is not written again.
//!
//! The app keeps only a cache in `gallery/`: `index.json` (what each file says about its
//! parameters, by path, size and time) and `thumbs/`.

mod meta;

use std::collections::{HashMap, HashSet};
use std::path::{Component, Path, PathBuf};
use std::sync::{Arc, Mutex};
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
    #[serde(flatten)]
    pub meta: ImageMeta,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GalleryList {
    pub dir: String,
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
    entries: HashMap<String, IndexEntry>,
}

const INDEX_VERSION: u32 = 1;

pub struct Gallery {
    output_dir: PathBuf,
    cache_dir: PathBuf,
    index: Mutex<Option<Index>>,
}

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

/// Files under `dir`, skipping hidden entries
fn walk(dir: &Path, base: &Path, out: &mut Vec<(String, PathBuf, std::fs::Metadata)>) {
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    for entry in entries.flatten() {
        if entry.file_name().to_string_lossy().starts_with('.') {
            continue;
        }
        let path = entry.path();
        let Ok(metadata) = entry.metadata() else { continue };
        if metadata.is_dir() {
            walk(&path, base, out);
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

fn same_content(path: &Path, bytes: &[u8]) -> bool {
    std::fs::metadata(path).is_ok_and(|m| m.len() == bytes.len() as u64)
        && std::fs::read(path).is_ok_and(|existing| existing == bytes)
}

impl Gallery {
    pub fn new(output_dir: PathBuf, cache_dir: PathBuf) -> Self {
        Self { output_dir, cache_dir, index: Mutex::new(None) }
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
            std::fs::read_to_string(self.index_file())
                .ok()
                .and_then(|t| serde_json::from_str::<Index>(&t).ok())
                .filter(|i| i.version == INDEX_VERSION)
                .unwrap_or(Index { version: INDEX_VERSION, entries: HashMap::new() })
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
            meta,
        };
        (image, changed)
    }

    pub fn list(&self) -> GalleryList {
        let mut files = Vec::new();
        walk(&self.output_dir, &self.output_dir, &mut files);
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
        GalleryList { dir: self.output_dir.to_string_lossy().into_owned(), images }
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
        let path = self.output_dir.join(checked_relative(rel)?);
        if !is_image(&path) || !path.is_file() {
            return Err(format!("No such image: {rel}"));
        }
        Ok(path)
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

    /// Puts an image that ComfyUI returned into the output folder, under ComfyUI's own subfolder and
    /// name. Nothing is written when that file already has the same content, which is the case when
    /// the app's own ComfyUI made it. Another file with that name gets a new name.
    pub fn store(&self, subfolder: &str, filename: &str, bytes: &[u8]) -> Result<StoreResult, String> {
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
        let wanted = self.output_dir.join(&rel);
        let stem = wanted.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
        let ext = wanted.extension().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
        let mut target = wanted.clone();
        let mut n = 1;
        let written = loop {
            if !target.exists() {
                let dir = target.parent().ok_or("No folder")?;
                std::fs::create_dir_all(dir).map_err(|e| format!("Cannot create {}: {e}", dir.display()))?;
                let tmp = dir.join(format!(".{}.tmp", target.file_name().unwrap().to_string_lossy()));
                std::fs::write(&tmp, bytes).map_err(|e| format!("Cannot save {}: {e}", target.display()))?;
                std::fs::rename(&tmp, &target).map_err(|e| e.to_string())?;
                break true;
            }
            if same_content(&target, bytes) {
                break false;
            }
            target = wanted.with_file_name(format!("{stem}-{n}.{ext}"));
            n += 1;
        };
        let rel = relative_name(target.strip_prefix(&self.output_dir).map_err(|e| e.to_string())?);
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
        if !errors.is_empty() && removed.is_empty() {
            return Err(format!("Could not move to the recycle bin: {}", errors.join("; ")));
        }
        Ok(removed)
    }
}

pub struct GalleryHandle(pub Arc<Gallery>);

pub fn create(app: &AppHandle) -> Result<Gallery, String> {
    let data_dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    // The folder the backend mounts as ComfyUI's output (backend::core)
    let output_dir = data_dir.join("output");
    let _ = std::fs::create_dir_all(&output_dir);
    // Full-size images are shown with the asset protocol, limited to this folder
    app.asset_protocol_scope().allow_directory(&output_dir, true).map_err(|e| e.to_string())?;
    Ok(Gallery::new(output_dir, data_dir.join("gallery")))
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

/// The image bytes are the request body; `x-subfolder` and `x-filename` name the file
#[tauri::command]
pub async fn gallery_store(
    gallery: State<'_, GalleryHandle>,
    request: tauri::ipc::Request<'_>,
) -> Result<StoreResult, String> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("Expected the image bytes".into());
    };
    let header = |name: &str| {
        request.headers().get(name).and_then(|v| v.to_str().ok()).map(str::to_string).unwrap_or_default()
    };
    let (subfolder, filename) = (header("x-subfolder"), header("x-filename"));
    let bytes = bytes.clone();
    blocking(&gallery, move |g| g.store(&subfolder, &filename, &bytes)).await?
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
        let gallery = Gallery::new(dir.path().join("output"), dir.path().join("cache"));
        std::fs::create_dir_all(dir.path().join("output")).unwrap();
        (dir, gallery)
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
        let again = Gallery::new(out.clone(), dir.path().join("cache"));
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
        let first = gallery.store("LatentStudio/day", "img_00001_.png", &bytes).unwrap();
        assert!(first.written);
        assert_eq!(first.image.path, "LatentStudio/day/img_00001_.png");
        assert!(first.image.meta.comfy_graph);
        let again = gallery.store("LatentStudio/day", "img_00001_.png", &bytes).unwrap();
        assert!(!again.written);

        // The app's own ComfyUI already wrote the file: nothing is written
        std::fs::write(out.join("own_00001_.png"), &bytes).unwrap();
        let own = gallery.store("", "own_00001_.png", &bytes).unwrap();
        assert!(!own.written);
        assert_eq!(own.image.path, "own_00001_.png");

        // A different image with a name that is taken gets a new name
        let other = png_with_text(2, 2, &[]);
        let renamed = gallery.store("LatentStudio/day", "img_00001_.png", &other).unwrap();
        assert!(renamed.written);
        assert_eq!(renamed.image.path, "LatentStudio/day/img_00001_-1.png");
        assert!(!gallery.store("LatentStudio/day", "img_00001_.png", &other).unwrap().written);

        let files: Vec<_> = std::fs::read_dir(out.join("LatentStudio/day")).unwrap().flatten().collect();
        assert_eq!(files.len(), 2);
        assert_eq!(gallery.list().images.len(), 3);
    }

    #[test]
    fn rejects_paths_outside() {
        let (_dir, gallery) = setup();
        let bytes = png_with_text(2, 2, &[]);
        assert!(gallery.store("../x", "a.png", &bytes).is_err());
        assert!(gallery.store("", "../a.png", &bytes).is_err());
        assert!(gallery.store("/abs", "a.png", &bytes).is_err());
        assert!(gallery.store("", "a.exe", &bytes).is_err());
        assert!(gallery.store("", ".a.png", &bytes).is_err());
        assert!(gallery.read("../cache/index.json").is_err());
        assert!(gallery.thumbnail("missing.png").is_err());
        assert!(gallery.delete(&["../x.png".into()]).is_err());
    }

    #[test]
    fn thumbnails() {
        let (dir, gallery) = setup();
        gallery.store("", "a.png", &png_with_text(600, 300, &[])).unwrap();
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
        gallery.store("", "a.png", &png_with_text(2, 2, &[])).unwrap();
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
        let list = Gallery::new(dir, cache.path().to_path_buf()).list();
        let ours = list.images.iter().find(|i| i.meta.latent_studio.is_some()).expect("an image with parameters");
        assert_eq!(ours.meta.latent_studio.as_ref().unwrap()["params"]["prompt"], "a red square");
        assert!(ours.meta.comfy_graph);
        println!("{} images, read {}", list.images.len(), ours.path);
    }
}
