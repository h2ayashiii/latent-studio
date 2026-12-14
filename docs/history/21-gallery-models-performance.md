# 21. Images / Models ギャラリーの高速化とキャッシュ最適化

## 実装した内容

Images タブ・Models タブともに数千件規模のファイルでも軽快に動作するよう、バックエンド（Rust）とフロントエンド（React）の両面でキャッシュ・I/O・IPC・描画を最適化しました。

### バックエンド（Rust）

- **`models_thumbnail` の直接パス検証**（`src-tauri/src/models/scan.rs`, `src-tauri/src/models/mod.rs`）
  - サムネイル取得のたびにモデルフォルダ全体を走査するのをやめ、`inspect_model_file` で対象ファイルとサイドカーのみを直接検証・取得するように変更。
- **モデル走査のシングルパス化とサイドカーメタ情報キャッシュ**（`src-tauri/src/models/{scan,store,mod}.rs`）
  - ディレクトリ内の `read_dir` 1 パスでファイル名マップを構築し、サイドカー探索時の追加 `stat` をゼロ化。
  - `.preview.png` 埋め込みメタ情報・`.cm-info.json`・`.civitai.info` の解析結果を `(size, modified)` 付きで `models/index.json` にキャッシュし、`ModelManager` 内にもメモリキャッシュ（`Index` / `users` / `settings`）を保持。
- **サムネイルの `asset://` プロトコル配信**（`src-tauri/src/gallery/{mod,commands}.rs`, `src-tauri/src/models/mod.rs`）
  - Base64 Data URL での IPC 転送をやめ、キャッシュ済みサムネイル（`gallery/thumbs`・`models/thumbs`・モデルフォルダ内のプレビュー画像）のパスを返して Tauri の `asset://` プロトコル経由で直接配信。
- **自己操作によるファイル監視の無駄な再スキャン抑制**（`src-tauri/src/watch.rs`, `gallery/mod.rs`, `models/mod.rs`）
  - `WatchSuppress` を導入し、アプリ自身が実行した保存・リネーム・移動・削除・フォルダ操作・Civitai 取得に由来する通知を短時間（3 秒）抑制。
- **ギャラリー一覧の軽量サマリー化とオンデマンド詳細取得**（`src-tauri/src/gallery/{mod,commands}.rs`）
  - `gallery_list` はグリッド表示・検索・フィルタ・ソートに必要な軽量サマリー（`GalleryImageSummary`）のみを返し、完全なメタ情報（`ImageMeta`）は詳細表示やパラメータ適用時に `gallery_item_meta` でオンデマンド取得。
- **ギャラリー I/O 最適化**（`src-tauri/src/gallery/mod.rs`）
  - `prune_thumbnails()` はインデックスから画像が減ったときまたは手動リフレッシュ時のみ実行。
  - 複数リネーム用の一括コマンド `gallery_rename_batch` を追加し、`favorites.json` / `index.json` の書き込みを 1 回に集約、衝突がない場合は画像バイト読み込みを省略。
  - `same_content_in` で `DirEntry::metadata()` のファイルサイズ比較を先に行うように改善。

### フロントエンド（React / TypeScript）

- **仮想スクロール（Windowing）の導入**（`src/lib/useVirtualGrid.ts`, `ImageBrowser.tsx`, `ModelBrowser.tsx`, `src/styles/browser.css`）
  - Images / Models のグリッドで画面内＋前後 3 行のみを DOM に描画。
  - `ImageBrowser` のドラッグ範囲選択（マーキー）は仮想グリッドの座標計算で全件（画面外を含む）と交差判定する方式に変更。
- **サムネイルキャッシュとちらつき解消**（`src/lib/gallery/items.ts`, `src/lib/models.ts`, `Gallery.tsx`, `ModelBrowser.tsx`）
  - `GalleryThumb` の `useEffect` 依存を `[path, url, size, createdAt]` に限定し、解決済み URL を同期的に参照して再描画時のちらつきを防止。
  - `models.ts` の `refresh()` での `thumbnails.clear()` を廃止し、`path|previewModified` キーでキャッシュを維持。
- **検索・ソート・タブ切替の最適化**（`src/lib/gallery/items.ts`, `src/lib/models.ts`, `ImageBrowser.tsx`, `ModelBrowser.tsx`）
  - 検索用小文字文字列（`searchText`）をロード時に事前計算し、`useDeferredValue(query)` を適用。
  - `sortModels` でモジュールレベルの `Intl.Collator` を再利用。
  - `ImageBrowser` マウント時にすでに読み込み済み（`gallery.dir !== null`）なら再スキャンをスキップ。

## 確認したこと

- GitHub Actions CI にて以下がすべて通ることを確認（PR 作成後に追記予定）:
  - フロントエンド：`npm run build`（型チェック + Vite ビルド）、`npm test`（Vitest 単体テスト）
  - バックエンド（Linux）：`cargo clippy --all-targets --locked -- -D warnings`、`cargo test --locked`
  - バックエンド（Windows）：`cargo test --locked`

## 確認できていないこと

- Windows 11 実機・WebView2 環境での `asset://` サムネイル表示、大量画像・モデルでのスクロール体感速度、マーキー選択、ファイル監視の自己抑制の動作
- wslc / GPU を使った実生成フロー全体
