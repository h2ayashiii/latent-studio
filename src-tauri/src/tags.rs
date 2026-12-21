//! Tag dictionary for the prompt's word suggestions: the `.csv` files in `<Documents>/LatentStudio/Tags`.
//!
//! A file has the columns `tag,count,aliases` (an optional header row; `aliases` is one quoted
//! field with names separated by commas). Files in another format are skipped, not loaded.
//! The result is one list sorted by count, so the frontend can stop searching at the first hits.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{OnceLock, RwLock};

use serde::Serialize;
use tauri::AppHandle;

/// A file larger than this is skipped (tag lists are a few MB)
const MAX_FILE_BYTES: u64 = 128 * 1024 * 1024;
/// Only the most used tags are kept, so a huge list cannot make the app heavy
const MAX_TAGS: usize = 300_000;
const MAX_TAG_LEN: usize = 100;
const MAX_ALIASES: usize = 20;

pub const DEFAULT_SEARCH_LIMIT: usize = 30;
pub const MIN_QUERY_CHARS: usize = 3;

#[derive(Debug, Default, PartialEq)]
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
    /// First 2 chars of any `_`-separated word in `tags[i]` -> indices in `count` order
    tag_buckets: HashMap<(char, char), Vec<u32>>,
    /// First 2 chars of any `_`-separated word in `aliases[j].1` -> positions in `aliases` in `count` order
    alias_buckets: HashMap<(char, char), Vec<u32>>,
}

#[derive(Debug, Default, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TagLoadSummary {
    pub dir: String,
    pub total: usize,
    pub files: Vec<TagFile>,
    pub skipped: Vec<SkippedFile>,
}

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TagMatch {
    pub tag: String,
    pub count: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub alias: Option<String>,
}

fn store() -> &'static RwLock<TagDictionary> {
    static STORE: OnceLock<RwLock<TagDictionary>> = OnceLock::new();
    STORE.get_or_init(|| RwLock::new(TagDictionary::default()))
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct TagFile {
    pub name: String,
    pub tags: usize,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct SkippedFile {
    pub name: String,
    pub reason: String,
}

pub fn dir(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(crate::backend::documents_home(app)?.join("Tags"))
}

/// Lowercase, words joined with `_`
fn normalize(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for (i, word) in raw.split_whitespace().enumerate() {
        if i > 0 {
            out.push('_');
        }
        for c in word.chars() {
            if c.is_ascii() {
                out.push(c.to_ascii_lowercase());
            } else {
                for lc in c.to_lowercase() {
                    out.push(lc);
                }
            }
        }
    }
    out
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
    let mut wrong_cols = 0usize;
    let mut first = true;
    let mut parsed: Vec<(String, u64, Vec<String>)> = Vec::new();
    for_each_record(text, |fields| {
        let was_first = std::mem::take(&mut first);
        if fields.len() != 3 {
            rows += 1;
            wrong_cols += 1;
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
        let aliases: Vec<String> = fields[2]
            .split(',')
            .map(normalize)
            .filter(|a| !a.is_empty() && *a != tag && a.chars().count() <= MAX_TAG_LEN)
            .collect();
        parsed.push((tag, count, aliases));
    });
    let valid = parsed.len();
    if valid == 0 || wrong_cols > valid {
        return Err(if rows == 0 {
            "empty".to_string()
        } else {
            "not in the format tag,count,aliases".to_string()
        });
    }
    for (tag, count, aliases) in parsed {
        let entry = tags.entry(tag).or_default();
        entry.count = entry.count.max(count);
        for alias in aliases {
            if entry.aliases.len() >= MAX_ALIASES {
                break;
            }
            if !entry.aliases.contains(&alias) {
                entry.aliases.push(alias);
            }
        }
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
        let idx = index as u32;
        add_word_prefixes(&tag, idx, &mut dictionary.tag_buckets);
        dictionary.tags.push(tag);
        dictionary.counts.push(entry.count);
        for alias in entry.aliases {
            let alias_idx = dictionary.aliases.len() as u32;
            add_word_prefixes(&alias, alias_idx, &mut dictionary.alias_buckets);
            dictionary.aliases.push((idx, alias));
        }
    }
    dictionary
}

fn prefix2(s: &str) -> Option<(char, char)> {
    let mut chars = s.chars();
    let a = chars.next()?;
    let b = chars.next()?;
    Some((a, b))
}

/// Registers the first 2 characters starting at index 0 and right after each `_` so both `startsWith`
/// and word-start (`_query`) searches (including 1-character leading words like `t_shirt` or `1_girl`)
/// only scan the matching bucket.
fn add_word_prefixes(name: &str, value: u32, buckets: &mut HashMap<(char, char), Vec<u32>>) {
    let mut seen: Vec<(char, char)> = Vec::new();
    let starts = std::iter::once(0).chain(name.match_indices('_').map(|(i, _)| i + 1));
    for start in starts {
        if let Some(key) = prefix2(&name[start..]) {
            if !seen.contains(&key) {
                buckets.entry(key).or_default().push(value);
                seen.push(key);
            }
        }
    }
}

pub fn normalize_query(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let mut chars = raw.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\\' && matches!(chars.peek(), Some('(' | ')')) {
            out.push(chars.next().unwrap());
        } else {
            out.push(c);
        }
    }
    normalize(&out)
}

pub fn search(dict: &TagDictionary, raw_query: &str, limit: usize) -> Vec<TagMatch> {
    let query = normalize_query(raw_query);
    if query.chars().count() < MIN_QUERY_CHARS || limit == 0 {
        return Vec::new();
    }
    let Some(key) = prefix2(&query) else { return Vec::new() };
    let word_query = format!("_{query}");
    let mut found = Vec::with_capacity(limit);
    let mut seen = HashSet::new();

    if let Some(bucket) = dict.tag_buckets.get(&key) {
        for &idx in bucket {
            if found.len() >= limit {
                return found;
            }
            let tag = &dict.tags[idx as usize];
            if tag.starts_with(&query) && seen.insert(idx) {
                found.push(TagMatch { tag: tag.clone(), count: dict.counts[idx as usize], alias: None });
            }
        }
        for &idx in bucket {
            if found.len() >= limit {
                return found;
            }
            if seen.contains(&idx) {
                continue;
            }
            let tag = &dict.tags[idx as usize];
            if tag.contains(&word_query) && seen.insert(idx) {
                found.push(TagMatch { tag: tag.clone(), count: dict.counts[idx as usize], alias: None });
            }
        }
    }

    if let Some(bucket) = dict.alias_buckets.get(&key) {
        for &alias_idx in bucket {
            if found.len() >= limit {
                return found;
            }
            let (idx, alias) = &dict.aliases[alias_idx as usize];
            if seen.contains(idx) {
                continue;
            }
            if (alias.starts_with(&query) || alias.contains(&word_query)) && seen.insert(*idx) {
                found.push(TagMatch {
                    tag: dict.tags[*idx as usize].clone(),
                    count: dict.counts[*idx as usize],
                    alias: Some(alias.clone()),
                });
            }
        }
    }
    found
}

#[tauri::command]
pub async fn tags_load(app: AppHandle) -> Result<TagLoadSummary, String> {
    let dir = dir(&app)?;
    let dict = tokio::task::spawn_blocking(move || {
        let _ = std::fs::create_dir_all(&dir);
        load(&dir)
    })
    .await
    .map_err(|e| e.to_string())?;
    let summary = TagLoadSummary {
        dir: dict.dir.clone(),
        total: dict.tags.len(),
        files: dict.files.clone(),
        skipped: dict.skipped.clone(),
    };
    *store().write().map_err(|e| e.to_string())? = dict;
    Ok(summary)
}

#[tauri::command]
pub async fn tags_search(query: String, limit: Option<usize>) -> Result<Vec<TagMatch>, String> {
    tokio::task::spawn_blocking(move || {
        let dict = store().read().map_err(|e| e.to_string())?;
        Ok(search(&dict, &query, limit.unwrap_or(DEFAULT_SEARCH_LIMIT).min(100)))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn tags_open_folder(app: AppHandle) -> Result<(), String> {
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
    fn skips_mostly_four_column_csv_even_with_one_three_col_row() {
        let root = tempfile::tempdir().unwrap();
        std::fs::write(
            root.path().join("bad.csv"),
            "1girl,0,4800000,\"a\"\nblue_eyes,0,3000,\"b\"\naccidental_three_col,100,\n",
        )
        .unwrap();
        let d = load(root.path());
        assert!(d.tags.is_empty());
        assert_eq!(d.skipped.len(), 1);
    }

    #[test]
    fn searches_using_prefix_buckets_in_count_order() {
        let root = tempfile::tempdir().unwrap();
        std::fs::write(
            root.path().join("a.csv"),
            "tag,count,aliases\nblue_eyes,3000,\"aqua_eyes\"\nblue_sky,2000,\neyes_closed,1000,\nlight_blue_eyes,10,\nhatsune_miku_(vocaloid),1500,\"初音ミク\"\n",
        )
        .unwrap();
        let d = load(root.path());
        let eyes: Vec<String> = search(&d, "eyes", 30).into_iter().map(|m| m.tag).collect();
        assert_eq!(eyes, vec!["eyes_closed", "blue_eyes", "light_blue_eyes"]);
        let blue: Vec<String> = search(&d, "Blue", 2).into_iter().map(|m| m.tag).collect();
        assert_eq!(blue, vec!["blue_eyes", "blue_sky"]);
        let alias = search(&d, "初音ミ", 30);
        assert_eq!(alias, vec![TagMatch { tag: "hatsune_miku_(vocaloid)".into(), count: 1500, alias: Some("初音ミク".into()) }]);
        assert!(search(&d, "bl", 30).is_empty());
    }

    #[test]
    fn searches_single_char_leading_word_tags() {
        let root = tempfile::tempdir().unwrap();
        std::fs::write(
            root.path().join("a.csv"),
            "tag,count,aliases\nt_shirt,4000,\"v_neck\"\nwhite_t_shirt,2000,\n1girl,5000,\"1_girl\"\n",
        )
        .unwrap();
        let d = load(root.path());
        let shirts: Vec<String> = search(&d, "t_sh", 10).into_iter().map(|m| m.tag).collect();
        assert_eq!(shirts, vec!["t_shirt", "white_t_shirt"]);
        let vneck = search(&d, "v_ne", 10);
        assert_eq!(vneck.len(), 1);
        assert_eq!(vneck[0].tag, "t_shirt");
        assert_eq!(vneck[0].alias.as_deref(), Some("v_neck"));
        let girl = search(&d, "1_g", 10);
        assert_eq!(girl.len(), 1);
        assert_eq!(girl[0].tag, "1girl");
    }

    #[test]
    fn missing_folder_is_empty() {
        let d = load(Path::new("/does/not/exist"));
        assert!(d.tags.is_empty() && d.skipped.is_empty());
    }
}
