//! What to run in wslc: the image, the names of containers and volumes, and the command lines.
//!
//! Pure functions only, so the commands can be checked by unit tests without wslc.
//! The wslc CLI is assumed to take Docker's arguments (`build`, `run`, `stop`, `rm -f`,
//! `volume rm`, `image inspect`, `image rm`, `image prune`, `builder prune`).

use std::path::Path;

use super::settings::{BackendSettings, ModelLayout, TorchVariant};

/// Prefix of every image, container and volume this app creates
pub const PREFIX: &str = "latent-studio";
pub const IMAGE_NAME: &str = "latent-studio-comfyui";
/// Label on the image, so that pruning old images only touches this app's
pub const IMAGE_LABEL: &str = "latent-studio=comfyui";
pub const RUN_CONTAINER: &str = "latent-studio-comfyui";
pub const SETUP_CONTAINER: &str = "latent-studio-setup";
/// ComfyUI source, its custom_nodes, input and user folders
pub const APP_VOLUME: &str = "latent-studio-app";
/// `~/.cache`: files that custom nodes download (Hugging Face and others)
pub const CACHE_VOLUME: &str = "latent-studio-cache";
/// pip's download cache during setup, removed when setup succeeds
pub const PIP_CACHE_VOLUME: &str = "latent-studio-pipcache";

pub const COMFYUI_REPOSITORY: &str = "https://github.com/Comfy-Org/ComfyUI";
/// Port ComfyUI listens on inside the container
pub const CONTAINER_PORT: u16 = 8188;

const BASE_IMAGE: &str = "nvidia/cuda:13.0.0-base-ubuntu24.04";

/// Python and build tools. The ComfyUI source and the venv are in volumes, not in the image.
pub fn dockerfile() -> String {
    format!(
        r#"FROM {BASE_IMAGE}
LABEL {IMAGE_LABEL}

# git: fetching ComfyUI
# libgl1, libglib2.0-0: opencv
# build-essential, python3-dev: Python packages built from source, triton
RUN export DEBIAN_FRONTEND=noninteractive \
 && apt-get update \
 && apt-get install -y --no-install-recommends \
    ca-certificates git python3 python3-venv python3-dev build-essential libgl1 libglib2.0-0 \
 && apt-get clean \
 && rm -rf /var/lib/apt/lists/* /tmp/* /root/.cache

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
  git -C /app checkout -f "$COMFYUI_VERSION"
else
  git clone --depth 1 --branch "$COMFYUI_VERSION" "$COMFYUI_REPOSITORY" /app
fi
mkdir -p /app/output
echo "== Python venv"
if [ ! -x /venv/bin/python ]; then
  python3 -m venv /venv
fi
/venv/bin/python -m pip install --upgrade pip
echo "== PyTorch ($TORCH_INDEX)"
/venv/bin/python -m pip install torch torchvision torchaudio --index-url "$TORCH_INDEX"
echo "== ComfyUI requirements"
/venv/bin/python -m pip install -r /app/requirements.txt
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
    args.extend(mount(CACHE_VOLUME, "/root/.cache"));
    args.extend(mount(PIP_CACHE_VOLUME, "/pipcache"));
    for (key, value) in [
        ("PIP_CACHE_DIR", "/pipcache"),
        ("PIP_DISABLE_PIP_VERSION_CHECK", "1"),
        ("COMFYUI_VERSION", settings.comfyui_version.as_str()),
        ("COMFYUI_REPOSITORY", COMFYUI_REPOSITORY),
        ("TORCH_INDEX", settings.torch.index_url()),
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
    args.extend(mount(CACHE_VOLUME, "/root/.cache"));
    args.extend(mount(&path_str(paths.config_dir), "/config"));
    args.extend(mount(&path_str(paths.output_dir), "/app/output"));
    if let Some(models) = settings.models_dir.as_deref().filter(|dir| !dir.is_empty()) {
        args.extend(mount(models, "/models"));
    }
    // Packages that custom nodes install at runtime do not grow the cache volume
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
    if settings.models_dir.as_deref().is_some_and(|dir| !dir.is_empty()) {
        args.extend(["--extra-model-paths-config".into(), "/config/extra_model_paths.yaml".into()]);
    }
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

/// Model folders for each ComfyUI folder name, relative to the models folder
pub fn model_folders(layout: ModelLayout) -> &'static [(&'static str, &'static [&'static str])] {
    match layout {
        // The Models folder of Stability Matrix
        ModelLayout::StabilityMatrix => &[
            ("checkpoints", &["StableDiffusion"]),
            ("diffusers", &["Diffusers"]),
            ("loras", &["Lora", "LyCORIS"]),
            ("text_encoders", &["TextEncoders"]),
            ("clip_vision", &["ClipVision"]),
            ("embeddings", &["Embeddings"]),
            ("vae", &["VAE"]),
            ("vae_approx", &["ApproxVAE"]),
            ("controlnet", &["ControlNet", "T2IAdapter"]),
            ("gligen", &["GLIGEN"]),
            ("upscale_models", &["ESRGAN", "RealESRGAN", "SwinIR"]),
            ("hypernetworks", &["Hypernetwork"]),
            ("diffusion_models", &["DiffusionModels"]),
            ("style_models", &["StyleModels"]),
        ],
        // ComfyUI's own models folder
        ModelLayout::Comfyui => &[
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
        ],
    }
}

/// `extra_model_paths.yaml` for the models folder mounted at /models
pub fn extra_model_paths(layout: ModelLayout) -> String {
    let mut yaml = String::from("# Written by Latent Studio. The models folder is mounted at /models.\nlatent_studio:\n    base_path: /models\n");
    for (name, folders) in model_folders(layout) {
        if folders.len() == 1 {
            yaml.push_str(&format!("    {name}: {}\n", folders[0]));
        } else {
            yaml.push_str(&format!("    {name}: |\n"));
            for folder in *folders {
                yaml.push_str(&format!("        {folder}\n"));
            }
        }
    }
    yaml
}

/// Commands that remove what setup no longer needs. Failures are only logged.
pub fn cleanup_after_setup(tag: &str, replaced: Option<(&str, &str)>) -> Vec<Vec<String>> {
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
    commands.push(vec!["image".into(), "prune".into(), "-f".into(), "--filter".into(), format!("label={IMAGE_LABEL}")]);
    commands.push(vec!["builder".into(), "prune".into(), "-f".into()]);
    commands
}

/// Commands that remove everything the backend created in wslc (not the host folders)
pub fn remove_all(tag: Option<&str>, venv: Option<&str>) -> Vec<Vec<String>> {
    let mut commands: Vec<Vec<String>> = vec![
        vec!["rm".into(), "-f".into(), RUN_CONTAINER.into()],
        vec!["rm".into(), "-f".into(), SETUP_CONTAINER.into()],
        vec!["volume".into(), "rm".into(), APP_VOLUME.into()],
        vec!["volume".into(), "rm".into(), CACHE_VOLUME.into()],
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
        let args = run_args(&settings(), "abc", &HostPaths { config_dir: &config, output_dir: &output });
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
    fn run_without_gpu_or_models() {
        let mut s = BackendSettings { gpu: false, port: 8190, ..BackendSettings::default() };
        s.extra_args = r#"--preview-method latent2rgb --output-directory "/app/my out""#.into();
        let config = PathBuf::from("/data/config");
        let args = run_args(&s, "abc", &HostPaths { config_dir: &config, output_dir: &config });
        let line = joined(&args);
        assert!(!line.contains("--gpus"));
        assert!(line.contains("-p 127.0.0.1:8190:8188"));
        assert!(!line.contains(":/models"));
        assert!(!line.contains("--extra-model-paths-config"));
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
        let yaml = extra_model_paths(ModelLayout::StabilityMatrix);
        assert!(yaml.contains("    base_path: /models\n"));
        assert!(yaml.contains("    checkpoints: StableDiffusion\n"));
        assert!(yaml.contains("    loras: |\n        Lora\n        LyCORIS\n"));
        let yaml = extra_model_paths(ModelLayout::Comfyui);
        assert!(yaml.contains("    checkpoints: checkpoints\n"));
        assert!(yaml.contains("    diffusion_models: |\n        diffusion_models\n        unet\n"));
    }

    #[test]
    fn cleanup_removes_replaced_image_and_venv() {
        let commands: Vec<String> = cleanup_after_setup("new", Some(("old", "latent-studio-venv-old-cu130")))
            .iter()
            .map(|c| joined(c))
            .collect();
        assert!(commands.contains(&"volume rm latent-studio-pipcache".to_string()));
        assert!(commands.contains(&"volume rm latent-studio-venv-old-cu130".to_string()));
        assert!(commands.contains(&"image rm latent-studio-comfyui:old".to_string()));
        assert!(commands.contains(&"image prune -f --filter label=latent-studio=comfyui".to_string()));
        let same: Vec<String> = cleanup_after_setup("new", None).iter().map(|c| joined(c)).collect();
        assert!(!same.iter().any(|c| c.starts_with("image rm")));
    }
}
