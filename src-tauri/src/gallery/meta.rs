//! Reads what an image file says about how it was made.
//!
//! - `latent-studio`: this app's parameters, as JSON (ComfyUI's SaveImage writes each key of
//!   `extra_pnginfo` as a PNG text chunk)
//! - `prompt`: the ComfyUI graph (API format) that SaveImage always adds
//! - `parameters`: the A1111 / Forge / Stability Matrix text
//!
//! JPEG and WebP: the EXIF UserComment (A1111 writes `parameters` there) and ComfyUI's
//! `prompt:` / `workflow:` in the EXIF Make / Model tags (its WebP nodes).

use std::collections::HashMap;
use std::io::{BufRead, BufReader, Cursor, Seek};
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
    /// Generation settings found in the graph (sampler, model, size, prompts), when there is one
    #[serde(default)]
    pub comfy_params: Option<serde_json::Value>,
}

/// Text chunks of a PNG (tEXt, zTXt, iTXt) before the image data
fn png_text<R: BufRead + Seek>(source: R) -> Result<(u32, u32, HashMap<String, String>), String> {
    let mut decoder = png::Decoder::new(source);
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

/// Reads a single PNG text chunk (tEXt, zTXt, iTXt) from a file without decoding pixel data.
pub fn read_png_text_chunk(path: &Path, keyword: &str) -> Option<String> {
    if !path.extension().and_then(|e| e.to_str()).is_some_and(|e| e.eq_ignore_ascii_case("png")) {
        return None;
    }
    let file = std::fs::File::open(path).ok()?;
    let (_, _, mut text) = png_text(BufReader::new(file)).ok()?;
    text.remove(keyword)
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

/// The node a link `[node_id, output]` points at
fn linked<'a>(graph: &'a serde_json::Map<String, serde_json::Value>, link: Option<&serde_json::Value>) -> Option<&'a serde_json::Value> {
    let id = link?.as_array()?.first()?;
    let key = id.as_str().map(str::to_owned).or_else(|| id.as_i64().map(|n| n.to_string()))?;
    graph.get(&key)
}

/// The prompt text behind a conditioning input, following nodes that pass it on
fn conditioning_text(graph: &serde_json::Map<String, serde_json::Value>, link: Option<&serde_json::Value>) -> Option<String> {
    let mut link = link?;
    for _ in 0..16 {
        let node = linked(graph, Some(link))?;
        let output = link.as_array()?.get(1).and_then(|v| v.as_u64()).unwrap_or(0);
        let inputs = node.get("inputs")?.as_object()?;
        for key in ["text", "text_g", "text_l"] {
            if let Some(text) = inputs.get(key).and_then(|v| v.as_str()) {
                return Some(text.to_string());
            }
        }
        // ControlNet and similar nodes pass (positive, negative) on as outputs 0 and 1
        let keys: &[&str] = if inputs.contains_key("positive") && inputs.contains_key("negative") {
            if output == 1 { &["negative"] } else { &["positive"] }
        } else {
            &["conditioning", "conditioning_1", "conditioning_to"]
        };
        link = keys.iter().find_map(|k| inputs.get(*k).filter(|v| v.is_array()))?;
    }
    None
}

/// Follows a scalar value or a link to a node that provides a scalar (seed, value, etc.)
fn follow_scalar(graph: &serde_json::Map<String, serde_json::Value>, value: Option<&serde_json::Value>) -> Option<serde_json::Value> {
    let mut current = value?;
    for _ in 0..8 {
        if current.is_number() || current.is_string() {
            return Some(current.clone());
        }
        let node = linked(graph, Some(current))?;
        let inputs = node.get("inputs")?.as_object()?;
        current = ["noise_seed", "seed", "value", "int", "number"]
            .iter()
            .find_map(|k| inputs.get(*k))?;
    }
    None
}

/// Generation settings from a ComfyUI graph (API format): the first sampler and what feeds it.
/// Keys match the app's parameters (prompt, negativePrompt, steps, cfg, seed, sampler, scheduler,
/// denoise, model, width, height, clipSkip); only what the graph states is set.
pub fn graph_params(graph: &serde_json::Value) -> Option<serde_json::Value> {
    let nodes = graph.as_object()?;
    let mut ids: Vec<&String> = nodes.keys().collect();
    // Node ids are usually numbers; the first sampler is the base pass
    ids.sort_by_key(|k| (k.parse::<u64>().unwrap_or(u64::MAX), (*k).clone()));
    let sampler = ids.iter().map(|k| &nodes[*k]).find(|n| {
        let class = n.get("class_type").and_then(|c| c.as_str()).unwrap_or("");
        matches!(class, "KSampler" | "KSamplerAdvanced" | "SamplerCustom" | "SamplerCustomAdvanced")
    })?;
    let inputs = sampler.get("inputs")?.as_object()?;
    let mut out = serde_json::Map::new();
    let mut copy = |from: &str, to: &str| {
        if let Some(v) = follow_scalar(nodes, inputs.get(from)) {
            out.insert(to.into(), v);
        }
    };
    copy("steps", "steps");
    copy("cfg", "cfg");
    copy("sampler_name", "sampler");
    copy("scheduler", "scheduler");
    copy("denoise", "denoise");
    if let Some(seed) = follow_scalar(nodes, inputs.get("seed")).or_else(|| follow_scalar(nodes, inputs.get("noise_seed"))) {
        out.insert("seed".into(), seed);
    } else if let Some(seed) = linked(nodes, inputs.get("noise"))
        .and_then(|n| n.get("inputs")?.as_object())
        .and_then(|ni| follow_scalar(nodes, ni.get("noise_seed")).or_else(|| follow_scalar(nodes, ni.get("seed"))))
    {
        out.insert("seed".into(), seed);
    }

    if !out.contains_key("sampler") {
        if let Some(name) = linked(nodes, inputs.get("sampler"))
            .and_then(|n| n.get("inputs")?.get("sampler_name"))
            .filter(|v| v.is_string())
        {
            out.insert("sampler".into(), name.clone());
        }
    }
    if let Some(sigmas) = linked(nodes, inputs.get("sigmas")).and_then(|n| n.get("inputs")?.as_object()) {
        for (from, to) in [("scheduler", "scheduler"), ("steps", "steps"), ("denoise", "denoise")] {
            if !out.contains_key(to) {
                if let Some(v) = follow_scalar(nodes, sigmas.get(from)) {
                    out.insert(to.into(), v);
                }
            }
        }
    }

    let guider = linked(nodes, inputs.get("guider")).and_then(|n| n.get("inputs")?.as_object());
    if !out.contains_key("cfg") {
        if let Some(cfg) = guider.and_then(|g| follow_scalar(nodes, g.get("cfg"))) {
            out.insert("cfg".into(), cfg);
        }
    }

    let pos_link = inputs.get("positive").or_else(|| guider.and_then(|g| g.get("positive").or_else(|| g.get("conditioning"))));
    let neg_link = inputs.get("negative").or_else(|| guider.and_then(|g| g.get("negative")));
    if let Some(text) = conditioning_text(nodes, pos_link) {
        out.insert("prompt".into(), text.into());
    }
    if let Some(text) = conditioning_text(nodes, neg_link) {
        out.insert("negativePrompt".into(), text.into());
    }
    // Model: follow the model input through LoRA loaders and patches to the loader
    let model_link = inputs.get("model").or_else(|| guider.and_then(|g| g.get("model")));
    let mut node = linked(nodes, model_link);
    let mut is_unet_loader = false;
    for _ in 0..32 {
        let Some(n) = node else { break };
        let Some(ni) = n.get("inputs").and_then(|i| i.as_object()) else { break };
        if let Some(name) = ni.get("ckpt_name").and_then(|v| v.as_str()) {
            out.insert("model".into(), name.into());
            out.insert("workflow".into(), "auto".into());
            break;
        }
        if let Some(name) = ni.get("unet_name").and_then(|v| v.as_str()) {
            out.insert("model".into(), name.into());
            is_unet_loader = true;
            if let Some(dtype) = ni.get("weight_dtype").and_then(|v| v.as_str()) {
                out.insert("weightDtype".into(), dtype.into());
            }
            break;
        }
        node = linked(nodes, ni.get("model"));
    }
    for id in &ids {
        let Some(n) = nodes.get(*id) else { continue };
        if n.get("class_type").and_then(|c| c.as_str()) != Some("CLIPLoader") {
            continue;
        }
        let Some(ni) = n.get("inputs").and_then(|i| i.as_object()) else { continue };
        let te_type = ni.get("type").and_then(|v| v.as_str());
        if is_unet_loader {
            out.insert("workflow".into(), "anima".into());
        }
        if let Some(clip_name) = ni.get("clip_name").and_then(|v| v.as_str()) {
            out.insert("textEncoder".into(), clip_name.into());
        }
        if let Some(te_type) = te_type {
            out.insert("clipType".into(), te_type.into());
        }
        if let Some(device) = ni.get("device").and_then(|v| v.as_str()) {
            out.insert("clipDevice".into(), device.into());
        }
        break;
    }
    // External VAE (used by Anima or when overriding checkpoint VAE)
    for id in &ids {
        let Some(n) = nodes.get(*id) else { continue };
        if n.get("class_type").and_then(|c| c.as_str()) != Some("VAELoader") {
            continue;
        }
        if let Some(vae) = n.get("inputs").and_then(|i| i.get("vae_name")).and_then(|v| v.as_str()) {
            out.insert("vae".into(), vae.into());
            break;
        }
    }
    // CLIP Skip: CLIPSetLastLayer uses negative stop_at_clip_layer (e.g. -2 -> clipSkip 2)
    for id in &ids {
        if let Some(n) = nodes.get(*id) {
            if n.get("class_type").and_then(|c| c.as_str()) == Some("CLIPSetLastLayer") {
                if let Some(stop) = n.get("inputs").and_then(|i| i.get("stop_at_clip_layer")).and_then(|v| v.as_i64()) {
                    let clip_skip = stop.saturating_neg().max(1);
                    out.insert("clipSkip".into(), serde_json::Value::from(clip_skip));
                    break;
                }
            }
        }
    }
    // Size: the empty latent the sampler starts from
    if let Some(latent) = linked(nodes, inputs.get("latent_image")).and_then(|n| n.get("inputs")) {
        for key in ["width", "height"] {
            if let Some(v) = follow_scalar(nodes, latent.get(key)) {
                out.insert(key.into(), v);
            }
        }
    }
    Some(serde_json::Value::Object(out))
}

/// EXIF data: JPEG APP1 `Exif\0\0` segment or WebP `EXIF` chunk (TIFF bytes)
fn exif_block(bytes: &[u8]) -> Option<&[u8]> {
    if bytes.starts_with(&[0xFF, 0xD8]) {
        let mut pos = 2;
        while pos + 2 <= bytes.len() && bytes[pos] == 0xFF {
            // Skip any 0xFF fill bytes before the marker
            pos += 1;
            while pos < bytes.len() && bytes[pos] == 0xFF {
                pos += 1;
            }
            if pos >= bytes.len() {
                break;
            }
            let marker = bytes[pos];
            pos += 1;
            if marker == 0xDA || marker == 0xD9 {
                break;
            }
            if marker == 0x00 || marker == 0x01 || (0xD0..=0xD7).contains(&marker) {
                continue;
            }
            if pos + 2 > bytes.len() {
                break;
            }
            let len = u16::from_be_bytes([bytes[pos], bytes[pos + 1]]) as usize;
            if len < 2 {
                break;
            }
            let body = bytes.get(pos + 2..pos + len)?;
            if marker == 0xE1 && body.starts_with(b"Exif\0\0") {
                return Some(&body[6..]);
            }
            pos += len;
        }
        return None;
    }
    if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        let mut pos = 12;
        while pos + 8 <= bytes.len() {
            let len = u32::from_le_bytes(bytes[pos + 4..pos + 8].try_into().ok()?) as usize;
            let body = bytes.get(pos + 8..pos + 8 + len)?;
            if &bytes[pos..pos + 4] == b"EXIF" {
                // Some writers keep the JPEG-style prefix
                return Some(body.strip_prefix(b"Exif\0\0").unwrap_or(body));
            }
            pos += 8 + len + (len & 1);
        }
    }
    None
}

/// Text tags of a TIFF/EXIF block: tag → raw bytes (IFD0 and the Exif IFD)
fn exif_tags(tiff: &[u8]) -> HashMap<u16, Vec<u8>> {
    let mut tags = HashMap::new();
    let little = match tiff.get(0..2) {
        Some(b"II") => true,
        Some(b"MM") => false,
        _ => return tags,
    };
    let u16_at = |p: usize| tiff.get(p..p + 2).map(|b| if little { u16::from_le_bytes([b[0], b[1]]) } else { u16::from_be_bytes([b[0], b[1]]) });
    let u32_at = |p: usize| {
        tiff.get(p..p + 4).map(|b| {
            let a = [b[0], b[1], b[2], b[3]];
            if little { u32::from_le_bytes(a) } else { u32::from_be_bytes(a) }
        })
    };
    let mut ifds = vec![u32_at(4).unwrap_or(0) as usize];
    let mut seen = 0;
    while let Some(ifd) = ifds.pop() {
        seen += 1;
        if ifd == 0 || seen > 4 {
            continue;
        }
        let Some(count) = u16_at(ifd) else { continue };
        for i in 0..count as usize {
            let entry = ifd + 2 + i * 12;
            let (Some(tag), Some(kind), Some(n)) = (u16_at(entry), u16_at(entry + 2), u32_at(entry + 4)) else { break };
            if tag == 0x8769 {
                if let Some(p) = u32_at(entry + 8) {
                    ifds.push(p as usize);
                }
                continue;
            }
            // BYTE (1), ASCII (2) and UNDEFINED (7) values; writers differ in which they use
            if kind != 1 && kind != 2 && kind != 7 {
                continue;
            }
            let n = n as usize;
            let data = if n <= 4 {
                tiff.get(entry + 8..entry + 8 + n)
            } else {
                u32_at(entry + 8).and_then(|p| tiff.get(p as usize..p as usize + n))
            };
            if let Some(data) = data {
                tags.insert(tag, data.to_vec());
            }
        }
    }
    tags
}

/// EXIF UserComment: an 8-byte encoding prefix, then the text (A1111 uses UNICODE = UTF-16BE)
fn user_comment(raw: &[u8], tiff_little: bool) -> Option<String> {
    if raw.len() < 8 {
        return None;
    }
    let (prefix, body) = raw.split_at(8);
    let text = if prefix.starts_with(b"UNICODE") {
        let (big_endian, body) = if let Some(rest) = body.strip_prefix(&[0xFE, 0xFF]) {
            (true, rest)
        } else if let Some(rest) = body.strip_prefix(&[0xFF, 0xFE]) {
            (false, rest)
        } else {
            let pairs = body.as_chunks::<2>().0;
            let be_zeros = pairs.iter().filter(|p| p[0] == 0 && p[1] != 0).count();
            let le_zeros = pairs.iter().filter(|p| p[1] == 0 && p[0] != 0).count();
            let be = if be_zeros != le_zeros { be_zeros > le_zeros } else { !tiff_little };
            (be, body)
        };
        let units: Vec<u16> = body
            .as_chunks::<2>()
            .0
            .iter()
            .map(|&c| if big_endian { u16::from_be_bytes(c) } else { u16::from_le_bytes(c) })
            .collect();
        String::from_utf16_lossy(&units)
    } else {
        String::from_utf8_lossy(body).into_owned()
    };
    let text = text.trim_start_matches('\u{feff}').trim_end_matches('\0').trim().to_string();
    (!text.is_empty()).then_some(text)
}

fn ascii_tag(raw: &[u8]) -> String {
    String::from_utf8_lossy(raw).trim_end_matches('\0').to_string()
}

/// Parameters from the EXIF of a JPEG or WebP file
fn exif_meta(bytes: &[u8]) -> ImageMeta {
    exif_block(bytes).map(exif_meta_from_tiff).unwrap_or_default()
}

/// Adds (or replaces) a text chunk in a PNG, before the image data so readers that stop there
/// find it. Text that Latin-1 cannot hold is written as an iTXt chunk (UTF-8).
pub fn with_text_chunk(png: &[u8], keyword: &str, text: &str) -> Result<Vec<u8>, String> {
    const SIGNATURE: [u8; 8] = [137, 80, 78, 71, 13, 10, 26, 10];
    if !png.starts_with(&SIGNATURE) {
        return Err("Not a PNG file".into());
    }
    let latin1 = text.chars().all(|c| (c as u32) < 256);
    let (kind, data): (&[u8; 4], Vec<u8>) = if latin1 {
        let mut d = keyword.as_bytes().to_vec();
        d.push(0);
        d.extend(text.chars().map(|c| c as u8));
        (b"tEXt", d)
    } else {
        let mut d = keyword.as_bytes().to_vec();
        // keyword, NUL, compression flag 0, method 0, empty language tag, empty translated keyword
        d.extend([0, 0, 0, 0, 0]);
        d.extend(text.as_bytes());
        (b"iTXt", d)
    };
    let mut chunk = Vec::with_capacity(data.len() + 12);
    chunk.extend((data.len() as u32).to_be_bytes());
    chunk.extend(kind);
    chunk.extend(&data);
    let mut crc = crc32fast::Hasher::new();
    crc.update(kind);
    crc.update(&data);
    chunk.extend(crc.finalize().to_be_bytes());

    let mut out = Vec::with_capacity(png.len() + chunk.len());
    out.extend(SIGNATURE);
    let mut pos = 8;
    let mut inserted = false;
    while pos + 12 <= png.len() {
        let len = u32::from_be_bytes(png[pos..pos + 4].try_into().unwrap()) as usize;
        let end = pos + 12 + len;
        if end > png.len() {
            return Err("Broken PNG chunk".into());
        }
        let ty = &png[pos + 4..pos + 8];
        let body = &png[pos + 8..pos + 8 + len];
        let same_keyword = (ty == b"tEXt" || ty == b"iTXt" || ty == b"zTXt")
            && body.split(|b| *b == 0).next() == Some(keyword.as_bytes());
        if !inserted && (ty == b"IDAT" || ty == b"IEND") {
            out.extend(&chunk);
            inserted = true;
        }
        if !same_keyword {
            out.extend(&png[pos..end]);
        }
        pos = end;
    }
    if !inserted {
        return Err("PNG without image data".into());
    }
    Ok(out)
}

/// Streams the EXIF TIFF block from a JPEG or WebP file without reading pixel data into memory.
fn read_exif_from_file(path: &Path) -> Option<Vec<u8>> {
    use std::io::{Read, SeekFrom};

    let file = std::fs::File::open(path).ok()?;
    let mut r = BufReader::new(file);
    let mut head = [0u8; 12];
    let n = r.read(&mut head).ok()?;
    if n >= 2 && head[0] == 0xFF && head[1] == 0xD8 {
        r.seek(SeekFrom::Start(2)).ok()?;
        let mut buf = [0u8; 2];
        loop {
            let mut b = [0u8; 1];
            if r.read_exact(&mut b).is_err() || b[0] != 0xFF {
                break;
            }
            // Skip any 0xFF fill bytes before the marker
            let mut marker = [0u8; 1];
            loop {
                if r.read_exact(&mut marker).is_err() {
                    return None;
                }
                if marker[0] != 0xFF {
                    break;
                }
            }
            let m = marker[0];
            if m == 0xDA || m == 0xD9 {
                break;
            }
            if m == 0x00 || m == 0x01 || (0xD0..=0xD7).contains(&m) {
                continue;
            }
            r.read_exact(&mut buf).ok()?;
            let len = u16::from_be_bytes(buf) as usize;
            if len < 2 {
                break;
            }
            let body_len = len - 2;
            if m == 0xE1 && body_len >= 6 {
                let mut prefix = [0u8; 6];
                r.read_exact(&mut prefix).ok()?;
                if &prefix == b"Exif\0\0" {
                    let mut tiff = vec![0u8; body_len - 6];
                    r.read_exact(&mut tiff).ok()?;
                    return Some(tiff);
                }
                r.seek(SeekFrom::Current((body_len - 6) as i64)).ok()?;
            } else {
                r.seek(SeekFrom::Current(body_len as i64)).ok()?;
            }
        }
        return None;
    }
    if n == 12 && &head[0..4] == b"RIFF" && &head[8..12] == b"WEBP" {
        let mut chunk_header = [0u8; 8];
        while r.read_exact(&mut chunk_header).is_ok() {
            let len = u32::from_le_bytes(chunk_header[4..8].try_into().ok()?) as usize;
            if &chunk_header[0..4] == b"EXIF" {
                // Guard against absurd/corrupted chunk sizes (max 16 MB for EXIF)
                if len > 16 << 20 {
                    return None;
                }
                let mut body = vec![0u8; len];
                r.read_exact(&mut body).ok()?;
                if body.starts_with(b"Exif\0\0") {
                    body.drain(..6);
                }
                return Some(body);
            }
            let skip = (len as i64) + ((len & 1) as i64);
            if r.seek(SeekFrom::Current(skip)).is_err() {
                break;
            }
        }
    }
    None
}

fn exif_meta_from_tiff(tiff: &[u8]) -> ImageMeta {
    let tiff_little = matches!(tiff.get(0..2), Some(b"II"));
    let tags = exif_tags(tiff);
    let mut meta = ImageMeta {
        parameters: tags.get(&0x9286).and_then(|raw| user_comment(raw, tiff_little)),
        ..Default::default()
    };
    // ComfyUI's WebP nodes: "prompt:{...}" in Make (0x010F), "workflow:{...}" in Model (0x0110)
    for tag in [0x010F_u16, 0x0110] {
        let Some(text) = tags.get(&tag).map(|raw| ascii_tag(raw)) else { continue };
        if let Some(json) = text.strip_prefix("prompt:") {
            if let Ok(graph) = serde_json::from_str::<serde_json::Value>(json) {
                meta.comfy_graph = true;
                meta.comfy_texts = graph_texts(&graph);
                meta.comfy_params = graph_params(&graph);
            }
        }
    }
    meta
}

pub fn read(path: &Path) -> Result<ImageMeta, String> {
    let is_png = path.extension().and_then(|e| e.to_str()).is_some_and(|e| e.eq_ignore_ascii_case("png"));
    if !is_png {
        let (width, height) = image::image_dimensions(path).map_err(|e| e.to_string())?;
        let exif = read_exif_from_file(path)
            .as_deref()
            .map(exif_meta_from_tiff)
            .unwrap_or_default();
        return Ok(ImageMeta { width, height, ..exif });
    }
    let file = std::fs::File::open(path).map_err(|e| e.to_string())?;
    png_meta(png_text(BufReader::new(file))?)
}

/// The parameters of an image given as bytes (a file dropped on the window): PNG text chunks, or the EXIF of
/// JPEG and WebP
pub fn read_bytes(bytes: &[u8]) -> Result<ImageMeta, String> {
    if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        return png_meta(png_text(Cursor::new(bytes))?);
    }
    let (width, height) = image::ImageReader::new(Cursor::new(bytes))
        .with_guessed_format()
        .map_err(|e| e.to_string())?
        .into_dimensions()
        .map_err(|e| format!("Not an image the app can read: {e}"))?;
    Ok(ImageMeta { width, height, ..exif_meta(bytes) })
}

fn png_meta((width, height, text): (u32, u32, HashMap<String, String>)) -> Result<ImageMeta, String> {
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
        comfy_params: graph.as_ref().and_then(graph_params),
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
    fn reads_bytes_of_a_dropped_file() {
        let png = png_with_text(5, 3, &[("parameters", "a dog\nSteps: 20")]);
        let meta = read_bytes(&png).unwrap();
        assert_eq!((meta.width, meta.height), (5, 3));
        assert_eq!(meta.parameters.as_deref(), Some("a dog\nSteps: 20"));
        // A JPEG without EXIF: the size, no parameters
        let mut jpeg = Vec::new();
        image::RgbImage::new(4, 2).write_to(&mut Cursor::new(&mut jpeg), image::ImageFormat::Jpeg).unwrap();
        let meta = read_bytes(&jpeg).unwrap();
        assert_eq!((meta.width, meta.height, meta.parameters), (4, 2, None));
        assert!(read_bytes(b"not an image").is_err());
    }

    #[test]
    fn adds_text_chunks_before_the_image_data() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("a.png");
        let base = png_with_text(3, 2, &[("prompt", "{}"), ("parameters", "old")]);
        let with = with_text_chunk(&base, "parameters", "猫\nSteps: 20").unwrap();
        std::fs::write(&path, &with).unwrap();
        let meta = read(&path).unwrap();
        assert_eq!(meta.parameters.as_deref(), Some("猫\nSteps: 20"));
        assert!(meta.comfy_graph);
        // The image still decodes; adding the same chunk again replaces it
        assert_eq!(image::load_from_memory(&with).unwrap().width(), 3);
        let latin = with_text_chunk(&with, "parameters", "a cat").unwrap();
        std::fs::write(&path, &latin).unwrap();
        assert_eq!(read(&path).unwrap().parameters.as_deref(), Some("a cat"));
        assert_eq!(with_text_chunk(&latin, "parameters", "a cat").unwrap(), latin);
        assert!(with_text_chunk(b"nope", "k", "v").is_err());
    }

    /// Writes PNGs with a parameters chunk for checking with other readers (e.g. Pillow):
    /// `LATENT_STUDIO_PNG_OUT=<folder> cargo test --lib parameters_for_other_readers -- --ignored`
    #[test]
    #[ignore]
    fn parameters_for_other_readers() {
        let dir = std::path::PathBuf::from(std::env::var("LATENT_STUDIO_PNG_OUT").expect("LATENT_STUDIO_PNG_OUT"));
        let base = png_with_text(8, 8, &[("prompt", "{}")]);
        std::fs::write(dir.join("latin1.png"), with_text_chunk(&base, "parameters", "a cat\nSteps: 20").unwrap()).unwrap();
        std::fs::write(dir.join("utf8.png"), with_text_chunk(&base, "parameters", "猫\nSteps: 20").unwrap()).unwrap();
    }

    /// Reads files other tools wrote: `LATENT_STUDIO_META_FILES=<a.jpg>:<b.webp> cargo test --lib other_tools_files -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn other_tools_files() {
        let files = std::env::var("LATENT_STUDIO_META_FILES").expect("LATENT_STUDIO_META_FILES");
        for file in files.split(':') {
            let meta = read(Path::new(file)).unwrap();
            println!("{file}: {}x{} {:?}", meta.width, meta.height, meta.parameters);
            assert!(meta.parameters.is_some());
        }
    }

    #[test]
    fn reads_settings_from_a_comfy_graph() {
        let graph: serde_json::Value = serde_json::from_str(
            r#"{
              "4": {"class_type": "CheckpointLoaderSimple", "inputs": {"ckpt_name": "SDXL/base.safetensors"}},
              "10": {"class_type": "LoraLoader", "inputs": {"model": ["4", 0], "clip": ["4", 1]}},
              "5": {"class_type": "EmptyLatentImage", "inputs": {"width": 832, "height": 1216, "batch_size": 1}},
              "6": {"class_type": "CLIPTextEncode", "inputs": {"text": "a cat", "clip": ["10", 1]}},
              "7": {"class_type": "CLIPTextEncode", "inputs": {"text": "blurry", "clip": ["10", 1]}},
              "11": {"class_type": "ControlNetApplyAdvanced", "inputs": {"positive": ["6", 0], "negative": ["7", 0]}},
              "3": {"class_type": "KSampler", "inputs": {"seed": 42, "steps": 25, "cfg": 6.5, "sampler_name": "euler",
                    "scheduler": "karras", "denoise": 1, "model": ["10", 0], "positive": ["11", 0], "negative": ["11", 1],
                    "latent_image": ["5", 0]}},
              "20": {"class_type": "KSampler", "inputs": {"seed": 1, "steps": 5}}
            }"#,
        )
        .unwrap();
        let p = graph_params(&graph).unwrap();
        assert_eq!(p["seed"], 42);
        assert_eq!(p["steps"], 25);
        assert_eq!(p["cfg"], 6.5);
        assert_eq!(p["sampler"], "euler");
        assert_eq!(p["scheduler"], "karras");
        assert_eq!(p["model"], "SDXL/base.safetensors");
        assert_eq!((p["width"].as_u64(), p["height"].as_u64()), (Some(832), Some(1216)));
        assert_eq!(p["prompt"], "a cat");
        assert_eq!(p["negativePrompt"], "blurry");
        assert!(graph_params(&serde_json::json!({"1": {"class_type": "SaveImage"}})).is_none());
    }

    #[test]
    fn reads_settings_from_sampler_custom_advanced_and_linked_seed() {
        let graph: serde_json::Value = serde_json::from_str(
            r#"{
              "1": {"class_type": "CheckpointLoaderSimple", "inputs": {"ckpt_name": "flux.safetensors"}},
              "2": {"class_type": "CLIPSetLastLayer", "inputs": {"stop_at_clip_layer": -2}},
              "3": {"class_type": "CLIPTextEncode", "inputs": {"text": "sunrise", "clip": ["2", 0]}},
              "4": {"class_type": "CLIPTextEncode", "inputs": {"text": "dark", "clip": ["2", 0]}},
              "5": {"class_type": "PrimitiveNode", "inputs": {"value": 987654321}},
              "6": {"class_type": "RandomNoise", "inputs": {"noise_seed": ["5", 0]}},
              "7": {"class_type": "KSamplerSelect", "inputs": {"sampler_name": "dpmpp_2m_sde_gpu"}},
              "8": {"class_type": "BasicScheduler", "inputs": {"scheduler": "beta", "steps": 30, "denoise": 0.85}},
              "9": {"class_type": "CFGGuider", "inputs": {"cfg": 4.5, "model": ["1", 0], "positive": ["3", 0], "negative": ["4", 0]}},
              "10": {"class_type": "EmptyLatentImage", "inputs": {"width": 1024, "height": 1024}},
              "11": {"class_type": "SamplerCustomAdvanced", "inputs": {
                "noise": ["6", 0], "guider": ["9", 0], "sampler": ["7", 0], "sigmas": ["8", 0], "latent_image": ["10", 0]
              }}
            }"#,
        )
        .unwrap();
        let p = graph_params(&graph).unwrap();
        assert_eq!(p["seed"], 987654321);
        assert_eq!(p["steps"], 30);
        assert_eq!(p["cfg"], 4.5);
        assert_eq!(p["denoise"], 0.85);
        assert_eq!(p["sampler"], "dpmpp_2m_sde_gpu");
        assert_eq!(p["scheduler"], "beta");
        assert_eq!(p["model"], "flux.safetensors");
        assert_eq!(p["clipSkip"], 2);
        assert_eq!((p["width"].as_u64(), p["height"].as_u64()), (Some(1024), Some(1024)));
        assert_eq!(p["prompt"], "sunrise");
        assert_eq!(p["negativePrompt"], "dark");
    }

    #[test]
    fn reads_anima_unet_clip_and_vae_graph() {
        let graph: serde_json::Value = serde_json::from_str(
            r#"{
              "1": {"class_type": "UNETLoader", "inputs": {"unet_name": "Anima/anima-preview2.safetensors", "weight_dtype": "fp8_e4m3fn"}},
              "2": {"class_type": "CLIPLoader", "inputs": {"clip_name": "qwen_3_06b_base.safetensors", "type": "stable_diffusion", "device": "cpu"}},
              "3": {"class_type": "VAELoader", "inputs": {"vae_name": "qwen_image_vae.safetensors"}},
              "4": {"class_type": "LoraLoaderModelOnly", "inputs": {"model": ["1", 0], "lora_name": "style.safetensors", "strength_model": 0.8}},
              "5": {"class_type": "CLIPTextEncode", "inputs": {"text": "masterpiece, 1girl", "clip": ["2", 0]}},
              "6": {"class_type": "CLIPTextEncode", "inputs": {"text": "worst quality", "clip": ["2", 0]}},
              "7": {"class_type": "EmptyLatentImage", "inputs": {"width": 896, "height": 1152}},
              "8": {"class_type": "KSampler", "inputs": {
                "model": ["4", 0], "positive": ["5", 0], "negative": ["6", 0], "latent_image": ["7", 0],
                "seed": 42, "steps": 30, "cfg": 4.0, "sampler_name": "er_sde", "scheduler": "simple", "denoise": 1.0
              }}
            }"#,
        )
        .unwrap();
        let p = graph_params(&graph).unwrap();
        assert_eq!(p["workflow"], "anima");
        assert_eq!(p["model"], "Anima/anima-preview2.safetensors");
        assert_eq!(p["weightDtype"], "fp8_e4m3fn");
        assert_eq!(p["textEncoder"], "qwen_3_06b_base.safetensors");
        assert_eq!(p["clipType"], "stable_diffusion");
        assert_eq!(p["clipDevice"], "cpu");
        assert_eq!(p["vae"], "qwen_image_vae.safetensors");
        assert_eq!(p["sampler"], "er_sde");
        assert_eq!(p["scheduler"], "simple");
    }

    #[test]
    fn reads_krea2_and_moss_clip_types_from_graph() {
        let graph: serde_json::Value = serde_json::from_str(
            r#"{
              "1": {"class_type": "UNETLoader", "inputs": {"unet_name": "moss_image_sft_int8.safetensors", "weight_dtype": "default"}},
              "2": {"class_type": "CLIPLoader", "inputs": {"clip_name": "qwen3.5_9b_int8.safetensors", "type": "moss_image"}},
              "3": {"class_type": "VAELoader", "inputs": {"vae_name": "flux2-vae.safetensors"}},
              "4": {"class_type": "CLIPTextEncode", "inputs": {"text": "a city", "clip": ["2", 0]}},
              "5": {"class_type": "CLIPTextEncode", "inputs": {"text": "", "clip": ["2", 0]}},
              "6": {"class_type": "EmptyLatentImage", "inputs": {"width": 1024, "height": 1024}},
              "7": {"class_type": "KSampler", "inputs": {
                "model": ["1", 0], "positive": ["4", 0], "negative": ["5", 0], "latent_image": ["6", 0],
                "seed": 7, "steps": 25, "cfg": 2.5, "sampler_name": "er_sde", "scheduler": "simple", "denoise": 1.0
              }}
            }"#,
        )
        .unwrap();
        let p = graph_params(&graph).unwrap();
        assert_eq!(p["workflow"], "anima");
        assert_eq!(p["model"], "moss_image_sft_int8.safetensors");
        assert_eq!(p["textEncoder"], "qwen3.5_9b_int8.safetensors");
        assert_eq!(p["clipType"], "moss_image");
        assert_eq!(p["vae"], "flux2-vae.safetensors");
    }

    /// TIFF bytes (little endian) with IFD0 tags and an Exif IFD holding a UserComment
    fn tiff(ifd0: &[(u16, &[u8])], user_comment: &[u8]) -> Vec<u8> {
        let mut entries: Vec<(u16, u16, Vec<u8>)> = ifd0.iter().map(|(t, v)| (*t, 2u16, v.to_vec())).collect();
        entries.push((0x8769, 4, vec![]));
        let ifd0_size = 2 + entries.len() * 12 + 4;
        let exif_ifd = 8 + ifd0_size;
        let exif_size = 2 + 12 + 4;
        let mut data_pos = exif_ifd + exif_size;
        let mut out = b"II*\0".to_vec();
        out.extend(8u32.to_le_bytes());
        let mut data: Vec<u8> = Vec::new();
        out.extend((entries.len() as u16).to_le_bytes());
        for (tag, kind, value) in &entries {
            out.extend(tag.to_le_bytes());
            out.extend(kind.to_le_bytes());
            if *tag == 0x8769 {
                out.extend(1u32.to_le_bytes());
                out.extend((exif_ifd as u32).to_le_bytes());
            } else {
                out.extend((value.len() as u32).to_le_bytes());
                out.extend((data_pos as u32).to_le_bytes());
                data.extend(value);
                data_pos += value.len();
            }
        }
        out.extend(0u32.to_le_bytes());
        out.extend(1u16.to_le_bytes());
        out.extend(0x9286u16.to_le_bytes());
        out.extend(7u16.to_le_bytes());
        out.extend((user_comment.len() as u32).to_le_bytes());
        out.extend((data_pos as u32).to_le_bytes());
        out.extend(0u32.to_le_bytes());
        out.extend(data);
        out.extend(user_comment);
        out
    }

    #[test]
    fn reads_exif_of_jpeg_and_webp() {
        let dir = tempfile::tempdir().unwrap();
        let mut comment = b"UNICODE\0".to_vec();
        for unit in "猫 cat\nSteps: 20, Seed: 7".encode_utf16() {
            comment.extend(unit.to_be_bytes());
        }
        let graph = br#"prompt:{"1":{"class_type":"CLIPTextEncode","inputs":{"text":"a dog"}}}"#;
        let exif = tiff(&[(0x010F, graph)], &comment);

        let mut jpeg = Vec::new();
        image::RgbImage::new(5, 3).write_to(&mut std::io::Cursor::new(&mut jpeg), image::ImageFormat::Jpeg).unwrap();
        let mut app1 = vec![0xFF, 0xE1];
        app1.extend(((exif.len() + 8) as u16).to_be_bytes());
        app1.extend(b"Exif\0\0");
        app1.extend(&exif);
        let jpeg: Vec<u8> = [&jpeg[..2], &app1[..], &jpeg[2..]].concat();
        let jpg_path = dir.path().join("a.jpg");
        std::fs::write(&jpg_path, &jpeg).unwrap();
        let meta = read(&jpg_path).unwrap();
        assert_eq!((meta.width, meta.height), (5, 3));
        assert_eq!(meta.parameters.as_deref(), Some("猫 cat\nSteps: 20, Seed: 7"));
        assert!(meta.comfy_graph);
        assert_eq!(meta.comfy_texts, vec!["a dog"]);

        let mut webp = Vec::new();
        image::RgbaImage::new(4, 4).write_to(&mut std::io::Cursor::new(&mut webp), image::ImageFormat::WebP).unwrap();
        webp.extend(b"EXIF");
        webp.extend((exif.len() as u32).to_le_bytes());
        webp.extend(&exif);
        if exif.len() % 2 == 1 {
            webp.push(0);
        }
        let size = (webp.len() - 8) as u32;
        webp[4..8].copy_from_slice(&size.to_le_bytes());
        let webp_path = dir.path().join("a.webp");
        std::fs::write(&webp_path, &webp).unwrap();
        let meta = read(&webp_path).unwrap();
        assert_eq!(meta.width, 4);
        assert_eq!(meta.parameters.as_deref(), Some("猫 cat\nSteps: 20, Seed: 7"));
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

    #[test]
    fn decodes_utf16le_user_comment_and_jpeg_fill_bytes() {
        // UTF-16LE with BOM
        let mut le_bom = b"UNICODE\0".to_vec();
        le_bom.extend([0xFF, 0xFE]);
        for unit in "日本語テスト".encode_utf16() {
            le_bom.extend(unit.to_le_bytes());
        }
        assert_eq!(user_comment(&le_bom, false).as_deref(), Some("日本語テスト"));

        // UTF-16LE without BOM on non-ASCII text falls back to TIFF endianness (II = little)
        let mut le_jp = b"UNICODE\0".to_vec();
        for unit in "猫犬".encode_utf16() {
            le_jp.extend(unit.to_le_bytes());
        }
        assert_eq!(user_comment(&le_jp, true).as_deref(), Some("猫犬"));

        // JPEG with consecutive 0xFF fill bytes before APP1 Exif
        let exif = tiff(&[], &le_bom);
        let mut jpeg = vec![0xFF, 0xD8, 0xFF, 0xFF, 0xE1];
        jpeg.extend(((exif.len() + 8) as u16).to_be_bytes());
        jpeg.extend(b"Exif\0\0");
        jpeg.extend(&exif);
        jpeg.extend([0xFF, 0xD9]);
        assert_eq!(exif_meta(&jpeg).parameters.as_deref(), Some("日本語テスト"));
    }
}
