use super::*;
use crate::backend::settings::BackendSettings;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;

fn touch(path: &Path, content: &[u8]) {
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(path, content).unwrap();
}

/// App data folder whose backend settings point at a models folder
fn setup() -> (tempfile::TempDir, tempfile::TempDir, ModelManager, Arc<Mutex<Vec<Progress>>>) {
    let data = tempfile::tempdir().unwrap();
    let models = tempfile::tempdir().unwrap();
    let saved = SavedBackend {
        settings: BackendSettings {
            models_dir: Some(models.path().to_string_lossy().into_owned()),
            ..BackendSettings::default()
        },
        setup: None,
    };
    saved.save(data.path()).unwrap();
    let events = Arc::new(Mutex::new(Vec::new()));
    let seen = events.clone();
    let manager = ModelManager::new(data.path().into(), &data.path().join("local"), data.path().join("Models"), Arc::new(move |p| seen.lock().unwrap().push(p)));
    (data, models, manager, events)
}

fn png(width: u32, height: u32) -> Vec<u8> {
    let mut bytes = Vec::new();
    image::RgbImage::new(width, height)
        .write_to(&mut std::io::Cursor::new(&mut bytes), image::ImageFormat::Png)
        .unwrap();
    bytes
}

/// Answers by-hash for one hash and serves one image. Returns its URL and the request lines seen.
async fn mock_civitai(known_sha: String) -> (String, Arc<Mutex<Vec<String>>>) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    let requests = Arc::new(Mutex::new(Vec::new()));
    let seen = requests.clone();
    let image_url = format!("{base}/img.png");
    tokio::spawn(async move {
        loop {
            let Ok((mut socket, _)) = listener.accept().await else { break };
            let seen = seen.clone();
            let known = known_sha.to_uppercase();
            let image_url = image_url.clone();
            tokio::spawn(async move {
                let mut buffer = vec![0u8; 8192];
                let n = socket.read(&mut buffer).await.unwrap_or(0);
                let request = String::from_utf8_lossy(&buffer[..n]).into_owned();
                let line = request.lines().next().unwrap_or("").to_string();
                let auth = request.lines().any(|l| l.to_ascii_lowercase().starts_with("authorization: bearer key123"));
                seen.lock().unwrap().push(format!("{line}{}", if auth { " +auth" } else { "" }));
                let (status, content_type, body): (&str, &str, Vec<u8>) = if line.contains("/api/v1/models/1 ") {
                    let json = r#"{"id":1,"name":"Detail Tweaker","tags":["detail"],"creator":{"username":"maker"}}"#;
                    ("200 OK", "application/json", json.as_bytes().to_vec())
                } else if line.contains("/img.png") {
                    ("200 OK", "image/png", png(600, 300))
                } else if line.contains(&format!("/by-hash/{known} ")) {
                    let json = format!(
                        r#"{{"id":2,"modelId":1,"name":"v1","baseModel":"SDXL 1.0","trainedWords":["tweak"],
                        "model":{{"name":"Detail Tweaker","type":"LORA","nsfw":false}},
                        "images":[{{"url":"{image_url}","type":"image","nsfwLevel":1}}]}}"#
                    );
                    ("200 OK", "application/json", json.into_bytes())
                } else {
                    ("404 Not Found", "application/json", br#"{"error":"Model not found"}"#.to_vec())
                };
                let head = format!(
                    "HTTP/1.1 {status}\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    body.len()
                );
                let _ = socket.write_all(head.as_bytes()).await;
                let _ = socket.write_all(&body).await;
            });
        }
    });
    (base, requests)
}

#[tokio::test]
async fn lists_hashes_and_looks_up_on_civitai() {
    let (data, models, manager, events) = setup();
    touch(&models.path().join("loras/SDXL/detail.safetensors"), b"detail");
    touch(&models.path().join("loras/unknown.safetensors"), b"unknown");
    touch(&models.path().join("checkpoints/base.safetensors"), b"base");
    touch(&models.path().join("checkpoints/base.preview.png"), &png(100, 200));

    let list = manager.list();
    assert_eq!(list.entries.len(), 3);
    assert!(list.entries.iter().all(|e| e.sha256.is_none() && e.info.is_none()));
    let detail = list.entries.iter().find(|e| e.comfy_name == "SDXL/detail.safetensors").unwrap().clone();
    let unknown = list.entries.iter().find(|e| e.comfy_name == "unknown.safetensors").unwrap().clone();
    let base = list.entries.iter().find(|e| e.kind == "checkpoints").unwrap().clone();
    assert!(base.has_thumbnail && !detail.has_thumbnail);

    // Hashing
    let summary = manager.hash(vec![base.path.clone()]).await.unwrap();
    assert_eq!(summary.hashed, 1);
    let sha_detail = scan::sha256_file(Path::new(&detail.path), |_| true).unwrap();
    assert!(!events.lock().unwrap().is_empty());

    // Civitai lookup with an API key
    let (url, requests) = mock_civitai(sha_detail.clone()).await;
    std::env::set_var(civitai::BASE_URL_ENV, &url);
    manager
        .save_settings(ModelSettings { civitai_api_key: Some("key123".into()), show_nsfw_previews: false })
        .unwrap();
    let summary = manager.fetch_civitai(vec![detail.path.clone(), unknown.path.clone()], false).await.unwrap();
    assert_eq!((summary.found, summary.not_found, summary.hashed), (1, 1, 2), "{summary:?}");
    assert!(summary.failed.is_empty());
    let seen = requests.lock().unwrap().clone();
    assert!(seen.iter().any(|r| r.contains(&format!("/api/v1/model-versions/by-hash/{} ", sha_detail.to_uppercase())) && r.ends_with("+auth")));
    assert!(seen.iter().any(|r| r.contains("/img.png")));
    assert!(seen.iter().any(|r| r.contains("/api/v1/models/1 ")));

    // Civitai thumbnail + metadata are saved in one <stem>.preview.png beside the model, not in local app data
    let preview_file = models.path().join("loras/SDXL/detail.preview.png");
    assert!(preview_file.is_file(), "expected {}", preview_file.display());
    assert!(!data.path().join("local/models/civitai").join(format!("{sha_detail}.json")).exists());
    assert!(!data.path().join("local/models/thumbs").join(format!("{sha_detail}.jpg")).exists());
    let embedded = info::read_embedded(&preview_file).expect("embedded metadata in PNG");
    assert_eq!(embedded.version, info::EMBEDDED_META_VERSION);
    assert_eq!(embedded.sha256.as_deref(), Some(sha_detail.as_str()));
    assert_eq!(embedded.info.model_name.as_deref(), Some("Detail Tweaker"));

    let list = manager.list();
    let detail = list.entries.iter().find(|e| e.comfy_name == "SDXL/detail.safetensors").unwrap();
    let info = detail.info.as_ref().unwrap();
    assert_eq!(info.model_name.as_deref(), Some("Detail Tweaker"));
    assert_eq!(info.trained_words, vec!["tweak"]);
    assert_eq!(info.tags, vec!["detail"]);
    assert_eq!(info.author.as_deref(), Some("maker"));
    assert_eq!(detail.civitai.as_deref(), Some("found"));
    assert!(detail.has_thumbnail);
    let unknown = list.entries.iter().find(|e| e.comfy_name == "unknown.safetensors").unwrap();
    assert_eq!(unknown.civitai.as_deref(), Some("notFound"));

    // A fresh manager with an empty local cache still reads all Civitai metadata and SHA256 from detail.preview.png
    let fresh_local = tempfile::tempdir().unwrap();
    let fresh = ModelManager::new(data.path().into(), fresh_local.path(), data.path().join("Models"), Arc::new(|_| {}));
    let fresh_detail = fresh.list().entries.into_iter().find(|e| e.comfy_name == "SDXL/detail.safetensors").unwrap();
    assert_eq!(fresh_detail.sha256.as_deref(), Some(sha_detail.as_str()));
    assert_eq!(fresh_detail.civitai.as_deref(), Some("found"));
    assert_eq!(fresh_detail.info.as_ref().unwrap().model_name.as_deref(), Some("Detail Tweaker"));
    assert!(fresh_detail.has_thumbnail);

    // Looked-up files are skipped unless refreshed
    let before = requests.lock().unwrap().len();
    let summary = manager.fetch_civitai(vec![detail.path.clone()], false).await.unwrap();
    assert_eq!((summary.found, summary.not_found), (0, 0));
    assert_eq!(requests.lock().unwrap().len(), before);

    // Thumbnails: the local preview, and the one from Civitai (returned as local file paths for asset://)
    let thumb = manager.thumbnail(&base.path).unwrap().unwrap();
    assert!(Path::new(&thumb).is_file() && thumb.ends_with("base.preview.png"));
    let detail_thumb = manager.thumbnail(&detail.path).unwrap().unwrap();
    assert!(Path::new(&detail_thumb).is_file() && detail_thumb.ends_with("detail.preview.png"));
    assert!(manager.thumbnail(&unknown.path).unwrap().is_none());

    // Paths outside the models folder are refused
    let outside = data.path().join("backend.json");
    assert!(manager.thumbnail(&outside.to_string_lossy()).is_err());
    assert!(manager.hash(vec![outside.to_string_lossy().into_owned()]).await.is_err());
    std::env::remove_var(civitai::BASE_URL_ENV);
}

#[tokio::test]
async fn reads_stability_matrix_files_and_their_hash() {
    let (_data, models, manager, _) = setup();
    touch(&models.path().join("loras/a.safetensors"), b"a");
    let sha = "b".repeat(64);
    touch(
        &models.path().join("loras/a.cm-info.json"),
        format!(r#"{{"ModelName":"From SM","TrainedWords":["w"],"Hashes":{{"SHA256":"{}"}}}}"#, sha.to_uppercase()).as_bytes(),
    );
    let list = manager.list();
    let entry = &list.entries[0];
    assert_eq!(entry.sha256.as_deref(), Some(sha.as_str()));
    assert_eq!(entry.info.as_ref().unwrap().model_name.as_deref(), Some("From SM"));
    assert_eq!(entry.info.as_ref().unwrap().source, "stabilityMatrix");
    // The hash from Stability Matrix is used as is
    let summary = manager.hash(vec![entry.path.clone()]).await.unwrap();
    assert_eq!(summary.hashed, 0);
}

#[test]
fn without_a_models_folder_the_list_is_empty() {
    let data = tempfile::tempdir().unwrap();
    let manager = ModelManager::new(data.path().into(), &data.path().join("local"), data.path().join("Models"), Arc::new(|_| {}));
    let list = manager.list();
    assert!(list.models_dir.is_none() && list.entries.is_empty());
}

#[test]
fn renames_and_deletes_models_with_sidecars() {
    let (_data, models, manager, _) = setup();
    let loras = models.path().join("loras");
    let model_path = loras.join("old_name.safetensors");
    let preview_path = loras.join("old_name.preview.png");
    touch(&model_path, b"weights");
    touch(&preview_path, &png(32, 32));
    manager
        .save_user_info(
            &model_path.to_string_lossy(),
            store::UserInfo { title: Some("My LoRA".into()), trained_words: None, notes: None },
        )
        .unwrap();

    // Rename moves the model, sidecar preview, and user info
    let renamed = manager.rename(&model_path.to_string_lossy(), "new_name").unwrap();
    assert!(Path::new(&renamed).is_file());
    assert!(!model_path.exists());
    assert!(loras.join("new_name.preview.png").is_file());
    assert!(!preview_path.exists());
    let list = manager.list();
    assert_eq!(list.entries.len(), 1);
    assert_eq!(list.entries[0].file_name, "new_name.safetensors");
    assert_eq!(list.entries[0].user.as_ref().and_then(|u| u.title.as_deref()), Some("My LoRA"));

    // Rejects invalid names and duplicates
    touch(&loras.join("taken.safetensors"), b"x");
    assert!(manager.rename(&renamed, "taken").is_err());
    assert!(manager.rename(&renamed, "a/b").is_err());
    assert!(manager.rename(&renamed, ".hidden").is_err());
    assert!(manager.rename(&renamed, " ").is_err());

    // Delete removes both model and sidecar preview (using local remover in tests)
    manager
        .delete_with(&renamed, |p| std::fs::remove_file(p).map_err(|e| e.to_string()))
        .unwrap();
    assert!(!Path::new(&renamed).exists());
    assert!(!loras.join("new_name.preview.png").exists());
    assert_eq!(manager.list().entries.len(), 1);
}

#[test]
fn parses_null_array_fields_in_civitai_and_sm_json() {
    let civitai_json = r#"{"id":1,"modelId":2,"trainedWords":null,"images":null,"model":{"name":"Test","tags":null}}"#;
    let (mut info, images) = info::from_civitai(civitai_json, "civitai").unwrap();
    assert_eq!(info.model_name.as_deref(), Some("Test"));
    assert!(info.trained_words.is_empty());
    assert!(info.tags.is_empty());
    assert!(images.is_empty());

    let model_json = r#"{"tags":null,"creator":{"username":"alice"}}"#;
    info::merge_civitai_model(&mut info, model_json);
    assert_eq!(info.author.as_deref(), Some("alice"));

    let sm_json = r#"{"ModelName":"SM","Tags":null,"TrainedWords":null}"#;
    let (sm_info, _) = info::from_stability_matrix(sm_json).unwrap();
    assert_eq!(sm_info.model_name.as_deref(), Some("SM"));
    assert!(sm_info.tags.is_empty());
}

#[cfg(unix)]
#[test]
fn inspect_model_file_allows_symlinked_model_subfolder() {
    let models = tempfile::tempdir().unwrap();
    let external = tempfile::tempdir().unwrap();
    let model_file = external.path().join("shared.safetensors");
    touch(&model_file, b"weights");
    std::os::unix::fs::symlink(external.path(), models.path().join("checkpoints")).unwrap();

    let linked_target = models.path().join("checkpoints/shared.safetensors");
    let inspected = scan::inspect_model_file(models.path(), &linked_target).unwrap();
    assert_eq!(inspected.kind, "checkpoints");
    assert_eq!(inspected.comfy_name, "shared.safetensors");
}

/// Against the real Civitai API: `LATENT_STUDIO_REAL_CIVITAI=1 cargo test --lib real_civitai -- --ignored --nocapture`
#[tokio::test]
#[ignore = "calls civitai.com"]
async fn real_civitai() {
    assert!(std::env::var("LATENT_STUDIO_REAL_CIVITAI").is_ok(), "set LATENT_STUDIO_REAL_CIVITAI=1");
    let client = Civitai::new(None).unwrap();
    // Detail Tweaker XL v1.0 (add-detail-xl.safetensors), lower case like the app computes it
    let sha = "0d9bd1b873a7863e128b4672e3e245838858f71469a3cec58123c16c06f83bd7";
    let Lookup::Found(body) = client.by_hash(sha).await.unwrap() else { panic!("not found") };
    let (info, images) = info::from_civitai(&body, "civitai").unwrap();
    println!("{info:#?}");
    println!("{} images, first: {:?}", images.len(), images.first());
    assert_eq!(info.model_name.as_deref(), Some("Detail Tweaker XL"));
    assert!(info.model_id.is_some() && info.version_id.is_some());
    assert!(info.base_model.is_some());
    let image = images.iter().find(|i| i.nsfw_level.unwrap_or(1) <= 1).expect("a PG image");
    let model = client.model(info.model_id.unwrap()).await.unwrap();
    let mut info = info;
    info::merge_civitai_model(&mut info, &model);
    println!("tags: {:?}, author: {:?}", info.tags, info.author);
    assert!(!info.tags.is_empty() && info.author.is_some());
    let url = info::resized_image_url(&image.url, PREVIEW_WIDTH);
    println!("preview: {url}");
    let bytes = client.download(&url).await.unwrap();
    let thumb = store::make_thumbnail(&bytes, THUMBNAIL_SIZE).unwrap();
    println!("image {} bytes -> thumbnail {} bytes", bytes.len(), thumb.len());

    assert!(matches!(client.by_hash(&"0".repeat(64)).await.unwrap(), Lookup::NotFound));
}
