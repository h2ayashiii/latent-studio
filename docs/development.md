# 開発とビルド

開発環境の準備、起動、ソースの構成、GitHub Actions でのビルドをまとめたもの。テストは [testing.md](testing.md) にあります。

## 開発環境（Windows）

- Node.js（LTS）
- Rust（rustup、MSVC ツールチェーン）
- Visual Studio Build Tools の「C++ によるデスクトップ開発」
- WebView2（Windows 11 は標準で入っています）

```bash
npm install
```

```bash
npm run tauri dev
```

Windows 向けの `npm run tauri dev` と `tauri build` は、先に `scripts/fetch-wslcsdk.mjs` で WSL Containers SDK（`wslcsdk.dll`）を nuget.org から取得し（SHA-256 を確認します）、`src-tauri/wslcsdk/`（git には入れない）に置きます。DLL がないと、アプリはビルドできますが wslc のセッションを作れません。

画面だけをブラウザで確認する場合は `npm run dev` で http://localhost:1420 を開きます。ブラウザから ComfyUI に接続するには、ComfyUI を `--enable-cors-header http://localhost:1420` 付きで起動してください（Tauri アプリでは不要）。

## ソースの構成

| パス | 内容 |
|---|---|
| `src/App.tsx` | 画面全体と、プロジェクト・ギャラリー・生成の状態 |
| `src/components/` | 各パネル（Config、Prompt、Generate、Image Output、Gallery、タイトルバー）、接続設定、通知、共通部品 |
| `src/components/imageBrowser/` | Images 画面の部品（詳細、フォルダ、output フォルダと名前の書式の設定） |
| `src/defaults.ts` | サンプラー、スケジューラー、サイズのプリセット、初期値 |
| `src/lib/comfy/client.ts` | ComfyUI の HTTP API（一覧、キュー投入、アップロード、画像の取得、中断） |
| `src/lib/comfy/connection.ts` | WebSocket の接続と、キュー投入から結果の取得までの実行 |
| `src/lib/comfy/workflow.ts` | パラメータから ComfyUI のグラフ（API 形式）を組み立てる |
| `src/lib/comfy/transport.ts` | 通信経路（Tauri では Rust 経由、ブラウザでは直接） |
| `src/lib/prompt/` | プロンプトの解析（LoRA、埋め込み、コメント）、入力補完の候補、色分け、ワイルドカード |
| `src/lib/gallery/` | 生成画像の一覧・検索・呼び戻し（`useGallery.ts`）、埋め込まれたパラメータの読み書き（`metadata.ts`）、ファイル名とフォルダの書式（`naming.ts`） |
| `src/components/Gallery.tsx`、`src/components/ImageBrowser.tsx` | 生成画面の Gallery 欄と Images 画面 |
| `src/lib/models.ts`、`src/components/ModelBrowser.tsx` | モデル画面と検索 |
| `src/lib/backend.ts`、`src/components/BackendDialog.tsx`、`src/components/SettingsDialog.tsx` | バックエンドの状態、インストール画面（必要なもののチェック）、設定画面 |
| `src/lib/useComfy.ts` | 接続の管理と、ComfyUI から取得した一覧 |
| `src/lib/generation.ts` | 生成の実行（ComfyUI、または未接続時のダミー） |
| `src/styles/` | 画面のスタイル（部分ごとのファイル。`src/styles.css` が順に読み込む） |
| `src-tauri/src/lib.rs` | Tauri の初期化と、画面から呼べるコマンドの登録 |
| `src-tauri/src/comfy.rs` | ComfyUI への HTTP / WebSocket の中継（ループバックのみ） |
| `src-tauri/src/backend/` | バックエンド（wslc）：イメージとコマンド、設定、セットアップ・起動・停止・削除、必要なもののチェック（`checks.rs`）、アプリ専用のセッション（`session.rs`） |
| `src-tauri/src/gallery/` | 生成画像（output フォルダ）の一覧、埋め込まれたパラメータの読み取り、重複しない保存、削除、サムネイル |
| `src-tauri/src/models/` | モデルフォルダの走査、ハッシュ、情報ファイルと Civitai の情報、サムネイル |
| `src-tauri/src/output.rs` | output フォルダ（生成画像の置き場所）の選択 |
| `src-tauri/src/wildcards.rs` | ワイルドカードのファイルの読み取り |
| `src-tauri/src/watch.rs` | フォルダの変更の検知（output、モデルフォルダ） |
| `src-tauri/capabilities/default.json` | 画面に許可する Tauri の権限（ダイアログ、Civitai の URL を開く、フォルダで表示） |
| `scripts/fetch-wslcsdk.mjs` | WSL Containers SDK の取得（ハッシュを確認する） |
| `scripts/gen-third-party-notices.mjs` | `THIRD-PARTY-NOTICES` の生成 |
| `tests/` | 実際の ComfyUI に対する結合テスト |

アプリ・wslc・ComfyUI の関係と、実行時のファイルの置き場所は [architecture.md](architecture.md) にあります。

## 安全性の方針

- 画面（WebView）には CSP を設定しています（`src-tauri/tauri.conf.json` の `app.security.csp`）。スクリプトはアプリ自身のものだけを許します。画面から新しい種類の URL（別のホストの画像など）を読むときは、CSP の該当する項目に足してください。開発時（`npm run tauri dev`）は CSP が付かないので、確認はビルドしたアプリで行います
- 画面に許す Tauri の権限は `src-tauri/capabilities/default.json` で最小限にしています（URL を開くのは `https://civitai.com/*` だけ）
- ComfyUI への中継（`comfy.rs`）はループバックのアドレスだけに送ります。wslc のコンテナは `127.0.0.1` だけに公開します
- 外部のプロセス（wslc など）は引数の配列で起動し、シェルを通しません
- ファイルの操作は、利用者が保存先を選ぶ「Save image as...」を除き、output フォルダ・モデルフォルダ・アプリのデータフォルダの中に限り、パスを検査します。生成画像の削除はごみ箱への移動です

## GitHub Actions

- CI（`.github/workflows/ci.yml`）：型チェック、フロントエンドのビルド、単体テスト、Rust の clippy とテスト（Linux、Windows）を実行します。ComfyUI などが必要なテストは実行しません
  - 自動で動くのは PR の作成時（と再オープン時）だけです。PR に commit を push しても動きません
  - 修正がまとまったら、PR にラベル `run-ci` を付けると実行します。ラベルは実行の開始時に外れるので、次に実行するときにまた付けます
  - 結果は PR の最新の commit に commit status `ci` として付きます。main のブランチルールで `ci` を必須にしているので、最新の commit で `ci` が成功していないと merge できません（CI の後に push した commit も、`run-ci` で実行し直すまで merge できません）
  - Actions の「CI」→「Run workflow」でも実行できます。この実行は `ci` を付けません
- Windows のビルド（`.github/workflows/build-windows.yml`）：Actions の「Build Windows」→「Run workflow」で、インストーラー（`-setup.exe`）とポータブル版（`-portable.zip`）を作り、実行結果の Artifacts に置きます。署名はしていないので、初回の実行時に SmartScreen の警告が出ます。ポータブル版も設定は `%APPDATA%\LatentStudio` に、モデルと生成画像は `ドキュメント\LatentStudio` に置きます

ジョブの内容、成果物、確認済みの項目の詳細は [history/08-github-actions.md](history/08-github-actions.md) にあります。

## 第三者ソフトウェアのライセンス表示

`THIRD-PARTY-NOTICES` は、配布物に含まれる第三者ソフトウェア（Windows 向けの Rust のクレート、画面に同梱する npm のパッケージ、`wslcsdk.dll`）の一覧です。依存を足したり外したりしたら、次のコマンドで作り直してコミットします（初回は Windows 専用のクレートの情報を取得するためネットワークが必要です）：

```bash
node scripts/gen-third-party-notices.mjs
```

インストーラーには `tauri.conf.json` の `bundle.resources` で、ポータブル版には `build-windows.yml` で、`LICENSE` と一緒に同梱します。

## 版の番号

版の番号は次の 3 つのファイルで同じ値にします：`package.json`、`src-tauri/Cargo.toml`、`src-tauri/tauri.conf.json`（インストーラーとポータブル版のファイル名はこの値を使います）。変更点は [CHANGELOG.md](../CHANGELOG.md) に書きます。
