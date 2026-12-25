# ギャラリーキャッシュ（`.thumb` 化・削除ボタン）とプロンプト強調倍率のキーボード調整（実装済み・Windows 実機での確認は未）

## 実装した内容

1. **ギャラリーサムネイルの拡張子変更（`.thumb`）**
   - [src-tauri/src/gallery/mod.rs](../../src-tauri/src/gallery/mod.rs) で `THUMBNAIL_EXT = "thumb"` を定義し、サムネイルキャッシュを `<hash>.jpg` から `<hash>.thumb` に変更した（Windows エクスプローラーで画像プレビューが自動生成されないようにするため）。
   - 中身は既存の `image` 0.25 依存のまま最も効率が良い JPEG（quality 85、最大 320px）を維持し、`image` の Lossless のみの WebP エンコーダーは使わない方針とした。
   - `prune_thumbnails` は `.thumb` 以外（旧版の `.jpg` を含む）も削除対象にする。
2. **ギャラリーキャッシュの全削除ボタン**
   - [src-tauri/src/gallery/mod.rs](../../src-tauri/src/gallery/mod.rs) に `Gallery::clear_cache` を追加し、`index.json` と `thumbs/` の中身をすべて削除するようにした（`settings.json` と `favorites.json` は保持）。
   - [src-tauri/src/gallery/commands.rs](../../src-tauri/src/gallery/commands.rs) に `gallery_clear_cache` コマンドを追加し、[src-tauri/src/lib.rs](../../src-tauri/src/lib.rs) に登録した。
   - [src/lib/gallery/items.ts](../../src/lib/gallery/items.ts) に `clearGalleryThumbnailCache()` を追加し、[src/lib/gallery/useGallery.ts](../../src/lib/gallery/useGallery.ts) に `clearCache` を追加した（メモリ上のサムネイル URL キャッシュと `files` 状態をクリアし、`refresh(true)` で表示中のサムネイルを再読み込みする）。
   - [src/components/imageBrowser/Settings.tsx](../../src/components/imageBrowser/Settings.tsx) に `CacheSettings`（「Clear cache」ボタン）を追加した。
3. **プロンプト強調 `(...)` の `Ctrl + ↑ / ↓` 倍率調整**
   - [src/lib/prompt/weight.ts](../../src/lib/prompt/weight.ts) に `adjustEmphasisWeight` を追加し、カーソルを囲む最も内側の未エスケープな `(...)` について 0.1 ずつ倍率を増減する処理を実装した（`1.0` のときは `:1` を省略し、`(word:0.9)` ⇄ `(word)` ⇄ `(word:1.1)` のように遷移。下限は `0.0`）。
   - [src/components/PromptPanel.tsx](../../src/components/PromptPanel.tsx) の `onKeyDown` で `Ctrl + ArrowUp` / `Ctrl + ArrowDown`（IME 変換中・選択範囲ありを除く）を処理し、変更後のカーソル位置を維持するようにした。
4. **テストとドキュメント**
   - [src-tauri/src/gallery/tests.rs](../../src-tauri/src/gallery/tests.rs) の `thumbnails` テストを更新し、`clear_cache_removes_index_and_thumbs_but_keeps_data` を追加した。
   - [src/lib/prompt/__tests__/weight.test.ts](../../src/lib/prompt/__tests__/weight.test.ts) に `adjustEmphasisWeight` の単体テストを追加した。
   - [docs/architecture.md](../architecture.md)、[docs/features.md](../features.md)、[docs/plan.md](../plan.md)、[CHANGELOG.md](../../CHANGELOG.md) を更新した。

## 確認済み

- `node --experimental-strip-types` による `src/lib/prompt/weight.ts` のアサーション検証（全件パス）。
- 差分の目視確認。

## 未確認

- ローカル VM のネットワーク制限により `npm ci` と crates.io 取得（`cargo clippy` / `cargo test`）が実行できなかったため、`npm run build` / `npm test` / `cargo clippy --all-targets --locked -- -D warnings` / `cargo test --locked` は PR の GitHub Actions CI で確認する。
- Windows 11 実機 / WebView2 での `.thumb` 拡張子（JPEG バイト列）の `asset://` プロトコルによる `<img>` 表示。
- Windows エクスプローラーで `%LOCALAPPDATA%\LatentStudio\gallery\thumbs\` を開いた際にプレビューされないこと。
- Windows 実機での Images 設定画面「Clear cache」の動作確認と、`PromptPanel` での `Ctrl + ↑ / ↓` の操作感（IME 連携含む）。
