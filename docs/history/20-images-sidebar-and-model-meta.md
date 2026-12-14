# 20. Images 画面のサイドバー改善・フォルダ操作と、Civitai メタ情報のサムネイル PNG 埋め込み

## 実装したこと

### Images 画面のサイドバーとフォルダ操作

- Images タブを開いたときの既定の表示を「Generated Images」（`LatentStudio\Image\Output`、または設定したフォルダ書式の先頭フォルダ）に変更した。
- 左サイドバーを以下の階層構造に整理した：
  - 上部：Generated Images / ★ Favorites / All Images
  - 区切り線の下：Folders（`LatentStudio\Image` をルートとし、横の `+` で新規フォルダ作成。既定の `Output` を先頭に表示し、その下にユーザー作成フォルダを並べる）
  - 下部：折りたたみの Dates セクション（既定では折りたたみ）と Image folder のパス・Open ボタン
- フォルダ操作（OS のファイル操作・ごみ箱に準拠した軽量な実装）を追加した：
  - Rust 側に `gallery_rename_folder`（`std::fs::rename` と `index.json` / `favorites.json` のキー更新）、`gallery_delete_folder`（`trash::delete` でごみ箱へ移動し索引・お気に入りから除去）、`gallery_open_folder` を追加。
  - `gallery_move` では移動済み画像の `IndexEntry` を再利用し、移動時にディスクからメタデータを再読込しないようにした。フロントエンド側も移動・名前変更・削除時に全件再走査せず状態を直接更新する。
  - サイドバーのユーザー作成フォルダの右クリックメニューから、エクスプローラーで開く・サブフォルダ作成・インラインでの名前変更・削除（確認ダイアログ必須）を実行できる。
  - `Output` フォルダの右クリックメニューからは、エクスプローラーで開く・サブフォルダ作成・フォルダを空にする（確認ダイアログ付きでごみ箱へ移動）を実行できる。

### Models 画面の Civitai メタ情報とサムネイルの保存先変更

- 「Get info from Civitai」実行時、メインのサムネイル 1 枚を PNG（最大 384px）としてモデルと同じフォルダに `<モデル名>.preview.png` で保存し、Civitai のメタ情報（`EmbeddedModelMeta`、SHA256 を含む）を PNG のテキストチャンク（キーワード `latent-studio-model`）に埋め込むようにした。
- スキャン時は `<モデル名>.preview.png` の PNG ヘッダーのみを読み取り、ピクセルデータを展開せずにメタ情報と SHA256 を復元する。既存の `%LOCALAPPDATA%\LatentStudio\models\civitai\` に保存されていた旧キャッシュとの後方互換は維持しつつ、埋め込み PNG の保存成功時は旧キャッシュを削除する。
- ローカルの軽量なプレビュー画像（512 KB 以下の PNG / JPEG / WebP）は `%LOCALAPPDATA%\LatentStudio\models\thumbs\` に複製せずそのまま返すようにした。
- モデル詳細画面の `Previews from Civitai`（複数枚の外部プレビュー表示）とバックエンドの `previewUrls` を削除した。

## 確認したこと

- ユニットテストの追加：
  - `src-tauri/src/gallery/tests.rs` にフォルダの名前変更・削除（お気に入り・索引の追従、不正パス拒否）のテストを追加。
  - `src-tauri/src/models/tests.rs` を更新し、`<モデル名>.preview.png` への単一ファイル保存、`%LOCALAPPDATA%` へ書き込まないこと、キャッシュが空の新規 `ModelManager` からメタ情報と SHA256 を復元できることを確認するテストを追加。
- GitHub Actions（CI）での `npm run build`、`npm test`、`cargo clippy --all-targets --locked -- -D warnings`、`cargo test --locked` の実行（ローカル実行環境は外部レジストリへの通信制限のため CI にて検証）。

## 未確認のこと

- Windows 11 実機・WebView2 での動作確認（ドラッグ＆ドロップ、右クリックメニュー、エクスプローラー連携、ごみ箱への移動、Civitai 実 API からの取得）。
- wslc・GPU を用いた実生成との連携確認。
