//! Tag dictionary for the prompt's word suggestions: the `.csv` files in `<Documents>/LatentStudio/Tags`.
//!
//! A file has the columns `tag,count,aliases` (an optional header row; `aliases` is one quoted
//! field with names separated by commas). Files in another format are skipped, not loaded.
//! The result is one list sorted by count, so the frontend can stop searching at the first hits.

use std::collections::HashMap;
use std::path::{Path, PathBuf};

use serde::Serialize;
use tauri::AppHandle;

/// A file larger than this is skipped (tag lists are a few MB)
const MAX_FILE_BYTES: u64 = 128 * 1024 * 1024;
/// Only the most used tags are kept, so a huge list cannot make the app heavy
const MAX_TAGS: usize = 300_000;
const MAX_TAG_LEN: usize = 100;
const MAX_ALIASES: usize = 20;

#[derive(Debug, Default, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TagDictionary {
    pub dir: String,
    /// Lowercase, words joined with `_`; sorted by count (most used first)
    pub tags: Vec<String>,
    /// Same order as `tags`
    pub counts: Vec<u64>,
    /// `[index into tags, alias]`, in index order
    pub aliases: Vec<(u32, String)>,
    /// Files that were loaded, with the number of tags each had
    pub files: Vec<TagFile>,
    pub skipped: Vec<SkippedFile>,
}

#[derive(Debug, Serialize, PartialEq)]
pub struct TagFile {
    pub name: String,
    pub tags: usize,
}

#[derive(Debug, Serialize, PartialEq)]
pub struct SkippedFile {
    pub name: String,
    pub reason: String,
}

pub fn dir(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(crate::backend::documents_home(app)?.join("Tags"))
}

/// Lowercase, words joined with `_`
fn normalize(raw: &str) -> String {
    raw.split_whitespace().collect::<Vec<_>>().join("_").to_lowercase()
}

/// Calls `each` with the fields of every record. Handles quotes (`""` inside a quoted field is a quote),
/// commas and line breaks inside quotes, and both `\n` and `\r\n`.
fn for_each_record(text: &str, mut each: impl FnMut(&[String])) {
    let mut fields: Vec<String> = Vec::new();
    let mut field = String::new();
    let mut quoted = false;
    let mut chars = text.trim_start_matches('\u{feff}').chars().peekable();
    let mut pending = false; // something was read for the current record
    while let Some(c) = chars.next() {
        if quoted {
            if c == '"' {
                if chars.peek() == Some(&'"') {
                    chars.next();
                    field.push('"');
                } else {
                    quoted = false;
                }
            } else {
                field.push(c);
            }
            continue;
        }
        match c {
            '"' if field.is_empty() => {
                quoted = true;
                pending = true;
            }
            ',' => {
                fields.push(std::mem::take(&mut field));
                pending = true;
            }
            '\r' => {}
            '\n' => {
                if pending || !field.is_empty() {
                    fields.push(std::mem::take(&mut field));
                    each(&fields);
                }
                fields.clear();
                pending = false;
            }
            _ => {
                field.push(c);
                pending = true;
            }
        }
    }
    if pending || !field.is_empty() {
        fields.push(field);
        each(&fields);
    }
}

#[derive(Default)]
struct Entry {
    count: u64,
    aliases: Vec<String>,
}

/// Reads one file into `tags`. Returns the number of tags it had, or why it was skipped.
fn read_file(text: &str, tags: &mut HashMap<String, Entry>) -> Result<usize, String> {
    let mut rows = 0usize;
    let mut valid = 0usize;
    let mut first = true;
    for_each_record(text, |fields| {
        let was_first = std::mem::take(&mut first);
        if fields.len() != 3 {
            rows += 1;
            return;
        }
        if was_first && fields[0].trim().eq_ignore_ascii_case("tag") && fields[1].trim().eq_ignore_ascii_case("count")
        {
            return; // the header row
        }
        rows += 1;
        let tag = normalize(&fields[0]);
        let count = match fields[1].trim() {
            "" => 0,
            n => match n.parse::<u64>() {
                Ok(n) => n,
                Err(_) => return,
            },
        };
        if tag.is_empty() || tag.chars().count() > MAX_TAG_LEN || tag.starts_with('#') {
            return;
        }
        valid += 1;
        let entry = tags.entry(tag.clone()).or_default();
        entry.count = entry.count.max(count);
        for alias in fields[2].split(',').map(normalize) {
            if alias.is_empty()
                || alias == tag
                || alias.chars().count() > MAX_TAG_LEN
                || entry.aliases.len() >= MAX_ALIASES
                || entry.aliases.contains(&alias)
            {
                continue;
            }
            entry.aliases.push(alias);
        }
    });
    if valid == 0 {
        return Err(if rows == 0 {
            "empty".to_string()
        } else {
            "no rows in the format tag,count,aliases".to_string()
        });
    }
    Ok(valid)
}

pub fn load(dir: &Path) -> TagDictionary {
    let mut dictionary = TagDictionary { dir: dir.to_string_lossy().into_owned(), ..Default::default() };
    let mut tags: HashMap<String, Entry> = HashMap::new();

    let mut paths: Vec<PathBuf> = std::fs::read_dir(dir)
        .map(|entries| {
            entries
                .flatten()
                .filter(|e| e.metadata().is_ok_and(|m| m.is_file()))
                .map(|e| e.path())
                .filter(|p| p.extension().is_some_and(|x| x.eq_ignore_ascii_case("csv")))
                .collect()
        })
        .unwrap_or_default();
    paths.sort();

    for path in paths {
        let name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
        if name.starts_with('.') {
            continue;
        }
        let skip = |reason: String| SkippedFile { name: name.clone(), reason };
        if path.metadata().is_ok_and(|m| m.len() > MAX_FILE_BYTES) {
            dictionary.skipped.push(skip("file too large".into()));
            continue;
        }
        let Ok(bytes) = std::fs::read(&path) else {
            dictionary.skipped.push(skip("cannot read the file".into()));
            continue;
        };
        match read_file(&String::from_utf8_lossy(&bytes), &mut tags) {
            Ok(count) => dictionary.files.push(TagFile { name, tags: count }),
            Err(reason) => dictionary.skipped.push(skip(reason)),
        }
    }

    let mut sorted: Vec<(String, Entry)> = tags.into_iter().collect();
    sorted.sort_by(|a, b| b.1.count.cmp(&a.1.count).then_with(|| a.0.cmp(&b.0)));
    sorted.truncate(MAX_TAGS);
    for (index, (tag, entry)) in sorted.into_iter().enumerate() {
        dictionary.tags.push(tag);
        dictionary.counts.push(entry.count);
        dictionary.aliases.extend(entry.aliases.into_iter().map(|a| (index as u32, a)));
    }
    dictionary
}

#[tauri::command]
pub async fn tags_load(app: AppHandle) -> Result<TagDictionary, String> {
    let dir = dir(&app)?;
    tokio::task::spawn_blocking(move || {
        let _ = std::fs::create_dir_all(&dir);
        load(&dir)
    })
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn tags_open_folder(app: AppHandle) -> Result<(), String> {
    let dir = dir(&app)?;
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    crate::open_in_file_manager(&dir)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn records(text: &str) -> Vec<Vec<String>> {
        let mut out = Vec::new();
        for_each_record(text, |f| out.push(f.to_vec()));
        out
    }

    #[test]
    fn parses_quotes_and_line_breaks() {
        let rows = records("\u{feff}a,1,\"x,y\"\r\n\r\nb,2,\"say \"\"hi\"\"\"\nc,3,");
        assert_eq!(rows[0], vec!["a", "1", "x,y"]);
        assert_eq!(rows[1], vec!["b", "2", "say \"hi\""]);
        assert_eq!(rows[2], vec!["c", "3", ""]);
        assert_eq!(rows.len(), 3);
    }

    #[test]
    fn loads_sorted_by_count_with_aliases() {
        let root = tempfile::tempdir().unwrap();
        std::fs::write(
            root.path().join("a.csv"),
            "tag,count,aliases\nBlue Eyes,100,\"aqua_eyes, cyan eyes\"\n1girl,500,\"1_girl,one girl\"\n",
        )
        .unwrap();
        std::fs::write(root.path().join("b.CSV"), "blue_eyes,300,\"aqua_eyes,blue_iris\"\nrare,,\n").unwrap();
        let d = load(root.path());
        assert_eq!(d.tags, vec!["1girl", "blue_eyes", "rare"]);
        assert_eq!(d.counts, vec![500, 300, 0]);
        let blue: Vec<&str> = d.aliases.iter().filter(|(i, _)| *i == 1).map(|(_, a)| a.as_str()).collect();
        assert_eq!(blue, vec!["aqua_eyes", "cyan_eyes", "blue_iris"]);
        assert_eq!(d.files.len(), 2);
        assert!(d.skipped.is_empty());
    }

    #[test]
    fn skips_other_formats() {
        let root = tempfile::tempdir().unwrap();
        // tagcomplete's four columns, and WD tagger's selected_tags.csv
        std::fs::write(root.path().join("danbooru.csv"), "1girl,0,4800000,\"1_girl\"\n").unwrap();
        std::fs::write(root.path().join("wd.csv"), "tag_id,name,category,count\n1,1girl,0,5\n").unwrap();
        std::fs::write(root.path().join("words.csv"), "tag,count,aliases\nword,notanumber,\n").unwrap();
        std::fs::write(root.path().join("empty.csv"), "").unwrap();
        std::fs::write(root.path().join("notes.txt"), "a,1,").unwrap();
        let d = load(root.path());
        assert!(d.tags.is_empty());
        assert!(d.files.is_empty());
        let names: Vec<&str> = d.skipped.iter().map(|s| s.name.as_str()).collect();
        assert_eq!(names, vec!["danbooru.csv", "empty.csv", "wd.csv", "words.csv"]);
    }

    #[test]
    fn missing_folder_is_empty() {
        let d = load(Path::new("/does/not/exist"));
        assert!(d.tags.is_empty() && d.skipped.is_empty());
    }
}
