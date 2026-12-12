fn main() {
    embed_wslcsdk();
    tauri_build::build()
}

/// On Windows, embeds the WSL Containers SDK (wslcsdk.dll) that `scripts/fetch-wslcsdk.mjs` downloads.
/// Without it the app builds, but cannot create its wslc session (the backend reports that).
fn embed_wslcsdk() {
    println!("cargo::rustc-check-cfg=cfg(wslcsdk_embedded)");
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() != Ok("windows") {
        return;
    }
    let arch = match std::env::var("CARGO_CFG_TARGET_ARCH").as_deref() {
        Ok("aarch64") => "arm64",
        _ => "x64",
    };
    let dir = std::path::Path::new(&std::env::var("CARGO_MANIFEST_DIR").unwrap()).join("wslcsdk");
    let dll = dir.join(arch).join("wslcsdk.dll");
    let notice = dir.join("NOTICE.txt");
    println!("cargo::rerun-if-changed={}", dll.display());
    println!("cargo::rerun-if-changed={}", notice.display());
    if dll.is_file() && notice.is_file() {
        println!("cargo::rustc-cfg=wslcsdk_embedded");
        println!("cargo::rustc-env=WSLCSDK_DLL={}", dll.display());
        println!("cargo::rustc-env=WSLCSDK_NOTICE={}", notice.display());
    } else {
        println!("cargo::warning=wslcsdk.dll not found: run `node scripts/fetch-wslcsdk.mjs --force`. The backend cannot create its wslc session without it.");
    }
}
