//! Model management: the model files in the models folder, their hashes, and their
//! information from Civitai or from files that Stability Matrix and other tools keep beside them.
//!
//! The models folder (ComfyUI's layout) is a backend setting. When fetching info from Civitai,
//! the main preview thumbnail is saved beside the model as `<stem>.preview.png` with the Civitai
//! metadata embedded in a PNG text chunk.

pub mod civitai;
pub mod info;
pub mod scan;
pub mod store;

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::Serialize;
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Emitter, Manager, State};

use crate::backend::settings::SavedBackend;
use crate::watch::WatchSuppress;
use civitai::{Civitai, Lookup};
use info::ModelInfo;
use scan::{ModelFile, SidecarFile};
use store::{CivitaiRecord, HashRecord, ModelSettings, SidecarMetaRecord, Store};

pub const PROGRESS_EVENT: &str = "models-progress";
const THUMBNAIL_SIZE: u32 = 384;
/// Width of the preview image asked from Civitai
const PREVIEW_WIDTH: u32 = 450;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelEntry {
    pub kind: String,
    pub comfy_name: String,
    pub file_name: String,
    pub path: String,
    pub size: u64,
    pub modified: i64,
    pub sha256: Option<String>,
    /// Civitai's short hash
    pub auto_v2: Option<String>,
    pub info: Option<ModelInfo>,
    /// "found" or "notFound" once Civitai was asked
    pub civitai: Option<String>,
    pub has_thumbnail: bool,
    /// Modified timestamp (seconds) of the preview image beside the model, for cache busting
    pub preview_modified: Option<i64>,
    /// What the user wrote about the model in this app
    pub user: Option<store::UserInfo>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelList {
    pub models_dir: Option<String>,
    pub entries: Vec<ModelEntry>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Progress {
    /// "hash" or "civitai"
    pub task: String,
    /// Index of the file being worked on, from 0
    pub current: usize,
    pub total: usize,
    pub name: String,
    /// Of the current file, 0 to 1
    pub fraction: f64,
}

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct JobSummary {
    pub hashed: usize,
    pub found: usize,
    pub not_found: usize,
    pub failed: Vec<String>,
    pub cancelled: bool,
}

pub struct ModelManager {
    data_dir: PathBuf,
    default_models: PathBuf,
    store: Store,
    index: Mutex<Option<store::Index>>,
    users: Mutex<Option<HashMap<String, store::UserInfo>>>,
    settings: Mutex<Option<ModelSettings>>,
    job: Mutex<Option<Arc<AtomicBool>>>,
    progress: Arc<dyn Fn(Progress) + Send + Sync>,
    suppress: Arc<WatchSuppress>,
    /// Watches the models folder so the list can refresh by itself
    watcher: Mutex<Option<(PathBuf, notify::RecommendedWatcher)>>,
}

fn now() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_secs() as i64)
}

fn key(path: &Path) -> String {
    path.to_string_lossy().into_owned()
}

fn thumb_key(path: &str, size: u64, modified: i64) -> String {
    let digest = Sha256::digest(format!("{path}|{size}|{modified}").as_bytes());
    digest[..12].iter().map(|b| format!("{b:02x}")).collect()
}

fn preview_path_for(model_path: &Path) -> Result<PathBuf, String> {
    let parent = model_path.parent().ok_or("Model has no parent folder")?;
    let stem = model_path
        .file_stem()
        .map(|s| s.to_string_lossy().into_owned())
        .filter(|s| !s.is_empty())
        .ok_or("Model has no file name")?;
    Ok(parent.join(format!("{stem}.preview.png")))
}

fn write_preview_atomic(target: &Path, bytes: &[u8]) -> Result<(), String> {
    let parent = target.parent().ok_or("No parent folder")?;
    let name = target.file_name().unwrap_or_default().to_string_lossy();
    let tmp = parent.join(format!(".{name}.tmp"));
    std::fs::write(&tmp, bytes).map_err(|e| format!("Cannot write {}: {e}", target.display()))?;
    std::fs::rename(&tmp, target).map_err(|e| {
        let _ = std::fs::remove_file(&tmp);
        format!("Cannot save {}: {e}", target.display())
    })
}

/// Returns cached sidecar metadata when `(size, modified)` matches, otherwise parses once and caches.
fn cached_sidecar(
    index: &mut store::Index,
    sidecar: &SidecarFile,
    seen: Option<&mut HashSet<String>>,
    parse: impl FnOnce(&Path) -> (Option<ModelInfo>, Option<String>, bool),
) -> (SidecarMetaRecord, bool) {
    let k = key(&sidecar.path);
    if let Some(seen) = seen {
        seen.insert(k.clone());
    }
    if let Some(entry) = index.sidecars.get(&k).filter(|e| e.size == sidecar.size && e.modified == sidecar.modified) {
        return (entry.clone(), false);
    }
    let (info, sha256, embedded) = parse(&sidecar.path);
    let record = SidecarMetaRecord { size: sidecar.size, modified: sidecar.modified, sha256, info, embedded };
    index.sidecars.insert(k, record.clone());
    (record, true)
}

impl ModelManager {
    /// `data_dir`: the app data folder (backend settings, model settings and notes);
    /// `cache_dir`: the local app data folder (hash index, sidecar cache, fallback Civitai cache)
    /// `default_models`: the models folder when none is chosen
    pub fn new(
        data_dir: PathBuf,
        cache_dir: &Path,
        default_models: PathBuf,
        progress: Arc<dyn Fn(Progress) + Send + Sync>,
    ) -> Self {
        Self {
            store: Store::new(&data_dir, cache_dir),
            data_dir,
            default_models,
            index: Mutex::new(None),
            users: Mutex::new(None),
            settings: Mutex::new(None),
            job: Mutex::new(None),
            progress,
            suppress: WatchSuppress::shared(),
            watcher: Mutex::new(None),
        }
    }

    fn with_index<T>(&self, f: impl FnOnce(&mut store::Index) -> T) -> T {
        let mut guard = self.index.lock().unwrap();
        let index = guard.get_or_insert_with(|| self.store.index());
        f(index)
    }

    fn with_users<T>(&self, f: impl FnOnce(&mut HashMap<String, store::UserInfo>) -> T) -> T {
        let mut guard = self.users.lock().unwrap();
        let users = guard.get_or_insert_with(|| self.store.user_infos());
        f(users)
    }

    /// The models folder in use, if it exists
    fn folder(&self) -> Option<PathBuf> {
        let dir = SavedBackend::load(&self.data_dir).settings.models_dir_or(&self.default_models);
        dir.is_dir().then_some(dir)
    }

    fn scan(&self) -> Vec<ModelFile> {
        self.folder().map(|dir| scan::scan(&dir)).unwrap_or_default()
    }

    /// Direct O(1) path check for a single model file without scanning the whole models folder.
    fn resolve_one(&self, path: &str) -> Result<ModelFile, String> {
        let dir = self.folder().ok_or_else(|| format!("Not a model file: {path}"))?;
        scan::inspect_model_file(&dir, Path::new(path)).ok_or_else(|| format!("Not a model file: {path}"))
    }

    /// The hash recorded for a file, if it has not changed since
    fn known_hash(&self, file: &ModelFile, index: &store::Index) -> Option<String> {
        index
            .hashes
            .get(&key(&file.path))
            .filter(|r| r.size == file.size && r.modified == file.modified)
            .map(|r| r.sha256.clone())
    }

    fn entry_with(
        &self,
        file: ModelFile,
        index: &mut store::Index,
        users: &HashMap<String, store::UserInfo>,
        mut seen_sidecars: Option<&mut HashSet<String>>,
    ) -> (ModelEntry, bool) {
        let mut sha256 = self.known_hash(&file, index);
        let mut info = None;
        let mut changed = false;

        // Stability Matrix's file, then .civitai.info, then embedded preview PNG metadata, then legacy cache
        if let Some(ref cm) = file.cm_info {
            let (rec, c) = cached_sidecar(index, cm, seen_sidecars.as_deref_mut(), |p| {
                std::fs::read_to_string(p)
                    .ok()
                    .and_then(|t| info::from_stability_matrix(&t).ok())
                    .map_or((None, None, false), |(i, h)| (Some(i), h, false))
            });
            changed |= c;
            sha256 = sha256.or(rec.sha256);
            if rec.info.is_some() {
                info = rec.info;
            }
        }
        if let Some(ref ci) = file.civitai_info {
            let (rec, c) = cached_sidecar(index, ci, seen_sidecars.as_deref_mut(), |p| {
                std::fs::read_to_string(p)
                    .ok()
                    .and_then(|t| info::from_civitai(&t, "civitaiInfo").ok())
                    .map_or((None, None, false), |(i, _)| (Some(i), None, false))
            });
            changed |= c;
            if rec.info.is_some() {
                info = rec.info;
            }
        }
        let mut has_embedded = false;
        if let Some(ref preview) = file.preview {
            let is_png = preview
                .path
                .extension()
                .and_then(|e| e.to_str())
                .is_some_and(|e| e.eq_ignore_ascii_case("png"));
            if is_png {
                let (rec, c) = cached_sidecar(index, preview, seen_sidecars.as_deref_mut(), |p| {
                    info::read_embedded(p).map_or((None, None, false), |m| (Some(m.info), m.sha256, true))
                });
                changed |= c;
                if rec.embedded {
                    has_embedded = true;
                    sha256 = sha256.or(rec.sha256);
                    if rec.info.is_some() {
                        info = rec.info;
                    }
                }
            }
        }

        let record = if has_embedded {
            None
        } else {
            sha256.as_deref().and_then(|sha| self.store.civitai(sha))
        };
        if let Some(response) = record.as_ref().and_then(|r| r.response.as_ref()) {
            if let Ok((mut civitai_info, _)) = info::from_civitai(&response.to_string(), "civitai") {
                if let Some(model) = record.as_ref().and_then(|r| r.model.as_ref()) {
                    info::merge_civitai_model(&mut civitai_info, &model.to_string());
                }
                info = Some(civitai_info);
            }
        }
        let civitai = if has_embedded {
            Some("found".to_string())
        } else {
            record.as_ref().map(|r| if r.response.is_some() { "found" } else { "notFound" }.to_string())
        };
        let has_thumbnail = file.preview.is_some() || record.as_ref().is_some_and(|r| r.thumbnail.is_some());
        let preview_modified = file.preview.as_ref().map(|p| p.modified);
        let entry = ModelEntry {
            kind: file.kind,
            comfy_name: file.comfy_name,
            file_name: file.path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default(),
            path: key(&file.path),
            size: file.size,
            modified: file.modified,
            auto_v2: sha256.as_deref().map(scan::auto_v2),
            sha256,
            user: users.get(&key(&file.path)).cloned(),
            info,
            civitai,
            has_thumbnail,
            preview_modified,
        };
        (entry, changed)
    }

    pub fn list(&self) -> ModelList {
        let dir = self.folder();
        let scanned = self.scan();
        let users = self.with_users(|u| u.clone());
        let entries = self.with_index(|index| {
            let mut seen_sidecars = HashSet::new();
            let mut changed = false;
            let mut entries = Vec::with_capacity(scanned.len());
            for f in scanned {
                let (entry, c) = self.entry_with(f, index, &users, Some(&mut seen_sidecars));
                changed |= c;
                entries.push(entry);
            }
            let before = index.sidecars.len();
            index.sidecars.retain(|k, _| seen_sidecars.contains(k));
            if changed || index.sidecars.len() != before {
                let _ = self.store.save_index(index);
            }
            entries
        });
        ModelList { models_dir: dir.map(|d| key(&d)), entries }
    }

    /// Model files among the current folder; small requests inspect paths directly, larger batches scan once.
    fn files_for(&self, paths: &[String]) -> Result<Vec<ModelFile>, String> {
        if paths.len() <= 8 {
            return paths.iter().map(|p| self.resolve_one(p)).collect();
        }
        let files = self.scan();
        paths
            .iter()
            .map(|p| files.iter().find(|f| key(&f.path) == *p).cloned().ok_or_else(|| format!("Not a model file: {p}")))
            .collect()
    }

    fn begin_job(&self) -> Result<Arc<AtomicBool>, String> {
        let mut job = self.job.lock().unwrap();
        if job.is_some() {
            return Err("Another model task is running".into());
        }
        let cancel = Arc::new(AtomicBool::new(false));
        *job = Some(cancel.clone());
        Ok(cancel)
    }

    fn end_job(&self) {
        *self.job.lock().unwrap() = None;
    }

    pub fn cancel(&self) {
        if let Some(cancel) = self.job.lock().unwrap().as_ref() {
            cancel.store(true, Ordering::Relaxed);
        }
    }

    /// Hash of a file: recorded, from sidecar metadata, or computed now
    async fn ensure_hash(
        &self,
        file: &ModelFile,
        task: &str,
        current: usize,
        total: usize,
        cancel: &Arc<AtomicBool>,
    ) -> Result<(String, bool), String> {
        let existing = self.with_index(|index| {
            let (entry, changed) = self.entry_with(file.clone(), index, &HashMap::new(), None);
            if changed {
                let _ = self.store.save_index(index);
            }
            entry.sha256
        });
        if let Some(sha) = existing {
            return Ok((sha, false));
        }
        let path = file.path.clone();
        let size = file.size.max(1);
        let progress = self.progress.clone();
        let name = file.comfy_name.clone();
        let task = task.to_string();
        let cancel = cancel.clone();
        let sha = tokio::task::spawn_blocking(move || {
            let mut reported = 0u64;
            scan::sha256_file(&path, |done| {
                if done - reported >= 64 << 20 || done == size {
                    reported = done;
                    progress(Progress {
                        task: task.clone(),
                        current,
                        total,
                        name: name.clone(),
                        fraction: done as f64 / size as f64,
                    });
                }
                !cancel.load(Ordering::Relaxed)
            })
        })
        .await
        .map_err(|e| e.to_string())??;
        self.with_index(|index| {
            index.hashes.insert(
                key(&file.path),
                HashRecord { size: file.size, modified: file.modified, sha256: sha.clone() },
            );
            self.store.save_index(index)
        })?;
        Ok((sha, true))
    }

    pub async fn hash(&self, paths: Vec<String>) -> Result<JobSummary, String> {
        let files = self.files_for(&paths)?;
        let cancel = self.begin_job()?;
        let mut summary = JobSummary::default();
        for (i, file) in files.iter().enumerate() {
            if cancel.load(Ordering::Relaxed) {
                summary.cancelled = true;
                break;
            }
            match self.ensure_hash(file, "hash", i, files.len(), &cancel).await {
                Ok((_, computed)) => summary.hashed += usize::from(computed),
                Err(e) if cancel.load(Ordering::Relaxed) => {
                    let _ = e;
                    summary.cancelled = true;
                    break;
                }
                Err(e) => summary.failed.push(format!("{}: {e}", file.comfy_name)),
            }
        }
        self.end_job();
        Ok(summary)
    }

    /// Looks the files up on Civitai (hashing them first if needed). Files already looked up
    /// are skipped unless `refresh`.
    pub async fn fetch_civitai(&self, paths: Vec<String>, refresh: bool) -> Result<JobSummary, String> {
        let files = self.files_for(&paths)?;
        let settings = self.settings();
        let client = Civitai::new(settings.civitai_api_key.clone())?;
        let cancel = self.begin_job()?;
        let mut summary = JobSummary::default();
        for (i, file) in files.iter().enumerate() {
            if cancel.load(Ordering::Relaxed) {
                summary.cancelled = true;
                break;
            }
            let result = self.fetch_one(&client, &settings, file, i, files.len(), refresh, &cancel).await;
            match result {
                Ok((found, hashed)) => {
                    summary.hashed += usize::from(hashed);
                    match found {
                        Some(true) => summary.found += 1,
                        Some(false) => summary.not_found += 1,
                        None => {}
                    }
                }
                Err(_) if cancel.load(Ordering::Relaxed) => {
                    summary.cancelled = true;
                    break;
                }
                Err(e) => {
                    let stop = e.contains("limiting") || e.contains("Could not reach");
                    summary.failed.push(format!("{}: {e}", file.comfy_name));
                    if stop {
                        break;
                    }
                }
            }
        }
        self.end_job();
        Ok(summary)
    }

    /// Some(found) when Civitai was asked, None when skipped; and whether the file was hashed
    #[allow(clippy::too_many_arguments)]
    async fn fetch_one(
        &self,
        client: &Civitai,
        settings: &ModelSettings,
        file: &ModelFile,
        current: usize,
        total: usize,
        refresh: bool,
        cancel: &Arc<AtomicBool>,
    ) -> Result<(Option<bool>, bool), String> {
        let (sha, hashed) = self.ensure_hash(file, "civitai", current, total, cancel).await?;
        let already_embedded = file
            .preview
            .as_ref()
            .and_then(|p| info::read_embedded(&p.path))
            .is_some();
        if !refresh && (already_embedded || self.store.civitai(&sha).is_some()) {
            return Ok((None, hashed));
        }
        (self.progress)(Progress {
            task: "civitai".into(),
            current,
            total,
            name: file.comfy_name.clone(),
            fraction: 1.0,
        });
        let found = match client.by_hash(&sha).await? {
            Lookup::NotFound => {
                self.store.save_civitai(
                    &sha,
                    &CivitaiRecord { fetched_at: now(), response: None, model: None, thumbnail: None },
                )?;
                false
            }
            Lookup::Found(body) => {
                let (mut model_info, images) = info::from_civitai(&body, "civitai")?;
                // Tags and author are only on the model; without them the lookup still counts
                let model_text = match model_info.model_id {
                    Some(id) => client.model(id).await.ok(),
                    None => None,
                };
                if let Some(ref text) = model_text {
                    info::merge_civitai_model(&mut model_info, text);
                }
                let image = images
                    .iter()
                    .find(|img| settings.show_nsfw_previews || img.nsfw_level.unwrap_or(1) <= 1);
                let target = preview_path_for(&file.path)?;
                let downloaded = match image {
                    Some(image) => {
                        let resized = info::resized_image_url(&image.url, PREVIEW_WIDTH);
                        match client.download(&resized).await {
                            Ok(bytes) => Some(bytes),
                            Err(_) => client.download(&image.url).await.ok(),
                        }
                    }
                    None => None,
                };
                let embedded = info::EmbeddedModelMeta {
                    version: info::EMBEDDED_META_VERSION,
                    fetched_at: now(),
                    sha256: Some(sha.clone()),
                    info: model_info,
                };
                let suppress = self.suppress.clone();
                let target_clone = target.clone();
                // Encode thumbnail and write PNG metadata on a blocking thread to keep the async runtime responsive
                let wrote_embedded = tokio::task::spawn_blocking(move || -> Result<bool, String> {
                    let png = match downloaded {
                        Some(bytes) => store::make_png_thumbnail(&bytes, THUMBNAIL_SIZE).ok(),
                        None if target_clone.is_file() => std::fs::read(&target_clone).ok(),
                        None => None,
                    };
                    let Some(png) = png else { return Ok(false) };
                    let with_meta = match info::embed_in_png(&png, &embedded) {
                        Ok(bytes) => bytes,
                        Err(_) => return Ok(false),
                    };
                    suppress.suppress(&target_clone);
                    write_preview_atomic(&target_clone, &with_meta)?;
                    Ok(true)
                })
                .await
                .map_err(|e| e.to_string())??;
                if wrote_embedded {
                    self.store.remove_civitai(&sha);
                    // Invalidate cached sidecar entry so the next list picks up the updated metadata immediately
                    self.with_index(|index| {
                        index.sidecars.remove(&key(&target));
                    });
                } else {
                    let response = serde_json::from_str(&body).map_err(|e| e.to_string())?;
                    let model = model_text.and_then(|t| serde_json::from_str(&t).ok());
                    self.store.save_civitai(
                        &sha,
                        &CivitaiRecord { fetched_at: now(), response: Some(response), model, thumbnail: None },
                    )?;
                }
                true
            }
        };
        // Be gentle with the API
        tokio::time::sleep(Duration::from_millis(300)).await;
        Ok((Some(found), hashed))
    }

    /// Local file path of the model's thumbnail (served by the frontend via Tauri's asset:// protocol).
    pub fn thumbnail(&self, path: &str) -> Result<Option<String>, String> {
        let file = self.resolve_one(path)?;
        if let Some(preview) = &file.preview {
            let ext = preview
                .path
                .extension()
                .and_then(|e| e.to_str())
                .unwrap_or("")
                .to_ascii_lowercase();
            // Serve compact previews directly (including embedded-metadata .preview.png) without caching in local app data
            if preview.size <= 1024 * 1024 && matches!(ext.as_str(), "png" | "jpg" | "jpeg" | "webp") {
                return Ok(Some(key(&preview.path)));
            }
            // Oversized preview or GIF: cache a resized JPEG thumbnail on disk once
            let thumbs = self.store.thumbs_dir();
            let cached = thumbs.join(format!(
                "local-{}.jpg",
                thumb_key(&key(&preview.path), preview.size, preview.modified)
            ));
            if !cached.is_file() {
                let bytes = std::fs::read(&preview.path).map_err(|e| e.to_string())?;
                let thumb = store::make_thumbnail(&bytes, THUMBNAIL_SIZE)?;
                let _ = std::fs::create_dir_all(&thumbs);
                let _ = std::fs::write(&cached, &thumb);
            }
            return Ok(Some(key(&cached)));
        }
        let sha = self.with_index(|index| self.entry_with(file, index, &HashMap::new(), None).0.sha256);
        let thumb_path = sha
            .and_then(|sha| self.store.civitai(&sha))
            .and_then(|r| r.thumbnail)
            .map(|name| self.store.thumbs_dir().join(name))
            .filter(|p| p.is_file());
        Ok(thumb_path.map(|p| key(&p)))
    }

    pub fn settings(&self) -> ModelSettings {
        let mut guard = self.settings.lock().unwrap();
        guard.get_or_insert_with(|| self.store.settings()).clone()
    }

    /// Saves what the user wrote about a model in the current folder
    pub fn save_user_info(&self, path: &str, info: store::UserInfo) -> Result<(), String> {
        self.resolve_one(path)?;
        self.store.save_user_info(path, info.clone())?;
        self.with_users(|users| {
            let cleaned = info.cleaned();
            if cleaned.is_empty() {
                users.remove(path);
            } else {
                users.insert(path.to_string(), cleaned);
            }
        });
        Ok(())
    }

    pub fn save_settings(&self, settings: ModelSettings) -> Result<(), String> {
        self.store.save_settings(&settings)?;
        *self.settings.lock().unwrap() = Some(settings);
        Ok(())
    }

    /// Renames a model file in its folder (keeping its extension) along with any sidecar preview/info files.
    pub fn rename(&self, path: &str, name: &str) -> Result<String, String> {
        let file = self.resolve_one(path)?;
        let trimmed = name.trim();
        if trimmed.is_empty() || trimmed.contains(['/', '\\']) || trimmed.starts_with('.') {
            return Err("Invalid file name".into());
        }
        let clean = crate::gallery::sanitize_file_stem(trimmed);
        if clean.is_empty() {
            return Err("Invalid file name".into());
        }
        let parent = file.path.parent().ok_or("Model has no parent folder")?;
        let old_stem = file.path.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
        let ext = file.path.extension().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
        let new_name = if ext.is_empty() { clean.clone() } else { format!("{clean}.{ext}") };
        let new_path = parent.join(&new_name);
        if new_path == file.path {
            return Ok(key(&new_path));
        }
        let old_name = file.path.file_name().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
        if new_path.exists() && !old_name.eq_ignore_ascii_case(&new_name) {
            return Err(format!("{new_name} already exists"));
        }
        self.suppress.suppress(&file.path);
        self.suppress.suppress(&new_path);
        std::fs::rename(&file.path, &new_path).map_err(|e| format!("Cannot rename {old_name}: {e}"))?;

        // Move sidecars (preview image, .cm-info.json, .civitai.info) alongside the renamed model
        let old_prefix = format!("{old_stem}.");
        let mut renamed_sidecars = Vec::new();
        for sidecar in [file.preview.as_ref(), file.cm_info.as_ref(), file.civitai_info.as_ref()].into_iter().flatten() {
            if let Some(sidecar_name) = sidecar.path.file_name().and_then(|n| n.to_str()) {
                let suffix = sidecar_name
                    .get(..old_prefix.len())
                    .filter(|p| p.eq_ignore_ascii_case(&old_prefix))
                    .map(|_| &sidecar_name[old_prefix.len()..]);
                if let Some(suffix) = suffix {
                    let target_name = format!("{clean}.{suffix}");
                    let target = parent.join(&target_name);
                    if !target.exists() || sidecar_name.eq_ignore_ascii_case(&target_name) {
                        self.suppress.suppress(&sidecar.path);
                        self.suppress.suppress(&target);
                        if std::fs::rename(&sidecar.path, &target).is_ok() {
                            renamed_sidecars.push((key(&sidecar.path), key(&target)));
                        }
                    }
                }
            }
        }

        let old_key = key(&file.path);
        let new_key = key(&new_path);
        self.with_index(|index| {
            let mut dirty = false;
            if let Some(rec) = index.hashes.remove(&old_key) {
                index.hashes.insert(new_key.clone(), rec);
                dirty = true;
            }
            for (old_s, new_s) in renamed_sidecars {
                if let Some(rec) = index.sidecars.remove(&old_s) {
                    index.sidecars.insert(new_s, rec);
                    dirty = true;
                }
            }
            if dirty {
                let _ = self.store.save_index(index);
            }
        });
        let moved_user = self.with_users(|users| {
            users.remove(&old_key).map(|info| {
                users.insert(new_key.clone(), info.clone());
                info
            })
        });
        if let Some(user_info) = moved_user {
            let _ = self.store.save_user_info(&old_key, store::UserInfo::default());
            let _ = self.store.save_user_info(&new_key, user_info);
        }
        Ok(new_key)
    }

    /// Moves a model file and its sidecar preview/info files to the recycle bin.
    pub fn delete(&self, path: &str) -> Result<(), String> {
        self.delete_with(path, |p| {
            trash::delete(p).map_err(|e| format!("Could not move to the recycle bin: {e}"))
        })
    }

    fn delete_with(&self, path: &str, mut remove: impl FnMut(&Path) -> Result<(), String>) -> Result<(), String> {
        let file = self.resolve_one(path)?;
        self.suppress.suppress(&file.path);
        remove(&file.path)?;
        let mut removed_sidecars = Vec::new();
        for sidecar in [file.preview.as_ref(), file.cm_info.as_ref(), file.civitai_info.as_ref()].into_iter().flatten() {
            if sidecar.path.is_file() {
                self.suppress.suppress(&sidecar.path);
                let _ = remove(&sidecar.path);
                removed_sidecars.push(key(&sidecar.path));
            }
        }
        let old_key = key(&file.path);
        self.with_index(|index| {
            let mut dirty = index.hashes.remove(&old_key).is_some();
            for s in removed_sidecars {
                dirty |= index.sidecars.remove(&s).is_some();
            }
            if dirty {
                let _ = self.store.save_index(index);
            }
        });
        let had_user = self.with_users(|users| users.remove(&old_key).is_some());
        if had_user {
            let _ = self.store.save_user_info(&old_key, store::UserInfo::default());
        }
        Ok(())
    }
}

pub struct ModelHandle(pub Arc<ModelManager>);

pub fn create(app: &AppHandle, default_models: PathBuf) -> Result<ModelManager, String> {
    let data_dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    let local_dir = app.path().app_local_data_dir().map_err(|e| e.to_string())?;
    let thumbs_dir = local_dir.join("models").join("thumbs");
    let _ = std::fs::create_dir_all(&thumbs_dir);
    let _ = app.asset_protocol_scope().allow_directory(&thumbs_dir, true);
    let emitter = app.clone();
    Ok(ModelManager::new(
        data_dir,
        &local_dir,
        default_models,
        Arc::new(move |progress| {
            let _ = emitter.emit(PROGRESS_EVENT, progress);
        }),
    ))
}

/// Emitted when files in the models folder change
pub const CHANGED_EVENT: &str = "models-changed";

impl ModelManager {
    /// Watches the current models folder (again, when it changed) and allows it in the asset protocol scope.
    pub fn watch(&self, app: &AppHandle) {
        let dir = self.folder();
        let mut guard = self.watcher.lock().unwrap();
        if guard.as_ref().map(|(d, _)| d) == dir.as_ref() {
            return;
        }
        if let Some(ref d) = dir {
            let _ = app.asset_protocol_scope().allow_directory(d, true);
        }
        *guard = dir.and_then(|d| {
            crate::watch::watch(app, &d, CHANGED_EVENT, self.suppress.clone()).map(|w| (d, w))
        });
    }
}

#[tauri::command]
pub async fn models_list(app: AppHandle, models: State<'_, ModelHandle>) -> Result<ModelList, String> {
    let models = models.0.clone();
    tokio::task::spawn_blocking(move || {
        models.watch(&app);
        models.list()
    })
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn models_hash(models: State<'_, ModelHandle>, paths: Vec<String>) -> Result<JobSummary, String> {
    let models = models.0.clone();
    models.hash(paths).await
}

#[tauri::command]
pub async fn models_fetch_civitai(
    models: State<'_, ModelHandle>,
    paths: Vec<String>,
    refresh: bool,
) -> Result<JobSummary, String> {
    let models = models.0.clone();
    models.fetch_civitai(paths, refresh).await
}

#[tauri::command]
pub fn models_cancel(models: State<'_, ModelHandle>) {
    models.0.cancel();
}

#[tauri::command]
pub async fn models_thumbnail(models: State<'_, ModelHandle>, path: String) -> Result<Option<String>, String> {
    let models = models.0.clone();
    tokio::task::spawn_blocking(move || models.thumbnail(&path)).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn models_save_user_info(models: State<'_, ModelHandle>, path: String, info: store::UserInfo) -> Result<(), String> {
    models.0.save_user_info(&path, info)
}

#[tauri::command]
pub async fn models_rename(models: State<'_, ModelHandle>, path: String, name: String) -> Result<String, String> {
    let models = models.0.clone();
    tokio::task::spawn_blocking(move || models.rename(&path, &name)).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn models_delete(models: State<'_, ModelHandle>, path: String) -> Result<(), String> {
    let models = models.0.clone();
    tokio::task::spawn_blocking(move || models.delete(&path)).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn models_settings(models: State<'_, ModelHandle>) -> ModelSettings {
    models.0.settings()
}

#[tauri::command]
pub fn models_save_settings(models: State<'_, ModelHandle>, settings: ModelSettings) -> Result<(), String> {
    models.0.save_settings(settings)
}

#[cfg(test)]
mod tests;
