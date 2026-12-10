//! Civitai's public API: model version by file hash.
//!
//! `GET /api/v1/model-versions/by-hash/<SHA256>` needs no account for public models.
//! An API key (Civitai account settings) is only sent when the user sets one.

use std::time::Duration;

/// Environment variable with another base URL, for tests
pub const BASE_URL_ENV: &str = "LATENT_STUDIO_CIVITAI_URL";
const BASE_URL: &str = "https://civitai.com";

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

    fn get(&self, url: &str) -> reqwest::RequestBuilder {
        let request = self.client.get(url);
        match &self.api_key {
            Some(key) => request.bearer_auth(key.trim()),
            None => request,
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

    /// An image, limited to 30 MB
    pub async fn download(&self, url: &str) -> Result<Vec<u8>, String> {
        let response = self.get(url).send().await.map_err(|e| e.to_string())?;
        if !response.status().is_success() {
            return Err(format!("Image download failed ({})", response.status()));
        }
        if response.content_length().is_some_and(|len| len > 30 << 20) {
            return Err("The preview image is too large".into());
        }
        let bytes = response.bytes().await.map_err(|e| e.to_string())?;
        Ok(bytes.to_vec())
    }
}
