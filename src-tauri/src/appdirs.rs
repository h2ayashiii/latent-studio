//! The app's own folders are named after the app (`LatentStudio`), set by `appDirectoriesOverride`
//! in tauri.conf.json. Earlier versions used the bundle identifier (`dev.h2ayashiii.latentstudio`);
//! their folders are renamed on the first start, before any window opens.

use std::path::{Path, PathBuf};

/// Folder name used before the override
pub const OLD_NAME: &str = "dev.h2ayashiii.latentstudio";
/// Folder name now, the same as in tauri.conf.json
pub const NEW_NAME: &str = "LatentStudio";

/// The parent folders of the app's folders: on Windows `%APPDATA%` (data) and `%LOCALAPPDATA%`
/// (local data, including the WebView2 data). Elsewhere the XDG data folder.
fn bases() -> Vec<PathBuf> {
    // An empty variable counts as unset
    let var = |name: &str| std::env::var_os(name).filter(|v| !v.is_empty()).map(PathBuf::from);
    let mut bases: Vec<PathBuf> = if cfg!(windows) {
        ["APPDATA", "LOCALAPPDATA"].iter().filter_map(|name| var(name)).collect()
    } else {
        var("XDG_DATA_HOME")
            .filter(|dir| dir.is_absolute())
            .or_else(|| var("HOME").map(|home| home.join(".local/share")))
            .into_iter()
            .collect()
    };
    bases.retain(|base| base.is_absolute());
    bases.dedup();
    bases
}

#[derive(Debug, PartialEq)]
pub enum Outcome {
    /// Nothing to move
    Nothing,
    /// Moved the old folders into place
    Moved(Vec<PathBuf>),
    /// Could not move: keep using the old folders for this start
    UseOld(String),
}

/// Renames `<base>/OLD_NAME` to `<base>/NEW_NAME` in each base where only the old one exists.
/// If a rename fails, the ones done are undone, so the app keeps all its data in one place.
pub fn migrate_in(bases: &[PathBuf]) -> Outcome {
    migrate_with(bases, |from, to| std::fs::rename(from, to))
}

fn migrate_with(bases: &[PathBuf], rename: impl Fn(&Path, &Path) -> std::io::Result<()>) -> Outcome {
    let todo: Vec<(PathBuf, PathBuf)> = bases
        .iter()
        .map(|base| (base.join(OLD_NAME), base.join(NEW_NAME)))
        .filter(|(old, new)| old.is_dir() && !new.exists())
        .collect();
    if todo.is_empty() {
        return Outcome::Nothing;
    }
    let mut done: Vec<&(PathBuf, PathBuf)> = Vec::new();
    for pair in &todo {
        if let Err(e) = rename(&pair.0, &pair.1) {
            for (old, new) in done.iter().rev() {
                let _ = rename(new, old);
            }
            return Outcome::UseOld(format!("{} -> {}: {e}", pair.0.display(), pair.1.display()));
        }
        done.push(pair);
    }
    Outcome::Moved(todo.into_iter().map(|(_, new)| new).collect())
}

/// Moves the old folders, and tells whether the old ones must still be used for this start
pub fn migrate() -> Outcome {
    migrate_in(&bases())
}

/// Caches that earlier versions kept in the app data folder (roaming on Windows), now in the
/// local app data folder: `(folder, file or folder)`
const CACHES: [(&str, &str); 5] = [
    ("gallery", "index.json"),
    ("gallery", "thumbs"),
    ("models", "index.json"),
    ("models", "civitai"),
    ("models", "thumbs"),
];

/// Moves the caches from `data_dir` to `local_dir` (nothing when they are the same folder, as on
/// Linux). A cache that cannot be moved is left where it is; it is made again in the new place.
pub fn move_caches(data_dir: &Path, local_dir: &Path) {
    if data_dir == local_dir {
        return;
    }
    for (folder, name) in CACHES {
        let from = data_dir.join(folder).join(name);
        let to = local_dir.join(folder).join(name);
        if !from.exists() || to.exists() {
            continue;
        }
        let moved = std::fs::create_dir_all(local_dir.join(folder)).and_then(|_| std::fs::rename(&from, &to));
        if let Err(e) = moved {
            eprintln!("Could not move {}: {e}", from.display());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn moves_old_folders() {
        let roaming = tempfile::tempdir().unwrap();
        let local = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(roaming.path().join(OLD_NAME).join("output/LatentStudio")).unwrap();
        std::fs::write(roaming.path().join(OLD_NAME).join("backend.json"), "{}").unwrap();
        std::fs::create_dir_all(local.path().join(OLD_NAME).join("EBWebView")).unwrap();
        let bases = vec![roaming.path().to_path_buf(), local.path().to_path_buf()];

        let outcome = migrate_in(&bases);
        assert_eq!(outcome, Outcome::Moved(vec![roaming.path().join(NEW_NAME), local.path().join(NEW_NAME)]));
        assert!(roaming.path().join(NEW_NAME).join("backend.json").is_file());
        assert!(roaming.path().join(NEW_NAME).join("output/LatentStudio").is_dir());
        assert!(local.path().join(NEW_NAME).join("EBWebView").is_dir());
        assert!(!roaming.path().join(OLD_NAME).exists());
        // Second start: nothing to do
        assert_eq!(migrate_in(&bases), Outcome::Nothing);
    }

    #[test]
    fn leaves_both_when_the_new_folder_exists() {
        let base = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(base.path().join(OLD_NAME)).unwrap();
        std::fs::create_dir_all(base.path().join(NEW_NAME)).unwrap();
        std::fs::write(base.path().join(NEW_NAME).join("backend.json"), "new").unwrap();
        assert_eq!(migrate_in(&[base.path().to_path_buf()]), Outcome::Nothing);
        assert_eq!(std::fs::read_to_string(base.path().join(NEW_NAME).join("backend.json")).unwrap(), "new");
        assert!(base.path().join(OLD_NAME).is_dir());
    }

    #[test]
    fn moves_caches_to_local() {
        let data = tempfile::tempdir().unwrap();
        let local = tempfile::tempdir().unwrap();
        for path in ["gallery/index.json", "gallery/settings.json", "gallery/favorites.json", "models/index.json", "models/user.json", "models/settings.json"] {
            let file = data.path().join(path);
            std::fs::create_dir_all(file.parent().unwrap()).unwrap();
            std::fs::write(file, "{}").unwrap();
        }
        std::fs::create_dir_all(data.path().join("gallery/thumbs")).unwrap();
        std::fs::create_dir_all(data.path().join("models/civitai")).unwrap();
        std::fs::write(data.path().join("models/civitai/a.json"), "{}").unwrap();
        move_caches(data.path(), local.path());
        for path in ["gallery/index.json", "gallery/thumbs", "models/index.json", "models/civitai/a.json"] {
            assert!(local.path().join(path).exists(), "{path}");
            assert!(!data.path().join(path).exists(), "{path}");
        }
        // Settings, favorites and notes stay
        for path in ["gallery/settings.json", "gallery/favorites.json", "models/user.json", "models/settings.json"] {
            assert!(data.path().join(path).is_file(), "{path}");
        }
        // A cache already in the new place is kept; the old one is left alone
        std::fs::write(data.path().join("models/index.json"), "old").unwrap();
        move_caches(data.path(), local.path());
        assert_eq!(std::fs::read_to_string(local.path().join("models/index.json")).unwrap(), "{}");
    }

    #[test]
    fn undoes_when_a_rename_fails() {
        let roaming = tempfile::tempdir().unwrap();
        let local = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(roaming.path().join(OLD_NAME)).unwrap();
        std::fs::create_dir_all(local.path().join(OLD_NAME)).unwrap();
        let bases = vec![roaming.path().to_path_buf(), local.path().to_path_buf()];
        // The local folder is in use (as the WebView2 data can be): its rename fails
        let locked = local.path().join(OLD_NAME);
        let outcome = migrate_with(&bases, |from, to| {
            if from == locked {
                Err(std::io::Error::new(std::io::ErrorKind::PermissionDenied, "in use"))
            } else {
                std::fs::rename(from, to)
            }
        });
        assert!(matches!(outcome, Outcome::UseOld(_)), "{outcome:?}");
        // The roaming folder was moved back: everything stays in the old folders
        assert!(roaming.path().join(OLD_NAME).is_dir());
        assert!(!roaming.path().join(NEW_NAME).exists());
        assert!(local.path().join(OLD_NAME).is_dir());
    }
}
