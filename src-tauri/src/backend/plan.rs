//! What to run in wslc: the image, the names of containers and volumes, and the command lines.
//!
//! Pure functions only, so the commands can be checked by unit tests without wslc.
//! The wslc CLI takes Docker's arguments (`build`, `run`, `exec`, `stop`, `rm -f`, `volume rm`,
//! `image inspect`, `image rm`, `image prune`); the app adds `--session latent-studio` to each.

use std::path::Path;

use super::settings::{BackendSettings, TorchVariant};

/// Prefix of every image, container and volume this app creates
pub const PREFIX: &str = "latent-studio";
pub const IMAGE_NAME: &str = "latent-studio-comfyui";
/// Label on the image, so that pruning old images only touches this app's
pub const IMAGE_LABEL: &str = "latent-studio=comfyui";
pub const RUN_CONTAINER: &str = "latent-studio-comfyui";
pub const SETUP_CONTAINER: &str = "latent-studio-setup";
/// ComfyUI source, its custom_nodes, input and user folders, and `.cache` (`~/.cache` links there:
/// files that custom nodes download, from Hugging Face and others)
pub const APP_VOLUME: &str = "latent-studio-app";
/// `~/.cache` had a volume of its own before it moved into the app volume; removed with the old setup
pub const LEGACY_CACHE_VOLUME: &str = "latent-studio-cache";
/// Temporary container that reads or frees space in the volumes
pub const STORAGE_CONTAINER: &str = "latent-studio-storage";
/// pip's download cache during setup, removed when setup succeeds
pub const PIP_CACHE_VOLUME: &str = "latent-studio-pipcache";

pub const COMFYUI_REPOSITORY: &str = "https://github.com/Comfy-Org/ComfyUI";
/// Port ComfyUI listens on inside the container
pub const CONTAINER_PORT: u16 = 8188;

pub const BASE_IMAGE: &str = "nvidia/cuda:13.0.0-base-ubuntu24.04";

/// Python and build tools. The ComfyUI source and the venv are in volumes, not in the image.
pub fn dockerfile() -> String {
    format!(
        r#"FROM {BASE_IMAGE}
LABEL {IMAGE_LABEL}

# git: fetching ComfyUI
# libgl1, libglib2.0-0: opencv
# build-essential, python3-dev: Python packages built from source, triton
# ~/.cache links into the app volume, so downloads by custom nodes stay there (and can be removed)
RUN export DEBIAN_FRONTEND=noninteractive \
 && apt-get update \
 && apt-get install -y --no-install-recommends \
    ca-certificates git python3 python3-venv python3-dev build-essential libgl1 libglib2.0-0 \
 && apt-get clean \
 && rm -rf /var/lib/apt/lists/* /var/log/apt /var/log/dpkg.log /tmp/* /root/.cache \
 && ln -s /app/.cache /root/.cache

WORKDIR /app
EXPOSE {CONTAINER_PORT}
# ComfyUI runs as PID 1, which ignores SIGTERM; Python handles SIGINT
STOPSIGNAL SIGINT
"#
    )
}

/// Tag of the image built from the current Dockerfile: a change to it means a new image and venv
pub fn image_tag() -> String {
    let hash = fnv1a64(dockerfile().as_bytes());
    format!("{hash:016x}")[..12].to_string()
}

pub fn image_ref(tag: &str) -> String {
    format!("{IMAGE_NAME}:{tag}")
}

/// The venv depends on the image's Python and on the PyTorch build, so both are in its name
pub fn venv_volume(tag: &str, torch: TorchVariant) -> String {
    format!("{PREFIX}-venv-{tag}-{}", torch.as_str())
}

/// Stable 64-bit FNV-1a, so the tag does not change between Rust versions
fn fnv1a64(bytes: &[u8]) -> u64 {
    let mut hash: u64 = 0xcbf29ce484222325;
    for byte in bytes {
        hash ^= u64::from(*byte);
        hash = hash.wrapping_mul(0x100000001b3);
    }
    hash
}

/// Shell script run in the setup container: fetch ComfyUI, create the venv, install the packages.
/// Values come from environment variables, so nothing from the settings is pasted into the script.
pub const SETUP_SCRIPT: &str = r#"set -eu
echo "== ComfyUI $COMFYUI_VERSION"
if [ -d /app/.git ]; then
  git -C /app fetch --depth 1 origin tag "$COMFYUI_VERSION"
  git -C /app checkout -f "refs/tags/$COMFYUI_VERSION"
else
  git clone --depth 1 --branch "$COMFYUI_VERSION" -- "$COMFYUI_REPOSITORY" /app
fi
mkdir -p /app/output /app/.cache
echo "== Python venv"
if [ ! -x /venv/bin/python ]; then
  python3 -m venv /venv
fi
/venv/bin/python -m pip install --upgrade pip
echo "== PyTorch ($TORCH_INDEX)"
/venv/bin/python -m pip install torch torchvision torchaudio --index-url "$TORCH_INDEX"
echo "== ComfyUI requirements"
/venv/bin/python -m pip install -r /app/requirements.txt
mkdir -p /app/custom_nodes
echo "$CUSTOM_NODES" | while read -r name url commit; do
  [ -n "$name" ] || continue
  dir="/app/custom_nodes/$name"
  echo "== Custom node $name ($commit)"
  if [ "$(git -C "$dir" rev-parse HEAD 2>/dev/null || true)" != "$commit" ]; then
    rm -rf "$dir"
    git init -q "$dir"
    git -C "$dir" remote add origin "$url"
    git -C "$dir" fetch -q --depth 1 origin "$commit"
    git -C "$dir" checkout -q FETCH_HEAD
  fi
  if [ -f "$dir/requirements.txt" ]; then
    /venv/bin/python -m pip install -r "$dir/requirements.txt"
  fi
done
echo "== Cleaning up caches"
# pip and uv write to /pipcache (removed after setup); this catches tools that ignore those settings
rm -rf /root/.cache/pip /root/.cache/uv
echo "== Done"
"#;

/// A volume or a host folder mounted into the container
pub fn mount(source: &str, target: &str) -> [String; 2] {
    ["-v".into(), format!("{source}:{target}")]
}

/// Host folders the app owns, under its data folder
pub struct HostPaths<'a> {
    /// `extra_model_paths.yaml`, mounted at /config
    pub config_dir: &'a Path,
    /// ComfyUI's output folder, mounted at /app/output
    pub output_dir: &'a Path,
    /// The models folder, mounted at /models
    pub models_dir: &'a Path,
}

fn path_str(path: &Path) -> String {
    path.to_string_lossy().into_owned()
}

/// `wslc build -t <image> <context>`
pub fn build_args(tag: &str, context_dir: &Path) -> Vec<String> {
    vec!["build".into(), "-t".into(), image_ref(tag), path_str(context_dir)]
}

/// Setup in a temporary container: ComfyUI into the app volume, packages into the venv volume
pub fn setup_args(settings: &BackendSettings, tag: &str) -> Vec<String> {
    let mut args: Vec<String> = vec!["run".into(), "--rm".into(), "--name".into(), SETUP_CONTAINER.into()];
    args.extend(mount(APP_VOLUME, "/app"));
    args.extend(mount(&venv_volume(tag, settings.torch), "/venv"));
    args.extend(mount(PIP_CACHE_VOLUME, "/pipcache"));
    for (key, value) in [
        ("PIP_CACHE_DIR", "/pipcache"),
        ("UV_CACHE_DIR", "/pipcache/uv"),
        ("PIP_DISABLE_PIP_VERSION_CHECK", "1"),
        ("COMFYUI_VERSION", settings.comfyui_version.as_str()),
        ("COMFYUI_REPOSITORY", COMFYUI_REPOSITORY),
        ("TORCH_INDEX", settings.torch.index_url()),
        ("CUSTOM_NODES", custom_nodes_spec().as_str()),
    ] {
        args.push("-e".into());
        args.push(format!("{key}={value}"));
    }
    args.extend(["-w".into(), "/".into(), image_ref(tag), "bash".into(), "-c".into(), SETUP_SCRIPT.into()]);
    args
}

/// ComfyUI in the foreground, published on 127.0.0.1 only
pub fn run_args(settings: &BackendSettings, tag: &str, paths: &HostPaths) -> Vec<String> {
    let mut args: Vec<String> = vec!["run".into(), "--rm".into(), "--name".into(), RUN_CONTAINER.into()];
    if settings.gpu {
        args.extend(["--gpus".into(), "all".into()]);
    }
    args.extend(["-p".into(), format!("127.0.0.1:{}:{CONTAINER_PORT}", settings.port)]);
    args.extend(mount(APP_VOLUME, "/app"));
    args.extend(mount(&venv_volume(tag, settings.torch), "/venv"));
    args.extend(mount(&path_str(paths.config_dir), "/config"));
    args.extend(mount(&path_str(paths.output_dir), "/app/output"));
    args.extend(mount(&path_str(paths.models_dir), "/models"));
    // Packages that custom nodes install at runtime do not grow the cache in the app volume
    for (key, value) in [("PIP_CACHE_DIR", "/tmp/pip-cache"), ("UV_CACHE_DIR", "/tmp/uv-cache")] {
        args.push("-e".into());
        args.push(format!("{key}={value}"));
    }
    args.extend(["-w".into(), "/app".into(), image_ref(tag)]);
    args.extend(comfyui_args(settings));
    args
}

/// The ComfyUI command line inside the container
pub fn comfyui_args(settings: &BackendSettings) -> Vec<String> {
    let mut args: Vec<String> = vec![
        "/venv/bin/python".into(),
        "main.py".into(),
        "--listen".into(),
        "0.0.0.0".into(),
        "--port".into(),
        CONTAINER_PORT.to_string(),
    ];
    args.extend(["--extra-model-paths-config".into(), "/config/extra_model_paths.yaml".into()]);
    if !settings.gpu {
        args.push("--cpu".into());
    }
    let extra = split_args(&settings.extra_args);
    if !extra.iter().any(|arg| arg == "--preview-method") {
        args.extend(["--preview-method".into(), "auto".into()]);
    }
    args.extend(extra);
    args
}

/// Splits extra arguments on whitespace, keeping text in double quotes together
pub fn split_args(text: &str) -> Vec<String> {
    let mut args = Vec::new();
    let mut current = String::new();
    let mut quoted = false;
    let mut has_arg = false;
    for c in text.chars() {
        match c {
            '"' => {
                quoted = !quoted;
                has_arg = true;
            }
            c if c.is_whitespace() && !quoted => {
                if has_arg {
                    args.push(std::mem::take(&mut current));
                    has_arg = false;
                }
            }
            c => {
                current.push(c);
                has_arg = true;
            }
        }
    }
    if has_arg {
        args.push(current);
    }
    args
}

/// Model folders for each ComfyUI folder name, relative to the models folder (ComfyUI's own
/// layout: checkpoints, loras, vae, ...)
pub fn model_folders() -> &'static [(&'static str, &'static [&'static str])] {
    &[
        ("checkpoints", &["checkpoints"]),
        ("configs", &["configs"]),
        ("diffusers", &["diffusers"]),
        ("loras", &["loras"]),
        ("text_encoders", &["text_encoders", "clip"]),
        ("clip_vision", &["clip_vision"]),
        ("embeddings", &["embeddings"]),
        ("vae", &["vae"]),
        ("vae_approx", &["vae_approx"]),
        ("controlnet", &["controlnet", "t2i_adapter"]),
        ("gligen", &["gligen"]),
        ("upscale_models", &["upscale_models"]),
        ("latent_upscale_models", &["latent_upscale_models"]),
        ("hypernetworks", &["hypernetworks"]),
        ("diffusion_models", &["diffusion_models", "unet"]),
        ("style_models", &["style_models"]),
        ("photomaker", &["photomaker"]),
        ("model_patches", &["model_patches"]),
        ("ipadapter", &["ipadapter"]),
        ("ultralytics", &["ultralytics"]),
        ("sams", &["sams"]),
    ]
}

/// Folders that only ComfyUI needs to be told about: Impact Subpack lists `bbox/` and `segm/` models
/// from these keys. The model browser does not scan them, as they are inside `ultralytics`.
const CONFIG_ONLY_FOLDERS: [(&str, &str); 3] =
    [("ultralytics_bbox", "ultralytics/bbox"), ("ultralytics_segm", "ultralytics/segm"), ("layer_model", "layer_model")];

/// Creates the usual subfolders in a models folder (for the default folder, which the app makes)
pub fn create_model_folders(dir: &Path) -> Result<(), String> {
    let main = model_folders().iter().map(|(_, folders)| folders[0]);
    let extra = CONFIG_ONLY_FOLDERS.iter().map(|(_, folder)| *folder);
    for folder in main.chain(extra) {
        std::fs::create_dir_all(dir.join(folder)).map_err(|e| format!("Cannot create {}: {e}", dir.join(folder).display()))?;
    }
    Ok(())
}

/// Custom nodes the setup installs: folder name, repository, commit. Pinned, so a setup gets the
/// versions the app was checked with. Their own licenses apply; the app only uses their nodes.
pub const CUSTOM_NODES: &[(&str, &str, &str)] = &[
    (
        "comfyui_controlnet_aux",
        "https://github.com/Fannovel16/comfyui_controlnet_aux",
        "c2655d2970d810d8a3d71deed204cdf416b66132",
    ),
    (
        "ComfyUI_IPAdapter_plus",
        "https://github.com/cubiq/ComfyUI_IPAdapter_plus",
        "a0f451a5113cf9becb0847b92884cb10cbdec0ef",
    ),
    (
        "ComfyUI-Impact-Pack",
        "https://github.com/ltdrdata/ComfyUI-Impact-Pack",
        "18ca64f861968d805aadb918fb6fc46c4ea653c5",
    ),
    (
        "ComfyUI-Impact-Subpack",
        "https://github.com/ltdrdata/ComfyUI-Impact-Subpack",
        "b4bf952cde06df01eb3deff27d6dc6a9fc9d464a",
    ),
    (
        "ComfyUI-layerdiffuse",
        "https://github.com/huchenlei/ComfyUI-layerdiffuse",
        "b4f6a9e024064a4489f774a8b91049ce0b606ea3",
    ),
];

/// `name url commit` per line, for the setup script
pub fn custom_nodes_spec() -> String {
    CUSTOM_NODES.iter().map(|(name, url, commit)| format!("{name} {url} {commit}\n")).collect()
}

/// Changes when the list of custom nodes changes, so the setup runs again
pub fn custom_nodes_fingerprint() -> String {
    format!("{:016x}", fnv1a64(custom_nodes_spec().as_bytes()))
}

/// `extra_model_paths.yaml` for the models folder mounted at /models
pub fn extra_model_paths() -> String {
    let mut yaml = String::from("# Written by Latent Studio. The models folder is mounted at /models.\nlatent_studio:\n    base_path: /models\n");
    for (name, folders) in model_folders() {
        if folders.len() == 1 {
            yaml.push_str(&format!("    {name}: {}\n", folders[0]));
        } else {
            yaml.push_str(&format!("    {name}: |\n"));
            for folder in *folders {
                yaml.push_str(&format!("        {folder}\n"));
            }
        }
    }
    for (name, folder) in CONFIG_ONLY_FOLDERS {
        yaml.push_str(&format!("    {name}: {folder}\n"));
    }
    yaml
}

/// Commands that remove what setup no longer needs. Failures are only logged.
/// `own_session`: wslc runs in the app's own session, where the build cache is only this app's.
pub fn cleanup_after_setup(tag: &str, replaced: Option<(&str, &str)>, own_session: bool) -> Vec<Vec<String>> {
    let mut commands: Vec<Vec<String>> = vec![
        vec!["rm".into(), "-f".into(), SETUP_CONTAINER.into()],
        vec!["volume".into(), "rm".into(), PIP_CACHE_VOLUME.into()],
    ];
    if let Some((old_tag, old_venv)) = replaced {
        if !old_venv.is_empty() {
            commands.push(vec!["volume".into(), "rm".into(), old_venv.into()]);
        }
        if old_tag != tag && !old_tag.is_empty() {
            commands.push(vec!["image".into(), "rm".into(), image_ref(old_tag)]);
        }
    }
    // The base image is only needed to build. Our image shares its layers, so this frees nothing now,
    // but an old base does not stay behind once the Dockerfile moves to another one.
    commands.push(vec!["image".into(), "rm".into(), BASE_IMAGE.into()]);
    commands.push(vec!["image".into(), "prune".into(), "-f".into(), "--filter".into(), format!("label={IMAGE_LABEL}")]);
    // The build cache (BuildKit in the session's VM). wslc has no `builder prune`; Docker in the VM has.
    if own_session {
        commands.push(["system", "session", "run", "/usr/bin/docker", "builder", "prune", "-a", "-f"].map(String::from).to_vec());
    }
    commands
}

/// Commands after a failed or cancelled setup: the setup container, the pip download cache, and the venv
/// when it was a new one (not the venv of the installed backend, which still runs). The image is kept:
/// building it again is the slow part of a retry that downloads little.
pub fn cleanup_after_failed_setup(new_venv: &str, installed_venv: Option<&str>) -> Vec<Vec<String>> {
    let mut commands: Vec<Vec<String>> = vec![
        vec!["rm".into(), "-f".into(), SETUP_CONTAINER.into()],
        vec!["volume".into(), "rm".into(), PIP_CACHE_VOLUME.into()],
    ];
    if installed_venv != Some(new_venv) {
        commands.push(vec!["volume".into(), "rm".into(), new_venv.into()]);
    }
    commands
}

/// Commands that remove everything the backend created in wslc (not the host folders)
pub fn remove_all(tag: Option<&str>, venv: Option<&str>) -> Vec<Vec<String>> {
    let mut commands: Vec<Vec<String>> = vec![
        vec!["rm".into(), "-f".into(), RUN_CONTAINER.into()],
        vec!["rm".into(), "-f".into(), SETUP_CONTAINER.into()],
        vec!["rm".into(), "-f".into(), STORAGE_CONTAINER.into()],
        vec!["volume".into(), "rm".into(), APP_VOLUME.into()],
        vec!["volume".into(), "rm".into(), LEGACY_CACHE_VOLUME.into()],
        vec!["volume".into(), "rm".into(), PIP_CACHE_VOLUME.into()],
    ];
    if let Some(venv) = venv {
        commands.push(vec!["volume".into(), "rm".into(), venv.into()]);
    }
    if let Some(tag) = tag {
        commands.push(vec!["image".into(), "rm".into(), image_ref(tag)]);
    }
    commands.push(vec!["image".into(), "prune".into(), "-f".into(), "--filter".into(), format!("label={IMAGE_LABEL}")]);
    commands
}

/// Folders in the volumes whose size the backend window shows. `removable`: what is in them is
/// downloaded or sent again when needed, so it can be deleted.
pub struct StorageFolder {
    pub id: &'static str,
    pub path: &'static str,
    pub removable: bool,
}

pub const STORAGE_FOLDERS: &[StorageFolder] = &[
    // Everything in the app volume: ComfyUI, the extra nodes, and the folders below
    StorageFolder { id: "app", path: "/app", removable: false },
    // ~/.cache: downloads by custom nodes (Hugging Face and others)
    StorageFolder { id: "cache", path: "/app/.cache", removable: true },
    // Images the app uploads for Image to Image, ControlNet and IPAdapter (sent again with each generation)
    StorageFolder { id: "inputs", path: "/app/input/latent-studio", removable: true },
    // ControlNet preprocessor models that comfyui_controlnet_aux downloads ("./ckpts" by default)
    StorageFolder { id: "preprocessors", path: "/app/custom_nodes/comfyui_controlnet_aux/ckpts", removable: true },
    // The venv volume: PyTorch and the other packages
    StorageFolder { id: "packages", path: "/venv", removable: false },
];

/// Prints `<KiB> <path>` for each folder given; `-x` stays in the volume (not the output folder mounted in it)
const USAGE_SCRIPT: &str = r#"for p in "$@"; do
  if [ -d "$p" ]; then echo "$(du -skx "$p" 2>/dev/null | cut -f1) $p"; else echo "0 $p"; fi
done"#;

/// Deletes what is in each folder given, keeping the folder
const CLEAN_SCRIPT: &str = r#"for p in "$@"; do
  if [ -d "$p" ]; then find "$p" -mindepth 1 -delete; echo "Emptied $p"; fi
done"#;

fn storage_paths() -> impl Iterator<Item = String> {
    STORAGE_FOLDERS.iter().map(|f| f.path.to_string())
}

/// Sizes, read in the running ComfyUI container
pub fn usage_exec_args() -> Vec<String> {
    let mut args: Vec<String> = ["exec", RUN_CONTAINER, "sh", "-c", USAGE_SCRIPT, "sh"].map(String::from).to_vec();
    args.extend(storage_paths());
    args
}

/// Sizes, read in a temporary container while ComfyUI is stopped
pub fn usage_run_args(tag: &str, venv: &str) -> Vec<String> {
    let mut args: Vec<String> = vec!["run".into(), "--rm".into(), "--name".into(), STORAGE_CONTAINER.into()];
    args.extend(mount(APP_VOLUME, "/app"));
    args.extend(mount(venv, "/venv"));
    args.extend(["-w".into(), "/".into(), image_ref(tag), "sh".into(), "-c".into(), USAGE_SCRIPT.into(), "sh".into()]);
    args.extend(storage_paths());
    args
}

/// Empties the removable folders among `ids` in a temporary container (ComfyUI must be stopped).
/// None when no id names a removable folder.
pub fn clean_args(tag: &str, ids: &[String]) -> Option<Vec<String>> {
    let paths: Vec<String> = STORAGE_FOLDERS
        .iter()
        .filter(|f| f.removable && ids.iter().any(|id| id == f.id))
        .map(|f| f.path.to_string())
        .collect();
    if paths.is_empty() {
        return None;
    }
    let mut args: Vec<String> = vec!["run".into(), "--rm".into(), "--name".into(), STORAGE_CONTAINER.into()];
    args.extend(mount(APP_VOLUME, "/app"));
    args.extend(["-w".into(), "/".into(), image_ref(tag), "sh".into(), "-c".into(), CLEAN_SCRIPT.into(), "sh".into()]);
    args.extend(paths);
    Some(args)
}

/// `<KiB> <path>` lines → bytes by folder id
pub fn parse_usage(text: &str) -> Vec<(&'static str, u64)> {
    text.lines()
        .filter_map(|line| {
            let (kib, path) = line.trim().split_once(' ')?;
            let folder = STORAGE_FOLDERS.iter().find(|f| f.path == path.trim())?;
            Some((folder.id, kib.parse::<u64>().ok()? * 1024))
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn settings() -> BackendSettings {
        BackendSettings {
            models_dir: Some(r"D:\Models".into()),
            ..BackendSettings::default()
        }
    }

    fn joined(args: &[String]) -> String {
        args.join(" ")
    }

    #[test]
    fn image_tag_is_stable_and_short() {
        assert_eq!(image_tag(), image_tag());
        assert_eq!(image_tag().len(), 12);
        assert!(dockerfile().contains(&format!("LABEL {IMAGE_LABEL}")));
    }

    #[test]
    fn run_publishes_on_loopback_and_mounts_everything() {
        let config = PathBuf::from(r"C:\Data\config");
        let output = PathBuf::from(r"C:\Data\output");
        let models = PathBuf::from(r"D:\Models");
        let args = run_args(&settings(), "abc", &HostPaths { config_dir: &config, output_dir: &output, models_dir: &models });
        let line = joined(&args);
        assert!(line.starts_with("run --rm --name latent-studio-comfyui --gpus all -p 127.0.0.1:8188:8188"));
        assert!(line.contains(r"-v D:\Models:/models"));
        assert!(line.contains(r"-v C:\Data\config:/config"));
        assert!(line.contains(r"-v C:\Data\output:/app/output"));
        assert!(line.contains("-v latent-studio-venv-abc-cu130:/venv"));
        assert!(line.contains("latent-studio-comfyui:abc /venv/bin/python main.py --listen 0.0.0.0 --port 8188"));
        assert!(line.contains("--extra-model-paths-config /config/extra_model_paths.yaml"));
        assert!(line.ends_with("--preview-method auto"));
        assert!(!line.contains("--cpu"));
    }

    #[test]
    fn run_without_gpu() {
        let mut s = BackendSettings { gpu: false, port: 8190, ..BackendSettings::default() };
        s.extra_args = r#"--preview-method latent2rgb --output-directory "/app/my out""#.into();
        let config = PathBuf::from("/data/config");
        let args = run_args(&s, "abc", &HostPaths { config_dir: &config, output_dir: &config, models_dir: &config });
        let line = joined(&args);
        assert!(!line.contains("--gpus"));
        assert!(line.contains("-p 127.0.0.1:8190:8188"));
        assert!(line.contains("--cpu"));
        assert!(!line.contains("--preview-method auto"));
        assert!(args.contains(&"/app/my out".to_string()));
    }

    #[test]
    fn setup_passes_values_as_environment() {
        let args = setup_args(&settings(), "abc");
        let line = joined(&args);
        assert!(line.contains("-e COMFYUI_VERSION=v0.48.1"));
        assert!(line.contains("-e TORCH_INDEX=https://download.pytorch.org/whl/cu130"));
        assert!(line.contains("-v latent-studio-pipcache:/pipcache"));
        assert!(line.contains("-e CUSTOM_NODES=comfyui_controlnet_aux https://github.com/Fannovel16/comfyui_controlnet_aux c2655d2"));
        assert_eq!(args[args.len() - 3..args.len() - 1], ["bash".to_string(), "-c".to_string()]);
        assert_eq!(args.last().unwrap(), SETUP_SCRIPT);
    }

    #[test]
    fn split_args_handles_quotes() {
        assert_eq!(split_args("  --a 1  --b \"x y\" \"\" "), vec!["--a", "1", "--b", "x y", ""]);
        assert!(split_args("   ").is_empty());
    }

    #[test]
    fn extra_model_paths_lists_folders() {
        let yaml = extra_model_paths();
        assert!(yaml.contains("    base_path: /models\n"));
        assert!(yaml.contains("    checkpoints: checkpoints\n"));
        assert!(yaml.contains("    diffusion_models: |\n        diffusion_models\n        unet\n"));
        assert!(yaml.contains("    ultralytics_bbox: ultralytics/bbox\n"));
    }

    #[test]
    fn creates_model_folders() {
        let dir = tempfile::tempdir().unwrap();
        create_model_folders(dir.path()).unwrap();
        for folder in ["checkpoints", "loras", "vae", "embeddings", "ultralytics/bbox", "ultralytics/segm", "ipadapter"] {
            assert!(dir.path().join(folder).is_dir(), "{folder}");
        }
        // Again: nothing changes
        create_model_folders(dir.path()).unwrap();
    }

    #[test]
    fn custom_nodes_are_pinned() {
        for (name, url, commit) in CUSTOM_NODES {
            assert!(!name.contains(' ') && url.starts_with("https://github.com/"));
            assert_eq!(commit.len(), 40);
        }
        assert_eq!(custom_nodes_spec().lines().count(), CUSTOM_NODES.len());
        assert_eq!(custom_nodes_fingerprint().len(), 16);
    }

    #[test]
    fn cleanup_removes_replaced_image_and_venv() {
        let commands: Vec<String> = cleanup_after_setup("new", Some(("old", "latent-studio-venv-old-cu130")), true)
            .iter()
            .map(|c| joined(c))
            .collect();
        assert!(commands.contains(&"volume rm latent-studio-pipcache".to_string()));
        assert!(commands.contains(&"volume rm latent-studio-venv-old-cu130".to_string()));
        assert!(commands.contains(&"image rm latent-studio-comfyui:old".to_string()));
        assert!(commands.contains(&"image prune -f --filter label=latent-studio=comfyui".to_string()));
        assert!(commands.contains(&format!("image rm {BASE_IMAGE}")));
        assert!(commands.contains(&"system session run /usr/bin/docker builder prune -a -f".to_string()));
        let same: Vec<String> = cleanup_after_setup("new", None, false).iter().map(|c| joined(c)).collect();
        assert!(!same.iter().any(|c| c.starts_with("image rm latent-studio")));
        // Without a session of its own (Docker in tests): no build cache pruning in someone else's VM
        assert!(!same.iter().any(|c| c.contains("builder")));
    }

    #[test]
    fn cache_lives_in_the_app_volume() {
        assert!(dockerfile().contains("ln -s /app/.cache /root/.cache"));
        assert!(SETUP_SCRIPT.contains("mkdir -p /app/output /app/.cache"));
        let config = PathBuf::from(r"C:\Data\config");
        let run = joined(&run_args(&settings(), "abc", &HostPaths { config_dir: &config, output_dir: &config, models_dir: &config }));
        let setup = joined(&setup_args(&settings(), "abc"));
        for line in [run, setup] {
            assert!(!line.contains(LEGACY_CACHE_VOLUME), "{line}");
            assert!(!line.contains(":/root/.cache"), "{line}");
        }
        // The old cache volume goes with the rest
        let all: Vec<String> = remove_all(Some("t"), Some("v")).iter().map(|c| joined(c)).collect();
        assert!(all.contains(&"volume rm latent-studio-cache".to_string()));
        assert!(all.contains(&"volume rm latent-studio-app".to_string()));
    }

    #[test]
    fn storage_commands() {
        let exec = usage_exec_args();
        assert_eq!(exec[..4], ["exec", RUN_CONTAINER, "sh", "-c"].map(String::from));
        assert!(exec.ends_with(&STORAGE_FOLDERS.iter().map(|f| f.path.to_string()).collect::<Vec<_>>()));
        let run = joined(&usage_run_args("abc", "venv-x"));
        assert!(run.starts_with("run --rm --name latent-studio-storage -v latent-studio-app:/app -v venv-x:/venv -w / latent-studio-comfyui:abc sh -c"));

        // Only removable folders are emptied, whatever is asked
        let ids: Vec<String> = ["cache", "packages", "app", "../etc", "preprocessors"].map(String::from).to_vec();
        let clean = clean_args("abc", &ids).unwrap();
        assert!(!joined(&clean).contains("/venv"));
        assert_eq!(clean[clean.len() - 2..], ["/app/.cache", "/app/custom_nodes/comfyui_controlnet_aux/ckpts"].map(String::from));
        assert!(clean_args("abc", &["packages".to_string()]).is_none());

        let sizes = parse_usage("120 /app\n4 /app/.cache\nnoise\n0 /app/input/latent-studio\n7 /etc\n");
        assert_eq!(sizes, vec![("app", 120 * 1024), ("cache", 4096), ("inputs", 0)]);
    }

    /// The scripts themselves, on folders here
    #[cfg(unix)]
    #[test]
    fn storage_scripts_measure_and_empty_folders() {
        let dir = tempfile::tempdir().unwrap();
        let full = dir.path().join("full");
        std::fs::create_dir_all(full.join("sub")).unwrap();
        std::fs::write(full.join("sub/a.bin"), vec![1u8; 64 * 1024]).unwrap();
        std::fs::write(full.join(".hidden"), "x").unwrap();
        let missing = dir.path().join("missing");
        let run = |script: &str| {
            let output = std::process::Command::new("sh")
                .args(["-c", script, "sh"])
                .arg(&full)
                .arg(&missing)
                .output()
                .unwrap();
            String::from_utf8(output.stdout).unwrap()
        };
        let usage = run(USAGE_SCRIPT);
        let lines: Vec<&str> = usage.lines().collect();
        let kib: u64 = lines[0].split_once(' ').unwrap().0.parse().unwrap();
        assert!(kib >= 64, "{usage}");
        assert_eq!(lines[1], format!("0 {}", missing.display()));

        run(CLEAN_SCRIPT);
        assert!(full.is_dir(), "the folder stays");
        assert_eq!(std::fs::read_dir(&full).unwrap().count(), 0);
        assert!(!missing.exists());
    }

    #[test]
    fn failed_setup_removes_only_a_new_venv() {
        let new: Vec<String> = cleanup_after_failed_setup("venv-b", Some("venv-a")).iter().map(|c| joined(c)).collect();
        assert_eq!(new, ["rm -f latent-studio-setup", "volume rm latent-studio-pipcache", "volume rm venv-b"]);
        let first: Vec<String> = cleanup_after_failed_setup("venv-b", None).iter().map(|c| joined(c)).collect();
        assert!(first.contains(&"volume rm venv-b".to_string()));
        let installed: Vec<String> =
            cleanup_after_failed_setup("venv-a", Some("venv-a")).iter().map(|c| joined(c)).collect();
        assert!(!installed.iter().any(|c| c.contains("venv-a")));
    }
}
