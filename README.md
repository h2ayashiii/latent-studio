# Latent Studio

ComfyUI をバックエンドにした、画像生成用のデスクトップアプリ（Tauri）です。個人での検証用のプロジェクトです。

## 現在の状態

- 生成画面：生成結果の画像はマウスホイールで拡大できます（ドラッグで移動、ダブルクリックで戻す）。PNG などの画像をドロップすると、その画像のパラメータをいまのプロジェクトに使います。左端のプロジェクトのタブ（縦）、Config、Prompt、Image Output（下に Generate）、Gallery の列。タブの下の「+」で Text to Image / Image to Image のプロジェクトを追加します。プロジェクトが多いときはタブが縮みます（スクロールしません）。Generate の横のボタンで、Config の Steps をすべてオンにして 1 回生成します（表示中の画像のシードを使い、設定は変えません）
- ComfyUI への接続：起動時に `http://127.0.0.1:8188` へ自動で接続を試みます。接続先はタイトルバーの接続状態の表示（または右上のメニュー）から変更できます
- 接続中は ComfyUI で生成します：モデル、VAE、CLIP Skip、サンプラー、スケジューラー、ステップ数、CFG、サイズ、シード、バッチ、i2i の入力画像と Denoise、HiresFix、Upscaler。生成中は進捗と（ComfyUI 側で有効なら）プレビューを表示し、キャンセルできます
- 未接続のときは Generate Image が**ダミー**の画像を出します
- モデル・VAE・アップスケールモデル・サンプラー・スケジューラーの一覧は、接続中は ComfyUI から取得します（未接続のときはサンプルの値）
- 生成画像：ComfyUI の output フォルダ（既定は `ドキュメント\LatentStudio\Image`。新しい画像は `Image\Output` に入ります。Images 画面の設定で変えられます）がそのままギャラリーです。生成画面の Gallery 欄は `Output` の画像を表示し、Config や Prompt にドラッグするとその画像のパラメータを使います。Gallery 欄のクリックと Images 画面のダブルクリックで、画像をポップアップで表示します（ホイールで拡大）。Images 画面の左の列にフォルダが出て、画像をドラッグするとそのフォルダに移ります（ファイルも移動します。「+」でフォルダを作れます）。ファイル名とフォルダは Images 画面の設定で `{date}_{time}_{seed}` のような書式で決められます（変数はシード、モデルハッシュ、日付、時刻、プロンプト、モデル名、幅、高さ）。アプリは画像をコピーしません。生成時のパラメータを PNG に埋め込み、Gallery 欄とタイトルバー左の「Images」で一覧、検索（プロンプト、モデル、シード、ファイル名）、パラメータの呼び戻し、Image to Image への送信、フォルダで表示、削除（ごみ箱へ移動）ができます。PNG には A1111 形式の `parameters` も書くので、他のツールや Civitai も読めます。他のツールの画像（PNG、JPEG・WebP の EXIF）や ComfyUI のグラフだけの画像からもパラメータを読み取ります。お気に入り、名前の一括変更、output フォルダの変更の自動検知に対応しています。画像の右クリックのメニューから、パラメータの呼び戻しなどの操作と、元の画像の保存（「Save image as...」。ファイル名はフォルダを含まない元の名前）、画像・プロンプト・シードのコピーができます
- プロンプト：`<lora:名前:強さ>` で LoRA を使えます。`embedding:名前` で埋め込み、`#` または `//` で始まる行はコメントです。`<lora:` と `embedding:` の入力中は、ComfyUI の一覧から候補を出します（Enter / Tab で挿入）。構文は色分けして表示します。`__名前__` でワイルドカード（`<アプリのデータフォルダ>/wildcards/名前.txt` の 1 行をシードで選ぶ）、`{a|b}` で選択肢が使えます
- バックエンド：ComfyUI を WSL Containers（wslc）で動かします。タイトルバー右のバックエンドのボタンは、左の歯車でインストール画面（必要なもの（Windows、WSL、wslc、NVIDIA GPU、PyTorch の種類とドライバ、空き容量）のチェック、インストール、再セットアップ、アンインストール、ログ）を開きます。中央は、未インストールなら「Install backend」、停止中なら「Start backend」で、起動中は右の電源のボタンで止めます。ComfyUI の接続のボタンも同じ形で、歯車で接続の設定、中央で接続、電源で切断です。ComfyUI が動いたままウィンドウを閉じると、止めてから終了するか、取り消すか、動かしたまま終了するかを聞きます（動かしたままのものは次の起動時に引き継ぎます）。モデルフォルダ、ポート、GPU の使用、アプリと同時に起動、追加の引数は ⋮ →「Settings...」でいつでも変えられます
- モデル：タイトルバー左の「Models」で、モデルフォルダのモデルを種類ごとに一覧・検索できます。Stability Matrix の `.cm-info.json` があればその情報を使い、なければ「Get info from Civitai」でファイルのハッシュから Civitai の情報とプレビュー画像を取得します（アカウント不要）。Checkpoint・VAE の設定、LoRA・Embedding のプロンプトへの追加もここからできます。モデルフォルダの場所と変更は、Models 画面の設定（歯車）にあります。名前・トリガーワード・メモを手で編集でき（アプリのデータフォルダの `models/user.json`）、Civitai のプレビュー画像は複数枚表示します。モデルフォルダの変更は自動で検知します
- Addons：FreeU、RescaleCFG、PAG、SAG、ControlNet（前処理付き、複数可）、IPAdapter（複数可）、LayerDiffuse（透過 PNG）。ステップに FaceDetailer と Refiner。HiresFix の Latent の拡大方法を選べます。タイトルバーの Queue で ComfyUI のキューの確認・削除、Help で構文とキー操作（Ctrl+Enter で生成、生成中は停止）を表示します。プロンプト欄の Styles でよく使う文をスタイルとして保存・適用できます
- 追加の機能のため、セットアップで次のカスタムノードを GitHub から入れます（アプリには含みません。ライセンスは各リポジトリのもの）：comfyui_controlnet_aux、ComfyUI_IPAdapter_plus、ComfyUI-Impact-Pack、ComfyUI-Impact-Subpack、ComfyUI-layerdiffuse。ControlNet・IPAdapter・検出モデル（`ultralytics/bbox/face_yolov8m.pt` など）はモデルフォルダに置いてください
- 未対応：タグの入力補完、Inpainting

進み具合は [docs/plan.md](docs/plan.md) の「5. 進み具合」に、やり残している項目は issue [#13](https://github.com/h2ayashiii/latent-studio/issues/13) にあります。

### バックエンドの前提

- Windows 11 と、WSL Containers（`wslc.exe`）を含む WSL
- NVIDIA の GPU。PyTorch の CUDA 13.0 版にはドライバ 580 以上が必要です（古い場合は設定画面で CUDA 12.6 版を選びます）
- モデルフォルダの既定は `ドキュメント\LatentStudio\Models`（ComfyUI の models フォルダの構成）です
- 構成と手順の詳細は [docs/plan.md](docs/plan.md) の段階 3 にあります

自分で起動した ComfyUI に接続することもできます（タイトルバーの接続設定）。Stability Matrix フォークの「ComfyUI (WSL Container)」なども `127.0.0.1:8188` で使えます。その場合は Settings の「Start with the app」を外し、ポートが重ならないようにしてください。

実装の手順と設計方針は [docs/plan.md](docs/plan.md) にあります。アプリ・wslc・ComfyUI の関係と、モデルや生成画像などのファイルの置き場所は [docs/architecture.md](docs/architecture.md) にまとめています。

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

画面だけをブラウザで確認する場合は `npm run dev` で http://localhost:1420 を開きます。ブラウザから ComfyUI に接続するには、ComfyUI を `--enable-cors-header http://localhost:1420` 付きで起動してください（Tauri アプリでは不要）。

## GitHub Actions

- CI（`.github/workflows/ci.yml`）：PR の作成と push のたびに、型チェック、フロントエンドのビルド、単体テスト、Rust の clippy とテスト（Linux、Windows）を実行します。ComfyUI などが必要なテストは実行しません
- Windows のビルド（`.github/workflows/build-windows.yml`）：Actions の「Build Windows」→「Run workflow」で、インストーラー（`-setup.exe`）とポータブル版（`-portable.zip`）を作り、実行結果の Artifacts に置きます。署名はしていないので、初回の実行時に SmartScreen の警告が出ます。ポータブル版も設定は `%APPDATA%\LatentStudio` に、モデルと生成画像は `ドキュメント\LatentStudio` に置きます

詳細は [docs/plan.md](docs/plan.md) の段階 8 にあります。

## テスト

単体テスト：

```bash
npm test
```

実際の ComfyUI に対するテスト（起動中の ComfyUI が必要。ブラウザ用の通信経路を使うので CORS の指定は不要）：

```bash
COMFY_URL=http://127.0.0.1:8188 COMFY_CHECKPOINT=<チェックポイント名> npm run test:integration
```

チェックポイントが本物なら `COMFY_EXPECT_IMAGES=1` を付けると、生成まで成功することを確認します。

Rust の中継のテスト（起動中の ComfyUI が必要なものを含む）：

```bash
cd src-tauri && COMFY_URL=http://127.0.0.1:8188 cargo test comfy -- --include-ignored
```

バックエンドの通しのテスト（セットアップ、起動、停止、削除。数 GB をダウンロードします）。`LATENT_STUDIO_WSLC` に wslc.exe、または Docker 互換の CLI を指定します：

```bash
cd src-tauri && LATENT_STUDIO_WSLC=<wslc のパス> cargo test --lib full_lifecycle -- --ignored --nocapture
```

## 構成

| パス | 内容 |
|---|---|
| `src/App.tsx` | 画面全体と、プロジェクト・ギャラリー・生成の状態 |
| `src/components/` | 各パネル（Config、Prompt、Generate、Image Output、Gallery、タイトルバー）、接続設定、通知、共通部品 |
| `src/defaults.ts` | サンプラー、スケジューラー、サイズのプリセット、初期値 |
| `src/lib/comfy/client.ts` | ComfyUI の HTTP API（一覧、キュー投入、アップロード、画像の取得、中断） |
| `src/lib/comfy/connection.ts` | WebSocket の接続と、キュー投入から結果の取得までの実行 |
| `src/lib/comfy/workflow.ts` | パラメータから ComfyUI のグラフ（API 形式）を組み立てる |
| `src/lib/comfy/transport.ts` | 通信経路（Tauri では Rust 経由、ブラウザでは直接） |
| `src/lib/prompt/` | プロンプトの解析（LoRA、埋め込み、コメント）、入力補完の候補、色分け、ワイルドカード |
| `src-tauri/src/wildcards.rs` | ワイルドカードのファイルの読み取り |
| `src-tauri/src/watch.rs` | フォルダの変更の検知（output、モデルフォルダ） |
| `src-tauri/src/gallery/` | 生成画像（output フォルダ）の一覧、埋め込まれたパラメータの読み取り、重複しない保存、削除、サムネイル |
| `src/lib/gallery.ts`、`src/components/Gallery.tsx`、`src/components/ImageBrowser.tsx` | 生成画像の一覧・検索・呼び戻しと画面 |
| `src-tauri/src/models/` | モデルフォルダの走査、ハッシュ、情報ファイルと Civitai の情報、サムネイル |
| `src/lib/models.ts`、`src/components/ModelBrowser.tsx` | モデル画面と検索 |
| `src/lib/backend.ts`、`src/components/BackendDialog.tsx`、`src/components/SettingsDialog.tsx` | バックエンドの状態、インストール画面（必要なもののチェック）、設定画面 |
| `src/lib/useComfy.ts` | 接続の管理と、ComfyUI から取得した一覧 |
| `src/lib/generation.ts` | 生成の実行（ComfyUI、または未接続時のダミー） |
| `src-tauri/src/comfy.rs` | ComfyUI への HTTP / WebSocket の中継（ループバックのみ） |
| `src-tauri/src/backend/` | バックエンド（wslc）：イメージとコマンド、設定、セットアップ・起動・停止・削除、必要なもののチェック（`checks.rs`） |
| `tests/` | 実際の ComfyUI に対する結合テスト |

## ライセンス

Copyright (c) 2026 h2ayashiii

[PolyForm Strict License 1.0.0](LICENSE.md) で提供します。非商用の目的での利用のみ認め、改変・派生物の作成・再配布は認めません。

このリポジトリのコードは独自に書いたものです。Stability Matrix（AGPL-3.0）のコードは取り込みません。
