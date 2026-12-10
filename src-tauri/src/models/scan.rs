//! Finding the model files in the models folder, and the files that other tools keep beside them.

use std::io::Read;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use serde::Serialize;
use sha2::{Digest, Sha256};

use crate::backend::plan::model_folders;
use crate::backend::settings::ModelLayout;

/// ComfyUI's model file extensions, and .gguf that custom nodes load
const MODEL_EXTENSIONS: &[&str] = &["safetensors", "ckpt", "pt", "pt2", "pth", "bin", "pkl", "sft", "gguf"];
const PREVIEW_EXTENSIONS: &[&str] = &["png", "jpg", "jpeg", "webp", "gif"];

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ModelFile {
    /// ComfyUI's folder name: checkpoints, loras, vae, ...
    pub kind: String,
    /// The name ComfyUI lists it under: relative to its folder, with `/`
    pub comfy_name: String,
    pub path: PathBuf,
    pub size: u64,
    /// Seconds since 1970
    pub modified: i64,
    /// A preview image beside the model file
    pub preview: Option<PathBuf>,
    /// Stability Matrix's `.cm-info.json` beside it
    pub cm_info: Option<PathBuf>,
    /// `.civitai.info` beside it
    pub civitai_info: Option<PathBuf>,
}

fn is_model_file(path: &Path) -> bool {
    let Some(ext) = path.extension().and_then(|e| e.to_str()) else { return false };
    MODEL_EXTENSIONS.iter().any(|m| m.eq_ignore_ascii_case(ext))
}

fn existing(path: PathBuf) -> Option<PathBuf> {
    path.is_file().then_some(path)
}

/// `name.preview.png` (Stability Matrix and others) or `name.png`
fn find_preview(dir: &Path, stem: &str) -> Option<PathBuf> {
    PREVIEW_EXTENSIONS
        .iter()
        .flat_map(|ext| [format!("{stem}.preview.{ext}"), format!("{stem}.{ext}")])
        .find_map(|name| existing(dir.join(name)))
}

/// Every model file under the models folder, by ComfyUI folder name
pub fn scan(models_dir: &Path, layout: ModelLayout) -> Vec<ModelFile> {
    let mut files = Vec::new();
    for (kind, folders) in model_folders(layout) {
        if *kind == "configs" {
            continue;
        }
        for folder in *folders {
            let root = models_dir.join(folder);
            walk(&root, &root, kind, &mut files);
        }
    }
    files.sort_by(|a, b| a.kind.cmp(&b.kind).then_with(|| a.comfy_name.to_lowercase().cmp(&b.comfy_name.to_lowercase())));
    files
}

fn walk(root: &Path, dir: &Path, kind: &str, files: &mut Vec<ModelFile>) {
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    for entry in entries.flatten() {
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().into_owned();
        if name.starts_with('.') {
            continue;
        }
        let Ok(meta) = entry.metadata() else { continue };
        if meta.is_dir() {
            walk(root, &path, kind, files);
            continue;
        }
        if !is_model_file(&path) {
            continue;
        }
        let stem = path.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
        let parent = path.parent().unwrap_or(dir);
        let relative = path.strip_prefix(root).unwrap_or(&path);
        let comfy_name = relative
            .components()
            .map(|c| c.as_os_str().to_string_lossy())
            .collect::<Vec<_>>()
            .join("/");
        let modified = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map_or(0, |d| d.as_secs() as i64);
        files.push(ModelFile {
            kind: kind.to_string(),
            comfy_name,
            size: meta.len(),
            modified,
            preview: find_preview(parent, &stem),
            cm_info: existing(parent.join(format!("{stem}.cm-info.json"))),
            civitai_info: existing(parent.join(format!("{stem}.civitai.info"))),
            path,
        });
    }
}

/// SHA256 of a file, in lower-case hex. `progress` gets the bytes read so far; returning false cancels.
pub fn sha256_file(path: &Path, mut progress: impl FnMut(u64) -> bool) -> Result<String, String> {
    let mut file = std::fs::File::open(path).map_err(|e| format!("{}: {e}", path.display()))?;
    let mut hasher = Sha256::new();
    let mut buffer = vec![0u8; 4 << 20];
    let mut done = 0u64;
    loop {
        let read = file.read(&mut buffer).map_err(|e| e.to_string())?;
        if read == 0 {
            break;
        }
        hasher.update(&buffer[..read]);
        done += read as u64;
        if !progress(done) {
            return Err("Cancelled".into());
        }
    }
    Ok(format!("{:x}", hasher.finalize()))
}

/// Civitai's short hash (AutoV2): the first 10 characters of the SHA256
pub fn auto_v2(sha256: &str) -> String {
    sha256.chars().take(10).collect::<String>().to_uppercase()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn touch(path: &Path, content: &[u8]) {
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, content).unwrap();
    }

    #[test]
    fn scans_by_layout_with_sidecars() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        touch(&root.join("StableDiffusion/SDXL/base.safetensors"), b"x");
        touch(&root.join("StableDiffusion/SDXL/base.preview.jpeg"), b"x");
        touch(&root.join("StableDiffusion/SDXL/base.cm-info.json"), b"{}");
        touch(&root.join("StableDiffusion/notes.txt"), b"x");
        touch(&root.join("StableDiffusion/.hidden/x.safetensors"), b"x");
        touch(&root.join("Lora/detail.safetensors"), b"xy");
        touch(&root.join("Lora/detail.png"), b"x");
        touch(&root.join("LyCORIS/style.safetensors"), b"x");
        touch(&root.join("LyCORIS/style.civitai.info"), b"{}");

        let files = scan(root, ModelLayout::StabilityMatrix);
        let names: Vec<(&str, &str)> = files.iter().map(|f| (f.kind.as_str(), f.comfy_name.as_str())).collect();
        assert_eq!(
            names,
            vec![("checkpoints", "SDXL/base.safetensors"), ("loras", "detail.safetensors"), ("loras", "style.safetensors")]
        );
        assert!(files[0].preview.as_ref().unwrap().ends_with("base.preview.jpeg"));
        assert!(files[0].cm_info.is_some());
        assert!(files[1].preview.as_ref().unwrap().ends_with("detail.png"));
        assert_eq!(files[1].size, 2);
        assert!(files[2].civitai_info.is_some());

        // The ComfyUI layout reads other folders
        touch(&root.join("loras/a.safetensors"), b"x");
        let files = scan(root, ModelLayout::Comfyui);
        assert_eq!(files.len(), 1);
        assert_eq!(files[0].comfy_name, "a.safetensors");
    }

    #[test]
    fn hashes_files() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("m.safetensors");
        std::fs::write(&path, b"abc").unwrap();
        let hash = sha256_file(&path, |_| true).unwrap();
        assert_eq!(hash, "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
        assert_eq!(auto_v2(&hash), "BA7816BF8F");
        assert!(sha256_file(&path, |_| false).is_err());
    }
}
