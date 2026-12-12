//! Image generation backend: ComfyUI in a WSL container (wslc).
//!
//! - `plan`: the image, names and command lines
//! - `settings`: settings and the state of the last setup (`backend.json` in the app data folder)
//! - `process`: running wslc
//! - `core`: setup, start, stop and removal
//!
//! The frontend calls the commands below and listens to `backend-status` and `backend-log`.

mod core;
mod versions;
pub mod plan;
mod process;
pub mod settings;

use std::sync::Arc;

use tauri::{AppHandle, Emitter, Manager, State};

pub use self::core::{Backend, BackendEvent, BackendInfo};
use self::settings::BackendSettings;

pub const STATUS_EVENT: &str = "backend-status";
pub const LOG_EVENT: &str = "backend-log";

pub struct BackendHandle(pub Arc<Backend>);

/// Creates the backend with the app's data folder, sending its events to the window
pub fn create(app: &AppHandle, output: Arc<crate::output::OutputDir>) -> Result<Backend, String> {
    let data_dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    let emitter = app.clone();
    let sink = Arc::new(move |event: BackendEvent| {
        let _ = match event {
            BackendEvent::Status(status) => emitter.emit(STATUS_EVENT, status),
            BackendEvent::Log(line) => emitter.emit(LOG_EVENT, line),
        };
    });
    Ok(Backend::new(data_dir, output, process::find_wslc(), sink))
}

#[tauri::command]
pub fn backend_info(backend: State<'_, BackendHandle>) -> BackendInfo {
    backend.0.info()
}

#[tauri::command]
pub fn backend_save_settings(
    backend: State<'_, BackendHandle>,
    settings: BackendSettings,
) -> Result<BackendInfo, String> {
    backend.0.save_settings(settings)?;
    Ok(backend.0.info())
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

/// ComfyUI's release tags on GitHub, newest first
#[tauri::command]
pub async fn backend_comfyui_versions() -> Result<Vec<String>, String> {
    versions::fetch().await
}

/// Opens the output folder in the system's file manager
#[tauri::command]
pub fn backend_open_output(backend: State<'_, BackendHandle>) -> Result<(), String> {
    let dir = backend.0.output_dir();
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    crate::open_in_file_manager(&dir)
}
