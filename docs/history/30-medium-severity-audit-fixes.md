# コード監査における重要度「中」18項目の修正（実装済み・CI / Windows 実機での確認は未）

## 実装した内容

### Rust バックエンド（コア・プロセス・監視・パス検証・非同期化）
1. **起動時ブロック解除と同期 Tauri コマンドの `spawn_blocking` 化**（[src-tauri/src/lib.rs](../../src-tauri/src/lib.rs)、[src-tauri/src/backend/mod.rs](../../src-tauri/src/backend/mod.rs)、[src-tauri/src/backend/core.rs](../../src-tauri/src/backend/core.rs)、[src-tauri/src/backend/checks.rs](../../src-tauri/src/backend/checks.rs)、[src-tauri/src/wildcards.rs](../../src-tauri/src/wildcards.rs)、[src-tauri/src/tags.rs](../../src-tauri/src/tags.rs)）
   - `setup` フック内の `block_on(backend.adopt_running())` を廃止し非同期タスクで起動するよう変更した。
   - `backend_info` / `backend_save_settings` / `backend_set_models_dir` / `backend_open_models` / `backend_open_output`、`wildcards_open_folder`、`tags_search` / `tags_open_folder` を `async fn` + `tokio::task::spawn_blocking` に統一した。
   - `Backend::start()` / `run_setup()` / `remove()` / `storage()`、`checks::run_all()` のディスク I/O も `spawn_blocking` へ逃がした。
2. **`BackendSettings` の正規化・検証強化・`backend.json` 競合防止**（[src-tauri/src/backend/settings.rs](../../src-tauri/src/backend/settings.rs)、[src-tauri/src/backend/plan.rs](../../src-tauri/src/backend/plan.rs)、[src-tauri/src/backend/core.rs](../../src-tauri/src/backend/core.rs)）
   - `BackendSettings::normalize()` を追加し、`comfyui_version` の先頭 `'-'` を拒否、`SETUP_SCRIPT` の `git clone` / `git checkout` を強化した。
   - `Backend::settings_lock` で `backend.json` への Read-Modify-Write を直列化し、`SavedBackend::save` を一意な一時ファイル + 失敗時クリーンアップに変更した。
   - `Backend::info()` で `self.saved()` をロック外で 1 回だけ読むよう整理し、`shutdown_done: AtomicBool` で二重終了処理を防止した。
3. **コンテナ検出・終了タイムアウト・wslc セッション堅牢化**（[src-tauri/src/backend/core.rs](../../src-tauri/src/backend/core.rs)、[src-tauri/src/backend/session.rs](../../src-tauri/src/backend/session.rs)）
   - `adopt_running()` で `container inspect --format {{.State.Running}}` が `"true"` であることを確認するよう変更し、`stop_inner` / `stop_adopted` の `wslc rm -f` に `STOP_TIMEOUT` を設けた。
   - `Session::terminate()` でワーカー未起動時の早期リターンを追加し、`set_cpu` / `set_memory` / `set_vhd` / `set_features` の `HRESULT` を検査するようにした。
4. **ログ転送のメモリ上限・`\r` スロットルと日本語 UTF-16LE 判定**（[src-tauri/src/backend/process.rs](../../src-tauri/src/backend/process.rs)、[src-tauri/src/backend/checks.rs](../../src-tauri/src/backend/checks.rs)）
   - `forward_lines` を 64 KB 上限バッファ・`\r`/`\n` 分割・`\r` 更新の 200ms スロットル方式へ書き換えた。
   - `checks::decode_output` で UTF-16LE BOM と NUL バイト判定を追加し、日本語版 Windows の `wsl.exe` 出力を正しく復号できるようにした。
5. **WebSocket 中継・ファイル監視・パス／シンボリックリンク検証の強化**（[src-tauri/src/comfy.rs](../../src-tauri/src/comfy.rs)、[src-tauri/src/watch.rs](../../src-tauri/src/watch.rs)、[src-tauri/src/output.rs](../../src-tauri/src/output.rs)、[src-tauri/src/wildcards.rs](../../src-tauri/src/wildcards.rs)）
   - `comfy_ws_open` に 10 秒の接続タイムアウトと終了時の `sockets` 自動削除を追加した。
   - `watch.rs` にコールバック内フィルタ、`MAX_WAIT`（3 秒）上限、Windows 向けパス正規化を追加した。
   - `output::check()` で `..` とドライブ指定以外の `:` を拒否し、`wildcards::walk()` で通常ファイル以外（シンボリックリンク・FIFO 等）をスキップするよう変更した。

### Rust ギャラリー・モデル管理・Civitai 通信
6. **Civitai 画像ダウンロードの SSRF 対策・レスポンス上限・ジョブ管理と原子的保存**（[src-tauri/src/models/civitai.rs](../../src-tauri/src/models/civitai.rs)、[src-tauri/src/models/mod.rs](../../src-tauri/src/models/mod.rs)、[src-tauri/src/models/store.rs](../../src-tauri/src/models/store.rs)、[src-tauri/src/models/scan.rs](../../src-tauri/src/models/scan.rs)）
   - `Civitai` にプライベート IP / ループバック / 非 HTTPS を拒否する検証とカスタムリダイレクトポリシーを追加し、`download()` で認証ヘッダを送らないようにした。JSON 応答にも 10 MB のストリーム上限を追加した。
   - `ModelManager` に RAII の `JobGuard`、`list()` での古いハッシュ／サムネイル清掃、原子的サムネイル書き込み、`with_users` 内での `user.json` 直列化、Windows 限定の大文字小文字判定、走査深さ・循環リンク防止を導入した。
7. **ギャラリーの同時保存排他・シンボリックリンク脱出防止・EXIF 解析修正**（[src-tauri/src/gallery/mod.rs](../../src-tauri/src/gallery/mod.rs)、[src-tauri/src/gallery/meta.rs](../../src-tauri/src/gallery/meta.rs)）
   - `Gallery::store` を `store_lock` で直列化し、`write_atomic` を一意な一時ファイル + 失敗時削除へ統一した。
   - `ensure_inside_output()` による出力フォルダ外シンボリックリンク脱出チェック、走査深さ・循環リンク防止、`rename_batch` の途中失敗時コミットを追加した。
   - `meta::exif_block` の連続 `0xFF` パディング・スタンドアロンマーカー対応と、`meta::user_comment` の UTF-16LE / BOM 対応を修正した。

### フロントエンド（ComfyUI・ギャラリー・UI コンポーネント・App 状態管理）
8. **ワークフロー・ComfyUI 通信・ギャラリー／モデル状態・メタデータ検証の修正**（[src/lib/comfy/workflow.ts](../../src/lib/comfy/workflow.ts)、[src/lib/comfy/connection.ts](../../src/lib/comfy/connection.ts)、[src/lib/comfy/client.ts](../../src/lib/comfy/client.ts)、[src/lib/gallery/useGallery.ts](../../src/lib/gallery/useGallery.ts)、[src/lib/gallery/items.ts](../../src/lib/gallery/items.ts)、[src/lib/gallery/metadata.ts](../../src/lib/gallery/metadata.ts)、[src/lib/models.ts](../../src/lib/models.ts)）
   - `preparePrompts` でコメント行除去をランダム展開より前に実行し、`saveIntermediate` が潜在状態を画像状態へ上書きしないようにした。
   - `ComfyConnection` の未処理リジェクション防止、`ComfyClient` の `interrupt` / `clearQueue` / `deleteFromQueue` ステータス検査を追加した。
   - `useGallery` / `useModels` の `refresh()` に世代管理・並列カウントを導入し、`loadDetails` のお気に入り状態保持、`files` の降順維持による再ソート省略、`renameFolder` 時の `searchText` 再構築、`metadata.ts` の `outputPath` / `styles` / 数値空文字検証を追加した。
9. **UI ダイアログ・コントロール・非同期処理と共有 `<Dialog>` の整備**（[src/components/Dialog.tsx](../../src/components/Dialog.tsx)、[src/components/SettingsDialog.tsx](../../src/components/SettingsDialog.tsx)、[src/components/BackendDialog.tsx](../../src/components/BackendDialog.tsx)、[src/components/QueueDialog.tsx](../../src/components/QueueDialog.tsx)、[src/components/ConnectionDialog.tsx](../../src/components/ConnectionDialog.tsx)、[src/components/HelpDialog.tsx](../../src/components/HelpDialog.tsx)、[src/components/Controls.tsx](../../src/components/Controls.tsx)、[src/components/Gallery.tsx](../../src/components/Gallery.tsx)、[src/components/ModelBrowser.tsx](../../src/components/ModelBrowser.tsx)、[src/components/ImageOutput.tsx](../../src/components/ImageOutput.tsx)、[src/components/RenameDialog.tsx](../../src/components/RenameDialog.tsx)、[src/components/ConfirmDialog.tsx](../../src/components/ConfirmDialog.tsx)、[src/components/InputImageCard.tsx](../../src/components/InputImageCard.tsx)、[src/components/PromptPanel.tsx](../../src/components/PromptPanel.tsx)、[src/components/imageBrowser/NewFolderInput.tsx](../../src/components/imageBrowser/NewFolderInput.tsx)、[src/components/imageBrowser/Settings.tsx](../../src/components/imageBrowser/Settings.tsx)）
   - 共通 `<Dialog>` コンポーネントを作成し、主要モーダル 5 種に Escape キー終了と背景 `onMouseDown` 判定を統一した。
   - ポート番号検証・再起動後バナー追跡・`NumberBox` 空文字復元・`Gallery` の `isTauri()` ガードおよびボタン上 Enter 抑止・`BackendDialog` 世代ガード・`QueueDialog` 直列ポーリング・`ModelBrowser` 関数型 state 更新と例外捕捉・`ImageOutput` 進捗 0 除算防止と `formatAlgorithmLabel` 適用・IME 変換中 Enter 抑止・画像読み込みおよびクリップボードのエラーハンドリングを追加した。
10. **`App.tsx` の一括リネーム最適化・非同期パラメータ反映の共通化・タイマー解放**（[src/App.tsx](../../src/App.tsx)）
    - `renameImages` の `models_list` 呼び出しを 1 回に集約し、Anima 系モデルも含めて `O(1)` でハッシュを引けるようにした。`models-changed` / モデルフォルダ変更時に `modelHashes` を無効化するよう修正した。
    - `useParameters` / `sendToTextToImage` / `sendToImageToImage` の重複処理を共通化し、最新 Ref 参照・`try/catch`・重複タブ防止を導入した。トースト通知およびドラッグ表示タイマーをアンマウント時に解放するようにした。
11. **単体テストの追加**（[src-tauri/src/output.rs](../../src-tauri/src/output.rs)、[src-tauri/src/backend/settings.rs](../../src-tauri/src/backend/settings.rs)、[src-tauri/src/backend/checks.rs](../../src-tauri/src/backend/checks.rs)、[src-tauri/src/wildcards.rs](../../src-tauri/src/wildcards.rs)、[src-tauri/src/gallery/meta.rs](../../src-tauri/src/gallery/meta.rs)、[src-tauri/src/gallery/tests.rs](../../src-tauri/src/gallery/tests.rs)、[src/lib/comfy/__tests__/workflow.test.ts](../../src/lib/comfy/__tests__/workflow.test.ts)、[src/lib/__tests__/gallery.test.ts](../../src/lib/__tests__/gallery.test.ts)）

## 確認済み

- 全変更ファイルおよび新規作成ファイル（`src/components/Dialog.tsx`）と追加テストの静的レビュー・差分精査（型整合、Rust clippy 観点の冗長クローン・未使用変数確認、React hooks 整合確認）。

## 未確認

- ローカル環境はネットワーク制限により `registry.npmjs.org` および `index.crates.io` に接続できず `node_modules` / Cargo クレートを取得できないため、`npm run build` / `npm test` / `cargo clippy --all-targets --locked -- -D warnings` / `cargo test --locked` は未実行（PR 作成時の GitHub Actions CI またはオンライン環境で実行予定）。
- Windows 11 実機・wslc・GPU・WebView2・ComfyUI 実生成・Civitai 実 API での動作確認。
