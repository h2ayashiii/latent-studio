//! Civitai's public API: model version by file hash.
//!
//! `GET /api/v1/model-versions/by-hash/<SHA256>` needs no account for public models.
//! An API key (Civitai account settings) is only sent when the user sets one.

use std::net::IpAddr;
use std::time::Duration;

/// Environment variable with another base URL, for tests
#[cfg(test)]
pub const BASE_URL_ENV: &str = "LATENT_STUDIO_CIVITAI_URL";
const BASE_URL: &str = "https://civitai.com";
/// Largest JSON response read from the Civitai API
const MAX_JSON_BYTES: usize = 10 << 20;
/// Largest preview image that is downloaded
const MAX_IMAGE_BYTES: usize = 30 << 20;

fn is_disallowed_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => {
            v4.is_loopback()
                || v4.is_private()
                || v4.is_link_local()
                || v4.is_unspecified()
                || v4.is_broadcast()
                || v4.is_multicast()
        }
        IpAddr::V6(v6) => {
            let first = v6.segments()[0];
            v6.is_loopback()
                || v6.is_unspecified()
                || v6.is_multicast()
                || (first & 0xfe00) == 0xfc00
                || (first & 0xffc0) == 0xfe80
                || v6.to_ipv4_mapped().is_some_and(|v4| is_disallowed_ip(IpAddr::V4(v4)))
        }
    }
}

fn is_safe_remote_url(url: &url::Url, #[cfg_attr(not(test), allow(unused_variables))] test_base: &str) -> bool {
    #[cfg(test)]
    if url::Url::parse(test_base).is_ok_and(|base| base.origin() == url.origin()) {
        return true;
    }
    if url.scheme() != "https" {
        return false;
    }
    match url.host() {
        Some(url::Host::Domain(domain)) => {
            let lower = domain.to_ascii_lowercase();
            lower != "localhost" && !lower.ends_with(".localhost")
        }
        Some(url::Host::Ipv4(ip)) => !is_disallowed_ip(IpAddr::V4(ip)),
        Some(url::Host::Ipv6(ip)) => !is_disallowed_ip(IpAddr::V6(ip)),
        None => false,
    }
}

async fn read_bytes_limited(mut response: reqwest::Response, limit: usize, err_msg: &str) -> Result<Vec<u8>, String> {
    if response.content_length().is_some_and(|len| len > limit as u64) {
        return Err(err_msg.to_string());
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|e| e.to_string())? {
        if bytes.len() + chunk.len() > limit {
            return Err(err_msg.to_string());
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(bytes)
}

pub struct Civitai {
    client: reqwest::Client,
    base: String,
    api_key: Option<String>,
}

pub enum Lookup {
    Found(String),
    NotFound,
}

impl Civitai {
    pub fn new(api_key: Option<String>) -> Result<Self, String> {
        #[cfg(test)]
        let base = std::env::var(BASE_URL_ENV).unwrap_or_else(|_| BASE_URL.into());
        #[cfg(not(test))]
        let base = BASE_URL.to_string();
        let base = base.trim_end_matches('/').to_string();
        let redirect_base = base.clone();
        let policy = reqwest::redirect::Policy::custom(move |attempt| {
            if attempt.previous().len() >= 5 {
                attempt.error("Too many redirects")
            } else if !is_safe_remote_url(attempt.url(), &redirect_base) {
                attempt.error("Blocked redirect to disallowed host or scheme")
            } else {
                attempt.follow()
            }
        });
        let client = reqwest::Client::builder()
            .user_agent("LatentStudio")
            .redirect(policy)
            .connect_timeout(Duration::from_secs(15))
            .timeout(Duration::from_secs(60))
            .build()
            .map_err(|e| e.to_string())?;
        Ok(Self { client, base, api_key: api_key.filter(|k| !k.trim().is_empty()) })
    }

    /// Whether the API key may be sent to `url`: Civitai's own hosts over HTTPS (and the test
    /// server under `#[cfg(test)]`). Image URLs come from Civitai's answers and could point anywhere.
    fn sends_key_to(&self, url: &str) -> bool {
        let Ok(url) = url::Url::parse(url) else { return false };
        let civitai = url.scheme() == "https"
            && url.host_str().is_some_and(|host| {
                let host = host.to_ascii_lowercase();
                host == "civitai.com" || host.ends_with(".civitai.com")
            });
        #[cfg(test)]
        if url::Url::parse(&self.base).is_ok_and(|base| base.origin() == url.origin()) {
            return true;
        }
        civitai
    }

    fn get(&self, url: &str) -> reqwest::RequestBuilder {
        let request = self.client.get(url);
        match &self.api_key {
            Some(key) if self.sends_key_to(url) => request.bearer_auth(key.trim()),
            _ => request,
        }
    }

    /// The model version JSON for a SHA256, or NotFound
    pub async fn by_hash(&self, sha256: &str) -> Result<Lookup, String> {
        let url = format!("{}/api/v1/model-versions/by-hash/{}", self.base, sha256.to_uppercase());
        let response = self.get(&url).send().await.map_err(|e| format!("Could not reach Civitai: {e}"))?;
        let status = response.status();
        let bytes = read_bytes_limited(response, MAX_JSON_BYTES, "Civitai response is too large").await?;
        let body = String::from_utf8(bytes).map_err(|e| e.to_string())?;
        match status.as_u16() {
            200 => Ok(Lookup::Found(body)),
            404 => Ok(Lookup::NotFound),
            401 | 403 => Err(format!("Civitai refused the request ({status}). Check the API key.")),
            429 => Err("Civitai is limiting requests. Try again later.".into()),
            _ => Err(format!("Civitai answered {status}")),
        }
    }

    /// The model (tags, author, description). Failures are left to the caller to ignore.
    pub async fn model(&self, model_id: i64) -> Result<String, String> {
        let url = format!("{}/api/v1/models/{model_id}", self.base);
        let response = self.get(&url).send().await.map_err(|e| e.to_string())?;
        if !response.status().is_success() {
            return Err(format!("Civitai answered {}", response.status()));
        }
        let bytes = read_bytes_limited(response, MAX_JSON_BYTES, "Civitai response is too large").await?;
        String::from_utf8(bytes).map_err(|e| e.to_string())
    }

    /// An image, limited to 30 MB (also when the server does not say the length).
    /// Image URLs come from API answers: only safe remote URLs are allowed and the API key is never sent.
    pub async fn download(&self, url: &str) -> Result<Vec<u8>, String> {
        let parsed = url::Url::parse(url).map_err(|e| format!("Invalid image URL: {e}"))?;
        if !is_safe_remote_url(&parsed, &self.base) {
            return Err("Blocked image download from disallowed host or scheme".into());
        }
        let response = self.client.get(parsed).send().await.map_err(|e| e.to_string())?;
        if !response.status().is_success() {
            return Err(format!("Image download failed ({})", response.status()));
        }
        read_bytes_limited(response, MAX_IMAGE_BYTES, "The preview image is too large").await
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn client(base: &str) -> Civitai {
        Civitai { client: reqwest::Client::new(), base: base.into(), api_key: Some("key".into()) }
    }

    #[test]
    fn sends_the_key_only_to_civitai() {
        let civitai = client(BASE_URL);
        assert!(civitai.sends_key_to("https://civitai.com/api/v1/models/1"));
        assert!(civitai.sends_key_to("https://image.civitai.com/x/width=450/a.jpeg"));
        assert!(!civitai.sends_key_to("http://image.civitai.com/a.jpeg"));
        assert!(!civitai.sends_key_to("https://civitai.com.example.org/a.jpeg"));
        assert!(!civitai.sends_key_to("https://example.org/civitai.com/a.jpeg"));
        assert!(!civitai.sends_key_to("not a url"));
        // The test server set by LATENT_STUDIO_CIVITAI_URL
        let local = client("http://127.0.0.1:4000");
        assert!(local.sends_key_to("http://127.0.0.1:4000/img.png"));
        assert!(!local.sends_key_to("http://127.0.0.1:4001/img.png"));
    }
}
