//! ComfyUI's releases, for the version list in the backend settings. Read from GitHub's API
//! (`/releases`, newest first; drafts and pre-releases are left out) when the settings ask for
//! them; the setup itself uses only the tag that was chosen.

use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::Deserialize;

const RELEASES_URL: &str = "https://api.github.com/repos/Comfy-Org/ComfyUI/releases?per_page=100";

#[derive(Deserialize)]
struct Release {
    tag_name: String,
    #[serde(default)]
    draft: bool,
    #[serde(default)]
    prerelease: bool,
}

/// Tags of the published releases in a `/releases` answer, newest first
pub fn parse_releases(body: &str) -> Result<Vec<String>, String> {
    let releases: Vec<Release> = serde_json::from_str(body).map_err(|e| format!("Unexpected answer from GitHub: {e}"))?;
    Ok(release_tags(releases.into_iter().filter(|r| !r.draft && !r.prerelease).map(|r| r.tag_name)))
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

/// How long a list read from GitHub is used before it is read again. GitHub allows 60 requests an hour
/// without signing in, shared by everything on the same IP address.
const CACHE_FOR: Duration = Duration::from_secs(60 * 60);

struct Cached {
    at: Instant,
    tags: Vec<String>,
}

/// The last list read. The lock is held while reading, so calls at the same time make one request.
static CACHE: tokio::sync::Mutex<Option<Cached>> = tokio::sync::Mutex::const_new(None);

/// ComfyUI's release tags, newest first: from the list kept for an hour, else from GitHub.
/// When GitHub cannot be read, an older list is used if there is one.
pub async fn fetch() -> Result<Vec<String>, String> {
    let mut cache = CACHE.lock().await;
    if let Some(cached) = cache.as_ref().filter(|c| c.at.elapsed() < CACHE_FOR) {
        return Ok(cached.tags.clone());
    }
    match fetch_from_github().await {
        Ok(tags) => {
            *cache = Some(Cached { at: Instant::now(), tags: tags.clone() });
            Ok(tags)
        }
        Err(error) => cache.as_ref().map(|c| c.tags.clone()).ok_or(error),
    }
}

async fn fetch_from_github() -> Result<Vec<String>, String> {
    let client = reqwest::Client::builder()
        .user_agent("LatentStudio")
        .connect_timeout(Duration::from_secs(10))
        .timeout(Duration::from_secs(20))
        .build()
        .map_err(|e| e.to_string())?;
    let response = client
        .get(RELEASES_URL)
        .header("Accept", "application/vnd.github+json")
        .header("X-GitHub-Api-Version", "2022-11-28")
        .send()
        .await
        .map_err(|e| format!("Could not reach GitHub: {e}"))?;
    let status = response.status();
    if !status.is_success() {
        let header = |name: &str| response.headers().get(name).and_then(|v| v.to_str().ok()).map(str::to_string);
        let now = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_secs());
        return Err(error_message(
            status.as_u16(),
            header("x-ratelimit-remaining").as_deref(),
            header("x-ratelimit-reset").as_deref(),
            now,
        ));
    }
    let body = response.text().await.map_err(|e| e.to_string())?;
    let tags = parse_releases(&body)?;
    if tags.is_empty() {
        return Err("GitHub listed no ComfyUI releases".into());
    }
    Ok(tags)
}

/// The error for a failed request; GitHub's rate limit says when it can be tried again
pub fn error_message(status: u16, remaining: Option<&str>, reset: Option<&str>, now: u64) -> String {
    let limited = matches!(status, 403 | 429) && remaining == Some("0");
    if !limited {
        return format!("GitHub answered {status}");
    }
    let minutes = reset.and_then(|r| r.parse::<u64>().ok()).map(|r| r.saturating_sub(now).div_ceil(60).max(1));
    match minutes {
        Some(m) => format!(
            "GitHub's limit for requests without signing in was reached (60 an hour for this network). Try again in {m} min."
        ),
        None => "GitHub's limit for requests without signing in was reached. Try again later.".into(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_release_tags_newest_first() {
        let names = ["v0.3.9", "v0.48.1", "latest", "v0.48.0", "v0.10.0", "v1.0.0-rc1", "v0.4"];
        assert_eq!(release_tags(names.iter().map(|s| s.to_string())), ["v0.48.1", "v0.48.0", "v0.10.0", "v0.4", "v0.3.9"]);
    }

    #[test]
    fn explains_the_rate_limit() {
        assert_eq!(error_message(404, None, None, 0), "GitHub answered 404");
        assert_eq!(error_message(403, Some("12"), Some("1000"), 0), "GitHub answered 403");
        let limited = error_message(403, Some("0"), Some("1000"), 100);
        assert!(limited.contains("Try again in 15 min"), "{limited}");
        assert!(error_message(429, Some("0"), None, 0).contains("Try again later"));
    }

    #[test]
    fn reads_published_releases() {
        let body = r#"[
            {"tag_name":"v0.48.2","draft":false,"prerelease":false,"name":"v0.48.2"},
            {"tag_name":"v0.49.0","draft":true,"prerelease":false},
            {"tag_name":"v0.49.0-beta","draft":false,"prerelease":true},
            {"tag_name":"v0.9.2","draft":false,"prerelease":false},
            {"tag_name":"v0.48.1","draft":false,"prerelease":false}
        ]"#;
        assert_eq!(parse_releases(body).unwrap(), ["v0.48.2", "v0.48.1", "v0.9.2"]);
        assert!(parse_releases("{\"message\":\"rate limited\"}").is_err());
    }
}
