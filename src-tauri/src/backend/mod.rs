//! Image generation backend: ComfyUI in a WSL container (wslc).
//!
//! - `plan`: the image, names and command lines
//! - `settings`: settings and the state of the last setup (`backend.json` in the app data folder)
//! - `process`: running wslc
//! - `session`: the app's own wslc session (`latent-studio`)
//! - `core`: setup, start, stop and removal
//!
//! The frontend calls the commands below and listens to `backend-status` and `backend-log`.

mod checks;
mod core;
mod versions;
pub mod plan;
mod process;
mod session;
pub mod settings;

use std::sync::Arc;

use tauri::{AppHandle, Emitter, Manager, State};

pub use self::core::{Backend, BackendEvent, BackendInfo, StorageUsage};
use self::settings::BackendSettings;

pub const STATUS_EVENT: &str = "backend-status";
pub const LOG_EVENT: &str = "backend-log";

pub struct BackendHandle(pub Arc<Backend>);

/// The app's folder in the user's documents, `<Documents>/LatentStudio`: the models (by default), the images
/// (by default) and the config ComfyUI reads. Settings, caches and the wslc session's storage stay in the app
/// data folders.
pub fn documents_home(app: &AppHandle) -> Result<std::path::PathBuf, String> {
    // Windows always has a documents folder; on Linux it can be unset (no XDG user dirs)
    let documents = app
        .path()
        .document_dir()
        .or_else(|_| app.path().home_dir().map(|home| home.join("Documents")))
        .map_err(|e| e.to_string())?;
    Ok(documents.join("LatentStudio"))
}

/// Creates the backend with the app's data folder, sending its events to the window
pub fn create(app: &AppHandle, home: std::path::PathBuf, output: Arc<crate::output::OutputDir>) -> Result<Backend, String> {
    let data_dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    let local_dir = app.path().app_local_data_dir().map_err(|e| e.to_string())?;
    let cache_dir = app.path().app_cache_dir().map_err(|e| e.to_string())?;
    let wslc = process::find_wslc();
    // The app's own session on Windows; wslc's default session for a stand-in CLI given for tests
    let own_session = cfg!(windows) && wslc.is_some() && std::env::var_os(process::WSLC_ENV).is_none();
    let session = own_session.then(|| Arc::new(session::Session::new(&local_dir)));
    let emitter = app.clone();
    let sink = Arc::new(move |event: BackendEvent| {
        let _ = match event {
            BackendEvent::Status(status) => emitter.emit(STATUS_EVENT, status),
            BackendEvent::Log(line) => emitter.emit(LOG_EVENT, line),
        };
    });
    let backend = Backend::new(data_dir, home, cache_dir, output, wslc, session, sink);
    if let Err(e) = backend.ensure_default_models_dir() {
        eprintln!("{e}");
    }
    Ok(backend)
}

/// Sent to the window when it is closed while ComfyUI runs: the window asks whether to stop it
pub const CLOSE_EVENT: &str = "close-requested";

/// Whether closing the window should ask first (ComfyUI is running or starting)
pub fn should_ask_on_close(app: &AppHandle) -> bool {
    app.try_state::<BackendHandle>().is_some_and(|b| b.0.has_container())
}

/// Quits the app from the close dialog: stops ComfyUI first, or leaves it running
#[tauri::command]
pub async fn app_quit(app: AppHandle, backend: State<'_, BackendHandle>, stop_backend: bool) -> Result<(), String> {
    if stop_backend {
        backend.0.shutdown().await;
    } else {
        backend.0.keep_running_on_exit();
    }
    app.exit(0);
    Ok(())
}

#[tauri::command]
pub async fn backend_info(backend: State<'_, BackendHandle>) -> Result<BackendInfo, String> {
    let backend = backend.0.clone();
    tokio::task::spawn_blocking(move || backend.info()).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn backend_save_settings(
    backend: State<'_, BackendHandle>,
    settings: BackendSettings,
) -> Result<BackendInfo, String> {
    let backend = backend.0.clone();
    tokio::task::spawn_blocking(move || {
        backend.save_settings(settings)?;
        Ok(backend.info())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Chooses the models folder (None: the default) and watches it for the model list
#[tauri::command]
pub async fn backend_set_models_dir(
    app: AppHandle,
    backend: State<'_, BackendHandle>,
    models: State<'_, crate::models::ModelHandle>,
    path: Option<String>,
) -> Result<BackendInfo, String> {
    let backend = backend.0.clone();
    let models = models.0.clone();
    tokio::task::spawn_blocking(move || {
        backend.set_models_dir(path)?;
        models.watch(&app);
        Ok(backend.info())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Opens the models folder in the system's file manager
#[tauri::command]
pub async fn backend_open_models(backend: State<'_, BackendHandle>) -> Result<(), String> {
    let backend = backend.0.clone();
    tokio::task::spawn_blocking(move || {
        let dir = backend.models_dir();
        if !dir.is_dir() {
            return Err(format!("Models folder not found: {}", dir.display()));
        }
        crate::open_in_file_manager(&dir)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn backend_setup(backend: State<'_, BackendHandle>) -> Result<(), String> {
    let backend = backend.0.clone();
    backend.setup().await
}

#[tauri::command]
pub fn backend_cancel_setup(backend: State<'_, BackendHandle>) {
    backend.0.cancel_setup();
}

#[tauri::command]
pub async fn backend_start(backend: State<'_, BackendHandle>) -> Result<String, String> {
    let backend = backend.0.clone();
    backend.start().await
}

#[tauri::command]
pub async fn backend_stop(backend: State<'_, BackendHandle>) -> Result<(), String> {
    let backend = backend.0.clone();
    backend.stop().await
}

#[tauri::command]
pub async fn backend_remove(backend: State<'_, BackendHandle>) -> Result<(), String> {
    let backend = backend.0.clone();
    backend.remove().await
}

/// Sizes of the folders in the backend's volumes and of the session's storage
#[tauri::command]
pub async fn backend_storage_usage(backend: State<'_, BackendHandle>) -> Result<StorageUsage, String> {
    let backend = backend.0.clone();
    backend.storage_usage().await
}

/// Deletes what is in the chosen folders (downloads and uploads that come back when needed)
#[tauri::command]
pub async fn backend_clean_storage(backend: State<'_, BackendHandle>, ids: Vec<String>) -> Result<StorageUsage, String> {
    let backend = backend.0.clone();
    backend.clean_storage(ids).await
}

/// Checks before setup (Windows, WSL, wslc, GPU and driver, disk space) for the PyTorch build chosen
#[tauri::command]
pub async fn backend_checks(
    app: AppHandle,
    backend: State<'_, BackendHandle>,
    torch: settings::TorchVariant,
) -> Result<Vec<checks::Check>, String> {
    let disk_dir = app.path().app_local_data_dir().map_err(|e| e.to_string())?;
    Ok(checks::run_all(backend.0.wslc_path(), torch, &disk_dir).await)
}

/// ComfyUI's release tags on GitHub, newest first
#[tauri::command]
pub async fn backend_comfyui_versions() -> Result<Vec<String>, String> {
    versions::fetch().await
}

/// Opens the output folder in the system's file manager
#[tauri::command]
pub async fn backend_open_output(backend: State<'_, BackendHandle>) -> Result<(), String> {
    let backend = backend.0.clone();
    tokio::task::spawn_blocking(move || {
        let dir = backend.output_dir();
        std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        crate::open_in_file_manager(&dir)
    })
    .await
    .map_err(|e| e.to_string())?
}
