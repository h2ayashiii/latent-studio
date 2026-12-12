//! Civitai's public API: model version by file hash.
//!
//! `GET /api/v1/model-versions/by-hash/<SHA256>` needs no account for public models.
//! An API key (Civitai account settings) is only sent when the user sets one.

use std::time::Duration;

/// Environment variable with another base URL, for tests
pub const BASE_URL_ENV: &str = "LATENT_STUDIO_CIVITAI_URL";
const BASE_URL: &str = "https://civitai.com";
/// Largest preview image that is downloaded
const MAX_IMAGE_BYTES: usize = 30 << 20;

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
        let client = reqwest::Client::builder()
            .user_agent("LatentStudio")
            .connect_timeout(Duration::from_secs(15))
            .timeout(Duration::from_secs(60))
            .build()
            .map_err(|e| e.to_string())?;
        let base = std::env::var(BASE_URL_ENV).unwrap_or_else(|_| BASE_URL.into());
        Ok(Self { client, base: base.trim_end_matches('/').into(), api_key: api_key.filter(|k| !k.trim().is_empty()) })
    }

    /// Whether the API key may be sent to `url`: Civitai's own hosts over HTTPS, or the base URL
    /// (the test server). Image URLs come from Civitai's answers and could point anywhere.
    fn sends_key_to(&self, url: &str) -> bool {
        let Ok(url) = url::Url::parse(url) else { return false };
        let civitai = url.scheme() == "https"
            && url.host_str().is_some_and(|host| {
                let host = host.to_ascii_lowercase();
                host == "civitai.com" || host.ends_with(".civitai.com")
            });
        civitai || url::Url::parse(&self.base).is_ok_and(|base| base.origin() == url.origin())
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
        let body = response.text().await.map_err(|e| e.to_string())?;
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
        response.text().await.map_err(|e| e.to_string())
    }

    /// An image, limited to 30 MB (also when the server does not say the length)
    pub async fn download(&self, url: &str) -> Result<Vec<u8>, String> {
        let mut response = self.get(url).send().await.map_err(|e| e.to_string())?;
        if !response.status().is_success() {
            return Err(format!("Image download failed ({})", response.status()));
        }
        let too_large = || "The preview image is too large".to_string();
        if response.content_length().is_some_and(|len| len > MAX_IMAGE_BYTES as u64) {
            return Err(too_large());
        }
        let mut bytes = Vec::new();
        while let Some(chunk) = response.chunk().await.map_err(|e| e.to_string())? {
            if bytes.len() + chunk.len() > MAX_IMAGE_BYTES {
                return Err(too_large());
            }
            bytes.extend_from_slice(&chunk);
        }
        Ok(bytes)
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
