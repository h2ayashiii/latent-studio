//! What the app remembers about model files, in its data folder:
//! `models/index.json` (hashes), `models/civitai/<sha256>.json` (lookups), `models/thumbs/` (thumbnails).

use std::collections::HashMap;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HashRecord {
    pub size: u64,
    pub modified: i64,
    pub sha256: String,
}

/// Cached parsed metadata from a sidecar file (`.preview.png`, `.cm-info.json`, `.civitai.info`)
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SidecarMetaRecord {
    pub size: u64,
    pub modified: i64,
    #[serde(default)]
    pub sha256: Option<String>,
    #[serde(default)]
    pub info: Option<super::info::ModelInfo>,
    /// True when parsed from embedded Civitai metadata in `<stem>.preview.png`
    #[serde(default)]
    pub embedded: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Index {
    /// By model file path
    pub hashes: HashMap<String, HashRecord>,
    /// By sidecar file path (`.preview.png`, `.cm-info.json`, `.civitai.info`)
    pub sidecars: HashMap<String, SidecarMetaRecord>,
}

/// One Civitai lookup
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CivitaiRecord {
    /// Seconds since 1970
    pub fetched_at: i64,
    /// Civitai's answer; None when it did not know the hash
    pub response: Option<serde_json::Value>,
    /// The model the version belongs to (`/api/v1/models/<id>`), for tags and author
    #[serde(default)]
    pub model: Option<serde_json::Value>,
    /// File name in thumbs/
    pub thumbnail: Option<String>,
}

/// What the user wrote about a model, `models/user.json` (by model file path)
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct UserInfo {
    /// Shown instead of the file or Civitai name
    pub title: Option<String>,
    /// Trigger words, used in place of Civitai's when set
    pub trained_words: Option<Vec<String>>,
    pub notes: Option<String>,
}

impl UserInfo {
    pub fn is_empty(&self) -> bool {
        self.title.is_none() && self.trained_words.is_none() && self.notes.is_none()
    }

    /// Blank values count as not set
    pub fn cleaned(self) -> Self {
        let text = |v: Option<String>| v.map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
        Self {
            title: text(self.title),
            trained_words: self
                .trained_words
                .map(|w| w.into_iter().map(|s| s.trim().to_string()).filter(|s| !s.is_empty()).collect::<Vec<_>>())
                .filter(|w| !w.is_empty()),
            notes: text(self.notes),
        }
    }
}

/// Settings of the model manager, `models/settings.json`
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ModelSettings {
    /// Optional. Needed only for models that Civitai shows to signed-in users.
    pub civitai_api_key: Option<String>,
    /// Use Civitai preview images that Civitai rates above PG
    pub show_nsfw_previews: bool,
}

#[derive(Clone)]
pub struct Store {
    dir: PathBuf,
    cache: PathBuf,
}

fn read_json<T: for<'de> Deserialize<'de>>(path: &Path) -> Option<T> {
    std::fs::read_to_string(path).ok().and_then(|text| serde_json::from_str(&text).ok())
}

pub fn write_atomic_bytes(path: &Path, bytes: &[u8]) -> Result<(), String> {
    use std::sync::atomic::{AtomicU64, Ordering};
    static NEXT_TMP: AtomicU64 = AtomicU64::new(0);

    let dir = path.parent().ok_or("No parent folder")?;
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let name = path.file_name().unwrap_or_default().to_string_lossy();
    let id = NEXT_TMP.fetch_add(1, Ordering::Relaxed);
    let temp = dir.join(format!(".{name}.{}.{id}.tmp", std::process::id()));
    if let Err(e) = std::fs::write(&temp, bytes) {
        let _ = std::fs::remove_file(&temp);
        return Err(e.to_string());
    }
    if let Err(e) = std::fs::rename(&temp, path) {
        let _ = std::fs::remove_file(&temp);
        return Err(e.to_string());
    }
    Ok(())
}

fn write_json<T: Serialize>(path: &Path, value: &T) -> Result<(), String> {
    let bytes = serde_json::to_vec_pretty(value).map_err(|e| e.to_string())?;
    write_atomic_bytes(path, &bytes)
}

fn is_sha256(text: &str) -> bool {
    text.len() == 64 && text.chars().all(|c| c.is_ascii_hexdigit())
}

impl Store {
    /// Settings and the user's notes in `<data_dir>/models`; the index, Civitai records and
    /// thumbnails (all of which can be made again) in `<cache_dir>/models`
    pub fn new(data_dir: &Path, cache_dir: &Path) -> Self {
        Self { dir: data_dir.join("models"), cache: cache_dir.join("models") }
    }

    pub fn index(&self) -> Index {
        read_json(&self.cache.join("index.json")).unwrap_or_default()
    }

    pub fn save_index(&self, index: &Index) -> Result<(), String> {
        write_json(&self.cache.join("index.json"), index)
    }

    pub fn settings(&self) -> ModelSettings {
        read_json(&self.dir.join("settings.json")).unwrap_or_default()
    }

    pub fn save_settings(&self, settings: &ModelSettings) -> Result<(), String> {
        write_json(&self.dir.join("settings.json"), settings)
    }

    pub fn civitai(&self, sha256: &str) -> Option<CivitaiRecord> {
        is_sha256(sha256).then(|| read_json(&self.cache.join("civitai").join(format!("{sha256}.json"))))?
    }

    pub fn save_civitai(&self, sha256: &str, record: &CivitaiRecord) -> Result<(), String> {
        if !is_sha256(sha256) {
            return Err("Not a SHA256".into());
        }
        write_json(&self.cache.join("civitai").join(format!("{sha256}.json")), record)
    }

    /// Removes any legacy cached Civitai record and thumbnail in local app data for `sha256`.
    pub fn remove_civitai(&self, sha256: &str) {
        if !is_sha256(sha256) {
            return;
        }
        let json = self.cache.join("civitai").join(format!("{sha256}.json"));
        if let Some(record) = read_json::<CivitaiRecord>(&json) {
            if let Some(thumb) = record.thumbnail {
                let _ = std::fs::remove_file(self.thumbs_dir().join(thumb));
            }
        }
        let _ = std::fs::remove_file(json);
    }

    pub fn user_infos(&self) -> HashMap<String, UserInfo> {
        read_json(&self.dir.join("user.json")).unwrap_or_default()
    }

    /// Saves the full map of user notes atomically (called while holding the in-memory `users` lock).
    pub fn save_user_infos(&self, all: &HashMap<String, UserInfo>) -> Result<(), String> {
        write_json(&self.dir.join("user.json"), all)
    }

    #[cfg(test)]
    pub fn save_user_info(&self, path: &str, info: UserInfo) -> Result<(), String> {
        let mut all = self.user_infos();
        let info = info.cleaned();
        if info.is_empty() {
            all.remove(path);
        } else {
            all.insert(path.to_string(), info);
        }
        self.save_user_infos(&all)
    }

    pub fn thumbs_dir(&self) -> PathBuf {
        self.cache.join("thumbs")
    }
}

/// Smaller copy of an image as JPEG, at most `size` pixels on each side
pub fn make_thumbnail(bytes: &[u8], size: u32) -> Result<Vec<u8>, String> {
    let image = image::load_from_memory(bytes).map_err(|e| format!("Not a supported image: {e}"))?;
    let thumb = image.thumbnail(size, size).to_rgb8();
    let mut out = Vec::new();
    image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, 85)
        .encode_image(&thumb)
        .map_err(|e| e.to_string())?;
    Ok(out)
}

/// Smaller copy of an image as PNG, at most `size` pixels on each side (supports text chunk metadata)
pub fn make_png_thumbnail(bytes: &[u8], size: u32) -> Result<Vec<u8>, String> {
    let image = image::load_from_memory(bytes).map_err(|e| format!("Not a supported image: {e}"))?;
    let thumb = image.thumbnail(size, size);
    let normalized = if thumb.color().has_alpha() {
        image::DynamicImage::ImageRgba8(thumb.to_rgba8())
    } else {
        image::DynamicImage::ImageRgb8(thumb.to_rgb8())
    };
    let mut out = Vec::new();
    normalized
        .write_to(&mut std::io::Cursor::new(&mut out), image::ImageFormat::Png)
        .map_err(|e| e.to_string())?;
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stores_records() {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::new(&dir.path().join("data"), &dir.path().join("cache"));
        let sha = "a".repeat(64);
        assert!(store.civitai(&sha).is_none());
        store
            .save_civitai(&sha, &CivitaiRecord { fetched_at: 1, response: None, model: None, thumbnail: None })
            .unwrap();
        assert_eq!(store.civitai(&sha).unwrap().fetched_at, 1);
        assert!(store.save_civitai("../x", &CivitaiRecord { fetched_at: 1, response: None, model: None, thumbnail: None }).is_err());
        let mut index = store.index();
        index.hashes.insert("p".into(), HashRecord { size: 1, modified: 2, sha256: sha.clone() });
        store.save_index(&index).unwrap();
        assert_eq!(store.index().hashes["p"].sha256, sha);
    }

    #[test]
    fn user_info() {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::new(&dir.path().join("data"), &dir.path().join("cache"));
        let info = UserInfo {
            title: Some("  My model ".into()),
            trained_words: Some(vec!["a".into(), " ".into()]),
            notes: Some("".into()),
        };
        store.save_user_info("/m/a.safetensors", info).unwrap();
        let saved = &store.user_infos()["/m/a.safetensors"];
        assert_eq!(saved.title.as_deref(), Some("My model"));
        assert_eq!(saved.trained_words.as_deref(), Some(&["a".to_string()][..]));
        assert_eq!(saved.notes, None);
        store.save_user_info("/m/a.safetensors", UserInfo::default()).unwrap();
        assert!(store.user_infos().is_empty());
    }

    #[test]
    fn thumbnails_keep_the_aspect_ratio() {
        let mut png = Vec::new();
        image::RgbImage::new(800, 400)
            .write_to(&mut std::io::Cursor::new(&mut png), image::ImageFormat::Png)
            .unwrap();
        let thumb = make_thumbnail(&png, 200).unwrap();
        let decoded = image::load_from_memory(&thumb).unwrap();
        assert_eq!((decoded.width(), decoded.height()), (200, 100));
        assert!(make_thumbnail(b"not an image", 200).is_err());
    }
}
