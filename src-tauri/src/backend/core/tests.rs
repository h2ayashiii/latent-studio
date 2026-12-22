use super::*;
use crate::backend::settings::TorchVariant;

fn backend(data_dir: PathBuf, wslc: Option<PathBuf>) -> (Backend, Arc<Mutex<Vec<Phase>>>) {
    let phases = Arc::new(Mutex::new(Vec::new()));
    let seen = phases.clone();
    let sink: EventSink = Arc::new(move |event| match event {
        BackendEvent::Status(status) => seen.lock().unwrap().push(status.phase),
        BackendEvent::Log(line) => println!("{line}"),
    });
    let home = data_dir.join("Documents/LatentStudio");
    let output = Arc::new(OutputDir::load(&data_dir, home.join("Output")));
    let cache = data_dir.join("cache");
    (Backend::new(data_dir, home, cache, output, wslc, None, sink), phases)
}

#[test]
fn without_wslc_the_backend_is_unsupported() {
    let dir = tempfile::tempdir().unwrap();
    let (backend, _) = backend(dir.path().into(), None);
    assert_eq!(backend.status().phase, Phase::Unsupported);
}

#[tokio::test]
async fn needs_setup_until_it_ran() {
    let dir = tempfile::tempdir().unwrap();
    let fake = dir.path().join("wslc");
    std::fs::write(&fake, "").unwrap();
    let (backend, _) = backend(dir.path().into(), Some(fake));
    assert_eq!(backend.status().phase, Phase::NeedsSetup);
    assert!(backend.start().await.unwrap_err().starts_with("Run setup first"));
    // Settings are validated and saved
    let bad = BackendSettings { port: 22, ..BackendSettings::default() };
    assert!(backend.save_settings(bad).is_err());
    let good = BackendSettings { port: 8200, ..BackendSettings::default() };
    backend.save_settings(good).unwrap();
    assert_eq!(backend.info().settings.port, 8200);
}

#[test]
fn models_folder_default_and_choice() {
    let dir = tempfile::tempdir().unwrap();
    let (backend, _) = backend(dir.path().into(), None);
    let default = dir.path().join("Documents/LatentStudio/Models");
    assert_eq!(backend.models_dir(), default);
    backend.ensure_default_models_dir().unwrap();
    assert!(default.join("checkpoints").is_dir() && default.join("loras").is_dir());

    let mine = dir.path().join("my models");
    assert!(backend.set_models_dir(Some(mine.to_string_lossy().into())).is_err(), "must exist");
    std::fs::create_dir_all(&mine).unwrap();
    backend.set_models_dir(Some(mine.to_string_lossy().into())).unwrap();
    assert_eq!(backend.models_dir(), mine);
    assert_eq!(backend.info().models_dir, mine.to_string_lossy());
    // Other settings are kept
    assert_eq!(backend.info().settings.port, 8188);
    // Choosing the default folder stores no path
    backend.set_models_dir(Some(default.to_string_lossy().into())).unwrap();
    assert!(backend.info().settings.models_dir.is_none());
    backend.set_models_dir(None).unwrap();
    assert_eq!(backend.models_dir(), default);
}

/// A fake wslc that records its arguments; "container inspect" succeeds
#[cfg(unix)]
fn recording_wslc(dir: &Path) -> (PathBuf, PathBuf) {
    use std::os::unix::fs::PermissionsExt;
    let calls = dir.join("calls.txt");
    let fake = dir.join("fake-wslc");
    std::fs::write(
        &fake,
        format!(
            "#!/bin/sh\necho \"$*\" >> '{}'\ncase \"$*\" in *\"container inspect\"*) echo true ;; esac\n",
            calls.display()
        ),
    )
    .unwrap();
    std::fs::set_permissions(&fake, std::fs::Permissions::from_mode(0o755)).unwrap();
    (fake, calls)
}

/// Settings with a finished setup on `port`, so the backend is stopped rather than needing setup
fn installed(data_dir: &Path, port: u16) {
    let settings = BackendSettings { port, ..BackendSettings::default() };
    let saved = SavedBackend {
        setup: Some(SetupState {
            image_tag: plan::image_tag(),
            venv_volume: "venv".into(),
            comfyui_version: settings.comfyui_version.clone(),
            torch: settings.torch,
            custom_nodes: plan::custom_nodes_fingerprint(),
            session: String::new(),
        }),
        settings,
    };
    saved.save(data_dir).unwrap();
}

/// A setup in wslc's default session (earlier versions) has to run again in the app's own session;
/// sizes and cleanup need a setup in the session in use
#[tokio::test]
async fn setup_in_the_default_session_needs_setup_again() {
    let dir = tempfile::tempdir().unwrap();
    let fake = dir.path().join("wslc");
    std::fs::write(&fake, "").unwrap();
    installed(dir.path(), 8188);
    let (plain, _) = backend(dir.path().into(), Some(fake.clone()));
    assert_eq!(plain.status().phase, Phase::Stopped);

    let sink: EventSink = Arc::new(|_| {});
    let home = dir.path().join("Documents/LatentStudio");
    let output = Arc::new(OutputDir::load(dir.path(), home.join("Output")));
    let session = Arc::new(Session::new(&dir.path().join("local")));
    let own = Backend::new(dir.path().into(), home, dir.path().join("cache"), output, Some(fake), Some(session), sink);
    assert_eq!(own.status().phase, Phase::NeedsSetup);
    assert!(own.status().message.contains("session of its own"), "{}", own.status().message);
    assert_eq!(own.info().session.as_deref(), Some(SESSION_NAME));
    assert_eq!(own.storage_usage().await.unwrap_err(), "The backend is not set up");
    assert_eq!(own.clean_storage(vec!["cache".into()]).await.unwrap_err(), "Stop ComfyUI first");
}

#[test]
fn old_build_folder_is_removed() {
    let dir = tempfile::tempdir().unwrap();
    let old = dir.path().join("wslc");
    std::fs::create_dir_all(&old).unwrap();
    std::fs::write(old.join("Dockerfile"), "FROM x").unwrap();
    remove_old_build_dir(dir.path());
    assert!(!old.exists());
    // A folder with other files in it stays
    std::fs::create_dir_all(&old).unwrap();
    std::fs::write(old.join("Dockerfile"), "FROM x").unwrap();
    std::fs::write(old.join("mine.txt"), "x").unwrap();
    remove_old_build_dir(dir.path());
    assert!(old.join("mine.txt").exists() && !old.join("Dockerfile").exists());
}

/// A ComfyUI left running by an earlier run is taken over at launch and can be stopped
#[cfg(unix)]
#[tokio::test]
async fn adopts_a_container_left_running() {
    let dir = tempfile::tempdir().unwrap();
    let (fake, calls) = recording_wslc(dir.path());
    // Something answering /system_stats on the port
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    std::thread::spawn(move || {
        for stream in listener.incoming().flatten() {
            use std::io::{Read, Write};
            let mut stream = stream;
            let _ = stream.read(&mut [0u8; 1024]);
            let _ = stream.write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}");
        }
    });
    installed(dir.path(), port);
    let (backend, _) = backend(dir.path().into(), Some(fake));
    assert_eq!(backend.status().phase, Phase::Stopped);
    assert!(!backend.has_container());

    backend.adopt_running().await;
    assert_eq!(backend.status().phase, Phase::Running);
    assert_eq!(backend.status().url, Some(format!("http://127.0.0.1:{port}")));
    assert!(backend.has_container());
    assert_eq!(backend.start().await.unwrap(), format!("http://127.0.0.1:{port}"));

    backend.stop().await.unwrap();
    assert_eq!(backend.status().phase, Phase::Stopped);
    assert!(!backend.has_container());
    let log = std::fs::read_to_string(&calls).unwrap();
    assert!(log.contains("container inspect --format {{.State.Running}} latent-studio-comfyui"), "{log}");
    assert!(log.contains("stop latent-studio-comfyui"), "{log}");
}

#[cfg(unix)]
#[tokio::test]
async fn adopts_nothing_on_a_free_port_and_keeps_running_on_request() {
    let dir = tempfile::tempdir().unwrap();
    let (fake, calls) = recording_wslc(dir.path());
    let port = std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
    installed(dir.path(), port);
    let (backend, _) = backend(dir.path().into(), Some(fake));
    backend.adopt_running().await;
    assert_eq!(backend.status().phase, Phase::Stopped);
    assert!(!calls.exists(), "a free port needs no wslc call");

    // Leaving ComfyUI running: the exit hook stops nothing
    backend.shared.lock().unwrap().adopted = true;
    backend.keep_running_on_exit();
    backend.shutdown().await;
    assert!(!calls.exists());
}

/// The image's ~/.cache link, and reading and freeing space in the volumes, with a real wslc
/// (or a Docker-compatible CLI) given in LATENT_STUDIO_WSLC. Builds the image; downloads little.
#[tokio::test]
#[ignore = "needs wslc or Docker"]
async fn storage_usage_and_cleanup() {
    let exe = process::find_wslc().expect("set LATENT_STUDIO_WSLC");
    let wslc = Wslc::new(exe.clone(), None);
    let dir = tempfile::tempdir().unwrap();
    let tag = plan::image_tag();
    let context = dir.path().join("build");
    std::fs::create_dir_all(&context).unwrap();
    std::fs::write(context.join("Dockerfile"), plan::dockerfile()).unwrap();
    let status = process::run_logged(&wslc, &plan::build_args(&tag, &context), |l| println!("{l}")).await.unwrap();
    assert!(status.success());

    let venv = "latent-studio-venv-test";
    // Files where ComfyUI and the custom nodes would put them; ~/.cache must land in the app volume
    let fill = "mkdir -p /app/input/latent-studio /app/custom_nodes/comfyui_controlnet_aux/ckpts /venv/lib \
        && test \"$(readlink /root/.cache)\" = /app/.cache && mkdir -p /app/.cache \
        && mkdir -p /root/.cache/huggingface && head -c 300000 /dev/zero > /root/.cache/huggingface/model.bin \
        && head -c 200000 /dev/zero > /app/input/latent-studio/abc.png \
        && head -c 100000 /dev/zero > /app/custom_nodes/comfyui_controlnet_aux/ckpts/x.pth \
        && head -c 50000 /dev/zero > /venv/lib/torch.so";
    let mut args: Vec<String> = vec!["run".into(), "--rm".into()];
    args.extend(plan::mount(plan::APP_VOLUME, "/app"));
    args.extend(plan::mount(venv, "/venv"));
    args.extend([plan::image_ref(&tag), "sh".into(), "-c".into(), fill.into()]);
    let status = process::run_logged(&wslc, &args, |l| println!("{l}")).await.unwrap();
    assert!(status.success(), "~/.cache is not the app volume's .cache");

    installed(dir.path(), 8188);
    let mut saved = SavedBackend::load(dir.path());
    saved.setup.as_mut().unwrap().venv_volume = venv.into();
    saved.save(dir.path()).unwrap();
    let (backend, _) = backend(dir.path().into(), Some(exe));
    let size = |usage: &StorageUsage, id: &str| usage.folders.iter().find(|f| f.id == id).unwrap().bytes;

    let before = backend.storage_usage().await.unwrap();
    println!("{before:?}");
    assert!(size(&before, "cache") >= 300_000);
    assert!(size(&before, "inputs") >= 200_000);
    assert!(size(&before, "preprocessors") >= 100_000);
    assert!(size(&before, "packages") >= 50_000);
    assert!(size(&before, "app") >= 600_000);

    let after = backend.clean_storage(vec!["cache".into(), "inputs".into(), "packages".into()]).await.unwrap();
    println!("{after:?}");
    assert!(size(&after, "cache") < 16_384);
    assert!(size(&after, "inputs") < 16_384);
    assert!(size(&after, "preprocessors") >= 100_000, "not asked for");
    assert!(size(&after, "packages") >= 50_000, "not removable");

    for args in [
        vec!["volume".to_string(), "rm".into(), plan::APP_VOLUME.into()],
        vec!["volume".into(), "rm".into(), venv.into()],
        vec!["image".into(), "rm".into(), plan::image_ref(&tag)],
    ] {
        process::run_quiet(&wslc, &args).await;
    }
}

/// Setup, start, a request to ComfyUI, stop, and removal, with a real wslc
/// (or a Docker-compatible CLI) given in LATENT_STUDIO_WSLC.
/// Optional: LATENT_STUDIO_MODELS (a ComfyUI-style models folder), LATENT_STUDIO_KEEP=1 to skip removal.
#[tokio::test]
#[ignore = "needs wslc or Docker, and downloads several GB"]
async fn full_lifecycle() {
    let wslc = process::find_wslc().expect("set LATENT_STUDIO_WSLC");
    let dir = tempfile::tempdir().unwrap();
    let (backend, phases) = backend(dir.path().into(), Some(wslc));
    let settings = BackendSettings {
        models_dir: std::env::var("LATENT_STUDIO_MODELS").ok(),
        gpu: false,
        torch: TorchVariant::Cpu,
        ..BackendSettings::default()
    };
    backend.save_settings(settings).unwrap();

    backend.setup().await.expect("setup");
    assert_eq!(backend.status().phase, Phase::Stopped);
    let saved = SavedBackend::load(dir.path());
    assert_eq!(saved.setup.unwrap().image_tag, plan::image_tag());

    // Setup again is a quick no-op: the image exists and the packages are installed
    backend.setup().await.expect("second setup");

    let url = backend.start().await.expect("start");
    assert_eq!(backend.status().phase, Phase::Running);
    let body = reqwest::get(format!("{url}/object_info/CheckpointLoaderSimple"))
        .await
        .unwrap()
        .text()
        .await
        .unwrap();
    println!("checkpoints: {body}");
    assert!(body.contains("ckpt_name"));
    assert!(dir.path().join("config/extra_model_paths.yaml").is_file());

    backend.stop().await.unwrap();
    assert_eq!(backend.status().phase, Phase::Stopped);
    assert!(reqwest::get(format!("{url}/system_stats")).await.is_err());

    // Starting twice in a row works (the old container is gone)
    backend.start().await.expect("restart");
    backend.shutdown().await;
    assert!(backend.shared.lock().unwrap().run.is_none());
    backend.set_status(backend.idle_status(String::new()));

    if std::env::var("LATENT_STUDIO_KEEP").is_err() {
        backend.remove().await.unwrap();
        assert_eq!(backend.status().phase, Phase::NeedsSetup);
    }
    println!("phases: {:?}", phases.lock().unwrap());
}
