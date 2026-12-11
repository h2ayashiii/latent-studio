//! ComfyUI's release tags, for the version list in the backend settings. Read from GitHub's API
//! when the settings ask for them; the setup itself uses only the tag that was chosen.

use std::time::Duration;

use serde::Deserialize;

const TAGS_URL: &str = "https://api.github.com/repos/Comfy-Org/ComfyUI/tags?per_page=100";

#[derive(Deserialize)]
struct Tag {
    name: String,
}

/// `v0.48.1` → (0, 48, 1); other tags (pre-releases, names) are not versions
pub fn version_of(tag: &str) -> Option<(u64, u64, u64)> {
    let mut parts = tag.strip_prefix('v')?.split('.');
    let major = parts.next()?.parse().ok()?;
    let minor = parts.next()?.parse().ok()?;
    let patch = parts.next().map_or(Some(0), |p| p.parse().ok())?;
    parts.next().is_none().then_some((major, minor, patch))
}

/// Release tags, newest first
pub fn release_tags(names: impl IntoIterator<Item = String>) -> Vec<String> {
    let mut tags: Vec<(u64, u64, u64, String)> =
        names.into_iter().filter_map(|n| version_of(&n).map(|(a, b, c)| (a, b, c, n))).collect();
    tags.sort_by_key(|t| std::cmp::Reverse((t.0, t.1, t.2)));
    tags.into_iter().map(|t| t.3).collect()
}

pub async fn fetch() -> Result<Vec<String>, String> {
    let client = reqwest::Client::builder()
        .user_agent("LatentStudio")
        .connect_timeout(Duration::from_secs(10))
        .timeout(Duration::from_secs(20))
        .build()
        .map_err(|e| e.to_string())?;
    let response = client
        .get(TAGS_URL)
        .header("Accept", "application/vnd.github+json")
        .send()
        .await
        .map_err(|e| format!("Could not reach GitHub: {e}"))?;
    if !response.status().is_success() {
        return Err(format!("GitHub answered {}", response.status()));
    }
    let body = response.text().await.map_err(|e| e.to_string())?;
    let tags: Vec<Tag> = serde_json::from_str(&body).map_err(|e| format!("Unexpected answer from GitHub: {e}"))?;
    Ok(release_tags(tags.into_iter().map(|t| t.name)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_release_tags_newest_first() {
        let names = ["v0.3.9", "v0.48.1", "latest", "v0.48.0", "v0.10.0", "v1.0.0-rc1", "v0.4"];
        assert_eq!(release_tags(names.iter().map(|s| s.to_string())), ["v0.48.1", "v0.48.0", "v0.10.0", "v0.4", "v0.3.9"]);
    }
}
