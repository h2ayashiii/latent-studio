//! Where generated images go: ComfyUI's output folder, which is also the gallery.
//!
//! The default is `<Documents>/LatentStudio/Image`. The user can choose another folder; the choice is kept in
//! `<app data>/output.json`. The backend mounts the folder when it starts ComfyUI, so a change
//! takes effect for the app's own ComfyUI after it restarts.

use std::path::{Path, PathBuf};
use std::sync::RwLock;

use serde::{Deserialize, Serialize};

#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Saved {
    /// Absolute path; empty or missing means the default
    #[serde(default)]
    path: String,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OutputInfo {
    pub path: String,
    pub default_path: String,
    pub is_default: bool,
}

pub struct OutputHandle(pub std::sync::Arc<OutputDir>);

pub struct OutputDir {
    default: PathBuf,
    file: PathBuf,
    current: RwLock<PathBuf>,
}

/// Checks a folder chosen as the output folder, creating it if needed
pub fn check(path: &Path) -> Result<(), String> {
    if !path.is_absolute() {
        return Err("Choose a full path for the output folder".into());
    }
    if path.components().any(|c| matches!(c, std::path::Component::ParentDir)) {
        return Err("The output folder path cannot contain '..'".into());
    }
    let path_str = path.to_string_lossy();
    if path_str.contains(':') && !crate::backend::settings::is_windows_drive_path(&path_str) {
        return Err("The output folder path cannot contain ':'".into());
    }
    // The gallery reads and watches the whole folder: not a whole drive
    if path.parent().is_none() {
        return Err("The output folder cannot be the root of a drive".into());
    }
    if path.exists() && !path.is_dir() {
        return Err(format!("{} is a file", path.display()));
    }
    std::fs::create_dir_all(path).map_err(|e| format!("Cannot create {}: {e}", path.display()))?;
    let probe = path.join(".latent-studio-write-test");
    std::fs::write(&probe, b"").map_err(|e| format!("Cannot write to {}: {e}", path.display()))?;
    let _ = std::fs::remove_file(&probe);
    Ok(())
}

impl OutputDir {
    /// Reads the choice from `<data_dir>/output.json`. A saved folder that is no longer usable
    /// (a removed drive, ...) falls back to `default`.
    pub fn load(data_dir: &Path, default: PathBuf) -> Self {
        let file = data_dir.join("output.json");
        let saved: Saved = std::fs::read_to_string(&file)
            .ok()
            .and_then(|t| serde_json::from_str(&t).ok())
            .unwrap_or_default();
        let chosen = Some(PathBuf::from(saved.path.trim()))
            .filter(|p| !p.as_os_str().is_empty())
            .filter(|p| check(p).is_ok());
        let current = chosen.unwrap_or_else(|| default.clone());
        let _ = std::fs::create_dir_all(&current);
        Self { default, file, current: RwLock::new(current) }
    }

    pub fn get(&self) -> PathBuf {
        self.current.read().unwrap().clone()
    }

    pub fn info(&self) -> OutputInfo {
        let path = self.get();
        OutputInfo {
            path: path.to_string_lossy().into_owned(),
            default_path: self.default.to_string_lossy().into_owned(),
            is_default: path == self.default,
        }
    }

    /// Sets the folder (None: the default) and saves the choice. Returns the folder.
    pub fn set(&self, path: Option<&str>) -> Result<PathBuf, String> {
        let path = match path.map(str::trim).filter(|p| !p.is_empty()) {
            Some(p) => PathBuf::from(p),
            None => self.default.clone(),
        };
        check(&path)?;
        let saved = Saved { path: if path == self.default { String::new() } else { path.to_string_lossy().into_owned() } };
        if let Some(parent) = self.file.parent() {
            std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        let text = serde_json::to_string_pretty(&saved).map_err(|e| e.to_string())?;
        std::fs::write(&self.file, text).map_err(|e| e.to_string())?;
        *self.current.write().unwrap() = path.clone();
        Ok(path)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_choose_and_reset() {
        let data = tempfile::tempdir().unwrap();
        let other = tempfile::tempdir().unwrap();
        let output = OutputDir::load(data.path(), data.path().join("output"));
        assert_eq!(output.get(), data.path().join("output"));
        assert!(output.info().is_default);
        assert!(data.path().join("output").is_dir());

        let chosen = other.path().join("Pictures/Latent Studio");
        output.set(Some(chosen.to_str().unwrap())).unwrap();
        assert!(chosen.is_dir());
        assert!(!output.info().is_default);
        // Kept for the next start
        assert_eq!(OutputDir::load(data.path(), data.path().join("output")).get(), chosen);

        output.set(None).unwrap();
        assert_eq!(OutputDir::load(data.path(), data.path().join("output")).get(), data.path().join("output"));
    }

    #[test]
    fn rejects_unusable_folders() {
        let data = tempfile::tempdir().unwrap();
        let output = OutputDir::load(data.path(), data.path().join("output"));
        assert!(output.set(Some("relative/folder")).is_err());
        let file = data.path().join("file.txt");
        std::fs::write(&file, "x").unwrap();
        assert!(output.set(Some(file.to_str().unwrap())).is_err());
        let root = if cfg!(windows) { "C:\\" } else { "/" };
        assert!(output.set(Some(root)).is_err());
        let traversal = data.path().join("sub").join("..").join("out");
        assert!(output.set(Some(traversal.to_str().unwrap())).is_err());
        let colon = data.path().join("a:b");
        assert!(output.set(Some(colon.to_str().unwrap())).is_err());
        assert_eq!(output.get(), data.path().join("output"));
    }

    #[test]
    fn falls_back_when_the_saved_folder_is_gone() {
        let data = tempfile::tempdir().unwrap();
        // A file where the folder was: cannot be used
        let blocked = data.path().join("blocked");
        std::fs::write(&blocked, "x").unwrap();
        std::fs::write(data.path().join("output.json"), format!("{{\"path\":{:?}}}", blocked.to_str().unwrap())).unwrap();
        assert_eq!(OutputDir::load(data.path(), data.path().join("output")).get(), data.path().join("output"));
    }
}
