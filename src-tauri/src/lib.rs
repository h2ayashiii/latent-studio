mod backend;
mod comfy;
mod gallery;
mod models;
mod output;
mod tags;
mod watch;
mod wildcards;

use std::sync::Arc;

use tauri::{Emitter, Manager, RunEvent};

/// Opens a folder in the system's file manager
pub(crate) fn open_in_file_manager(dir: &std::path::Path) -> Result<(), String> {
    let program = if cfg!(windows) {
        "explorer"
    } else if cfg!(target_os = "macos") {
        "open"
    } else {
        "xdg-open"
    };
    std::process::Command::new(program).arg(dir).spawn().map(|_| ()).map_err(|e| e.to_string())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        // A second launch shows the running app instead (two apps would compete for the same ComfyUI)
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.show();
                let _ = window.set_focus();
            }
        }))
        // The window's size, position and maximized state from the last time
        .plugin(
            tauri_plugin_window_state::Builder::default()
                .with_state_flags(
                    tauri_plugin_window_state::StateFlags::SIZE
                        | tauri_plugin_window_state::StateFlags::POSITION
                        | tauri_plugin_window_state::StateFlags::MAXIMIZED,
                )
                .build(),
        )
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .manage(comfy::ComfyState::default())
        // Closing the window while ComfyUI runs: the window asks whether to stop it (app_quit)
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                if backend::should_ask_on_close(window.app_handle()) {
                    api.prevent_close();
                    let _ = window.emit(backend::CLOSE_EVENT, ());
                }
            }
        })
        .setup(|app| {
            let data_dir = app.path().app_data_dir()?;
            let home = backend::documents_home(app.handle())?;
            let output = Arc::new(output::OutputDir::load(&data_dir, home.join("Image")));
            app.manage(output::OutputHandle(output.clone()));
            let backend = Arc::new(backend::create(app.handle(), home.clone(), output.clone())?);
            let adopt = backend.clone();
            tauri::async_runtime::spawn(async move {
                adopt.adopt_running().await;
            });
            app.manage(backend::BackendHandle(backend));
            let models = models::create(app.handle(), home.join("Models"))?;
            models.watch(app.handle());
            app.manage(models::ModelHandle(Arc::new(models)));
            let gallery = gallery::create(app.handle(), output.get())?;
            app.manage(gallery::GalleryHandle(Arc::new(gallery)));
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
            backend::backend_storage_usage,
            backend::backend_clean_storage,
            backend::backend_open_output,
            backend::backend_set_models_dir,
            backend::backend_checks,
            backend::backend_open_models,
            backend::backend_comfyui_versions,
            backend::app_quit,
            models::models_list,
            models::models_hash,
            models::models_fetch_civitai,
            models::models_cancel,
            models::models_thumbnail,
            models::models_settings,
            models::models_save_settings,
            models::models_save_user_info,
            models::models_rename,
            models::models_delete,
            gallery::gallery_list,
            gallery::gallery_item_meta,
            gallery::gallery_thumbnail,
            gallery::gallery_clear_cache,
            gallery::gallery_read,
            gallery::gallery_store,
            gallery::gallery_delete,
            gallery::gallery_export,
            gallery::gallery_move,
            gallery::gallery_create_folder,
            gallery::gallery_rename_folder,
            gallery::gallery_delete_folder,
            gallery::gallery_open_folder,
            gallery::image_metadata,
            gallery::gallery_export_bytes,
            gallery::gallery_set_favorite,
            gallery::gallery_rename,
            gallery::gallery_rename_batch,
            gallery::gallery_settings,
            gallery::gallery_save_settings,
            gallery::gallery_output,
            gallery::gallery_set_output,
            comfy::comfy_http,
            comfy::comfy_ws_open,
            comfy::comfy_ws_close,
            wildcards::wildcards_list,
            wildcards::wildcards_open_folder,
            wildcards::wildcards_names,
            tags::tags_load,
            tags::tags_search,
            tags::tags_open_folder,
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
