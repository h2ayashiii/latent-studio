//! Wildcard files for the prompt: `<Documents>/LatentStudio/Wildcards/<name>.txt`, one choice per line.
//! `__name__` in a prompt picks a line (the frontend picks it from the seed).

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use serde::Serialize;
use tauri::AppHandle;

/// A file larger than this is skipped (a wildcard list is text, not data)
const MAX_FILE_BYTES: u64 = 4 * 1024 * 1024;
const MAX_DEPTH: usize = 8;

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct WildcardList {
    pub dir: String,
    /// "name" or "folder/name" → its choices (blank lines and `#` comments removed)
    pub files: BTreeMap<String, Vec<String>>,
}

pub fn dir(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(crate::backend::documents_home(app)?.join("Wildcards"))
}

pub fn list(dir: &Path) -> WildcardList {
    let mut files = BTreeMap::new();
    collect(dir, dir, 0, &mut files);
    WildcardList { dir: dir.to_string_lossy().into_owned(), files }
}

/// Calls `visit(path, key)` for each wildcard file; `key` is "name" or "folder/name"
fn walk(root: &Path, dir: &Path, depth: usize, visit: &mut dyn FnMut(&Path, String)) {
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    for entry in entries.flatten() {
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().into_owned();
        if name.starts_with('.') {
            continue;
        }
        let Ok(meta) = std::fs::symlink_metadata(&path) else { continue };
        if meta.file_type().is_symlink() {
            continue;
        }
        if meta.is_dir() {
            if depth < MAX_DEPTH {
                walk(root, &path, depth + 1, visit);
            }
            continue;
        }
        if !meta.is_file() {
            continue;
        }
        let is_txt = path.extension().is_some_and(|e| e.eq_ignore_ascii_case("txt"));
        if !is_txt || meta.len() > MAX_FILE_BYTES {
            continue;
        }
        let Ok(rel) = path.with_extension("").strip_prefix(root).map(Path::to_path_buf) else { continue };
        let key = rel.components().map(|c| c.as_os_str().to_string_lossy()).collect::<Vec<_>>().join("/");
        visit(&path, key);
    }
}

fn collect(root: &Path, dir: &Path, depth: usize, files: &mut BTreeMap<String, Vec<String>>) {
    walk(root, dir, depth, &mut |path, key| {
        let Ok(bytes) = std::fs::read(path) else { return };
        let text = String::from_utf8_lossy(&bytes);
        let lines: Vec<String> = text
            .lines()
            .map(|l| l.trim_start_matches('\u{feff}').trim())
            .filter(|l| !l.is_empty() && !l.starts_with('#'))
            .map(str::to_owned)
            .collect();
        files.insert(key, lines);
    });
}

/// Names only (no file is read), for the prompt's suggestions
pub fn names(dir: &Path) -> Vec<String> {
    let mut names = Vec::new();
    walk(dir, dir, 0, &mut |_, key| names.push(key));
    names.sort();
    names
}

#[tauri::command]
pub async fn wildcards_list(app: AppHandle) -> Result<WildcardList, String> {
    let dir = dir(&app)?;
    tokio::task::spawn_blocking(move || {
        let _ = std::fs::create_dir_all(&dir);
        list(&dir)
    })
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn wildcards_names(app: AppHandle) -> Result<Vec<String>, String> {
    let dir = dir(&app)?;
    tokio::task::spawn_blocking(move || names(&dir)).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn wildcards_open_folder(app: AppHandle) -> Result<(), String> {
    let dir = dir(&app)?;
    tokio::task::spawn_blocking(move || {
        std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        crate::open_in_file_manager(&dir)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lists_text_files_by_relative_name() {
        let root = tempfile::tempdir().unwrap();
        std::fs::write(root.path().join("color.txt"), "\u{feff}red\n\n# comment\n  blue  \r\n").unwrap();
        std::fs::create_dir_all(root.path().join("people/.hidden")).unwrap();
        std::fs::write(root.path().join("people/hair.TXT"), "long\nshort").unwrap();
        std::fs::write(root.path().join("people/.hidden/x.txt"), "x").unwrap();
        std::fs::write(root.path().join("notes.md"), "x").unwrap();
        let list = list(root.path());
        assert_eq!(list.files.len(), 2);
        assert_eq!(list.files["color"], vec!["red", "blue"]);
        assert_eq!(list.files["people/hair"], vec!["long", "short"]);
        assert_eq!(names(root.path()), vec!["color", "people/hair"]);
    }

    #[test]
    fn missing_folder_is_empty() {
        assert!(list(Path::new("/does/not/exist")).files.is_empty());
    }

    #[cfg(unix)]
    #[test]
    fn ignores_symlinks_and_non_files() {
        let root = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        let secret = outside.path().join("secret.txt");
        std::fs::write(&secret, "secret\n").unwrap();
        std::fs::write(root.path().join("ok.txt"), "one\n").unwrap();
        std::os::unix::fs::symlink(&secret, root.path().join("link.txt")).unwrap();
        let found = list(root.path());
        assert_eq!(found.files.len(), 1);
        assert!(found.files.contains_key("ok"));
        assert!(!found.files.contains_key("link"));
    }
}
