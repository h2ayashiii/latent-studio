use super::meta::tests::png_with_text;
use super::*;

fn setup() -> (tempfile::TempDir, Gallery) {
    let dir = tempfile::tempdir().unwrap();
    let gallery = Gallery::new(dir.path().join("output"), dir.path().join("cache"), dir.path().join("data"));
    std::fs::create_dir_all(dir.path().join("output")).unwrap();
    (dir, gallery)
}

#[test]
fn moves_images_to_folders() {
    let (dir, gallery) = setup();
    let out = dir.path().join("output");
    std::fs::create_dir_all(out.join("Output")).unwrap();
    std::fs::write(out.join("Output/a.png"), png_with_text(2, 2, &[])).unwrap();
    std::fs::write(out.join("Output/b.png"), png_with_text(3, 3, &[])).unwrap();
    gallery.set_favorite(&["Output/a.png".into()], true).unwrap();
    assert_eq!(gallery.create_folder("Keep").unwrap(), "Keep");
    assert!(gallery.create_folder("Keep").is_err());
    assert!(gallery.create_folder("../x").is_err());
    std::fs::write(out.join("Keep/a.png"), png_with_text(1, 1, &[])).unwrap();

    let moved = gallery.move_to(&["Output/a.png".into(), "Output/b.png".into()], "Keep").unwrap();
    let paths: Vec<_> = moved.iter().map(|i| i.path.as_str()).collect();
    assert_eq!(paths, ["Keep/a-1.png", "Keep/b.png"]);
    assert!(moved[0].favorite);
    assert!(!out.join("Output/a.png").exists());
    let list = gallery.list();
    assert_eq!(list.folders, ["Keep", "Output"]);
    assert_eq!(list.images.len(), 3);
    // To the output folder itself, and refusals
    assert_eq!(gallery.move_to(&["Keep/b.png".into()], "").unwrap()[0].path, "b.png");
    assert!(gallery.move_to(&["b.png".into()], "Missing").is_err());
    assert!(gallery.move_to(&["b.png".into()], "../x").is_err());
}

#[test]
fn exports_a_copy() {
    let (dir, gallery) = setup();
    let out = dir.path().join("output");
    let bytes = png_with_text(2, 2, &[("parameters", "a cat")]);
    std::fs::write(out.join("img.png"), &bytes).unwrap();
    let dest = dir.path().join("saved.png");
    gallery.export("img.png", &dest).unwrap();
    assert_eq!(std::fs::read(&dest).unwrap(), bytes);
    assert!(gallery.export("../saved.png", &dir.path().join("x.png")).is_err());
    assert!(gallery.export("missing.png", &dir.path().join("x.png")).is_err());
}

#[test]
fn lists_and_caches() {
    let (dir, gallery) = setup();
    let out = dir.path().join("output");
    std::fs::create_dir_all(out.join("LatentStudio/2026-12-10")).unwrap();
    std::fs::create_dir_all(out.join(".hidden")).unwrap();
    std::fs::write(
        out.join("LatentStudio/2026-12-10/img_00001_.png"),
        png_with_text(4, 4, &[(meta::LATENT_STUDIO_KEY, r#"{"version":1}"#)]),
    )
    .unwrap();
    std::fs::write(out.join("other.png"), png_with_text(2, 2, &[])).unwrap();
    std::fs::write(out.join(".hidden/x.png"), png_with_text(2, 2, &[])).unwrap();
    std::fs::write(out.join("notes.txt"), "x").unwrap();
    std::fs::write(out.join("broken.png"), "not a png").unwrap();

    let list = gallery.list();
    let paths: HashSet<_> = list.images.iter().map(|i| i.path.as_str()).collect();
    assert_eq!(paths, HashSet::from(["LatentStudio/2026-12-10/img_00001_.png", "other.png", "broken.png"]));
    let ours = list.images.iter().find(|i| i.path.starts_with("LatentStudio")).unwrap();
    assert_eq!(ours.width, 4);
    assert_eq!(gallery.item_meta(&ours.path).unwrap().latent_studio.as_ref().unwrap()["version"], 1);
    assert!(dir.path().join("cache/index.json").exists());

    // A fresh instance reads the cache; removed files drop out of it
    std::fs::remove_file(out.join("other.png")).unwrap();
    let again = Gallery::new(out.clone(), dir.path().join("cache"), dir.path().join("data"));
    assert_eq!(again.list().images.len(), 2);
    let index: Index = serde_json::from_str(&std::fs::read_to_string(dir.path().join("cache/index.json")).unwrap()).unwrap();
    assert_eq!(index.entries.len(), 2);
}

#[test]
fn store_does_not_duplicate() {
    let (dir, gallery) = setup();
    let out = dir.path().join("output");
    let bytes = png_with_text(4, 4, &[("prompt", "{}")]);

    // Another ComfyUI: written once
    let first = gallery.store("LatentStudio/day", "img_00001_.png", None, &bytes, None).unwrap();
    assert!(first.written);
    assert_eq!(first.image.path, "LatentStudio/day/img_00001_.png");
    assert!(first.image.meta.comfy_graph);
    let again = gallery.store("LatentStudio/day", "img_00001_.png", None, &bytes, None).unwrap();
    assert!(!again.written);

    // The app's own ComfyUI already wrote the file: nothing is written
    std::fs::write(out.join("own_00001_.png"), &bytes).unwrap();
    let own = gallery.store("", "own_00001_.png", None, &bytes, None).unwrap();
    assert!(!own.written);
    assert_eq!(own.image.path, "own_00001_.png");

    // A different image with a name that is taken gets a new name
    let other = png_with_text(2, 2, &[]);
    let renamed = gallery.store("LatentStudio/day", "img_00001_.png", None, &other, None).unwrap();
    assert!(renamed.written);
    assert_eq!(renamed.image.path, "LatentStudio/day/img_00001_-1.png");
    assert!(!gallery.store("LatentStudio/day", "img_00001_.png", None, &other, None).unwrap().written);

    let files: Vec<_> = std::fs::read_dir(out.join("LatentStudio/day")).unwrap().flatten().collect();
    assert_eq!(files.len(), 2);
    assert_eq!(gallery.list().images.len(), 3);
}

#[test]
fn store_renames_to_the_format() {
    let (dir, gallery) = setup();
    let out = dir.path().join("output");
    let day = out.join("LatentStudio/day");
    std::fs::create_dir_all(&day).unwrap();
    let a = png_with_text(4, 4, &[("prompt", "{}")]);
    let b = png_with_text(2, 2, &[]);

    // The app's own ComfyUI wrote both images of a batch: they are renamed, not copied
    std::fs::write(day.join("img_00001_.png"), &a).unwrap();
    std::fs::write(day.join("img_00002_.png"), &b).unwrap();
    let first = gallery.store("LatentStudio/day", "img_00001_.png", Some("2026-12-11_10-00-00_42"), &a, None).unwrap();
    let second = gallery.store("LatentStudio/day", "img_00002_.png", Some("2026-12-11_10-00-00_42"), &b, None).unwrap();
    assert!(!first.written && !second.written);
    assert_eq!(first.image.path, "LatentStudio/day/2026-12-11_10-00-00_42.png");
    assert_eq!(second.image.path, "LatentStudio/day/2026-12-11_10-00-00_42-1.png");
    let mut names: Vec<_> = std::fs::read_dir(&day).unwrap().flatten().map(|e| e.file_name().into_string().unwrap()).collect();
    names.sort();
    assert_eq!(names, ["2026-12-11_10-00-00_42-1.png", "2026-12-11_10-00-00_42.png"]);

    // ComfyUI returns a cached result whose file was renamed: the renamed file is used
    let cached = gallery.store("LatentStudio/day", "img_00001_.png", Some("2026-12-11_10-05-00_42"), &a, None).unwrap();
    assert!(!cached.written);
    assert_eq!(cached.image.path, "LatentStudio/day/2026-12-11_10-00-00_42.png");

    // Another ComfyUI: written once under the name; characters Windows refuses are replaced
    let c = png_with_text(3, 3, &[]);
    let ext = gallery.store("LatentStudio/day", "img_00001_.png", Some("a:b/c?"), &c, None).unwrap();
    assert!(ext.written);
    assert_eq!(ext.image.path, "LatentStudio/day/a_b_c_.png");
    assert_eq!(std::fs::read_dir(&day).unwrap().count(), 3);
}

#[test]
fn names_and_settings() {
    assert_eq!(sanitize_file_stem("  .hidden name. "), "hidden name");
    assert_eq!(sanitize_file_stem("con"), "con_");
    assert_eq!(sanitize_file_stem("猫_42"), "猫_42");
    assert_eq!(sanitize_file_stem(&"x".repeat(300)).len(), 120);
    assert_eq!(percent_decode("%E7%8C%AB_%7Bseed%7D%"), "猫_{seed}%");

    let ok = |f: &str| GallerySettings { file_name_format: f.into(), ..Default::default() }.validate();
    assert!(ok("{date}_{time}_{seed}").is_ok());
    assert!(ok("img-{model_hash}-{seed}").is_ok());
    assert!(ok("{model}_{prompt}_{width}x{height}").is_ok());
    assert!(ok("plain").is_ok());
    assert!(ok("").is_err());
    assert!(ok("{nope}").is_err());
    assert!(ok("{seed").is_err());
    assert!(ok("seed}").is_err());
    let folder = |f: &str| GallerySettings { folder_format: f.into(), ..Default::default() }.validate();
    assert!(folder("{year}/{month}").is_ok());
    assert!(folder("{date}").is_ok());
    assert!(folder("all").is_ok());
    assert!(folder("").is_err());
    assert!(folder("{year}//x").is_err());
    assert!(folder("../x").is_err());
    assert!(folder("{seed}").is_err());

    let (_dir, gallery) = setup();
    assert_eq!(gallery.settings().file_name_format, DEFAULT_NAME_FORMAT);
    assert_eq!(gallery.settings().folder_format, DEFAULT_FOLDER_FORMAT);
    gallery.save_settings(&GallerySettings { file_name_format: "{seed}".into(), ..Default::default() }).unwrap();
    assert_eq!(gallery.settings().file_name_format, "{seed}");
    assert!(gallery.save_settings(&GallerySettings { file_name_format: "{x}".into(), ..Default::default() }).is_err());
}

#[test]
fn store_adds_a1111_parameters() {
    let (dir, gallery) = setup();
    let day = dir.path().join("output/day");
    std::fs::create_dir_all(&day).unwrap();
    let a = png_with_text(4, 4, &[("prompt", "{}")]);
    let text = "a cat\nNegative prompt: blurry\nSteps: 20, Seed: 42";

    // The app's own ComfyUI: its file is replaced by one with the parameters, under the new name
    std::fs::write(day.join("img_00001_.png"), &a).unwrap();
    let own = gallery.store("day", "img_00001_.png", Some("x_42"), &a, Some(text)).unwrap();
    assert!(!own.written);
    assert_eq!(own.image.path, "day/x_42.png");
    assert_eq!(own.image.meta.parameters.as_deref(), Some(text));
    assert!(own.image.meta.comfy_graph);
    assert_eq!(std::fs::read_dir(&day).unwrap().count(), 1);

    // A cached result of the same prompt: the saved file is used, nothing is written
    let cached = gallery.store("day", "img_00001_.png", Some("x_43"), &a, Some(text)).unwrap();
    assert_eq!(cached.image.path, "day/x_42.png");
    assert_eq!(std::fs::read_dir(&day).unwrap().count(), 1);

    // Another ComfyUI: written once, with the parameters
    let b = png_with_text(2, 2, &[]);
    let ext = gallery.store("day", "img_00002_.png", Some("y"), &b, Some(text)).unwrap();
    assert!(ext.written);
    assert_eq!(ext.image.meta.parameters.as_deref(), Some(text));
    assert!(!gallery.store("day", "img_00002_.png", Some("y"), &b, Some(text)).unwrap().written);
}

#[test]
fn favorites_and_renames() {
    let (dir, gallery) = setup();
    gallery.store("day", "a.png", None, &png_with_text(2, 2, &[]), None).unwrap();
    gallery.store("day", "b.png", None, &png_with_text(3, 3, &[]), None).unwrap();
    gallery.set_favorite(&["day/a.png".into()], true).unwrap();
    assert!(gallery.set_favorite(&["../x.png".into()], true).is_err());
    let fav = |g: &Gallery, p: &str| g.list().images.iter().find(|i| i.path == p).map(|i| i.favorite);
    assert_eq!(fav(&gallery, "day/a.png"), Some(true));
    assert_eq!(fav(&gallery, "day/b.png"), Some(false));

    // Renaming keeps the mark; a taken name gets a suffix; the extension stays
    let renamed = gallery.rename("day/a.png", "b").unwrap();
    assert_eq!(renamed.path, "day/b-1.png");
    assert!(renamed.favorite);
    let fresh = Gallery::new(dir.path().join("output"), dir.path().join("cache"), dir.path().join("data"));
    assert_eq!(fav(&fresh, "day/b-1.png"), Some(true));
    assert_eq!(gallery.rename("day/b-1.png", "b-1").unwrap().path, "day/b-1.png");
    assert!(gallery.rename("day/b.png", " ").is_err());

    gallery.set_favorite(&["day/b-1.png".into()], false).unwrap();
    assert_eq!(fav(&gallery, "day/b-1.png"), Some(false));
}

#[test]
fn rejects_paths_outside() {
    let (_dir, gallery) = setup();
    let bytes = png_with_text(2, 2, &[]);
    assert!(gallery.store("../x", "a.png", None, &bytes, None).is_err());
    assert!(gallery.store("", "../a.png", None, &bytes, None).is_err());
    assert!(gallery.store("/abs", "a.png", None, &bytes, None).is_err());
    assert!(gallery.store("", "a.exe", None, &bytes, None).is_err());
    assert!(gallery.store("", ".a.png", None, &bytes, None).is_err());
    assert!(gallery.read("../cache/index.json").is_err());
    assert!(gallery.thumbnail("missing.png").is_err());
    assert!(gallery.delete(&["../x.png".into()]).is_err());
}

#[test]
fn changes_the_output_folder() {
    let (dir, gallery) = setup();
    gallery.store("", "a.png", None, &png_with_text(2, 2, &[]), None).unwrap();
    gallery.set_favorite(&["a.png".into()], true).unwrap();
    assert_eq!(gallery.list().images.len(), 1);

    let other = dir.path().join("other");
    std::fs::create_dir_all(other.join("LatentStudio")).unwrap();
    std::fs::write(other.join("LatentStudio/b.png"), png_with_text(2, 2, &[])).unwrap();
    gallery.set_output(other.clone());
    let list = gallery.list();
    assert_eq!(list.dir, other.to_string_lossy());
    assert_eq!(list.images.iter().map(|i| i.path.as_str()).collect::<Vec<_>>(), vec!["LatentStudio/b.png"]);
    // New images go to the new folder; the old ones stay
    gallery.store("", "c.png", None, &png_with_text(3, 3, &[]), None).unwrap();
    assert!(other.join("c.png").is_file());
    assert!(dir.path().join("output/a.png").is_file());
    // The index is for the new folder, also after a restart
    let again = Gallery::new(other.clone(), dir.path().join("cache"), dir.path().join("data"));
    assert_eq!(again.list().images.len(), 2);
    let back = Gallery::new(dir.path().join("output"), dir.path().join("cache"), dir.path().join("data"));
    let images = back.list().images;
    assert_eq!(images.len(), 1);
    // Favorites are kept by path
    assert!(images[0].favorite);
    // Settings and favorites are in the data folder, the index and thumbnails in the cache
    assert!(dir.path().join("data/favorites.json").is_file());
    assert!(dir.path().join("cache/index.json").is_file());
    assert!(!dir.path().join("cache/favorites.json").exists());
}

#[test]
fn thumbnails() {
    let (dir, gallery) = setup();
    gallery.store("", "a.png", None, &png_with_text(600, 300, &[]), None).unwrap();
    let thumb_path = gallery.thumbnail("a.png").unwrap();
    assert!(Path::new(&thumb_path).is_file());
    assert!(thumb_path.ends_with(".thumb"));
    assert_eq!(std::fs::read_dir(dir.path().join("cache/thumbs")).unwrap().count(), 1);
    // Thumbnails of removed files are pruned when index shrinks
    std::fs::remove_file(dir.path().join("output/a.png")).unwrap();
    gallery.list();
    assert_eq!(std::fs::read_dir(dir.path().join("cache/thumbs")).unwrap().count(), 0);
}

#[test]
fn clear_cache_removes_index_and_thumbs_but_keeps_data() {
    let (dir, gallery) = setup();
    gallery.store("", "a.png", None, &png_with_text(600, 300, &[]), None).unwrap();
    gallery.set_favorite(&["a.png".into()], true).unwrap();
    gallery.list();
    gallery.thumbnail("a.png").unwrap();
    assert!(dir.path().join("cache/index.json").is_file());
    assert_eq!(std::fs::read_dir(dir.path().join("cache/thumbs")).unwrap().count(), 1);
    // Legacy .jpg thumbnail left behind should also be cleared
    std::fs::write(dir.path().join("cache/thumbs/legacy.jpg"), b"old").unwrap();

    let removed = gallery.clear_cache().unwrap();
    assert_eq!(removed, 2);
    assert!(!dir.path().join("cache/index.json").exists());
    assert_eq!(std::fs::read_dir(dir.path().join("cache/thumbs")).unwrap().count(), 0);
    // Favorites and output image remain intact
    assert!(dir.path().join("data/favorites.json").is_file());
    assert!(dir.path().join("output/a.png").is_file());
    let listed = gallery.list();
    assert_eq!(listed.images.len(), 1);
    assert!(listed.images[0].favorite);
}

#[test]
fn item_meta_and_rename_batch() {
    let (_dir, gallery) = setup();
    let text = "a cat\nNegative prompt: blurry\nSteps: 25, CFG scale: 7.5, Seed: 42, Model: sdxl";
    gallery.store("day", "a.png", None, &png_with_text(4, 4, &[]), Some(text)).unwrap();
    gallery.store("day", "b.png", None, &png_with_text(3, 3, &[]), None).unwrap();
    gallery.set_favorite(&["day/a.png".into()], true).unwrap();

    let list = gallery.list();
    let a = list.images.iter().find(|i| i.path == "day/a.png").unwrap();
    assert_eq!(a.source, "parameters");
    assert_eq!(a.prompt, "a cat");
    assert_eq!(a.negative_prompt, "blurry");
    assert_eq!(a.model, "sdxl");
    assert_eq!(a.steps, Some(25));
    assert_eq!(a.cfg, Some(7.5));
    assert_eq!(a.seed, Some(42));
    assert!(a.has_params);

    let full = gallery.item_meta("day/a.png").unwrap();
    assert_eq!(full.parameters.as_deref(), Some(text));

    let renamed = gallery
        .rename_batch(&[("day/a.png".into(), "cat".into()), ("day/b.png".into(), "dog".into())])
        .unwrap();
    assert_eq!(renamed.len(), 2);
    assert_eq!(renamed[0].old_path, "day/a.png");
    assert_eq!(renamed[0].image.path, "day/cat.png");
    assert!(renamed[0].image.favorite);
    assert_eq!(renamed[1].old_path, "day/b.png");
    assert_eq!(renamed[1].image.path, "day/dog.png");
}

#[test]
fn deletes_to_trash() {
    let (dir, gallery) = setup();
    // Use a trash folder inside the test folder (freedesktop trash on Linux)
    if !cfg!(target_os = "linux") {
        return;
    }
    std::env::set_var("XDG_DATA_HOME", dir.path().join("xdg"));
    gallery.store("", "a.png", None, &png_with_text(2, 2, &[]), None).unwrap();
    gallery.list();
    let removed = gallery.delete(&["a.png".into()]).unwrap();
    assert_eq!(removed, vec!["a.png"]);
    assert!(!dir.path().join("output/a.png").exists());
    assert!(gallery.list().images.is_empty());
}

#[test]
fn renames_and_deletes_folders() {
    let (dir, gallery) = setup();
    let out = dir.path().join("output");
    gallery.create_folder("alpha/sub").unwrap();
    std::fs::write(out.join("alpha/sub/a.png"), png_with_text(2, 2, &[])).unwrap();
    gallery.list();
    gallery.set_favorite(&["alpha/sub/a.png".into()], true).unwrap();

    // Rename top-level folder: moves contents, favorites and index entries
    assert_eq!(gallery.rename_folder("alpha", "beta").unwrap(), "beta");
    assert!(!out.join("alpha").exists());
    assert!(out.join("beta/sub/a.png").is_file());
    let list = gallery.list();
    assert_eq!(list.folders, ["beta", "beta/sub"]);
    assert_eq!(list.images.len(), 1);
    assert_eq!(list.images[0].path, "beta/sub/a.png");
    assert!(list.images[0].favorite);

    // Rename nested folder
    assert_eq!(gallery.rename_folder("beta/sub", "nested").unwrap(), "beta/nested");
    assert!(out.join("beta/nested/a.png").is_file());
    assert!(gallery.list().images[0].favorite);

    // Rejects invalid names and duplicates
    gallery.create_folder("taken").unwrap();
    assert!(gallery.rename_folder("beta", "taken").is_err());
    assert!(gallery.rename_folder("beta", "a/b").is_err());
    assert!(gallery.rename_folder("beta", ".hidden").is_err());
    assert!(gallery.rename_folder("beta", " ").is_err());
    assert!(gallery.rename_folder("../x", "y").is_err());
    assert!(gallery.rename_folder("missing", "y").is_err());

    // Delete folder (using a local remover so the real recycle bin is untouched)
    assert!(gallery.delete_folder_with("", |_| Ok(())).is_err());
    assert!(gallery.delete_folder_with("../x", |_| Ok(())).is_err());
    assert!(gallery.delete_folder_with("missing", |_| Ok(())).is_err());
    gallery
        .delete_folder_with("beta", |p| std::fs::remove_dir_all(p).map_err(|e| e.to_string()))
        .unwrap();
    assert!(!out.join("beta").exists());
    let list = gallery.list();
    assert_eq!(list.folders, ["taken"]);
    assert!(list.images.is_empty());
}

/// Reads a real ComfyUI output folder after `npm run test:integration`:
/// `LATENT_STUDIO_COMFY_OUTPUT=<ComfyUI>/output cargo test --lib comfy_output -- --ignored`
#[test]
#[ignore]
fn comfy_output() {
    let dir = PathBuf::from(std::env::var("LATENT_STUDIO_COMFY_OUTPUT").expect("LATENT_STUDIO_COMFY_OUTPUT"));
    let cache = tempfile::tempdir().unwrap();
    let src_gallery = Gallery::new(dir, cache.path().to_path_buf(), cache.path().join("data"));
    let list = src_gallery.list();
    let ours = list.images.iter().find(|i| i.source == "latentStudio").expect("an image with parameters");
    let ours_meta = src_gallery.item_meta(&ours.path).unwrap();
    assert_eq!(ours_meta.latent_studio.as_ref().unwrap()["params"]["prompt"], "a red square");
    assert!(ours_meta.comfy_graph);
    println!("{} images, read {}", list.images.len(), ours.path);

    // A PNG that ComfyUI wrote keeps its chunks and decodes after the parameters are added
    let bytes = std::fs::read(&ours.file).unwrap();
    let copy = tempfile::tempdir().unwrap();
    let gallery = Gallery::new(copy.path().join("out"), copy.path().join("cache"), copy.path().join("data"));
    let stored = gallery.store("x", "a.png", Some("named"), &bytes, Some("a red square\nSteps: 2, Seed: 1")).unwrap();
    assert_eq!(stored.image.meta.parameters.as_deref(), Some("a red square\nSteps: 2, Seed: 1"));
    assert_eq!(stored.image.meta.latent_studio, ours_meta.latent_studio);
    assert!(image::load_from_memory(&gallery.read(&stored.image.path).unwrap()).is_ok());
}

#[test]
fn rename_batch_commits_completed_renames_on_partial_failure() {
    let (dir, gallery) = setup();
    let out = dir.path().join("output");
    std::fs::write(out.join("a.png"), png_with_text(2, 2, &[])).unwrap();
    gallery.set_favorite(&["a.png".into()], true).unwrap();
    let res = gallery.rename_batch(&[
        ("a.png".into(), "renamed_a".into()),
        ("missing.png".into(), "renamed_missing".into()),
    ]);
    assert!(res.is_err());
    assert!(out.join("renamed_a.png").exists());
    let listed = gallery.list();
    let renamed = listed.images.iter().find(|i| i.path == "renamed_a.png").expect("renamed file listed");
    assert!(renamed.favorite);
}

#[cfg(unix)]
#[test]
fn rejects_symlink_escaping_output_folder() {
    let (dir, gallery) = setup();
    let out = dir.path().join("output");
    let outside = tempfile::tempdir().unwrap();
    let secret = outside.path().join("secret.png");
    std::fs::write(&secret, png_with_text(2, 2, &[])).unwrap();
    std::os::unix::fs::symlink(&secret, out.join("escape.png")).unwrap();
    assert!(gallery.item_meta("escape.png").is_err());
    assert!(gallery.read("escape.png").is_err());
}
