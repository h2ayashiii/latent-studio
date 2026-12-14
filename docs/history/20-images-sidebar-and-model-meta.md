# 20. Images 画面のサイドバー改善・フォルダ操作と、Civitai メタ情報のサムネイル PNG 埋め込み

## 実装したこと

### Images 画面のサイドバーとフォルダ操作

- Images タブを開いたときの既定の表示を「Generated Images」（`LatentStudio\Image\Output`、または設定したフォルダ書式の先頭フォルダ）に変更した。
- 左サイドバーを以下の階層構造に整理した：
  - 上部：Generated Images / Favorite Images / All Images（`★` マークを削除し名称を統一）
  - 区切り線の下：Folders（`LatentStudio\Image` をルートとし、横の `+` で新規フォルダ作成。既定の `Output` を先頭に表示し、その下にユーザー作成フォルダを並べる）
  - 不要だった Dates セクションと左サイドバー下部の Output / Image folder 表示・Open ボタンは削除した。
- フォルダ操作（OS のファイル操作・ごみ箱に準拠した軽量な実装）を追加した：
  - Rust 側に `gallery_rename_folder`（`std::fs::rename` と `index.json` / `favorites.json` のキー更新）、`gallery_delete_folder`（`trash::delete` でごみ箱へ移動し索引・お気に入りから除去）、`gallery_open_folder` を追加。
  - `gallery_move` では移動済み画像の `IndexEntry` を再利用し、移動時にディスクからメタデータを再読込しないようにした。フロントエンド側も移動・名前変更・削除時に全件再走査せず状態を直接更新する。
  - サイドバーのユーザー作成フォルダの右クリックメニューから、エクスプローラーで開く・サブフォルダ作成・インラインでの名前変更・削除（確認ダイアログ必須）を実行できる。
  - `Output` フォルダの右クリックメニューからは、エクスプローラーで開く・サブフォルダ作成・フォルダを空にする（確認ダイアログ付きでごみ箱へ移動）を実行できる。
- 画像一覧でのマウスドラッグによる矩形範囲選択（マーキー選択。Ctrl/Cmd 併用で追加選択、余白クリックで選択解除）を追加した。
- ツールバーのフィルターを `Information` と `Model` の `<optgroup>` 区分付きに拡張し、ソートを日付・ファイルサイズ・Steps・CFG の昇順/降順に対応させた。
- 右サイドの詳細パネルの操作（「Use parameters」「Send to Image to Image」「View」「Favorite」「Save image as...」「Copy image」「Show in folder」「Rename」「Move to the recycle bin」）を下部のボタングループにまとめ、右クリックメニューと操作を揃えた。
- すべての削除操作（画像削除、Gallery パネルからの削除、フォルダ削除、Output 空化、モデル削除）を共通の `ConfirmDialog` による確認ダイアログ形式に統一した。

### Models 画面の Civitai メタ情報保存と右クリックメニュー・ファイル操作

- 「Get info from Civitai」実行時、メインのサムネイル 1 枚を PNG（最大 384px）としてモデルと同じフォルダに `<モデル名>.preview.png` で保存し、Civitai のメタ情報（`EmbeddedModelMeta`、SHA256 を含む）を PNG のテキストチャンク（キーワード `latent-studio-model`）に埋め込むようにした。
- スキャン時は `<モデル名>.preview.png` の PNG ヘッダーのみを読み取り、ピクセルデータを展開せずにメタ情報と SHA256 を復元する。既存の `%LOCALAPPDATA%\LatentStudio\models\civitai\` に保存されていた旧キャッシュとの後方互換は維持しつつ、埋め込み PNG の保存成功時は旧キャッシュを削除する。
- ローカルの軽量なプレビュー画像（512 KB 以下の PNG / JPEG / WebP）は `%LOCALAPPDATA%\LatentStudio\models\thumbs\` に複製せずそのまま返すようにした。
- モデル詳細画面の `Previews from Civitai`（複数枚の外部プレビュー表示）とバックエンドの `previewUrls` を削除した。
- ツールバーの 2 つのプルダウンを Images タブと同じ「フィルター + ソート」構成に変更し、フィルターに `Base model` / `Kind` / `Information` の `<optgroup>` 区分を、ソートに名前・ファイルサイズ・Modified 日の昇順/降順を追加した。
- モデルカードの右クリックメニューと、右サイド詳細パネル下部の統一ボタングループを追加し、モデルの使用・Civitai 取得・ハッシュ計算・手入力情報編集・Civitai を開く・フォルダで表示・ファイル名変更（`models_rename`、サイドカーのプレビューや情報ファイルも追従）・削除（`models_delete`、確認ダイアログ付きでごみ箱へ移動）を行えるようにした。

## 確認したこと

- ユニットテストの追加：
  - `src-tauri/src/gallery/tests.rs` にフォルダの名前変更・削除（お気に入り・索引の追従、不正パス拒否）のテストを追加。
  - `src-tauri/src/models/tests.rs` を更新し、`<モデル名>.preview.png` への単一ファイル保存、`%LOCALAPPDATA%` へ書き込まないこと、キャッシュが空の新規 `ModelManager` からメタ情報と SHA256 を復元できること、およびモデルのリネーム・削除（サイドカー追従）のテストを追加。
  - `src/lib/__tests__/gallery.test.ts` と `src/lib/__tests__/models.test.ts` にモデルフィルターおよび各ソート条件のユニットテストを追加。
- GitHub Actions（CI）での `npm run build`、`npm test`、`cargo clippy --all-targets --locked -- -D warnings`、`cargo test --locked` の実行（ローカル実行環境は外部レジストリへの通信制限のため CI にて検証）。

## 未確認のこと

- Windows 11 実機・WebView2 での動作確認（矩形ドラッグ選択、ドラッグ＆ドロップ、右クリックメニュー、確認ダイアログ、エクスプローラー連携、ごみ箱への移動、Civitai 実 API 取得）。
- wslc / GPU を用いた実生成との連携確認。
