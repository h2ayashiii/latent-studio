//! Reads what an image file says about how it was made.
//!
//! - `latent-studio`: this app's parameters, as JSON (ComfyUI's SaveImage writes each key of
//!   `extra_pnginfo` as a PNG text chunk)
//! - `prompt`: the ComfyUI graph (API format) that SaveImage always adds
//! - `parameters`: the A1111 / Forge / Stability Matrix text

use std::collections::HashMap;
use std::io::BufReader;
use std::path::Path;

use serde::{Deserialize, Serialize};

pub const LATENT_STUDIO_KEY: &str = "latent-studio";

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImageMeta {
    pub width: u32,
    pub height: u32,
    /// This app's parameters (JSON written by the frontend)
    pub latent_studio: Option<serde_json::Value>,
    /// A1111 style parameters text
    pub parameters: Option<String>,
    /// The file has a ComfyUI graph
    pub comfy_graph: bool,
    /// Text inputs of the graph's text encoders, for search and for graphs from other tools
    pub comfy_texts: Vec<String>,
}

/// Text chunks of a PNG (tEXt, zTXt, iTXt) before the image data
fn png_text(path: &Path) -> Result<(u32, u32, HashMap<String, String>), String> {
    let file = std::fs::File::open(path).map_err(|e| e.to_string())?;
    let mut decoder = png::Decoder::new(BufReader::new(file));
    decoder.set_ignore_text_chunk(false);
    let reader = decoder.read_info().map_err(|e| e.to_string())?;
    let info = reader.info();
    let mut text = HashMap::new();
    for chunk in &info.uncompressed_latin1_text {
        text.insert(chunk.keyword.clone(), chunk.text.clone());
    }
    for chunk in &info.compressed_latin1_text {
        if let Ok(value) = chunk.get_text() {
            text.insert(chunk.keyword.clone(), value);
        }
    }
    for chunk in &info.utf8_text {
        if let Ok(value) = chunk.get_text() {
            text.insert(chunk.keyword.clone(), value);
        }
    }
    Ok((info.width, info.height, text))
}

/// String `text` inputs of the nodes in a ComfyUI graph (CLIPTextEncode and similar)
fn graph_texts(graph: &serde_json::Value) -> Vec<String> {
    let mut texts = Vec::new();
    let Some(nodes) = graph.as_object() else { return texts };
    for node in nodes.values() {
        let Some(inputs) = node.get("inputs").and_then(|i| i.as_object()) else { continue };
        for key in ["text", "text_g", "text_l"] {
            if let Some(value) = inputs.get(key).and_then(|v| v.as_str()) {
                if !value.trim().is_empty() && !texts.iter().any(|t| t == value) {
                    texts.push(value.to_string());
                }
            }
        }
    }
    texts
}

pub fn read(path: &Path) -> Result<ImageMeta, String> {
    let is_png = path.extension().and_then(|e| e.to_str()).is_some_and(|e| e.eq_ignore_ascii_case("png"));
    if !is_png {
        let (width, height) = image::image_dimensions(path).map_err(|e| e.to_string())?;
        return Ok(ImageMeta { width, height, ..Default::default() });
    }
    let (width, height, text) = png_text(path)?;
    let latent_studio = text
        .get(LATENT_STUDIO_KEY)
        .and_then(|t| serde_json::from_str::<serde_json::Value>(t).ok())
        .filter(|v| v.is_object());
    let graph = text.get("prompt").and_then(|t| serde_json::from_str::<serde_json::Value>(t).ok());
    Ok(ImageMeta {
        width,
        height,
        latent_studio,
        parameters: text.get("parameters").cloned(),
        comfy_graph: graph.is_some(),
        comfy_texts: graph.as_ref().map(graph_texts).unwrap_or_default(),
    })
}

#[cfg(test)]
pub mod tests {
    use super::*;

    /// A small PNG with the given text chunks, as ComfyUI's SaveImage writes them
    pub fn png_with_text(width: u32, height: u32, chunks: &[(&str, &str)]) -> Vec<u8> {
        let mut out = Vec::new();
        {
            let mut encoder = png::Encoder::new(&mut out, width, height);
            encoder.set_color(png::ColorType::Rgb);
            for (key, value) in chunks {
                encoder.add_text_chunk(key.to_string(), value.to_string()).unwrap();
            }
            let mut writer = encoder.write_header().unwrap();
            writer.write_image_data(&vec![128u8; (width * height * 3) as usize]).unwrap();
        }
        out
    }

    #[test]
    fn reads_chunks() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("a.png");
        let graph = r#"{"1":{"class_type":"CLIPTextEncode","inputs":{"text":"a cat","clip":["2",0]}},"3":{"class_type":"CLIPTextEncode","inputs":{"text":""}}}"#;
        std::fs::write(
            &path,
            png_with_text(8, 4, &[("prompt", graph), (LATENT_STUDIO_KEY, r#"{"version":1,"kind":"textToImage"}"#), ("parameters", "a dog\nSteps: 20")]),
        )
        .unwrap();
        let meta = read(&path).unwrap();
        assert_eq!((meta.width, meta.height), (8, 4));
        assert_eq!(meta.latent_studio.unwrap()["kind"], "textToImage");
        assert_eq!(meta.parameters.as_deref(), Some("a dog\nSteps: 20"));
        assert!(meta.comfy_graph);
        assert_eq!(meta.comfy_texts, vec!["a cat"]);
    }

    #[test]
    fn plain_files() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("a.png");
        std::fs::write(&path, png_with_text(2, 2, &[(LATENT_STUDIO_KEY, "not json")])).unwrap();
        let meta = read(&path).unwrap();
        assert_eq!(meta.latent_studio, None);
        assert!(!meta.comfy_graph);

        let jpg = dir.path().join("b.jpg");
        image::RgbImage::new(3, 5).save(&jpg).unwrap();
        assert_eq!((read(&jpg).unwrap().width, read(&jpg).unwrap().height), (3, 5));
        assert!(read(&dir.path().join("missing.png")).is_err());
    }
}
