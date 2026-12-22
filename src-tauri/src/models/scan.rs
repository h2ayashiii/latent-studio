//! Finding the model files in the models folder, and the files that other tools keep beside them.

use std::collections::HashMap;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use serde::Serialize;
use sha2::{Digest, Sha256};

use crate::backend::plan::model_folders;

/// ComfyUI's model file extensions, and .gguf that custom nodes load
const MODEL_EXTENSIONS: &[&str] = &["safetensors", "ckpt", "pt", "pt2", "pth", "bin", "pkl", "sft", "gguf"];
const PREVIEW_EXTENSIONS: &[&str] = &["png", "jpg", "jpeg", "webp", "gif"];

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SidecarFile {
    pub path: PathBuf,
    pub size: u64,
    /// Seconds since 1970
    pub modified: i64,
}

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
    pub preview: Option<SidecarFile>,
    /// Stability Matrix's `.cm-info.json` beside it
    pub cm_info: Option<SidecarFile>,
    /// `.civitai.info` beside it
    pub civitai_info: Option<SidecarFile>,
}

fn is_model_file(path: &Path) -> bool {
    let Some(ext) = path.extension().and_then(|e| e.to_str()) else { return false };
    MODEL_EXTENSIONS.iter().any(|m| m.eq_ignore_ascii_case(ext))
}

fn modified_secs(meta: &std::fs::Metadata) -> i64 {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map_or(0, |d| d.as_secs() as i64)
}

fn sidecar_from_path(path: PathBuf) -> Option<SidecarFile> {
    let meta = std::fs::metadata(&path).ok()?;
    meta.is_file().then(|| SidecarFile { path, size: meta.len(), modified: modified_secs(&meta) })
}

/// `name.preview.png` (Stability Matrix and others) or `name.png`, resolved from an in-memory directory listing.
fn find_preview_in_map(files: &HashMap<String, SidecarFile>, stem_lower: &str) -> Option<SidecarFile> {
    PREVIEW_EXTENSIONS
        .iter()
        .flat_map(|ext| [format!("{stem_lower}.preview.{ext}"), format!("{stem_lower}.{ext}")])
        .find_map(|name| files.get(&name).cloned())
}

fn find_preview_on_disk(dir: &Path, stem: &str) -> Option<SidecarFile> {
    PREVIEW_EXTENSIONS
        .iter()
        .flat_map(|ext| [format!("{stem}.preview.{ext}"), format!("{stem}.{ext}")])
        .find_map(|name| sidecar_from_path(dir.join(name)))
}

/// Inspects a single model file directly without scanning the whole models folder.
/// Refuses paths outside `models_dir`, hidden paths, or non-model files.
pub fn inspect_model_file(models_dir: &Path, target: &Path) -> Option<ModelFile> {
    if !is_model_file(target) {
        return None;
    }
    let file_canon = std::fs::canonicalize(target).ok()?;
    let meta = std::fs::metadata(target).ok()?;
    if !meta.is_file() {
        return None;
    }
    // Match against each canonicalized ComfyUI model subfolder so subfolder symlinks/junctions
    // and Windows case differences (e.g. `Checkpoints`) are accepted while paths outside remain blocked.
    let mut matched: Option<(&str, String)> = None;
    for (kind, folders) in model_folders() {
        if *kind == "configs" {
            continue;
        }
        for folder in *folders {
            let Ok(folder_canon) = std::fs::canonicalize(models_dir.join(folder)) else {
                continue;
            };
            if let Ok(rel) = file_canon.strip_prefix(&folder_canon) {
                if rel
                    .components()
                    .any(|c| c.as_os_str().to_string_lossy().starts_with('.'))
                {
                    return None;
                }
                let comfy_name = rel
                    .components()
                    .map(|c| c.as_os_str().to_string_lossy())
                    .collect::<Vec<_>>()
                    .join("/");
                matched = Some((*kind, comfy_name));
                break;
            }
        }
        if matched.is_some() {
            break;
        }
    }
    let (kind, comfy_name) = matched?;
    let stem = target.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
    let parent = target.parent()?;
    Some(ModelFile {
        kind: kind.to_string(),
        comfy_name,
        size: meta.len(),
        modified: modified_secs(&meta),
        preview: find_preview_on_disk(parent, &stem),
        cm_info: sidecar_from_path(parent.join(format!("{stem}.cm-info.json"))),
        civitai_info: sidecar_from_path(parent.join(format!("{stem}.civitai.info"))),
        path: target.to_path_buf(),
    })
}

/// Every model file under the models folder, by ComfyUI folder name
pub fn scan(models_dir: &Path) -> Vec<ModelFile> {
    let mut files = Vec::new();
    for (kind, folders) in model_folders() {
        if *kind == "configs" {
            continue;
        }
        for folder in *folders {
            let root = models_dir.join(folder);
            let mut visited = std::collections::HashSet::new();
            walk(&root, &root, kind, 0, true, &mut visited, &mut files);
        }
    }
    files.sort_by(|a, b| a.kind.cmp(&b.kind).then_with(|| a.comfy_name.to_lowercase().cmp(&b.comfy_name.to_lowercase())));
    files
}

const MAX_SCAN_DEPTH: usize = 32;

fn walk(
    root: &Path,
    dir: &Path,
    kind: &str,
    depth: usize,
    check_canon: bool,
    visited: &mut std::collections::HashSet<PathBuf>,
    files: &mut Vec<ModelFile>,
) {
    if depth > MAX_SCAN_DEPTH {
        return;
    }
    if check_canon {
        if let Ok(canon) = std::fs::canonicalize(dir) {
            if !visited.insert(canon) {
                return;
            }
        }
    }
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    let mut subdirs = Vec::new();
    let mut dir_files: HashMap<String, SidecarFile> = HashMap::new();
    let mut models = Vec::new();

    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        if name.starts_with('.') {
            continue;
        }
        let path = entry.path();
        let Ok(meta) = entry.metadata() else { continue };
        if meta.is_dir() {
            let is_link = entry.file_type().is_ok_and(|ft| ft.is_symlink());
            subdirs.push((path, is_link));
            continue;
        }
        if !meta.is_file() {
            continue;
        }
        let size = meta.len();
        let modified = modified_secs(&meta);
        if is_model_file(&path) {
            models.push((path, size, modified));
        } else {
            dir_files.insert(name.to_ascii_lowercase(), SidecarFile { path, size, modified });
        }
    }

    for (path, size, modified) in models {
        let stem_lower = path
            .file_stem()
            .map(|s| s.to_string_lossy().to_ascii_lowercase())
            .unwrap_or_default();
        let relative = path.strip_prefix(root).unwrap_or(&path);
        let comfy_name = relative
            .components()
            .map(|c| c.as_os_str().to_string_lossy())
            .collect::<Vec<_>>()
            .join("/");
        files.push(ModelFile {
            kind: kind.to_string(),
            comfy_name,
            size,
            modified,
            preview: find_preview_in_map(&dir_files, &stem_lower),
            cm_info: dir_files.get(&format!("{stem_lower}.cm-info.json")).cloned(),
            civitai_info: dir_files.get(&format!("{stem_lower}.civitai.info")).cloned(),
            path,
        });
    }

    for (subdir, is_link) in subdirs {
        walk(root, &subdir, kind, depth + 1, is_link, visited, files);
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
    fn scans_with_sidecars() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        touch(&root.join("checkpoints/SDXL/base.safetensors"), b"x");
        touch(&root.join("checkpoints/SDXL/base.preview.jpeg"), b"x");
        touch(&root.join("checkpoints/SDXL/base.cm-info.json"), b"{}");
        touch(&root.join("checkpoints/notes.txt"), b"x");
        touch(&root.join("checkpoints/.hidden/x.safetensors"), b"x");
        touch(&root.join("loras/detail.safetensors"), b"xy");
        touch(&root.join("loras/detail.png"), b"x");
        touch(&root.join("loras/style.safetensors"), b"x");
        touch(&root.join("loras/style.civitai.info"), b"{}");
        // Stability Matrix's folders are not read
        touch(&root.join("Lora/other.safetensors"), b"x");

        let files = scan(root);
        let names: Vec<(&str, &str)> = files.iter().map(|f| (f.kind.as_str(), f.comfy_name.as_str())).collect();
        assert_eq!(
            names,
            vec![("checkpoints", "SDXL/base.safetensors"), ("loras", "detail.safetensors"), ("loras", "style.safetensors")]
        );
        assert!(files[0].preview.as_ref().unwrap().path.ends_with("base.preview.jpeg"));
        assert!(files[0].cm_info.is_some());
        assert!(files[1].preview.as_ref().unwrap().path.ends_with("detail.png"));
        assert_eq!(files[1].size, 2);
        assert!(files[2].civitai_info.is_some());

        // Direct single-file inspection matches scan() and rejects outside/hidden paths
        let inspected = inspect_model_file(root, &root.join("checkpoints/SDXL/base.safetensors")).unwrap();
        assert_eq!(inspected.kind, "checkpoints");
        assert_eq!(inspected.comfy_name, "SDXL/base.safetensors");
        assert!(inspected.preview.as_ref().unwrap().path.ends_with("base.preview.jpeg"));
        assert!(inspect_model_file(root, &root.join("checkpoints/.hidden/x.safetensors")).is_none());
        assert!(inspect_model_file(root, &root.join("Lora/other.safetensors")).is_none());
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
