//! Checks before setup: Windows, WSL, WSL Containers, the NVIDIA GPU and driver, and disk space.
//! Each check runs a command with a time limit and only reads; nothing is installed or changed.

use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;

use serde::Serialize;

use super::settings::TorchVariant;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum CheckStatus {
    Ok,
    Warning,
    Error,
    /// Not checked here, or only for information
    Info,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Check {
    pub id: &'static str,
    pub label: &'static str,
    pub status: CheckStatus,
    pub detail: String,
}

fn check(id: &'static str, label: &'static str, status: CheckStatus, detail: impl Into<String>) -> Check {
    Check { id, label, status, detail: detail.into() }
}

/// Free space below which setup may not fit (the image, PyTorch with CUDA and the other packages)
const MIN_FREE_GB: f64 = 20.0;
/// NVIDIA driver that CUDA 13.0 needs
const CU130_MIN_DRIVER: u32 = 580;

/// Text of a command's output: wsl.exe writes UTF-16 (little endian)
pub fn decode_output(bytes: &[u8]) -> String {
    let has_le_bom = bytes.starts_with(&[0xFF, 0xFE]);
    let (pairs, _) = bytes.as_chunks::<2>();
    // UTF-16LE with BOM, or even-length output containing NUL bytes (plain UTF-8 CLI text has no NULs)
    // such as Japanese Windows wsl.exe output where non-ASCII characters have non-zero high bytes.
    let has_nul = pairs.iter().any(|p| p[1] == 0);
    let utf16 = bytes.len().is_multiple_of(2) && !pairs.is_empty() && (has_le_bom || has_nul);
    if utf16 {
        let units: Vec<u16> = pairs.iter().map(|&p| u16::from_le_bytes(p)).collect();
        String::from_utf16_lossy(&units).trim_start_matches('\u{feff}').to_string()
    } else {
        String::from_utf8_lossy(bytes).into_owned()
    }
}

/// Runs a program and returns whether it succeeded and its output; None when it cannot run
async fn run(program: &str, args: &[&str]) -> Option<(bool, String)> {
    let mut command = tokio::process::Command::new(program);
    command.args(args).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).kill_on_drop(true);
    #[cfg(windows)]
    {
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    let output = tokio::time::timeout(Duration::from_secs(15), command.output()).await.ok()?.ok()?;
    let mut text = decode_output(&output.stdout);
    if text.trim().is_empty() {
        text = decode_output(&output.stderr);
    }
    Some((output.status.success(), text.replace('\0', "")))
}

/// `Microsoft Windows [Version 10.0.26100.4652]` → 26100
pub fn windows_build(ver: &str) -> Option<u32> {
    let start = ver.find("10.0.")? + 5;
    ver[start..].split(|c: char| !c.is_ascii_digit()).next()?.parse().ok()
}

/// The first `a.b.c` in a text (the WSL version, in any language)
pub fn first_version(text: &str) -> Option<String> {
    text.split(|c: char| !(c.is_ascii_digit() || c == '.'))
        .find(|part| part.split('.').filter(|p| !p.is_empty()).count() >= 3 && !part.starts_with('.'))
        .map(|v| v.trim_end_matches('.').to_string())
}

#[derive(Debug, Clone, PartialEq)]
pub struct Gpu {
    pub name: String,
    pub driver: String,
    pub memory_mib: Option<u64>,
}

/// `nvidia-smi --query-gpu=name,driver_version,memory.total --format=csv,noheader,nounits`
pub fn parse_gpus(text: &str) -> Vec<Gpu> {
    text.lines()
        .filter_map(|line| {
            let parts: Vec<&str> = line.split(',').map(str::trim).collect();
            (parts.len() >= 2 && !parts[0].is_empty()).then(|| Gpu {
                name: parts[0].to_string(),
                driver: parts[1].to_string(),
                memory_mib: parts.get(2).and_then(|m| m.parse().ok()),
            })
        })
        .collect()
}

/// `581.57` → 581
pub fn driver_major(driver: &str) -> Option<u32> {
    driver.split('.').next()?.parse().ok()
}

/// Whether the PyTorch build chosen for setup fits the GPU found
pub fn torch_check(torch: TorchVariant, gpus: &[Gpu]) -> Check {
    const ID: &str = "torch";
    const LABEL: &str = "PyTorch build";
    match (torch, gpus.first()) {
        (TorchVariant::Cpu, _) => check(ID, LABEL, CheckStatus::Info, "CPU only: generation does not use the GPU and is slow"),
        (_, None) => check(
            ID,
            LABEL,
            CheckStatus::Warning,
            "A CUDA build is chosen but no NVIDIA GPU was found. Choose CPU only, or install the NVIDIA driver",
        ),
        (TorchVariant::Cu130, Some(gpu)) => match driver_major(&gpu.driver) {
            Some(major) if major >= CU130_MIN_DRIVER => {
                check(ID, LABEL, CheckStatus::Ok, format!("CUDA 13.0 fits driver {}", gpu.driver))
            }
            Some(_) => check(
                ID,
                LABEL,
                CheckStatus::Warning,
                format!(
                    "CUDA 13.0 needs driver {CU130_MIN_DRIVER} or newer (found {}). Update the driver, or choose CUDA 12.6",
                    gpu.driver
                ),
            ),
            None => check(ID, LABEL, CheckStatus::Warning, format!("Could not read the driver version ({})", gpu.driver)),
        },
        (TorchVariant::Cu126, Some(gpu)) => check(
            ID,
            LABEL,
            CheckStatus::Info,
            format!("CUDA 12.6 with driver {} (the oldest driver it works with is not checked)", gpu.driver),
        ),
    }
}

fn disk_check(dir: &Path) -> Check {
    const ID: &str = "disk";
    const LABEL: &str = "Free disk space";
    // The folder may not exist yet: use the nearest one that does
    let existing = dir.ancestors().find(|d| d.is_dir()).unwrap_or(dir);
    match fs4::available_space(existing) {
        Ok(bytes) => {
            let gb = bytes as f64 / 1_000_000_000.0;
            let place = existing.display();
            if gb < MIN_FREE_GB {
                check(
                    ID,
                    LABEL,
                    CheckStatus::Warning,
                    format!("{gb:.1} GB free at {place}. Setup downloads and installs many GB; {MIN_FREE_GB:.0} GB or more is safer"),
                )
            } else {
                check(ID, LABEL, CheckStatus::Ok, format!("{gb:.1} GB free at {place}"))
            }
        }
        Err(e) => check(ID, LABEL, CheckStatus::Warning, format!("Could not read the free space of {}: {e}", existing.display())),
    }
}

async fn gpus() -> Option<Vec<Gpu>> {
    let (ok, text) =
        run("nvidia-smi", &["--query-gpu=name,driver_version,memory.total", "--format=csv,noheader,nounits"]).await?;
    ok.then(|| parse_gpus(&text))
}

/// All checks. `wslc`: the executable found, if any; `disk_dir`: a folder on the drive to check.
pub async fn run_all(wslc: Option<PathBuf>, torch: TorchVariant, disk_dir: &Path) -> Vec<Check> {
    let mut checks = Vec::new();

    if cfg!(windows) {
        let ver = run("cmd", &["/c", "ver"]).await.map(|(_, text)| text).unwrap_or_default();
        checks.push(match windows_build(&ver) {
            Some(build) if build >= 22000 => check("os", "Windows 11", CheckStatus::Ok, format!("Build {build}")),
            Some(build) => check("os", "Windows 11", CheckStatus::Error, format!("Windows 11 is needed (build {build} found)")),
            None => check("os", "Windows 11", CheckStatus::Warning, "Could not read the Windows version"),
        });
        checks.push(match run("wsl.exe", &["--version"]).await {
            Some((true, text)) => {
                let version = first_version(text.lines().next().unwrap_or("")).unwrap_or_else(|| "installed".into());
                check("wsl", "WSL", CheckStatus::Ok, format!("WSL {version}"))
            }
            _ => check(
                "wsl",
                "WSL",
                CheckStatus::Error,
                "WSL is not installed or too old (`wsl --version` failed). Install WSL from Microsoft Store or with `wsl --install`",
            ),
        });
    } else {
        checks.push(check("os", "Windows 11", CheckStatus::Info, "Not Windows: the backend runs on Windows only"));
    }

    checks.push(match &wslc {
        Some(path) => check("wslc", "WSL Containers (wslc.exe)", CheckStatus::Ok, path.display().to_string()),
        None => check(
            "wslc",
            "WSL Containers (wslc.exe)",
            CheckStatus::Error,
            "Not found. Update WSL to a version that includes WSL Containers, then restart the app",
        ),
    });

    let found = gpus().await.unwrap_or_default();
    checks.push(if found.is_empty() {
        check(
            "gpu",
            "NVIDIA GPU",
            CheckStatus::Warning,
            "Not found (nvidia-smi did not run). ComfyUI can still run on the CPU, slowly",
        )
    } else {
        let list: Vec<String> = found
            .iter()
            .map(|g| match g.memory_mib {
                Some(mib) => format!("{} ({:.1} GB, driver {})", g.name, mib as f64 / 1024.0, g.driver),
                None => format!("{} (driver {})", g.name, g.driver),
            })
            .collect();
        check("gpu", "NVIDIA GPU", CheckStatus::Ok, list.join("; "))
    });
    checks.push(torch_check(torch, &found));
    let dir_owned = disk_dir.to_path_buf();
    let disk = tokio::task::spawn_blocking(move || disk_check(&dir_owned))
        .await
        .unwrap_or_else(|_| check("disk", "Free disk space", CheckStatus::Info, "Could not check free space"));
    checks.push(disk);
    checks
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_windows_and_wsl_versions() {
        assert_eq!(windows_build("\r\nMicrosoft Windows [Version 10.0.26100.4652]\r\n"), Some(26100));
        assert_eq!(windows_build("Microsoft Windows [バージョン 10.0.22631.5039]"), Some(22631));
        assert_eq!(windows_build("nothing"), None);
        assert_eq!(first_version("WSL version: 2.6.1.0"), Some("2.6.1.0".into()));
        assert_eq!(first_version("WSL バージョン: 2.5.10.0"), Some("2.5.10.0".into()));
        assert_eq!(first_version("no version"), None);
    }

    #[test]
    fn decodes_utf16_output() {
        let text = "WSL version: 2.6.1.0\r\n";
        let bytes: Vec<u8> = text.encode_utf16().flat_map(|u| u.to_le_bytes()).collect();
        assert_eq!(decode_output(&bytes), text);
        let jp = "WSL バージョン: 2.5.10.0\r\n";
        let jp_bytes: Vec<u8> = jp.encode_utf16().flat_map(|u| u.to_le_bytes()).collect();
        assert_eq!(decode_output(&jp_bytes), jp);
        let mut bom_bytes = vec![0xFF, 0xFE];
        bom_bytes.extend("日本語のみ".encode_utf16().flat_map(|u| u.to_le_bytes()));
        assert_eq!(decode_output(&bom_bytes), "日本語のみ");
        assert_eq!(decode_output(b"plain text"), "plain text");
    }

    #[test]
    fn reads_gpus_and_checks_the_driver() {
        let gpus = parse_gpus("NVIDIA GeForce RTX 4090, 581.57, 24564\nNVIDIA GeForce RTX 3060, 581.57, 12288\n");
        assert_eq!(gpus.len(), 2);
        assert_eq!(gpus[0], Gpu { name: "NVIDIA GeForce RTX 4090".into(), driver: "581.57".into(), memory_mib: Some(24564) });
        assert_eq!(torch_check(TorchVariant::Cu130, &gpus).status, CheckStatus::Ok);
        let old = parse_gpus("NVIDIA GeForce GTX 1080, 572.16, [N/A]");
        assert_eq!(old[0].memory_mib, None);
        let c = torch_check(TorchVariant::Cu130, &old);
        assert_eq!(c.status, CheckStatus::Warning);
        assert!(c.detail.contains("CUDA 12.6"));
        assert_eq!(torch_check(TorchVariant::Cu126, &old).status, CheckStatus::Info);
        assert_eq!(torch_check(TorchVariant::Cu130, &[]).status, CheckStatus::Warning);
        assert_eq!(torch_check(TorchVariant::Cpu, &[]).status, CheckStatus::Info);
    }

    #[test]
    fn reads_free_space() {
        let dir = tempfile::tempdir().unwrap();
        let c = disk_check(&dir.path().join("not/yet/made"));
        assert!(matches!(c.status, CheckStatus::Ok | CheckStatus::Warning));
        assert!(c.detail.contains("GB free"), "{}", c.detail);
    }

    #[tokio::test]
    async fn runs_all_checks_without_failing() {
        let dir = tempfile::tempdir().unwrap();
        let checks = run_all(None, TorchVariant::Cu130, dir.path()).await;
        let ids: Vec<&str> = checks.iter().map(|c| c.id).collect();
        assert!(ids.contains(&"wslc") && ids.contains(&"gpu") && ids.contains(&"torch") && ids.contains(&"disk"));
        assert_eq!(checks.iter().find(|c| c.id == "wslc").unwrap().status, CheckStatus::Error);
    }
}
