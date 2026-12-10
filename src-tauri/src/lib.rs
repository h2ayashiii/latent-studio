mod backend;
mod comfy;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .manage(comfy::ComfyState::default())
        .invoke_handler(tauri::generate_handler![
            backend::backend_status,
            comfy::comfy_http,
            comfy::comfy_ws_open,
            comfy::comfy_ws_close,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Latent Studio");
}
