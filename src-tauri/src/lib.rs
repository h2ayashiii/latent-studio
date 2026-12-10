mod backend;
mod comfy;

use std::sync::Arc;

use tauri::{Manager, RunEvent};

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(comfy::ComfyState::default())
        .setup(|app| {
            let backend = backend::create(app.handle())?;
            app.manage(backend::BackendHandle(Arc::new(backend)));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            backend::backend_info,
            backend::backend_save_settings,
            backend::backend_setup,
            backend::backend_cancel_setup,
            backend::backend_start,
            backend::backend_stop,
            backend::backend_remove,
            backend::backend_open_output,
            comfy::comfy_http,
            comfy::comfy_ws_open,
            comfy::comfy_ws_close,
        ])
        .build(tauri::generate_context!())
        .expect("error while building Latent Studio");

    app.run(|app, event| {
        // Stop the ComfyUI container with the app
        if let RunEvent::Exit = event {
            if let Some(backend) = app.try_state::<backend::BackendHandle>() {
                let backend = backend.0.clone();
                tauri::async_runtime::block_on(async move { backend.shutdown().await });
            }
        }
    });
}
