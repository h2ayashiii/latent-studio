//! The Tauri commands of the gallery, and its creation at startup.

use std::path::{Path, PathBuf};
use std::sync::Arc;

use tauri::{AppHandle, Manager, State};
use tauri_plugin_dialog::DialogExt;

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
        tokio::task::spawn_blocking(move || {
            gallery.set_output(dir.clone());
            *gallery.watcher.lock().unwrap() =
                crate::watch::watch(&app, &dir, CHANGED_EVENT, gallery.suppress.clone());
        })
        .await
        .map_err(|e| e.to_string())?;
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
pub async fn gallery_clear_cache(gallery: State<'_, GalleryHandle>) -> Result<usize, String> {
    blocking(&gallery, |g| g.clear_cache()).await?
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

fn is_supported_image_bytes(bytes: &[u8]) -> bool {
    bytes.starts_with(b"\x89PNG\r\n\x1a\n")
        || bytes.starts_with(&[0xFF, 0xD8, 0xFF])
        || (bytes.len() >= 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WEBP")
        || bytes.starts_with(b"GIF87a")
        || bytes.starts_with(b"GIF89a")
}

async fn pick_save_destination(app: &AppHandle, default_name: &str) -> Result<Option<PathBuf>, String> {
    let clean_name = Path::new(default_name)
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .filter(|n| !n.is_empty())
        .unwrap_or_else(|| "image.png".into());
    let ext = Path::new(&clean_name)
        .extension()
        .and_then(|e| e.to_str())
        .filter(|e| !e.is_empty())
        .unwrap_or("png")
        .to_string();
    let (tx, rx) = tokio::sync::oneshot::channel();
    app.dialog()
        .file()
        .set_file_name(&clean_name)
        .add_filter("Image", &[ext.as_str()])
        .save_file(move |picked| {
            let _ = tx.send(picked);
        });
    let Some(file_path) = rx.await.map_err(|_| "Save dialog closed unexpectedly".to_string())? else {
        return Ok(None);
    };
    file_path
        .into_path()
        .map(Some)
        .map_err(|e| format!("Unsupported save location: {e}"))
}

/// Saves a copy of an image of the output folder where the user chooses in the OS save dialog
/// (the file is copied unchanged). Returns the chosen path, or None when cancelled.
#[tauri::command]
pub async fn gallery_export(
    app: AppHandle,
    gallery: State<'_, GalleryHandle>,
    path: String,
    default_name: Option<String>,
) -> Result<Option<String>, String> {
    let name = default_name
        .as_deref()
        .filter(|n| !n.is_empty())
        .unwrap_or_else(|| path.rsplit('/').next().unwrap_or("image.png"));
    let Some(dest) = pick_save_destination(&app, name).await? else {
        return Ok(None);
    };
    let dest_str = dest.to_string_lossy().into_owned();
    blocking(&gallery, move |g| g.export(&path, &dest)).await??;
    Ok(Some(dest_str))
}

/// Saves an image that is not in the output folder (this session only). The bytes are the request body and
/// the optional header `x-name` (percent-encoded) suggests the default file name for the OS save dialog.
#[tauri::command]
pub async fn gallery_export_bytes(
    app: AppHandle,
    request: tauri::ipc::Request<'_>,
) -> Result<Option<String>, String> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("Expected the image bytes".into());
    };
    if !is_supported_image_bytes(bytes) {
        return Err("Unsupported image format".into());
    }
    let name = request
        .headers()
        .get("x-name")
        .and_then(|v| v.to_str().ok())
        .map(percent_decode)
        .filter(|n| !n.is_empty())
        .unwrap_or_else(|| "image.png".into());
    let bytes = bytes.clone();
    let Some(dest) = pick_save_destination(&app, &name).await? else {
        return Ok(None);
    };
    let dest_str = dest.to_string_lossy().into_owned();
    tokio::task::spawn_blocking(move || {
        std::fs::write(&dest, bytes).map_err(|e| format!("Cannot save to {}: {e}", dest.display()))
    })
    .await
    .map_err(|e| e.to_string())??;
    Ok(Some(dest_str))
}

#[tauri::command]
pub async fn gallery_settings(gallery: State<'_, GalleryHandle>) -> Result<GallerySettings, String> {
    blocking(&gallery, Gallery::settings).await
}

#[tauri::command]
pub async fn gallery_save_settings(
    gallery: State<'_, GalleryHandle>,
    settings: GallerySettings,
) -> Result<(), String> {
    blocking(&gallery, move |g| g.save_settings(&settings)).await?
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
