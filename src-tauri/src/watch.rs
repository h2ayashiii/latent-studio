//! Tells the frontend when files in a folder change (images saved by another program, models
//! copied in). Events are collected for a moment and sent once. Paths recently modified by this
//! app itself can be suppressed briefly so internal operations do not trigger redundant full rescans.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{mpsc, Arc, Mutex};
use std::time::{Duration, Instant};

use notify::{RecursiveMode, Watcher};
use tauri::{AppHandle, Emitter};

const QUIET: Duration = Duration::from_millis(800);
const MAX_WAIT: Duration = Duration::from_secs(3);
const SUPPRESS_TTL: Duration = Duration::from_secs(3);

/// Normalizes a path for map keys and prefix comparisons (case-insensitive on Windows).
fn normalize_path(path: &Path) -> PathBuf {
    if cfg!(windows) {
        PathBuf::from(path.to_string_lossy().to_ascii_lowercase().replace('/', "\\"))
    } else {
        path.to_path_buf()
    }
}

/// Short-lived path suppression list so the app's own file operations do not cause redundant watcher refreshes.
#[derive(Default)]
pub struct WatchSuppress {
    entries: Mutex<HashMap<PathBuf, Instant>>,
}

impl WatchSuppress {
    pub fn shared() -> Arc<Self> {
        Arc::new(Self::default())
    }

    /// Suppresses watcher notifications for `path` (and its descendants if it is a folder) for a few seconds.
    pub fn suppress(&self, path: &Path) {
        self.suppress_for(path, SUPPRESS_TTL);
    }

    pub fn suppress_for(&self, path: &Path, ttl: Duration) {
        let now = Instant::now();
        let deadline = now + ttl;
        let mut map = self.entries.lock().unwrap();
        if map.len() > 256 {
            map.retain(|_, exp| *exp > now);
        }
        map.insert(normalize_path(path), deadline);
    }

    /// True if `path` or any of its ancestors is currently suppressed.
    pub fn is_suppressed(&self, path: &Path) -> bool {
        let now = Instant::now();
        let mut map = self.entries.lock().unwrap();
        if map.is_empty() {
            return false;
        }
        map.retain(|_, exp| *exp > now);
        let normalized = normalize_path(path);
        let mut cur: Option<&Path> = Some(normalized.as_path());
        while let Some(p) = cur {
            if map.contains_key(p) {
                return true;
            }
            cur = p.parent();
        }
        false
    }
}

fn relevant_normalized(norm_root: &Path, path: &Path) -> bool {
    let norm_path = normalize_path(path);
    let Ok(rel) = norm_path.strip_prefix(norm_root) else { return false };
    !rel.components().any(|c| {
        let name = c.as_os_str().to_string_lossy();
        name.starts_with('.') || name.ends_with(".tmp") || name.ends_with(".part")
    })
}

/// Whether a change to this path matters: hidden files and temporary files do not
#[cfg(test)]
pub fn relevant(root: &Path, path: &Path) -> bool {
    relevant_normalized(&normalize_path(root), path)
}

/// Watches `dir` (recursively) and emits `event` after changes settle. Keep the returned watcher:
/// watching stops when it is dropped.
pub fn watch(
    app: &AppHandle,
    dir: &Path,
    event: &'static str,
    suppress: Arc<WatchSuppress>,
) -> Option<notify::RecommendedWatcher> {
    let (tx, rx) = mpsc::channel::<PathBuf>();
    let norm_root = normalize_path(dir);
    let mut watcher = notify::recommended_watcher(move |result: notify::Result<notify::Event>| {
        if let Ok(e) = result {
            if matches!(e.kind, notify::EventKind::Access(_)) {
                return;
            }
            for path in e.paths {
                if relevant_normalized(&norm_root, &path) && !suppress.is_suppressed(&path) {
                    let _ = tx.send(path);
                }
            }
        }
    })
    .ok()?;
    watcher.watch(dir, RecursiveMode::Recursive).ok()?;
    let app = app.clone();
    std::thread::spawn(move || {
        // Ends when the watcher (and with it the sender) is dropped
        while rx.recv().is_ok() {
            let deadline = Instant::now() + MAX_WAIT;
            loop {
                let remaining = deadline.saturating_duration_since(Instant::now());
                if remaining.is_zero() {
                    break;
                }
                let wait = QUIET.min(remaining);
                match rx.recv_timeout(wait) {
                    Ok(_) => continue,
                    Err(_) => break,
                }
            }
            let _ = app.emit(event, ());
        }
    });
    Some(watcher)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ignores_hidden_and_temporary_files() {
        let root = Path::new("/out");
        assert!(relevant(root, Path::new("/out/LatentStudio/a.png")));
        assert!(!relevant(root, Path::new("/out/LatentStudio/.a.png.tmp")));
        assert!(!relevant(root, Path::new("/out/.cache/x.png")));
        assert!(!relevant(root, Path::new("/elsewhere/a.png")));
        assert!(!relevant(root, Path::new("/out/model.safetensors.part")));
    }

    #[test]
    fn suppresses_paths_and_descendants_temporarily() {
        let sup = WatchSuppress::shared();
        sup.suppress_for(Path::new("/out/Keep"), Duration::from_secs(5));
        assert!(sup.is_suppressed(Path::new("/out/Keep")));
        assert!(sup.is_suppressed(Path::new("/out/Keep/sub/a.png")));
        assert!(!sup.is_suppressed(Path::new("/out/Other/a.png")));
        // Expired entries are no longer suppressed
        sup.suppress_for(Path::new("/out/Old"), Duration::ZERO);
        assert!(!sup.is_suppressed(Path::new("/out/Old")));
    }
}
