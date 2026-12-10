//! Image generation backend (ComfyUI in a WSL container).
//!
//! Placeholder: the container setup and lifecycle (wslc) are not implemented yet.
//! The frontend only asks for the status, and gets `NotConfigured`.

use serde::Serialize;

// Stopped, Starting and Running are used once the container lifecycle is implemented
#[allow(dead_code)]
#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum BackendState {
    NotConfigured,
    Stopped,
    Starting,
    Running,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackendStatus {
    pub state: BackendState,
    /// Base URL of the ComfyUI API when running, e.g. `http://127.0.0.1:8188`
    pub url: Option<String>,
    pub message: String,
}

#[tauri::command]
pub fn backend_status() -> BackendStatus {
    BackendStatus {
        state: BackendState::NotConfigured,
        url: None,
        message: "Backend setup is not implemented yet".into(),
    }
}
