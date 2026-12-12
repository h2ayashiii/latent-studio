# v0.1.0 の前の見直し（実装済み・Windows 実機での確認は未）

リリースの前に、ファイルの構成、ドキュメント、危険なコードの有無を見直した。アプリの動作は変えていない（下の「安全性」の 2 点を除き、コードの移動と分割だけ）。

## ファイルの構成

- フロントエンド：
  - `src/lib/gallery.ts`（832 行）を `src/lib/gallery/` に分けた：`types.ts`（型）、`metadata.ts`（埋め込むパラメータの読み書き、A1111 形式）、`items.ts`（ギャラリーの項目、検索、サムネイル）、`naming.ts`（ファイル名とフォルダの書式）、`useGallery.ts`（フック）。`index.ts` がすべてを公開するので、`lib/gallery` からの import は以前のまま
  - `src/components/ImageBrowser.tsx`（801 行）から、詳細（`Details.tsx`）、output フォルダと名前の書式の設定（`Settings.tsx`）、新しいフォルダの入力（`NewFolderInput.tsx`）、Props（`types.ts`）を `src/components/imageBrowser/` に分けた
  - `src/styles.css`（2548 行）を、画面の部分ごとに `src/styles/` の 22 ファイルに分けた。`src/styles.css` は元の順に `@import` する。ビルドした CSS は分ける前とバイト単位で同じ
- Rust：
  - `gallery/mod.rs` の Tauri のコマンドを `gallery/commands.rs` に、テストを `gallery/tests.rs` に分けた（`models/tests.rs` と同じ形）
  - `backend/core.rs` のテストを `backend/core/tests.rs` に分けた
  - 古くなっていたコメント（output フォルダの既定の場所）を直した

## ドキュメント

- README の「現在の状態」（長い段落）を [features.md](../features.md) に、機能ごとの節と箇条書きに分けて移した。README は概要、動作環境、インストール、開発、ドキュメントの一覧にした
- 開発環境・ソースの構成・ビルドを [development.md](../development.md) に、テストの実行方法と動作確認の分担を [testing.md](../testing.md) に移した
- `plan.md`（約 87 KB）の段階ごとの記録を `history/` に分けた。`plan.md` には目的、範囲、設計方針、進み具合を残した
- [CHANGELOG.md](../../CHANGELOG.md) を足した
- Windows のポータブル版の `README.txt`（`build-windows.yml` が作る）の、データの置き場所の説明を今の構成に合わせた

## AI エージェント向けのファイル

- `AGENTS.md`（英語）：コマンド、構成、規約、安全性と性能の決まり、ドキュメントの更新の手順、してはいけないこと。Codex、Cursor、GitHub Copilot など `AGENTS.md` を読むツールでそのまま使える
- `CLAUDE.md`：`@AGENTS.md` の 1 行だけ（Claude Code は `AGENTS.md` を直接読まないため、内容を二重に持たない）
- `.editorconfig`：既存のファイルに合わせた基本の設定（UTF-8、LF、末尾の改行、インデント 2、Rust は 4）。整形ツールは入れていない

## 安全性

調べたもの：Rust の `unsafe`（wslcsdk.dll の読み込みと呼び出しだけ）、プロセスの起動（引数の配列で渡し、シェルを通さない。ComfyUI は `127.0.0.1` だけに公開）、ファイルの削除（ごみ箱への移動、アプリのフォルダの中だけ）、パスの検査（output フォルダの外を指すパスを拒否）、ComfyUI の中継（ループバックだけ）、画面での HTML の埋め込み（`dangerouslySetInnerHTML` などはない）。システムを壊す、クラッシュさせる処理は見つからなかった。

変えたもの：

- CSP（Content Security Policy）を設定した（以前は `null`）。スクリプトはアプリ自身のものだけを許し（`eval` とインラインのスクリプトは不可）、画像は自身・アセットプロトコル・`data:`・`blob:`・HTTPS（Civitai のプレビュー）、通信は IPC・アセットプロトコル・`blob:`・`data:` を許す。開発時（`npm run tauri dev`）は Tauri が CSP を付けないので影響しない
- Civitai の API キーを、Civitai のホスト（HTTPS の `civitai.com` と `*.civitai.com`）にだけ送るようにした。以前はプレビュー画像の URL（Civitai の応答に含まれる URL）がほかのホストでも送っていた。プレビュー画像の 30 MB の上限を、サイズを知らせない応答にも効くようにした

## 動作が重くならないように

- Gallery 欄と Images 画面のサムネイル（data URL）をメモリに覚える数を 1000 件までにした（以前は上限なし）。古いものから捨て、Rust 側のディスクのキャッシュから読み直す

## 確認済み（Linux）

- `npm run build`、`npm test`、`cargo clippy --all-targets --locked -- -D warnings`、`cargo test --locked`（Civitai のキーの送り先のテストを追加）
- Xvfb で CSP 付きのアプリ（デバッグビルド）を起動し、画面の表示、IPC、Gallery 欄のサムネイル（`data:`）、アセットプロトコルの画像の表示と `fetch`、`blob:` の画像、ダミーの生成ができること。CSP が効いていること（`eval` とインラインのスクリプトが拒否される）

## 未確認

- Windows 実機（WebView2）での CSP 付きの動作。特に、アセットプロトコル（`http://asset.localhost`）の画像、ComfyUI での生成、Models 画面の Civitai のプレビュー画像の表示
- API キーを設定した状態での Civitai のプレビュー画像の取得
