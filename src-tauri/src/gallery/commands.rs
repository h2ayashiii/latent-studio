//! The Tauri commands of the gallery, and its creation at startup.

use std::path::{Path, PathBuf};
use std::sync::Arc;

use tauri::{AppHandle, Manager, State};

use super::{
    meta, percent_decode, Gallery, GalleryImage, GalleryList, GallerySettings, RenamedImage, StoreResult, CHANGED_EVENT,
};

pub struct GalleryHandle(pub Arc<Gallery>);

pub fn create(app: &AppHandle, output_dir: PathBuf) -> Result<Gallery, String> {
    let data_dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    let local_dir = app.path().app_local_data_dir().map_err(|e| e.to_string())?;
    let thumbs_dir = local_dir.join("gallery").join("thumbs");
    let _ = std::fs::create_dir_all(&thumbs_dir);
    // Full-size images and cached JPEG thumbnails are shown with the asset protocol, limited to these folders
    app.asset_protocol_scope().allow_directory(&output_dir, true).map_err(|e| e.to_string())?;
    app.asset_protocol_scope().allow_directory(&thumbs_dir, true).map_err(|e| e.to_string())?;
    let gallery = Gallery::new(output_dir.clone(), local_dir.join("gallery"), data_dir.join("gallery"));
    *gallery.watcher.lock().unwrap() = crate::watch::watch(app, &output_dir, CHANGED_EVENT, gallery.suppress.clone());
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
        *gallery.watcher.lock().unwrap() = crate::watch::watch(&app, &dir, CHANGED_EVENT, gallery.suppress.clone());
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
pub async fn gallery_list(gallery: State<'_, GalleryHandle>, prune: Option<bool>) -> Result<GalleryList, String> {
    let force_prune = prune.unwrap_or(false);
    blocking(&gallery, move |g| g.list_with_prune(force_prune)).await
}

#[tauri::command]
pub async fn gallery_item_meta(gallery: State<'_, GalleryHandle>, path: String) -> Result<meta::ImageMeta, String> {
    blocking(&gallery, move |g| g.item_meta(&path)).await?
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

#[tauri::command]
pub async fn gallery_rename_folder(
    gallery: State<'_, GalleryHandle>,
    path: String,
    name: String,
) -> Result<String, String> {
    blocking(&gallery, move |g| g.rename_folder(&path, &name)).await?
}

#[tauri::command]
pub async fn gallery_delete_folder(gallery: State<'_, GalleryHandle>, path: String) -> Result<(), String> {
    blocking(&gallery, move |g| g.delete_folder(&path)).await?
}

#[tauri::command]
pub async fn gallery_open_folder(gallery: State<'_, GalleryHandle>, path: String) -> Result<(), String> {
    blocking(&gallery, move |g| g.open_folder(&path)).await?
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

#[derive(serde::Deserialize)]
pub struct RenameRequest {
    pub path: String,
    pub name: String,
}

#[tauri::command]
pub async fn gallery_rename_batch(
    gallery: State<'_, GalleryHandle>,
    renames: Vec<RenameRequest>,
) -> Result<Vec<RenamedImage>, String> {
    let pairs: Vec<(String, String)> = renames.into_iter().map(|r| (r.path, r.name)).collect();
    blocking(&gallery, move |g| g.rename_batch(&pairs)).await?
}

#[tauri::command]
pub async fn gallery_delete(gallery: State<'_, GalleryHandle>, paths: Vec<String>) -> Result<Vec<String>, String> {
    blocking(&gallery, move |g| g.delete(&paths)).await?
}
