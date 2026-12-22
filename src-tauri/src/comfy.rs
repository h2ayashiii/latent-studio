//! Relays HTTP and WebSocket traffic between the frontend and ComfyUI.
//!
//! ComfyUI rejects requests from a loopback client whose `Origin` differs from `Host`
//! (and `Sec-Fetch-Site: cross-site`), which is what requests made by the webview look like.
//! Requests sent from here carry no `Origin`, so ComfyUI does not need CORS enabled.
//! Only loopback addresses are allowed, so the webview cannot use this as a general proxy.

use std::collections::HashMap;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine;
use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use tauri::async_runtime::JoinHandle;
use tauri::ipc::Channel;
use tauri::State;
use tokio_tungstenite::tungstenite::Message;
use url::{Host, Url};

pub struct ComfyState {
    http: reqwest::Client,
    sockets: Arc<Mutex<HashMap<u32, JoinHandle<()>>>>,
    next_socket_id: AtomicU32,
}

impl Default for ComfyState {
    fn default() -> Self {
        Self {
            http: reqwest::Client::builder()
                // Only loopback addresses are used; a system proxy must not get them, and
                // redirects must not be followed to external hosts.
                .no_proxy()
                .redirect(reqwest::redirect::Policy::none())
                .connect_timeout(Duration::from_secs(5))
                .timeout(Duration::from_secs(300))
                .build()
                .expect("failed to build the HTTP client"),
            sockets: Arc::new(Mutex::new(HashMap::new())),
            next_socket_id: AtomicU32::new(1),
        }
    }
}

fn parse_loopback_url(raw: &str, schemes: &[&str]) -> Result<Url, String> {
    let url = Url::parse(raw).map_err(|e| format!("Invalid URL {raw}: {e}"))?;
    if !schemes.contains(&url.scheme()) {
        return Err(format!("Unsupported URL scheme: {}", url.scheme()));
    }
    let is_loopback = match url.host() {
        Some(Host::Domain(domain)) => domain.eq_ignore_ascii_case("localhost"),
        Some(Host::Ipv4(ip)) => ip.is_loopback(),
        Some(Host::Ipv6(ip)) => ip.is_loopback(),
        None => false,
    };
    if !is_loopback {
        return Err(format!("Only loopback addresses are allowed: {raw}"));
    }
    Ok(url)
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HttpRequest {
    method: String,
    url: String,
    content_type: Option<String>,
    body_base64: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HttpResponse {
    status: u16,
    content_type: String,
    body_base64: String,
}

#[tauri::command]
pub async fn comfy_http(
    state: State<'_, ComfyState>,
    request: HttpRequest,
) -> Result<HttpResponse, String> {
    send_http(&state.http, request).await
}

async fn send_http(http: &reqwest::Client, request: HttpRequest) -> Result<HttpResponse, String> {
    let url = parse_loopback_url(&request.url, &["http"])?;
    let method = reqwest::Method::from_bytes(request.method.to_uppercase().as_bytes())
        .map_err(|e| format!("Invalid method {}: {e}", request.method))?;

    let mut builder = http.request(method, url);
    if let Some(content_type) = request.content_type {
        builder = builder.header(reqwest::header::CONTENT_TYPE, content_type);
    }
    if let Some(body) = request.body_base64 {
        let bytes = BASE64
            .decode(body)
            .map_err(|e| format!("Invalid request body: {e}"))?;
        builder = builder.body(bytes);
    }

    let response = builder
        .send()
        .await
        .map_err(|e| format!("Request failed: {e}"))?;
    let status = response.status().as_u16();
    let content_type = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or_default()
        .to_string();
    let body = response
        .bytes()
        .await
        .map_err(|e| format!("Failed to read the response: {e}"))?;

    Ok(HttpResponse {
        status,
        content_type,
        body_base64: BASE64.encode(body),
    })
}

#[derive(Debug, Clone, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum WsEvent {
    Text { data: String },
    Binary { data_base64: String },
    Closed { reason: Option<String> },
}

/// Opens a WebSocket and forwards received messages to `on_event`. Returns an id for `comfy_ws_close`.
#[tauri::command]
pub async fn comfy_ws_open(
    state: State<'_, ComfyState>,
    url: String,
    on_event: Channel<WsEvent>,
) -> Result<u32, String> {
    let url = parse_loopback_url(&url, &["ws"])?;
    let (mut stream, _) = tokio::time::timeout(
        Duration::from_secs(10),
        tokio_tungstenite::connect_async(url.as_str()),
    )
    .await
    .map_err(|_| "WebSocket connection timed out".to_string())?
    .map_err(|e| format!("WebSocket connection failed: {e}"))?;

    let id = state.next_socket_id.fetch_add(1, Ordering::Relaxed);
    let sockets = state.sockets.clone();
    let handle = tauri::async_runtime::spawn(async move {
        let mut reason = None;
        let mut channel_open = true;
        while let Some(message) = stream.next().await {
            let event = match message {
                Ok(Message::Text(text)) => WsEvent::Text {
                    data: text.to_string(),
                },
                Ok(Message::Binary(bytes)) => WsEvent::Binary {
                    data_base64: BASE64.encode(bytes),
                },
                Ok(Message::Close(frame)) => {
                    reason = frame.map(|f| f.reason.to_string());
                    break;
                }
                Ok(_) => continue,
                Err(e) => {
                    reason = Some(e.to_string());
                    break;
                }
            };
            if on_event.send(event).is_err() {
                channel_open = false;
                break;
            }
        }
        if channel_open {
            let _ = on_event.send(WsEvent::Closed { reason });
        }
        sockets.lock().unwrap().remove(&id);
    });

    state.sockets.lock().unwrap().insert(id, handle);
    Ok(id)
}

#[tauri::command]
pub fn comfy_ws_close(state: State<'_, ComfyState>, id: u32) {
    if let Some(handle) = state.sockets.lock().unwrap().remove(&id) {
        handle.abort();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_only_loopback_hosts() {
        assert!(parse_loopback_url("http://127.0.0.1:8188/prompt", &["http"]).is_ok());
        assert!(parse_loopback_url("http://localhost:8188/", &["http"]).is_ok());
        assert!(parse_loopback_url("http://[::1]:8188/", &["http"]).is_ok());
        assert!(parse_loopback_url("http://192.168.1.10:8188/", &["http"]).is_err());
        assert!(parse_loopback_url("http://example.com/", &["http"]).is_err());
        assert!(parse_loopback_url("ws://127.0.0.1:8188/ws", &["http"]).is_err());
        assert!(parse_loopback_url("file:///etc/passwd", &["http"]).is_err());
    }

    /// Needs a running ComfyUI: COMFY_URL=http://127.0.0.1:8188 cargo test -- --ignored
    #[tokio::test]
    #[ignore]
    async fn relays_to_a_running_comfyui() {
        let base = std::env::var("COMFY_URL").expect("set COMFY_URL");
        let http = ComfyState::default().http;

        let stats = send_http(
            &http,
            HttpRequest {
                method: "GET".into(),
                url: format!("{base}/system_stats"),
                content_type: None,
                body_base64: None,
            },
        )
        .await
        .unwrap();
        assert_eq!(stats.status, 200);
        assert!(stats.content_type.starts_with("application/json"));

        // An empty graph is rejected by validation (400), not by the origin check (403)
        let body = BASE64.encode(br#"{"prompt": {}}"#);
        let prompt = send_http(
            &http,
            HttpRequest {
                method: "POST".into(),
                url: format!("{base}/prompt"),
                content_type: Some("application/json".into()),
                body_base64: Some(body),
            },
        )
        .await
        .unwrap();
        assert_eq!(prompt.status, 400);

        // The socket greets with a status message
        let ws_url = format!("{}/ws?clientId=relay-test", base.replacen("http", "ws", 1));
        let (mut stream, _) = tokio_tungstenite::connect_async(ws_url.as_str())
            .await
            .unwrap();
        let first = stream.next().await.unwrap().unwrap();
        assert!(matches!(first, Message::Text(ref t) if t.contains("\"status\"")));
    }
}
