mod appdirs;
mod backend;
mod comfy;
mod gallery;
mod models;
mod output;
mod watch;
mod wildcards;

use std::sync::Arc;

use tauri::{Manager, RunEvent};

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
    let mut context = tauri::generate_context!();
    match appdirs::migrate() {
        appdirs::Outcome::Nothing => {}
        appdirs::Outcome::Moved(dirs) => eprintln!("Moved the app folders to {dirs:?}"),
        appdirs::Outcome::UseOld(reason) => {
            // Keep the old folders (named after the identifier) for this start and try again next time
            eprintln!("Could not rename the app folders, using the old ones: {reason}");
            context.config_mut().app.app_directories_override = None;
        }
    }
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .manage(comfy::ComfyState::default())
        .setup(|app| {
            let data_dir = app.path().app_data_dir()?;
            let local_dir = app.path().app_local_data_dir()?;
            appdirs::move_caches(&data_dir, &local_dir);
            let output = Arc::new(output::OutputDir::load(&data_dir));
            app.manage(output::OutputHandle(output.clone()));
            let backend = backend::create(app.handle(), output.clone())?;
            app.manage(backend::BackendHandle(Arc::new(backend)));
            let models = models::create(app.handle())?;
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
            backend::backend_open_output,
            backend::backend_comfyui_versions,
            models::models_list,
            models::models_hash,
            models::models_fetch_civitai,
            models::models_cancel,
            models::models_thumbnail,
            models::models_settings,
            models::models_save_settings,
            models::models_save_user_info,
            gallery::gallery_list,
            gallery::gallery_thumbnail,
            gallery::gallery_read,
            gallery::gallery_store,
            gallery::gallery_delete,
            gallery::gallery_set_favorite,
            gallery::gallery_rename,
            gallery::gallery_settings,
            gallery::gallery_save_settings,
            gallery::gallery_output,
            gallery::gallery_set_output,
            comfy::comfy_http,
            comfy::comfy_ws_open,
            comfy::comfy_ws_close,
            wildcards::wildcards_list,
            wildcards::wildcards_open_folder,
        ])
        .build(context)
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
