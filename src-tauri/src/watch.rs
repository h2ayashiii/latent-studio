//! Tells the frontend when files in a folder change (images saved by another program, models
//! copied in). Events are collected for a moment and sent once.

use std::path::{Path, PathBuf};
use std::sync::mpsc;
use std::time::Duration;

use notify::{RecursiveMode, Watcher};
use tauri::{AppHandle, Emitter};

const QUIET: Duration = Duration::from_millis(800);

/// Whether a change to this path matters: hidden files and temporary files do not
pub fn relevant(root: &Path, path: &Path) -> bool {
    let Ok(rel) = path.strip_prefix(root) else { return false };
    !rel.components().any(|c| {
        let name = c.as_os_str().to_string_lossy();
        name.starts_with('.') || name.ends_with(".tmp") || name.ends_with(".part")
    })
}

/// Watches `dir` (recursively) and emits `event` after changes settle. Keep the returned watcher:
/// watching stops when it is dropped.
pub fn watch(app: &AppHandle, dir: &Path, event: &'static str) -> Option<notify::RecommendedWatcher> {
    let (tx, rx) = mpsc::channel::<PathBuf>();
    let root = dir.to_path_buf();
    let mut watcher = notify::recommended_watcher(move |result: notify::Result<notify::Event>| {
        if let Ok(e) = result {
            if matches!(e.kind, notify::EventKind::Access(_)) {
                return;
            }
            for path in e.paths {
                let _ = tx.send(path);
            }
        }
    })
    .ok()?;
    watcher.watch(dir, RecursiveMode::Recursive).ok()?;
    let app = app.clone();
    std::thread::spawn(move || {
        // Ends when the watcher (and with it the sender) is dropped
        while let Ok(first) = rx.recv() {
            let mut changed = relevant(&root, &first);
            while let Ok(path) = rx.recv_timeout(QUIET) {
                changed |= relevant(&root, &path);
            }
            if changed {
                let _ = app.emit(event, ());
            }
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
}
