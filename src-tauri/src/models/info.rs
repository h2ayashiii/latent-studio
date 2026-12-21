//! Model information: from Civitai, from Stability Matrix's `.cm-info.json`, or from
//! `.civitai.info` (the Civitai API response saved next to the model by other tools).
//!
//! All three are read into one `ModelInfo`. Unknown or missing fields are ignored.

use std::collections::HashMap;
use std::path::Path;

use serde::{Deserialize, Serialize};
use serde_json::Value;

/// PNG text chunk keyword for model metadata embedded in `<stem>.preview.png`
pub const EMBEDDED_META_KEY: &str = "latent-studio-model";
pub const EMBEDDED_META_VERSION: u32 = 1;

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelInfo {
    /// "civitai", "stabilityMatrix" or "civitaiInfo"
    pub source: String,
    pub model_id: Option<i64>,
    pub version_id: Option<i64>,
    pub model_name: Option<String>,
    pub version_name: Option<String>,
    /// Civitai's model type: Checkpoint, LORA, TextualInversion, ...
    pub model_type: Option<String>,
    pub base_model: Option<String>,
    pub trained_words: Vec<String>,
    pub tags: Vec<String>,
    pub nsfw: bool,
    pub author: Option<String>,
    /// HTML from Civitai
    pub description: Option<String>,
    /// Model page on Civitai
    pub url: Option<String>,
}

/// Civitai metadata embedded directly inside `<model>.preview.png`
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EmbeddedModelMeta {
    pub version: u32,
    pub fetched_at: i64,
    #[serde(default)]
    pub sha256: Option<String>,
    pub info: ModelInfo,
}

/// Reads embedded Civitai metadata from a PNG preview file beside a model.
pub fn read_embedded(path: &Path) -> Option<EmbeddedModelMeta> {
    let text = crate::gallery::meta::read_png_text_chunk(path, EMBEDDED_META_KEY)?;
    serde_json::from_str::<EmbeddedModelMeta>(&text).ok()
}

/// Embeds Civitai metadata into a PNG image's text chunk (before IDAT).
pub fn embed_in_png(png_bytes: &[u8], meta: &EmbeddedModelMeta) -> Result<Vec<u8>, String> {
    let json = serde_json::to_string(meta).map_err(|e| e.to_string())?;
    crate::gallery::meta::with_text_chunk(png_bytes, EMBEDDED_META_KEY, &json)
}

impl ModelInfo {
    pub fn civitai_url(model_id: Option<i64>, version_id: Option<i64>) -> Option<String> {
        let model_id = model_id?;
        Some(match version_id {
            Some(version) => format!("https://civitai.com/models/{model_id}?modelVersionId={version}"),
            None => format!("https://civitai.com/models/{model_id}"),
        })
    }
}

/// A preview image offered by Civitai
#[derive(Debug, Clone, PartialEq)]
pub struct RemoteImage {
    pub url: String,
    /// Civitai's level: 1 is safe, higher is more explicit. None when not given.
    pub nsfw_level: Option<i64>,
}

fn deserialize_null_default<'de, D, T>(deserializer: D) -> Result<T, D::Error>
where
    T: Default + Deserialize<'de>,
    D: serde::Deserializer<'de>,
{
    Ok(Option::<T>::deserialize(deserializer)?.unwrap_or_default())
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
struct CivitaiVersion {
    id: Option<i64>,
    model_id: Option<i64>,
    name: Option<String>,
    base_model: Option<String>,
    #[serde(deserialize_with = "deserialize_null_default")]
    trained_words: Vec<String>,
    description: Option<String>,
    model: Option<CivitaiModel>,
    #[serde(deserialize_with = "deserialize_null_default")]
    images: Vec<CivitaiImage>,
    creator: Option<CivitaiCreator>,
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct CivitaiModel {
    name: Option<String>,
    #[serde(rename = "type")]
    model_type: Option<String>,
    nsfw: Option<bool>,
    #[serde(deserialize_with = "deserialize_null_default")]
    tags: Vec<Value>,
    description: Option<String>,
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct CivitaiCreator {
    username: Option<String>,
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
struct CivitaiImage {
    url: Option<String>,
    #[serde(rename = "type")]
    image_type: Option<String>,
    nsfw_level: Option<i64>,
    /// Older responses: "None", "Soft", "Mature", "X", or a bool
    nsfw: Option<Value>,
}

fn tag_names(tags: &[Value]) -> Vec<String> {
    tags.iter()
        .filter_map(|tag| match tag {
            Value::String(name) => Some(name.clone()),
            Value::Object(map) => map.get("name").and_then(Value::as_str).map(String::from),
            _ => None,
        })
        .collect()
}

fn from_civitai_parsed(version: CivitaiVersion, source: &str) -> (ModelInfo, Vec<RemoteImage>) {
    let model = version.model.unwrap_or_default();
    let images = version
        .images
        .into_iter()
        .filter(|image| image.image_type.as_deref().unwrap_or("image") == "image")
        .filter_map(|image| {
            let level = image.nsfw_level.or_else(|| match &image.nsfw {
                Some(Value::Bool(nsfw)) => Some(if *nsfw { 4 } else { 1 }),
                Some(Value::String(level)) => Some(if level == "None" { 1 } else { 4 }),
                _ => None,
            });
            image.url.map(|url| RemoteImage { url, nsfw_level: level })
        })
        .collect();
    let info = ModelInfo {
        source: source.into(),
        model_id: version.model_id,
        version_id: version.id,
        model_name: model.name,
        version_name: version.name,
        model_type: model.model_type,
        base_model: version.base_model,
        trained_words: version.trained_words.into_iter().filter(|w| !w.trim().is_empty()).collect(),
        tags: tag_names(&model.tags),
        nsfw: model.nsfw.unwrap_or(false),
        author: version.creator.and_then(|c| c.username),
        description: version.description.or(model.description),
        url: ModelInfo::civitai_url(version.model_id, version.id),
    };
    (info, images)
}

/// Civitai's model version (the response of `/api/v1/model-versions/by-hash/<hash>`)
pub fn from_civitai(json: &str, source: &str) -> Result<(ModelInfo, Vec<RemoteImage>), String> {
    let version: CivitaiVersion = serde_json::from_str(json).map_err(|e| format!("Unexpected answer from Civitai: {e}"))?;
    Ok(from_civitai_parsed(version, source))
}

/// Same as `from_civitai`, directly from an already-parsed JSON `Value`
pub fn from_civitai_value(value: &Value, source: &str) -> Result<(ModelInfo, Vec<RemoteImage>), String> {
    let version: CivitaiVersion =
        serde_json::from_value(value.clone()).map_err(|e| format!("Unexpected answer from Civitai: {e}"))?;
    Ok(from_civitai_parsed(version, source))
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct CivitaiModelDetails {
    name: Option<String>,
    #[serde(rename = "type")]
    model_type: Option<String>,
    nsfw: Option<bool>,
    #[serde(deserialize_with = "deserialize_null_default")]
    tags: Vec<Value>,
    description: Option<String>,
    creator: Option<CivitaiCreator>,
}

fn merge_civitai_model_parsed(info: &mut ModelInfo, model: CivitaiModelDetails) {
    let tags = tag_names(&model.tags);
    if !tags.is_empty() {
        info.tags = tags;
    }
    info.author = info.author.take().or(model.creator.and_then(|c| c.username));
    info.description = info.description.take().or(model.description);
    info.model_name = info.model_name.take().or(model.name);
    info.model_type = info.model_type.take().or(model.model_type);
    info.nsfw = info.nsfw || model.nsfw.unwrap_or(false);
}

/// Adds what only the model (`/api/v1/models/<id>`) has: tags, author, and the model's description
pub fn merge_civitai_model(info: &mut ModelInfo, json: &str) {
    let Ok(model) = serde_json::from_str::<CivitaiModelDetails>(json) else { return };
    merge_civitai_model_parsed(info, model);
}

/// Same as `merge_civitai_model`, directly from an already-parsed JSON `Value`
pub fn merge_civitai_model_value(info: &mut ModelInfo, value: &Value) {
    let Ok(model) = serde_json::from_value::<CivitaiModelDetails>(value.clone()) else { return };
    merge_civitai_model_parsed(info, model);
}

/// Civitai serves images in other sizes when the size part of the URL is changed:
/// `/original=true/` or `/width=1024/` becomes `/width=<width>/`
pub fn resized_image_url(url: &str, width: u32) -> String {
    let parts: Vec<&str> = url.split('/').collect();
    let resized: Vec<String> = parts
        .iter()
        .map(|part| {
            if *part == "original=true" || (part.starts_with("width=") && part[6..].chars().all(|c| c.is_ascii_digit())) {
                format!("width={width}")
            } else {
                part.to_string()
            }
        })
        .collect();
    resized.join("/")
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "PascalCase", default)]
struct ConnectedInfo {
    model_id: Option<i64>,
    model_name: Option<String>,
    model_description: Option<String>,
    nsfw: Option<bool>,
    #[serde(deserialize_with = "deserialize_null_default")]
    tags: Vec<String>,
    /// A name or Stability Matrix's enum number
    model_type: Option<Value>,
    version_id: Option<i64>,
    version_name: Option<String>,
    author_username: Option<String>,
    base_model: Option<String>,
    trained_words: Option<Vec<String>>,
    hashes: Option<HashMap<String, Value>>,
    source_url: Option<String>,
    user_title: Option<String>,
}

/// Stability Matrix's `.cm-info.json`. Also returns the SHA256 it recorded, if any.
pub fn from_stability_matrix(json: &str) -> Result<(ModelInfo, Option<String>), String> {
    let info: ConnectedInfo = serde_json::from_str(json).map_err(|e| e.to_string())?;
    let sha256 = info
        .hashes
        .as_ref()
        .and_then(|h| h.iter().find(|(k, _)| k.eq_ignore_ascii_case("sha256")).map(|(_, v)| v.clone()))
        .and_then(|v| v.as_str().map(|s| s.to_ascii_lowercase()))
        .filter(|s| s.len() == 64 && s.chars().all(|c| c.is_ascii_hexdigit()));
    let model_type = match info.model_type {
        Some(Value::String(name)) => Some(name),
        _ => None,
    };
    let url = ModelInfo::civitai_url(info.model_id, info.version_id).or(info.source_url);
    Ok((
        ModelInfo {
            source: "stabilityMatrix".into(),
            model_id: info.model_id,
            version_id: info.version_id,
            model_name: info.user_title.or(info.model_name),
            version_name: info.version_name,
            model_type,
            base_model: info.base_model,
            trained_words: info.trained_words.unwrap_or_default(),
            tags: info.tags,
            nsfw: info.nsfw.unwrap_or(false),
            author: info.author_username,
            description: info.model_description,
            url,
        },
        sha256,
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    pub const CIVITAI_SAMPLE: &str = r#"{
      "id": 128713, "modelId": 4201, "name": "v6.0 (B1) VAE",
      "baseModel": "SD 1.5", "trainedWords": ["analog style", " "],
      "description": "<p>Version notes</p>",
      "model": { "name": "Realistic Vision", "type": "Checkpoint", "nsfw": false },
      "files": [{ "hashes": { "SHA256": "ABC" }, "primary": true }],
      "images": [
        { "url": "https://image.civitai.com/a.mp4", "type": "video", "nsfwLevel": 1 },
        { "url": "https://image.civitai.com/b.jpeg", "type": "image", "nsfwLevel": 8 },
        { "url": "https://image.civitai.com/c.jpeg", "nsfw": "None" }
      ]
    }"#;

    #[test]
    fn reads_civitai_versions() {
        let (info, images) = from_civitai(CIVITAI_SAMPLE, "civitai").unwrap();
        assert_eq!(info.model_name.as_deref(), Some("Realistic Vision"));
        assert_eq!(info.version_name.as_deref(), Some("v6.0 (B1) VAE"));
        assert_eq!(info.model_type.as_deref(), Some("Checkpoint"));
        assert_eq!(info.base_model.as_deref(), Some("SD 1.5"));
        assert_eq!(info.trained_words, vec!["analog style"]);
        assert_eq!(info.url.as_deref(), Some("https://civitai.com/models/4201?modelVersionId=128713"));
        assert_eq!(
            images,
            vec![
                RemoteImage { url: "https://image.civitai.com/b.jpeg".into(), nsfw_level: Some(8) },
                RemoteImage { url: "https://image.civitai.com/c.jpeg".into(), nsfw_level: Some(1) },
            ]
        );
    }

    #[test]
    fn merges_model_details_and_resizes_images() {
        let (mut info, _) = from_civitai(CIVITAI_SAMPLE, "civitai").unwrap();
        merge_civitai_model(
            &mut info,
            r#"{"name":"Other","tags":["photo","base model"],"creator":{"username":"someone"},"description":"<p>Model</p>"}"#,
        );
        assert_eq!(info.tags, vec!["photo", "base model"]);
        assert_eq!(info.author.as_deref(), Some("someone"));
        assert_eq!(info.model_name.as_deref(), Some("Realistic Vision"));
        assert_eq!(info.description.as_deref(), Some("<p>Version notes</p>"));
        assert_eq!(
            resized_image_url("https://image.civitai.com/abc/uuid/original=true/1.jpeg", 450),
            "https://image.civitai.com/abc/uuid/width=450/1.jpeg"
        );
        assert_eq!(
            resized_image_url("https://image.civitai.com/abc/uuid/width=1024/1.jpeg", 450),
            "https://image.civitai.com/abc/uuid/width=450/1.jpeg"
        );
        assert_eq!(resized_image_url("https://example.com/a.png", 450), "https://example.com/a.png");
    }

    #[test]
    fn reads_stability_matrix_info() {
        let json = r#"{"ModelId":1,"ModelName":"Detail Tweaker","ModelDescription":"d","Nsfw":false,
          "Tags":["detail"],"ModelType":"LORA","VersionId":2,"VersionName":"v1","BaseModel":"SD 1.5",
          "TrainedWords":["detailed"],"Hashes":{"SHA256":"AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"}}"#;
        let (info, sha) = from_stability_matrix(json).unwrap();
        assert_eq!(info.model_name.as_deref(), Some("Detail Tweaker"));
        assert_eq!(info.model_type.as_deref(), Some("LORA"));
        assert_eq!(info.tags, vec!["detail"]);
        assert_eq!(sha.as_deref(), Some("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"));
        // Enum numbers and missing hashes are fine
        let (info, sha) = from_stability_matrix(r#"{"ModelName":"x","ModelType":3}"#).unwrap();
        assert_eq!(info.model_type, None);
        assert_eq!(sha, None);
    }
}
