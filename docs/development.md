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
| `src/components/` | 各パネル（Config、Prompt、Generate、Image Output、Gallery、タイトルバー）、通知、共通部品 |
| `src/components/settings/` | 設定画面の各タブ（ComfyUI 接続・起動設定、Models、Images、Backend） |
| `src/components/imageBrowser/` | Images 画面の部品（詳細、フォルダ） |
| `src/defaults.ts` | サンプラー、スケジューラー、サイズのプリセット、初期値 |
| `src/lib/comfy/client.ts` | ComfyUI の HTTP API（一覧、キュー投入、アップロード、画像の取得、中断） |
| `src/lib/comfy/connection.ts` | WebSocket の接続と、キュー投入から結果の取得までの実行 |
| `src/lib/comfy/workflow.ts` | パラメータから ComfyUI のグラフ（API 形式）を組み立てる |
| `src/lib/comfy/transport.ts` | 通信経路（Tauri では Rust 経由、ブラウザでは直接） |
| `src/lib/prompt/` | プロンプトの解析（LoRA、埋め込み、コメント）、入力補完の候補、単語の候補（`tags.ts`）、色分け、ワイルドカード |
| `src/lib/gallery/` | 生成画像の一覧・検索・呼び戻し（`useGallery.ts`）、埋め込まれたパラメータの読み書き（`metadata.ts`）、ファイル名とフォルダの書式（`naming.ts`） |
| `src/components/Gallery.tsx`、`src/components/ImageBrowser.tsx` | 生成画面の Gallery 欄と Images 画面 |
| `src/lib/models.ts`、`src/components/ModelBrowser.tsx` | モデル画面と検索 |
| `src/lib/backend.ts`、`src/components/SettingsDialog.tsx` | バックエンドの状態と、タブ構成の設定画面（ComfyUI・Models・Images・Backend） |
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
| `src-tauri/src/tags.rs` | `ドキュメント\LatentStudio\Tags` の CSV の読み込み（単語の候補） |
| `src-tauri/src/watch.rs` | フォルダの変更の検知（output、モデルフォルダ） |
| `src-tauri/capabilities/default.json` | 画面に許可する Tauri の権限（ダイアログ、Civitai の URL を開く、フォルダで表示） |
| `src-tauri/icons/` | アプリのアイコン（下の「アイコンとインストーラーの画像」） |
| `src-tauri/installer/` | インストーラーの画像（同上） |
| `scripts/set-version.mjs` | ビルドの前にバージョンを書き込む（「リリースの手順」） |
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
- Windows のビルド（`.github/workflows/build-windows.yml`）：インストーラー（`LatentStudio_<バージョン>_x64-setup.exe`）とポータブル版（`LatentStudio_<バージョン>_x64-portable.zip`）、その SHA-256 の一覧（`SHA256SUMS.txt`）を作ります。署名はしていないので、初回の実行時に SmartScreen の警告が出ます。ポータブル版も設定は `%LOCALAPPDATA%\LatentStudio` に、モデルと生成画像は `ドキュメント\LatentStudio` に置きます

  | きっかけ | 動き |
  |---|---|
  | `v` で始まるタグの push | タグのバージョンでビルドし、単体テストと Rust のテストを実行して、GitHub Release を作ってファイルを添付する |
  | 手動（Actions の「Build Windows」→「Run workflow」） | 選んだブランチを開発版のバージョンでビルドし、実行結果の Artifacts に置く（30 日）。テストは「Run the unit tests」で選ぶ。リリースは作らない |
  | `build-windows.yml` を変えた PR の作成時（と再オープン時） | ビルドの確認（手動と同じ。テストはしない）。その後の push では動かないので、確かめたいときはそのブランチで手動実行する |

  - 手動実行は CLI からもできます：`gh workflow run build-windows.yml --ref <ブランチ> -f run_tests=true`
  - 開発版のバージョンは `<直近のタグ>-dev.<タグからの commit の数>.g<commit>`（例：`0.2.0-dev.5.g3df11f1`）です。タグがまだないときは `tauri.conf.json` のバージョンと全 commit の数を使います。アプリの表示とファイルの名前に使われるので、リリース版と見分けられます
  - ワークフローの Action はタグではなく commit の SHA で固定しています（`uses: actions/checkout@<SHA> # v7.0.1` の形。コメントが対応するバージョン）。上げるときは SHA とコメントの両方を書き換えます。`GITHUB_TOKEN` は読み取りだけで、書き込みは Release を作る `release` のジョブにだけ付けています
  - 同じ ref で実行が重なったときは、古い実行を取り消します

ジョブの内容、成果物、確認済みの項目の詳細は [history/08-github-actions.md](history/08-github-actions.md) と [history/18-release-build.md](history/18-release-build.md) にあります。

## リリースの手順

`v` で始まるタグを push すると、ビルドから GitHub Release の作成までを自動で行います。

```bash
git tag v0.1.0
git push origin v0.1.0
```

- バージョンはタグで決まります。ビルドの前に `scripts/set-version.mjs` が `src-tauri/tauri.conf.json`、`src-tauri/Cargo.toml`、`src-tauri/Cargo.lock`（このアプリの行）、`package.json` の `version` をタグの値（`v` を除いたもの）に書き換えます。リポジトリのバージョンを先に上げておく必要はありません
- タグは `v1.2.3` の形にします。ほかの形はビルドの前にエラーで止まります（`v1.2.3-beta.1` のような形は通ります）
- Release には `-setup.exe`、`-portable.zip`、`SHA256SUMS.txt` がそのまま添付されます
- リリースノートは、`.github/release-notes/<タグ>.md`（例：`.github/release-notes/v0.1.0.md`）があればその内容、なければ GitHub の自動生成（merge した PR の一覧）です。タグを打つ前に main に入れておきます
- タグを打ち直して再実行したときは、既存の Release のファイルを上書きします
- タグを打つ前に：`CHANGELOG.md` の「未リリース」をそのバージョンにし、依存を変えていれば `node scripts/gen-third-party-notices.mjs` で `THIRD-PARTY-NOTICES` を作り直しておきます（配布物に同梱されるため）

## 第三者ソフトウェアのライセンス表示

`THIRD-PARTY-NOTICES` は、配布物に含まれる第三者ソフトウェア（Windows 向けの Rust のクレート、画面に同梱する npm のパッケージ、`wslcsdk.dll`）の一覧です。依存を足したり外したりしたら、次のコマンドで作り直してコミットします（初回は Windows 専用のクレートの情報を取得するためネットワークが必要です）：

```bash
node scripts/gen-third-party-notices.mjs
```

インストーラーには `tauri.conf.json` の `bundle.resources` で、ポータブル版には `build-windows.yml` で、`LICENSE` と一緒に同梱します。

## 版の番号

版の番号はリリースのタグで決まり、リポジトリでは上げません（「リリースの手順」）。`package.json`、`src-tauri/Cargo.toml`、`src-tauri/tauri.conf.json` の値は、タグがまだないときの開発版の番号のもとになります。変更点は [CHANGELOG.md](../CHANGELOG.md) に書きます。

## アイコンとインストーラーの画像

| ファイル | サイズ | 使われる場所 |
|---|---|---|
| `src-tauri/icons/icon.ico` | 16・24・32・48・64・256 px | exe、ウィンドウ、タスクバー、ショートカット、インストーラー（setup.exe）とアンインストーラー（uninstall.exe） |
| `src-tauri/installer/nsis-sidebar.bmp` | 164×314 px、24 bit BMP | インストーラーのようこそと完了の画面の左側 |
| `src-tauri/installer/nsis-header.bmp` | 150×57 px、24 bit BMP | インストーラーのほかの画面とアンインストーラーの画面の右上 |

- `src-tauri/icons/` のファイルは、1024×1024 px の PNG（背景は透明）から `npx tauri icon <PNG>` で作ります。残すのは `icon.ico`、`32x32.png`、`128x128.png`、`128x128@2x.png`、`icon.png` だけで、ほかに作られるもの（`icon.icns`、`64x64.png`、`Square*Logo.png`、`StoreLogo.png`、`android/`、`ios/`）は使わないので消します。PNG は Windows 版では使いませんが、CI の Linux のビルドで Tauri が読むので残します。`icon.png` は元の画像として残しています
- NSIS の画像は 24 bit の BMP だけを受け付けます（PNG・JPEG・透過は使えない）。`tauri.conf.json` の `bundle.windows.nsis` の `sidebarImage` と `headerImage` で指定しています
- インストーラーとアンインストーラーのアイコンも `icon.ico` です（`installerIcon`、`uninstallerIcon`）。インストーラー専用のアイコンにしないのは、管理者権限で動く setup.exe には Windows が右下に盾のマークを重ねるため。アンインストーラーは指定しないと NSIS の標準のアイコンになります
