//! Backend settings chosen by the user, and the state of the last setup, saved as JSON.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

/// ComfyUI release that setup installs. Changing it asks for setup again.
pub const DEFAULT_COMFYUI_VERSION: &str = "v0.48.1";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum TorchVariant {
    /// CUDA 13.0, needs NVIDIA driver 580 or newer
    Cu130,
    /// CUDA 12.6, for older drivers and GPUs
    Cu126,
    /// No GPU
    Cpu,
}

impl TorchVariant {
    pub fn as_str(self) -> &'static str {
        match self {
            TorchVariant::Cu130 => "cu130",
            TorchVariant::Cu126 => "cu126",
            TorchVariant::Cpu => "cpu",
        }
    }

    pub fn index_url(self) -> &'static str {
        match self {
            TorchVariant::Cu130 => "https://download.pytorch.org/whl/cu130",
            TorchVariant::Cu126 => "https://download.pytorch.org/whl/cu126",
            TorchVariant::Cpu => "https://download.pytorch.org/whl/cpu",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct BackendSettings {
    /// Host folder with the models in ComfyUI's layout, mounted at /models.
    /// None: the default, `<Documents>/LatentStudio/Models`.
    pub models_dir: Option<String>,
    /// Port on 127.0.0.1 that ComfyUI is published on
    pub port: u16,
    /// Pass the GPU to the container (`--gpus all`). Off: ComfyUI runs with `--cpu`.
    pub gpu: bool,
    pub torch: TorchVariant,
    pub comfyui_version: String,
    /// More ComfyUI arguments, separated by spaces
    pub extra_args: String,
    /// Start ComfyUI when the app starts, if setup is done
    pub auto_start: bool,
}

impl Default for BackendSettings {
    fn default() -> Self {
        Self {
            models_dir: None,
            port: 8188,
            gpu: true,
            torch: TorchVariant::Cu130,
            comfyui_version: DEFAULT_COMFYUI_VERSION.into(),
            extra_args: String::new(),
            auto_start: true,
        }
    }
}

impl BackendSettings {
    /// Trims whitespace from string fields so saved values match what `validate` checks.
    pub fn normalize(&mut self) {
        self.comfyui_version = self.comfyui_version.trim().to_string();
        self.models_dir = self
            .models_dir
            .as_deref()
            .map(str::trim)
            .filter(|d| !d.is_empty())
            .map(String::from);
        self.extra_args = self.extra_args.trim().to_string();
    }

    /// The models folder: the chosen one, or `default`
    pub fn models_dir_or(&self, default: &Path) -> PathBuf {
        self.models_dir.as_deref().map(str::trim).filter(|d| !d.is_empty()).map_or_else(|| default.to_path_buf(), PathBuf::from)
    }

    pub fn validate(&self) -> Result<(), String> {
        if self.port < 1024 {
            return Err("Use a port of 1024 or above".into());
        }
        let version = self.comfyui_version.trim();
        if version.is_empty()
            || version.starts_with('-')
            || !version.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_'))
        {
            return Err("The ComfyUI version must be a tag such as v0.48.1".into());
        }
        if let Some(dir) = self.models_dir.as_deref().map(str::trim).filter(|d| !d.is_empty()) {
            if !Path::new(dir).is_dir() {
                return Err(format!("Models folder not found: {dir}"));
            }
            if dir.contains(':') && !is_windows_drive_path(dir) {
                return Err("The models folder path cannot contain ':'".into());
            }
        }
        Ok(())
    }
}

/// `C:\...`: the only ':' a mount source may have
pub(crate) fn is_windows_drive_path(path: &str) -> bool {
    let bytes = path.as_bytes();
    bytes.len() >= 3
        && bytes[0].is_ascii_alphabetic()
        && bytes[1] == b':'
        && matches!(bytes[2], b'\\' | b'/')
        && !path[2..].contains(':')
}

/// What the last successful setup installed
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SetupState {
    pub image_tag: String,
    pub venv_volume: String,
    pub comfyui_version: String,
    pub torch: TorchVariant,
    /// `plan::custom_nodes_fingerprint()` at setup; empty for setups from before custom nodes
    #[serde(default)]
    pub custom_nodes: String,
    /// The wslc session it was installed in; empty: wslc's default session (setups from before the
    /// app had a session of its own)
    #[serde(default)]
    pub session: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct SavedBackend {
    pub settings: BackendSettings,
    pub setup: Option<SetupState>,
}

impl SavedBackend {
    pub fn file(data_dir: &Path) -> PathBuf {
        data_dir.join("backend.json")
    }

    /// Missing or unreadable file: defaults
    pub fn load(data_dir: &Path) -> Self {
        std::fs::read_to_string(Self::file(data_dir))
            .ok()
            .and_then(|text| serde_json::from_str(&text).ok())
            .unwrap_or_default()
    }

    pub fn save(&self, data_dir: &Path) -> Result<(), String> {
        use std::sync::atomic::{AtomicU64, Ordering};
        static NEXT_TMP: AtomicU64 = AtomicU64::new(0);

        std::fs::create_dir_all(data_dir).map_err(|e| e.to_string())?;
        let text = serde_json::to_string_pretty(self).map_err(|e| e.to_string())?;
        let file = Self::file(data_dir);
        let id = NEXT_TMP.fetch_add(1, Ordering::Relaxed);
        let temp = data_dir.join(format!(".backend.json.{}.{id}.tmp", std::process::id()));
        if let Err(e) = std::fs::write(&temp, text) {
            let _ = std::fs::remove_file(&temp);
            return Err(e.to_string());
        }
        if let Err(e) = std::fs::rename(&temp, &file) {
            let _ = std::fs::remove_file(&temp);
            return Err(e.to_string());
        }
        Ok(())
    }

    /// Why setup has to run (again) before ComfyUI can start, or None when it is up to date.
    /// `session`: the wslc session the backend uses ("" for the default session).
    pub fn setup_needed(&self, current_tag: &str, session: &str) -> Option<&'static str> {
        let Some(setup) = &self.setup else {
            return Some("ComfyUI is not installed yet");
        };
        if setup.session != session {
            Some("The backend moves to a wslc session of its own (latent-studio). Run setup again; the old files are removed after it")
        } else if setup.image_tag != current_tag {
            Some("The container image changed with this version of the app")
        } else if setup.comfyui_version != self.settings.comfyui_version {
            Some("The ComfyUI version changed")
        } else if setup.torch != self.settings.torch {
            Some("The PyTorch build changed")
        } else if setup.custom_nodes != super::plan::custom_nodes_fingerprint() {
            Some("The extra nodes changed")
        } else {
            None
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn settings_round_trip_and_fill_defaults() {
        let saved: SavedBackend = serde_json::from_str(r#"{"settings":{"port":9000}}"#).unwrap();
        assert_eq!(saved.settings.port, 9000);
        assert_eq!(saved.settings.torch, TorchVariant::Cu130);
        assert!(saved.setup.is_none());
        let text = serde_json::to_string(&saved).unwrap();
        assert!(text.contains(r#""modelsDir":null"#));
        // Settings from before (with the folder layout) still load
        let old: SavedBackend = serde_json::from_str(r#"{"settings":{"modelLayout":"stabilityMatrix"}}"#).unwrap();
        assert_eq!(old.settings.port, 8188);
    }

    #[test]
    fn setup_needed_on_changes() {
        let mut saved = SavedBackend::default();
        assert!(saved.setup_needed("t", "s").is_some());
        saved.setup = Some(SetupState {
            image_tag: "t".into(),
            venv_volume: "v".into(),
            comfyui_version: DEFAULT_COMFYUI_VERSION.into(),
            torch: TorchVariant::Cu130,
            custom_nodes: super::super::plan::custom_nodes_fingerprint(),
            session: "s".into(),
        });
        assert!(saved.setup_needed("t", "s").is_none());
        // A setup in the default session (before the app had its own) has to run again
        assert!(saved.setup_needed("t", "").unwrap().contains("session of its own"));
        saved.setup.as_mut().unwrap().custom_nodes = String::new();
        assert_eq!(saved.setup_needed("t", "s"), Some("The extra nodes changed"));
        saved.setup.as_mut().unwrap().custom_nodes = super::super::plan::custom_nodes_fingerprint();
        assert!(saved.setup_needed("other", "s").is_some());
        saved.settings.torch = TorchVariant::Cpu;
        assert!(saved.setup_needed("t", "s").is_some());
        // Saved before the session field: the default session
        let old: SetupState = serde_json::from_str(
            r#"{"imageTag":"t","venvVolume":"v","comfyuiVersion":"v1","torch":"cu130","customNodes":""}"#,
        )
        .unwrap();
        assert_eq!(old.session, "");
    }

    #[test]
    fn validate_rejects_bad_values() {
        let mut s = BackendSettings::default();
        assert!(s.validate().is_ok());
        s.comfyui_version = "v1; rm -rf /".into();
        assert!(s.validate().is_err());
        s.comfyui_version = "--upload-pack=evil".into();
        assert!(s.validate().is_err());
        s = BackendSettings { port: 80, ..BackendSettings::default() };
        assert!(s.validate().is_err());
        s = BackendSettings { models_dir: Some("/does/not/exist".into()), ..BackendSettings::default() };
        assert!(s.validate().is_err());
        assert!(is_windows_drive_path(r"C:\Models"));
        assert!(!is_windows_drive_path(r"C:\a:b"));
    }

    #[test]
    fn normalize_trims_fields() {
        let mut s = BackendSettings {
            comfyui_version: "  v0.19.0  ".into(),
            models_dir: Some("   ".into()),
            extra_args: "  --lowvram  ".into(),
            ..BackendSettings::default()
        };
        s.normalize();
        assert_eq!(s.comfyui_version, "v0.19.0");
        assert_eq!(s.models_dir, None);
        assert_eq!(s.extra_args, "--lowvram");
    }
}
