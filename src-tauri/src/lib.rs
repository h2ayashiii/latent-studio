mod backend;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![backend::backend_status])
        .run(tauri::generate_context!())
        .expect("error while running Latent Studio");
}
