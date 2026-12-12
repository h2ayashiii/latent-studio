# 実装計画

Latent Studio の目的、範囲、実装の手順と設計方針をまとめたものです。進めながら更新します。

## 1. 目的

- Stability Matrix（以下 SM）の Inference 画面（アプリ内での画像生成）に当たる部分だけを、単独のデスクトップアプリとして作る。
- 推論のバックエンドは、WSL コンテナ（wslc）で動かす ComfyUI だけに固定する。
- 背景：SM のフォーク（ComfyUI-WSLC パッケージを追加したもの）で、ComfyUI を wslc で動かせることは確認済み。SM の他の機能（パッケージ管理、モデルブラウザなど）は使わないため、必要な部分だけを持つアプリにする。

## 2. 範囲

| 機能 | 範囲 |
|---|---|
| 生成画面 | Text to Image と Image to Image。パラメータの指定は SM と同じ水準を目指す |
| 生成画像の管理 | SM と同等でなくてよい。一覧、検索、パラメータの呼び戻し、i2i への送信、削除を一定水準で |
| モデル管理 | ダウンロードはしない。あらかじめ置いたモデルを一覧・管理するだけ。できればメタ情報の検索 |
| バックエンド | アプリに組み込み、初回起動時だけ wslc のセットアップを行う。インストール内容は固定 |
| 対象外 | 任意のワークフローの編集、他のパッケージ、モデルのダウンロード、その他 SM の機能 |

## 3. ライセンスとコードの扱い

- ライセンスは PolyForm Strict 1.0.0（非商用のみ、改変・再配布不可）。
- SM は AGPL-3.0 のため、SM のコードはコピー・移植しない。SM は画面構成と機能の挙動の参考にとどめる。
- ComfyUI のノード名・入力名・API は ComfyUI 側の仕様として使う（ComfyUI 本体のソースで確認する）。ComfyUI は別プロセスとして HTTP/WebSocket で使うだけで、コードは取り込まない。

## 4. 全体の構成

```
Latent Studio（Tauri）
├─ フロントエンド（React + TypeScript）
│   ├─ 生成画面（Config / Prompt / Image Output / Gallery）
│   ├─ ワークフローの組み立て（パラメータ → ComfyUI の API 形式のグラフ）
│   └─ ComfyUI クライアント（キュー投入、進捗、画像の送受信）
└─ バックエンド（Rust）
    ├─ ComfyUI への HTTP / WebSocket の中継
    ├─ wslc の管理（イメージ、venv ボリューム、起動・停止、後処理）
    └─ ファイル操作（モデルフォルダの走査、生成画像の保存）
          │
          ▼  http://127.0.0.1:8188
    ComfyUI（wslc のコンテナ内）
```

### 4.1 ComfyUI との通信は Rust を経由する

- ComfyUI は、ループバックアドレスで待ち受けているとき、`Origin` ヘッダーのホストが `Host` と違うリクエストや `Sec-Fetch-Site: cross-site` のリクエストを 403 で拒否する（`server.py` の `create_origin_only_middleware`）。Tauri の画面（オリジン `http://tauri.localhost` など）から直接 `fetch` すると、これに当たる。
- `--enable-cors-header` を付ければ通るが、`*` にすると、ブラウザで開いた任意のサイトからもローカルの ComfyUI にジョブを投入できるようになる。
- そのため、HTTP と WebSocket は Rust 側から送る（`Origin` を付けない）。Rust 側は接続先をループバックアドレスに限定し、画面から任意の URL への中継に使えないようにする。
- ブラウザだけで画面を確認する場合（`npm run dev`）は、ブラウザの `fetch` / `WebSocket` を使う。このときだけ ComfyUI 側に `--enable-cors-header http://localhost:1420` が必要。

### 4.2 ワークフローは独自のビルダーでコードから組み立てる

- パラメータからノードのグラフ（API 形式の JSON）をコードで組み立てる。テンプレートの JSON を置き換える方式は、HiresFix や Upscaler の有無・順番でグラフの形が変わるため採らない。
- 処理の途中の状態を「潜在表現（LATENT）か画像（IMAGE）か」で持ち、各ステップが必要な形に変換して使う（VAEDecode / VAEEncode を必要なときだけ挟む）。これでステップの順番を入れ替えても組み立てられる。
- 組み立て結果は単体テストでグラフの形を確認し、実際の ComfyUI に投入して入力の検証（`/prompt` の validation）が通ることも確認する。

## 5. 進み具合

- [x] 段階 0：アプリの土台
- [x] 段階 1：ComfyUI との通信とワークフローの組み立て（Windows 実機での確認は未）
- [x] 段階 2：プロンプトの機能（Windows 実機での確認は未）
- [x] 段階 3：バックエンドのセットアップと起動（wslc）（Windows 実機での確認は未）
- [x] 段階 4：モデル管理（Windows 実機での確認は未）
- [x] 段階 5：生成画像の管理（Windows 実機での確認は未）
- [x] 段階 6：生成機能の追加（Windows 実機での確認は未）
- [x] 段階 7：やり残しのうち、実機なしで作れるものの対応（Windows 実機での確認は未）
- [x] 段階 8：GitHub Actions（PR のテスト、Windows のインストーラーとポータブル版の手動ビルド）（ビルドした exe の実機での起動は未確認）
- [x] アプリのデータフォルダの名前を `LatentStudio` に変更し、構成とファイルの置き場所を [architecture.md](architecture.md) にまとめた（Windows 実機での移動は未確認）
- [x] バックエンドの画面の整理：タイトルバーのランプと歯車、インストール画面の必要なもののチェック、設定画面、モデルフォルダの既定をドキュメントに（Windows 実機での確認は未）
- [x] wslc の修正：アプリ専用のセッション `latent-studio`、cache ボリュームを app ボリュームに統合、容量の確認と削除、ビルドのキャッシュの削除、Dockerfile をキャッシュのフォルダに（Windows 実機での確認は未）
- [x] 不具合の修正：ComfyUI のバージョン一覧の 403、バックエンドの画面のサイズとログの追従、シードの更新のタイミング、Ctrl+Enter での停止、wslc の後片付けの追加、Civitai の情報の取得対象と Civitai を開くボタン、config・output・Dockerfile をドキュメントに、終了時の確認、タイトルバーのボタンの形（Windows 実機での確認は未）

### 5.1 やり残し

未対応・未確認の項目は issue [#13](https://github.com/h2ayashiii/latent-studio/issues/13) で管理する（このファイルには書かない）。

## 6. 実装の手順

各段階の「確認」は、その段階を終えたと判断する条件。

### 段階 0：アプリの土台（完了）

- Tauri v2 + React + TypeScript の構成、SM の Inference 画面に沿ったレイアウト、ダミーの生成。
- 確認：画面のビルド、Rust のビルド、ブラウザでの表示と操作。

### 段階 1：ComfyUI との通信とワークフローの組み立て（実装済み・Windows 実機での生成は未確認）

- ComfyUI クライアント：`/system_stats`、`/object_info`、`/prompt`、`/interrupt`、`/upload/image`、`/view`、`/history`、WebSocket（`progress`・`executing`・`executed`・`execution_success`・`execution_error`・`execution_interrupted`、プレビュー画像のバイナリ）。
- 通信経路：Rust の中継（Tauri）とブラウザ直接の 2 通り。
- ワークフロー：t2i、i2i（入力画像のアップロード → LoadImage → サイズ合わせ → VAEEncode）、VAE の指定、CLIP Skip、HiresFix（潜在表現の拡大またはアップスケールモデル）、Upscaler、バッチ。
- 画面：接続先の設定、接続状態の表示、ComfyUI から取得したモデル・サンプラー・スケジューラーの一覧、実際の生成とキャンセル、生成中のプレビュー。未接続のときは従来どおりダミー生成。
- 確認：単体テスト。Linux の CPU 版 ComfyUI に投入して、入力の検証が通ること、画像のアップロードと LoadImage の参照が通ること。実際の画像生成は、GPU とモデルのある Windows 実機で確認する。
- 実装：`src/lib/comfy/`（クライアント、WebSocket の接続と実行、ワークフローの組み立て）、`src-tauri/src/comfy.rs`（中継）、`src/lib/generation.ts`・`src/lib/useComfy.ts`（画面との接続）。
- 確認済み（ComfyUI 0.48.0、CPU、ダミーのモデルファイル）：
  - モデル・VAE・アップスケールモデル・サンプラー・スケジューラーの一覧の取得
  - t2i（VAE 指定、CLIP Skip、潜在表現の HiresFix、モデルによる HiresFix、Upscaler をすべて有効）と i2i（バッチ 2）のグラフが `/prompt` の検証を通ること。ダミーのモデルなので実行はモデルの読み込みで失敗し、そのエラーが画面に表示されること
  - モデルを使わないグラフ（LoadImage → ImageScale → SaveImage）を最後まで実行し、出力画像を取得できること。同じグラフを再実行してキャッシュされた場合も画像を取得できること
  - Rust の中継で、ComfyUI の origin チェックに拒否されないこと（`/prompt` が 403 ではなく検証エラーの 400 を返す）、WebSocket の接続
- 未確認：Windows 上の Tauri アプリでの動作、実際のモデルでの画像生成、生成中のプレビュー画像の表示（`--preview-method` が有効なとき）。

### 段階 2：プロンプトの機能（実装済み・Windows 実機での生成は未確認）

- `<lora:名前:強さ>` の解析と LoraLoader の連結、埋め込み（embedding）、コメント行。
- 入力補完（LoRA・埋め込みの名前、タグ）。タグは未対応（[#13](https://github.com/h2ayashiii/latent-studio/issues/13)）。
- 確認：解析の単体テスト、組み立てたグラフの検証。
- 実装：`src/lib/prompt/parse.ts`（解析、LoRA 名の解決）、`src/lib/prompt/completion.ts`（入力補完の候補）、`src/lib/comfy/workflow.ts`（LoraLoader の連結）、`src/components/PromptPanel.tsx`（補完の表示、LoRA の一覧表示、行の折り返し）。
- 構文：
  - `<lora:名前>`、`<lora:名前:強さ>`、`<lora:名前:モデルの強さ:CLIP の強さ>`。タグはテキストから取り除き、チェックポイントと CLIP Skip の間に LoraLoader を連結する
  - 名前は、ComfyUI の LoRA の一覧と照合する。完全一致 → 拡張子なし・大文字小文字・区切り文字（`\` と `/`）を無視した一致 → フォルダを省いたファイル名が 1 つだけ一致、の順。見つからない、または複数に一致するときは生成前にエラー
  - 否定プロンプトの LoRA は無視し、警告を出す
  - `#` または `//` で始まる行はコメントとして送らない
  - 埋め込みは ComfyUI の `embedding:名前`。一覧にない名前は警告（生成は止めない）
- 確認済み（ComfyUI 0.48.0、CPU、ダミーのモデルファイル）：
  - 解析・名前の解決・補完の単体テスト、LoRA の連結を含むグラフの単体テスト
  - LoRA をフォルダなしの名前で書いたグラフが、`/prompt` の検証を通ること（結合テスト）
  - 画面：`<lora:` と `embedding:` の入力で候補が出て、Enter / Tab で挿入できること。LoRA の一覧表示で、見つからない名前が赤く表示され、生成時にエラーになること。長い行の折り返しと行番号がずれないこと
- 未確認：Windows 上の Tauri アプリでの動作、実際の LoRA を使った生成。

### 段階 3：バックエンドのセットアップと起動（wslc）（実装済み・Windows 実機では未確認）

- SM フォークの ComfyUI-WSLC パッケージで実装・確認した手順を、Rust で書き直す（コードは独自に書く。手順と、wslc の挙動について分かったことを使う）。
  - ComfyUI の取得（git）、コンテナイメージのビルド、venv ボリュームへの依存のインストール、モデルフォルダのマウント、`-p 127.0.0.1:<port>:8188` での起動、停止、後処理。
- 初回起動時のセットアップ画面、アプリ起動・終了に合わせた ComfyUI の起動・停止。
- 確認：Windows 実機（wslc、GPU）でのセットアップと起動。この段階はエージェントの環境では確認できない。
- 実装：`src-tauri/src/backend/`（`plan.rs` コマンドとイメージ、`settings.rs` 設定と状態、`process.rs` wslc の実行、`core.rs` セットアップ・起動・停止・削除、`mod.rs` Tauri のコマンド）、`src/lib/backend.ts`、`src/components/BackendDialog.tsx`。

#### 構成

SM フォークとの違い：ComfyUI のソースは Windows 側に置かず、wslc のボリュームに置く（このアプリはソースを Windows から触らないため。Windows に git も不要）。

| 置き場所 | 中身 | コンテナ内 |
|---|---|---|
| イメージ `latent-studio-comfyui:<タグ>` | `nvidia/cuda:13.0.0-base-ubuntu24.04` に git、Python、ビルドツール、opencv 用のライブラリ。タグは Dockerfile の内容のハッシュ | |
| ボリューム `latent-studio-app` | ComfyUI のソース（`git clone --depth 1 --branch <バージョン>`）、custom_nodes、input、user、`.cache`（`~/.cache` のリンク先。以前は別のボリューム `latent-studio-cache`） | `/app` |
| ボリューム `latent-studio-venv-<タグ>-<PyTorch の種類>` | venv | `/venv` |
| ボリューム `latent-studio-pipcache` | セットアップ中の pip キャッシュ。セットアップ成功後に削除 | `/pipcache` |
| アプリのデータフォルダ `config/` | `extra_model_paths.yaml`（`--extra-model-paths-config` で指定） | `/config` |
| アプリのデータフォルダ `output/` | 生成画像 | `/app/output` |
| 設定したモデルフォルダ | モデル | `/models` |

- アプリのデータフォルダ：Windows では `%APPDATA%\LatentStudio`（以前は `dev.h2ayashiii.latentstudio`。[architecture.md](architecture.md) を参照）。設定とセットアップの状態は `backend.json`。
- 起動：`wslc run --rm --name latent-studio-comfyui --gpus all -p 127.0.0.1:<port>:8188 -v ... latent-studio-comfyui:<タグ> /venv/bin/python main.py --listen 0.0.0.0 --port 8188 --extra-model-paths-config /config/extra_model_paths.yaml --preview-method auto <追加の引数>`。準備完了は `/system_stats` が応答したことで判定する（最大 10 分）。
- 停止：`wslc stop` → 20 秒待っても終わらなければ wslc のプロセスを終了 → `wslc rm -f`。アプリの終了時にも停止する。
- セットアップ：イメージがなければビルド → 一時コンテナで ComfyUI の取得（あれば指定バージョンへ切り替え）、venv の作成、PyTorch（`--index-url https://download.pytorch.org/whl/<cu130|cu126|cpu>`）、`requirements.txt` → 後処理（pip キャッシュのボリューム、置き換えた古い venv とイメージ、このアプリのラベルの付いたタグなしイメージ、ビルドのキャッシュ（アプリ専用のセッションの VM の中で `docker builder prune`。wslc に `builder prune` はない））。wslc のコマンドにはすべて `--session latent-studio` を付ける（「wslc のセッションとボリュームの修正」）。
- 再セットアップが必要になる条件：未セットアップ、イメージのタグが変わった（アプリの更新で Dockerfile が変わった）、ComfyUI のバージョンか PyTorch の種類を変えた。
- 設定画面（タイトルバーの「Backend」）：モデルフォルダ（SM の Models フォルダか ComfyUI の models フォルダの構成を選ぶ。※のちに ComfyUI の構成だけにし、画面を分けた。下の「バックエンドの画面の整理」）、PyTorch の種類、ポート、GPU の使用、アプリと同時に起動、ComfyUI のバージョン、追加の引数。セットアップの実行と中止、起動・停止、ログ、出力フォルダを開く、wslc 内のデータの削除（設定、モデル、出力は残す）。
- 初回起動時は設定画面を開く。セットアップ済みで「Start with the app」が有効なら起動し、準備ができたら接続する。
- wslc.exe は `%ProgramFiles%\WSL\wslc.exe`、なければ PATH から探す。環境変数 `LATENT_STUDIO_WSLC` で別の実行ファイルを指定できる（テスト用。Docker 互換の CLI を使う）。

#### 確認済み（エージェントの環境、Linux）

- 単体テスト：コマンドラインの組み立て、`extra_model_paths.yaml`、設定の検証と保存、再セットアップの判定、wslc がないときの状態。
- wslc の代わりに Docker を使った通しのテスト（`cargo test --lib full_lifecycle -- --ignored`、CPU、ダミーのモデルファイル）：
  - イメージのビルド、ComfyUI v0.48.1 の取得、venv の作成と PyTorch・依存のインストール、後処理
  - 2 回目のセットアップ（イメージはビルドせず、取得済みのものを使って終わる）
  - 起動して `/system_stats` の応答で準備完了になること、モデルフォルダのマウントと `extra_model_paths.yaml` で ComfyUI がチェックポイントを一覧すること
  - 停止（`stop` で終了コード 0。ComfyUI はコンテナの PID 1 で SIGTERM を無視するため、イメージに `STOPSIGNAL SIGINT` を入れた）、続けての再起動、アプリ終了時の停止処理
  - 削除で、このアプリのボリューム、イメージ、コンテナが残らないこと
- 画面：ブラウザで Tauri の API を模擬して、初回の設定画面と状態の表示を確認。
- Windows 向けの型チェック（`cargo check --target x86_64-pc-windows-msvc`）。リンクと実行はしていない。

テスト環境の制約で、Docker の通しのテストには、プロキシと証明書を設定し PyTorch を PyPI から入れるラッパーを使った（リポジトリには含めない）。そのため以下はこのテストでは確認していない：`download.pytorch.org` からの PyTorch の取得、NVIDIA の apt リポジトリを含む `apt-get update`、`-p 127.0.0.1:<port>:8188` のポート公開（ホストのネットワークで実行したため）、GPU。

#### 未確認（Windows 実機で確認する）

- wslc がこの使い方を受け付けるか：名前付きボリューム、`-e`、`-w`、`-p 127.0.0.1:<port>:8188`、Windows パスのバインドマウント（`C:\...:/models`）、`image inspect`、`image prune --filter label=...`、`builder prune -f`、`volume rm`、`rm -f`。SM フォークでも未確認の項目を含む。
- セットアップから生成までの通し（GPU、cu130）。`-base` イメージで GPU が使えるか（SM フォークでも未確認）。
- `wslc stop` で止まるか、止まらないときに wslc のプロセスの終了で後片付けできるか。
- アプリ終了時の停止。
- フォルダ選択ダイアログ。

### 段階 4：モデル管理（実装済み・Windows 実機での確認は未）

- モデルフォルダの走査、種類ごとの一覧、サムネイル、メタデータ（ファイル横の JSON など）の表示と検索。
- 必要ならモデルのハッシュからの情報取得（外部 API を使うかは別途判断）。→ Civitai の API を使う。
- 実装：`src-tauri/src/models/`（`scan.rs` 走査とハッシュ、`info.rs` 情報ファイルの読み取り、`civitai.rs` Civitai の API、`store.rs` 保存とサムネイル、`mod.rs` コマンド）、`src/lib/models.ts`（一覧の型、検索・絞り込み）、`src/components/ModelBrowser.tsx`（モデル画面）。

#### 内容

- 画面：タイトルバー左の「Generate / Models」で切り替え。Config の Model の検索ボタンでも Checkpoints を開く。
  - 左：種類ごとの件数（Checkpoints、LoRA、Embeddings、VAE、Upscalers など、ComfyUI のフォルダ名ごと）、モデルフォルダの表示と変更
  - 中央：検索（ファイル名・パス、Civitai のモデル名・バージョン名、ベースモデル、種類、作者、トリガーワード、タグ、AutoV2。空白区切りの語をすべて含むもの）、ベースモデルと情報の有無での絞り込み、サムネイル付きの一覧
  - 右：詳細（ファイル、サイズ、更新日時、バージョン、ベースモデル、種類、作者、情報の出どころ、SHA256、AutoV2、トリガーワード（クリックでコピー）、タグ、説明）、Civitai のページを開く、フォルダで表示
  - 使う：Checkpoint は Model に、VAE は VAE に設定。LoRA は `<lora:名前:1>`、Embedding は `embedding:名前` をプロンプト（Embedding は否定プロンプトも可）に追加。Checkpoint はダブルクリックでも設定
- 走査：バックエンドの設定のモデルフォルダとフォルダ構成（SM 形式 / ComfyUI 形式）を、ComfyUI に渡すのと同じ対応表で走査する。一覧の名前は ComfyUI の名前と同じ（種類のフォルダからの相対パス、`/` 区切り）。モデルフォルダは読むだけで、書き込まない。
- 既存の情報ファイル：モデルの横の Stability Matrix の `<名前>.cm-info.json`（SHA256 も使う）と `<名前>.civitai.info`（Civitai の API の応答を保存したもの）を読む。プレビュー画像は `<名前>.preview.png|jpg|jpeg|webp|gif` か `<名前>.png` など。
- ハッシュ：SHA256 を計算し、パス・サイズ・更新日時と一緒にアプリのデータフォルダの `models/index.json` に記録する（変わっていなければ再計算しない）。
- Civitai：`GET https://civitai.com/api/v1/model-versions/by-hash/<SHA256>` でモデルのバージョンを調べ、見つかれば `GET /api/v1/models/<モデル ID>` でタグ・作者・モデルの説明も取る（by-hash の応答には含まれないため。失敗しても問い合わせは成功扱い）。応答を `models/civitai/<SHA256>.json` に保存し（見つからなかったことも記録）、プレビュー画像を 1 枚だけ取得して縮小し `models/thumbs/` に保存する。画像は URL の `original=true` を `width=450` に変えて小さいものを取る（失敗したら元の URL）。既定では Civitai の評価（`nsfwLevel`）が 1（PG）の画像だけを使う（設定で変更可）。一度問い合わせたファイルは「Refresh」しない限り再度問い合わせない。リクエストの間は 0.3 秒空ける。
- 「Get info from Civitai (N)」：表示中のモデルのうち未問い合わせのものを、必要ならハッシュを計算してから、順に問い合わせる。進捗と中止あり。
- Civitai の説明（HTML）は、HTML として表示せずテキストだけを取り出して表示する（スクリプトを実行しないため）。

#### Civitai への接続に必要なもの

- 公開モデルの情報の取得（by-hash、models）とプレビュー画像の取得には、Civitai のアカウントも API キーも不要（実際の Civitai で確認済み）。アプリの設定で API キーを入力した場合だけ `Authorization: Bearer` で送る（ログインしないと見えないモデル用。キーは Civitai のアカウント設定で作る）。
- 接続先：`civitai.com`（API）、`image.civitai.com`（画像）、`blobs-b2.civitai.com`（画像のリダイレクト先）。利用者の PC で通信を制限している場合はこの 3 つを許可する。
- 応答の知らない項目や欠けた項目は無視する。

#### 確認済み（エージェントの環境、Linux）

- 単体テスト：SM 形式・ComfyUI 形式の走査と情報ファイル・プレビューの検出、SHA256、Civitai の応答と `.cm-info.json` の読み取り、保存、サムネイルの縮小。
- 模擬の Civitai サーバーを使ったテスト：ハッシュの計算、見つかる場合と見つからない場合、API キーの送信、プレビュー画像の取得とサムネイル、問い合わせ済みのファイルの省略、`.cm-info.json` の SHA256 の利用、モデルフォルダの外のパスを拒否すること。
- 画面：ブラウザで Tauri の API を模擬して、一覧、種類と検索での絞り込み、詳細、説明の表示（スクリプトのタグは除く）、LoRA のプロンプトへの追加、Checkpoint の設定、Civitai の問い合わせ結果の通知。
- Windows 向けの型チェック。
- 実際の Civitai（`LATENT_STUDIO_REAL_CIVITAI=1 cargo test --lib real_civitai -- --ignored`）：Detail Tweaker XL の SHA256 で、API キーなしでモデル名・バージョン・種類・ベースモデル・Civitai のページの URL が取れること、モデルの API からタグと作者が取れること、縮小版のプレビュー画像（約 46 KB）の取得とサムネイルの作成、未登録のハッシュが「見つからない」になること。

#### 未確認

- Civitai のレート制限にかかったときの挙動（多数のモデルを一度に問い合わせた場合）。
- Windows 実機での動作（大きなモデルファイルのハッシュの速さ、フォルダで表示、Civitai のページを開く）。
- 数千ファイル規模での一覧の速さ（サムネイルは表示された分だけ読み込む）。

### 段階 5：生成画像の管理（実装済み・Windows 実機での確認は未）

- 生成画像のディスクへの保存（ComfyUI の output とは別に、アプリのフォルダに保存するかを決める）、PNG に埋め込んだパラメータの読み取り、一覧・検索・削除。→ 別には保存しない。ComfyUI の output フォルダをそのままギャラリーにする。
- 実装：`src-tauri/src/gallery/`（`mod.rs` 一覧・保存・削除・サムネイル、`meta.rs` PNG のテキストの読み取り）、`src/lib/gallery.ts`（パラメータの読み取り、検索、A1111 形式の解析）、`src/components/Gallery.tsx`（生成画面の Gallery 欄）、`src/components/ImageBrowser.tsx`（Images 画面）、`src/lib/generation.ts`（保存先の名前、パラメータの埋め込み、i2i の入力）。

#### 画像を重複させない仕組み

- アプリの ComfyUI（wslc）の output は、アプリのデータフォルダの `output/` をマウントしたもの（段階 3）。このフォルダをそのままギャラリーにする。生成した画像は ComfyUI が 1 回書くだけで、アプリはコピーしない。
- 生成のあと、ComfyUI が返したファイル（サブフォルダとファイル名）を Rust に渡す（`gallery_store`）。同じ場所に同じ内容のファイルがあれば何も書かない（アプリの ComfyUI の場合）。外部の ComfyUI に接続している場合はファイルがないので 1 回だけ書く。同じ名前で内容が違うファイルがあるときは `-1` などを付けた名前にする。
- i2i の入力にギャラリーの画像を使うとき、アプリの ComfyUI に接続していれば、アップロードせずに LoadImage の `<パス> [output]`（ComfyUI の output フォルダから読む書き方）で参照する。input フォルダに 2 つ目のコピーを作らない。外部の ComfyUI では従来どおりアップロードする。
- アプリが持つのはキャッシュだけ：`gallery/index.json`（ファイルごとのパラメータ。パス・サイズ・更新日時が変わったら読み直す）と `gallery/thumbs/`（320px の JPEG。元のファイルがなくなったら削除）。
- 「アプリの ComfyUI に接続しているか」は、接続先の URL がバックエンドの起動中の URL と同じかで判定する。

#### 内容

- 保存先の名前：`LatentStudio/<日付>/<ファイル名の書式>.png`（日付はアプリの PC の時刻。ComfyUI の `%year%` などはコンテナの時刻になるため使わない）。
  - 書式は Images 画面の設定（歯車）で変更できる。変数は `{seed}`、`{model_hash}`（チェックポイントの SHA256 の先頭 10 文字。A1111 の AutoV2 と同じ。未計算なら生成前に 1 回だけ計算し、モデルフォルダにないモデルは `unknown`）、`{date}`（`2026-12-11`）、`{time}`（`14-03-27`）。既定は `{date}_{time}_{seed}`。設定はアプリのデータフォルダの `gallery/settings.json`。
  - ComfyUI の SaveImage は `img_00001_.png` のように連番を付けて書くので、生成のあとに書式の名前へ変更する（アプリの ComfyUI ではコピーではなく名前の変更。外部の ComfyUI では書式の名前で 1 回だけ書く）。名前が使われていれば `-1`、`-2` を付ける（同じバッチの画像など）。Windows でファイル名に使えない文字は `_` にする。
  - 名前を変えたあとも ComfyUI は次の生成で `img_00001_.png` から書く（実際の ComfyUI で確認）。ComfyUI がキャッシュした結果（名前を変える前のファイル名）を返した場合は、同じフォルダの同じ内容のファイルをそのまま使い、書き直さない。
  - Save Intermediate の画像は名前を変えない（`img-intermediate_00001_.png`）。
- パラメータの埋め込み：`/prompt` の `extra_data.extra_pnginfo` に `latent-studio` を入れ、SaveImage が PNG のテキストチャンクとして書く。中身は JSON（`version`、`kind`、`params`）。入力画像はデータを除き、名前・サイズと、ギャラリーの画像なら output フォルダでのパスだけ。ComfyUI が書く `prompt`（グラフ）と `workflow` もそのまま残る。
- 読み取り：このアプリの `latent-studio`（全パラメータ。欠けた値や型の違う値は初期値）、A1111 / Forge 形式の `parameters`（プロンプト、否定プロンプト、ステップ数、サンプラー（`DPM++ 2M Karras` のような名前はサンプラーとスケジューラーに分ける）、CFG、シード、サイズ、モデル、Denoise、CLIP Skip。書かれているものだけを使う）、ComfyUI のグラフ（テキストの入力をプロンプトとして表示・検索）。
- 生成画面の Gallery 欄：新しい順、サムネイルは表示された分だけ読み込む（200 件まで。それ以上は Images 画面）、検索、パラメータの呼び戻し、Image to Image への送信、フォルダで表示、削除。クリックで Image Output に表示。
- Images 画面（タイトルバー左の「Images」）：日付ごとの件数、検索（プロンプト・否定プロンプト・モデル・シード・ファイル名の、空白区切りの語をすべて含むもの）、情報の種類での絞り込み、並び順、複数選択（Ctrl / Shift、Ctrl+A）と削除（Delete キー）、詳細（パラメータの一覧、プロンプトのコピー）、output フォルダを開く、再走査。
- パラメータの呼び戻し：このアプリの画像は全パラメータ（i2i の入力画像が output フォルダにあればそれも）、A1111 形式は書かれている値だけを今の設定に上書きする。
- 削除：ごみ箱へ移動（`trash` クレート）。ごみ箱に移せないときは削除しない。
- ブラウザだけで画面を確認する場合（`npm run dev`）はディスクに保存せず、そのセッションの画像だけを一覧する。未接続時のダミー画像も保存しない（そのセッションだけ）。

#### 確認済み（エージェントの環境、Linux）

- 単体テスト（Rust）：一覧（隠しフォルダ・画像以外・壊れたファイルの扱い）、キャッシュの再利用と削除されたファイルの除去、保存で重複しないこと（同じ内容は書かない、名前が同じで内容が違えば別名）、書式の名前への変更（バッチの 2 枚目に `-1`、キャッシュされた結果で書き直さないこと、使えない文字の置き換え）、書式の検証と設定の保存、output フォルダの外のパスの拒否、サムネイルの作成と削除、ごみ箱への移動、PNG のテキストチャンクの読み取り。
- 単体テスト（TypeScript）：パラメータの埋め込みと読み戻し（入力画像のデータを含まないこと）、欠けた値の補完、A1111 形式の解析、検索と絞り込み、日付のフォルダ名、ファイル名の書式の適用と検証。
- 実際の ComfyUI（0.48.0、CPU）：`extra_pnginfo` で `latent-studio` のテキストチャンクが PNG に書かれ、読み戻せること。日付のサブフォルダに保存されること。output の画像を LoadImage の `<パス> [output]` で読み込んで実行できること（`npm run test:integration`）。その output フォルダを Rust で一覧して、パラメータを読めること（`LATENT_STUDIO_COMFY_OUTPUT=<output> cargo test --lib comfy_output -- --ignored`）。
- 画面：ブラウザで Tauri の API を模擬して、ファイル名の書式の設定（変数の挿入、例の表示、不正な書式で保存できないこと、保存）、Gallery 欄と Images 画面の一覧、日付ごとの件数、検索、詳細、A1111 形式の画像のパラメータの呼び戻し、Image to Image への送信、複数選択と削除、未接続時のダミー画像がそのセッションだけ一覧に入ること。
- Windows 向けの型チェック。

#### 未確認

- Windows 実機：wslc のバインドマウントを通した output フォルダへの書き込みと、`gallery_store` が「同じ内容のファイルがある」と判定して書かないこと（実際の生成で確認する）。
- Windows 実機：asset プロトコルでの画像の表示、ごみ箱への移動、フォルダで表示。
- 数千枚規模での一覧の速さ（初回はファイルごとに PNG のテキストを読む。2 回目からはキャッシュ）。

### 段階 6：生成機能の追加（実装済み・Windows 実機での確認は未）

- SM の Inference にある Addons、FaceDetailer、Styles を、ComfyUI のノードで実装する。ノード名と入力は ComfyUI 本体と各カスタムノードのソース（下の表のコミット）で確認した。
- 実装：`src/lib/comfy/workflow.ts`（グラフの組み立て）、`src/lib/comfy/nodes.ts`（カスタムノードの判定）、`src/components/ConfigPanel.tsx`（Addons と FaceDetailer の設定）、`src/components/PromptPanel.tsx` と `src/lib/styles.ts`（Styles）、`src-tauri/src/backend/plan.rs`（カスタムノードのインストール、モデルフォルダ）。

#### 内容

| 機能 | 使うノード | 設定 |
|---|---|---|
| FreeU | `FreeU_V2`（本体） | B1、B2、S1、S2 |
| RescaleCFG | `RescaleCFG`（本体） | Multiplier |
| PAG（Perturbed-Attention Guidance） | `PerturbedAttentionGuidance`（本体） | Scale |
| SAG（Self-Attention Guidance） | `SelfAttentionGuidance`（本体） | Scale、Blur sigma |
| ControlNet（複数可） | `ControlNetLoader`、`ControlNetApplyAdvanced`（本体）、前処理は `Canny`（本体）か `AIO_Preprocessor`（controlnet_aux） | モデル、画像、前処理（なし＝画像がそのままヒント）、解像度、強さ、開始・終了 |
| IPAdapter（複数可） | `IPAdapterUnifiedLoader`、`IPAdapterAdvanced`（IPAdapter_plus） | プリセット、画像、強さ、Weight type、開始・終了 |
| LayerDiffuse（透過画像） | `LayeredDiffusionApply`、`LayeredDiffusionDecodeRGBA`（layerdiffuse） | 設定（SD1.5 / SDXL、Attention / Conv Injection）、強さ |
| FaceDetailer（ステップ） | `UltralyticsDetectorProvider`（Impact Subpack）、`SAMLoader`、`FaceDetailer`（Impact Pack） | 検出モデル、SAM（なしも可）、Guide / Max size、ステップ数、Denoise、しきい値、Dilation、Crop factor、Feather、Cycles、顔用のプロンプト（空ならメインのプロンプト） |
| Styles | （プロンプトの文字列の置き換え） | 保存したスタイルを選んで適用。`{prompt}` があればそこにプロンプトを入れ、なければ末尾に `, ` で追加。否定プロンプトも同じ |

- Addons は一覧の順にモデルへ適用する。ControlNet は条件付け（positive / negative）に順に連結し、HiresFix の再サンプリングにも同じ条件付けを使う。LayerDiffuse は最後に適用し、最後の VAEDecode の代わりに `LayeredDiffusionDecodeRGBA` で透過 PNG にする（最後の状態が画像のとき（Upscaler や FaceDetailer の後）は透過にならず、警告を出す）。
- ControlNet と IPAdapter の画像は、生成のたびに ComfyUI へアップロードする（ギャラリーの画像はアプリの ComfyUI なら `[output]` で参照）。PNG に埋め込むパラメータには画像のデータを入れない。
- カスタムノードがない ComfyUI（外部の ComfyUI など）では、設定欄に必要なノードを表示し、生成時にエラーにする（`/object_info` で判定）。
- 保存したスタイルはアプリの localStorage（`latent-studio.styles`）に置く。SM の既定のスタイルはライセンスのため同梱しない（空から作る）。

#### カスタムノード

- 段階 3 のセットアップで、次のリポジトリをコミットを固定して `/app/custom_nodes/<名前>` に取得し（`git fetch --depth 1 <コミット>`）、`requirements.txt` があれば venv に入れる。すでにそのコミットなら取得しない。アプリにはコードを含めない（実行時にダウンロードする）。各ライセンスはそれぞれのリポジトリのもの。
- 一覧（`CUSTOM_NODES`）が変わるとセットアップの記録（`customNodes`）と合わなくなり、「The extra nodes changed」としてセットアップをやり直す。段階 5 までにセットアップした環境も 1 回やり直しになる。

| フォルダ | リポジトリ | コミット | ライセンス |
|---|---|---|---|
| comfyui_controlnet_aux | Fannovel16/comfyui_controlnet_aux | c2655d2 | Apache-2.0 |
| ComfyUI_IPAdapter_plus | cubiq/ComfyUI_IPAdapter_plus | a0f451a | GPL-3.0 |
| ComfyUI-Impact-Pack | ltdrdata/ComfyUI-Impact-Pack | 18ca64f | GPL-3.0 |
| ComfyUI-Impact-Subpack | ltdrdata/ComfyUI-Impact-Subpack | b4bf952 | AGPL-3.0 |
| ComfyUI-layerdiffuse | huchenlei/ComfyUI-layerdiffuse | b4f6a9e | Apache-2.0 |

#### モデルフォルダ（`extra_model_paths.yaml` に追加）

| ComfyUI のキー | SM の構成 | ComfyUI の構成 |
|---|---|---|
| ipadapter | IpAdapter、IpAdapters15、IpAdaptersXl | ipadapter |
| clip_vision（IPAdapter が使う。既存） | ClipVision | clip_vision |
| ultralytics / ultralytics_bbox / ultralytics_segm | Ultralytics、Ultralytics/bbox、Ultralytics/segm | ultralytics、ultralytics/bbox、ultralytics/segm |
| sams | Sams | sams |
| layer_model | （コンテナ内の `/app/models/layer_model`） | layer_model |

- 利用者が置くもの：ControlNet のモデル、IPAdapter のモデルと CLIP Vision（ファイル名は IPAdapter_plus の README のとおり）、FaceDetailer の検出モデル（例：`Ultralytics/bbox/face_yolov8m.pt`。既定値はこの名前）、SAM（任意）。
- 自動でダウンロードされるもの：LayerDiffuse のモデル（初回使用時に Hugging Face から）、controlnet_aux の前処理のモデル（初回使用時に Hugging Face から `custom_nodes/comfyui_controlnet_aux/ckpts` へ）。どちらもコンテナからのネットワーク接続が必要。

#### 確認済み（エージェントの環境、Linux）

- 単体テスト（TypeScript）：各 Addon のグラフ（順番、ControlNet 2 つの連結と前処理、HiresFix が ControlNet の条件付けを使うこと、IPAdapter、画像やノードがないときのエラー、LayerDiffuse の透過のデコードと警告、FaceDetailer、Styles の適用）。
- 単体テスト（Rust）：セットアップの環境変数に `CUSTOM_NODES` が入ること、コミットの固定、カスタムノードが変わったときにセットアップが必要と判定すること、モデルフォルダの YAML。
- 実際の ComfyUI（CPU、ダミーのモデル）：本体のノード（FreeU、RescaleCFG、PAG、SAG、ControlNet と Canny、HiresFix）のグラフが `/prompt` の検証を通ること（`npm run test:integration`）。
- セットアップのスクリプトのカスタムノードの部分：コミットを指定した取得と、2 回目は取得しないこと（pip は除いて実行）。
- 実際の ComfyUI（CPU、ダミーのモデル）に 5 つのカスタムノード（上の表のコミット）と各 `requirements.txt` を入れて：すべて読み込みに失敗せず、`pip check` で依存関係の不整合がなく、torch が置き換わらないこと。カスタムノードのグラフ（AIO_Preprocessor の ControlNet、IPAdapter、FaceDetailer、LayerDiffuse）が `/prompt` の検証を通ること（`COMFY_CUSTOM_NODES=1 npm run test:integration`）。
- 画面：ブラウザで Addons の追加・設定、Styles のメニュー。Windows 向けの型チェック。

#### 未確認

- 実際のモデルでの実行（検証はダミーのモデルで、グラフの形と入力の値まで）。
- opencv が 3 種類（opencv-python、opencv-contrib-python、opencv-python-headless）同時に入る。Linux の CPU 版では `import cv2` は動いたが、GPU 版のコンテナでの動作は未確認。
- onnxruntime-gpu（controlnet_aux の一部の前処理）が CUDA 13 の torch と合うか。
- Windows 実機での実際の生成（各 Addon の効果、FaceDetailer、透過 PNG）。

### 段階 7：やり残しのうち、実機なしで作れるものの対応（実装済み・Windows 実機での確認は未）

- 当時の 5.1 のやり残し（いまは [#13](https://github.com/h2ayashiii/latent-studio/issues/13)）のうち、実機での確認や利用者の判断がなくても作れるものを実装した。

#### 内容

| 分類 | 実装 | 主なファイル |
|---|---|---|
| 生成画面 | タイトルバーの Queue（ComfyUI の `/queue` を 1.5 秒ごとに取得。実行中の中断、待機中の削除・全削除）と Help（構文、キー操作）。Ctrl+Enter で生成 | `src/components/QueueDialog.tsx`、`HelpDialog.tsx`、`src/lib/comfy/client.ts` |
| 生成画面 | HiresFix の Latent の拡大方法（nearest-exact、bilinear、area、bicubic、bislerp） | `src/lib/comfy/workflow.ts`、`ConfigPanel.tsx` |
| 生成画面 | 同じ警告は 1 回の生成操作の中で 1 回だけ表示。ダミー生成でもプロンプトの構文を検証 | `src/App.tsx`、`src/lib/generation.ts` |
| 生成 | Refiner（ステップ）。最初のステップなら `KSamplerAdvanced` 2 つでベースを Switch at まで、残りを Refiner のモデルで続ける。他のステップの後なら Refiner のモデルで Denoise = 1 − Switch at の再サンプリング | `src/lib/comfy/workflow.ts` |
| プロンプト | 構文の色分け（コメント、LoRA、埋め込み、ワイルドカード、選択肢、重み、括弧）。ワイルドカード `__名前__`（`<アプリのデータフォルダ>/wildcards/名前.txt`、空行と `#` の行は除く）と選択肢 `{a\|b}`。シードから決まるので同じシードなら同じ結果。展開後のプロンプトを画像に記録 | `src/lib/prompt/highlight.ts`、`wildcards.ts`、`src-tauri/src/wildcards.rs` |
| ギャラリー | PNG に A1111 形式の `parameters` を書く（Latin-1 なら tEXt、そうでなければ iTXt。ComfyUI の chunk は残す） | `src-tauri/src/gallery/meta.rs`、`mod.rs`、`src/lib/gallery.ts` |
| ギャラリー | ComfyUI のグラフだけの画像から、モデル、プロンプト、シード、ステップ数、CFG、サンプラー、スケジューラー、サイズ、Denoise を読む。JPEG・WebP の EXIF の UserComment から A1111 形式を読む | `src-tauri/src/gallery/meta.rs` |
| ギャラリー | お気に入り（`favorites.json`）、ファイル名の変数の追加（プロンプト、モデル名、幅、高さ）、フォルダの書式、選んだ画像の名前の一括変更、output フォルダの変更の自動検知（notify） | `src-tauri/src/gallery/mod.rs`、`src-tauri/src/watch.rs`、`ImageBrowser.tsx` |
| モデル | 情報の手入力（名前、トリガーワード、メモ。アプリのデータフォルダの `models/user.json`。モデルフォルダには書かない）、Civitai のプレビュー画像の複数枚表示（最大 12 枚、NSFW の設定に従う）、モデルフォルダの変更の自動検知 | `src-tauri/src/models/`、`ModelBrowser.tsx` |
| バックエンド | ComfyUI のバージョンの一覧（GitHub の Comfy-Org/ComfyUI のタグ）から選ぶ。タグ名の入力も可能 | `src-tauri/src/backend/versions.rs`、`BackendDialog.tsx` |

#### 確認済み（エージェントの環境、Linux）

- 単体テスト（TypeScript、68 件）：Refiner のグラフ（最初のステップ、他のステップの後、i2i、モデル未選択のエラー）、bislerp、ワイルドカードと選択肢、色分け、ファイル名・フォルダの書式、A1111 形式の書き出しと読み戻し、グラフからのパラメータ、モデルの手入力の情報。
- 単体テスト（Rust、45 件）：`parameters` の chunk の追加と置き換え、EXIF の読み取り、グラフからのパラメータ、お気に入りと名前の変更、設定の検証、手入力の情報の保存、タグの並べ替え。`cargo clippy` の警告なし。Windows 向けの `cargo check`。
- 実際の ComfyUI（CPU、ダミーのモデル）：Refiner（t2i、i2i）、bislerp、ワイルドカードを展開したグラフが `/prompt` の検証を通ること、キューの一覧の取得（`npm run test:integration`、カスタムノードを含めて 11 件）。
- 実際の ComfyUI の出力の PNG に `parameters` を加えても、元の chunk が残り、画像として読めること。Pillow で `parameters` を読めること（tEXt、iTXt）。Pillow で書いた JPEG・WebP の UserComment を読めること。

#### 未確認

- [#13](https://github.com/h2ayashiii/latent-studio/issues/13) を参照。

### 段階 8：GitHub Actions（実装済み・ビルドした exe の実機での起動は未確認）

#### CI（`.github/workflows/ci.yml`）

- PR の作成と、PR のブランチへの push のたびに実行する（Actions の画面から手動でも実行できる）。同じ PR で新しい push があれば、前の実行は取り消す。
- 権限はリポジトリの読み取りだけ（`contents: read`）。何も公開・書き込みしない。

| ジョブ | ランナー | 内容 |
|---|---|---|
| Frontend | Ubuntu 24.04 | `npm ci`、`npm run build`（型チェックと Vite のビルド）、`npm test`（単体テスト） |
| Rust on Linux | Ubuntu 24.04 | Tauri に必要なライブラリを apt で入れ、`cargo clippy --all-targets -- -D warnings`、`cargo test` |
| Rust on Windows | windows-latest | `cargo test`（Windows でのパスなどの扱いの確認） |

- 実行しないもの：ComfyUI・wslc・Civitai が必要なテスト（`tests/` の結合テスト、Rust の `#[ignore]` のテスト）。ランナーの外に何も接続せず、ランナーの外のものを変更しない。
- テストが OS に触れる部分：ファイルはすべて一時フォルダの中に作る。ごみ箱へ移すテストは Linux だけで、ごみ箱の場所を一時フォルダの中に変えて実行する（実際のごみ箱は使わない）。wslc のテストは中身が空の偽のファイルを使い、実行はしない。エクスプローラーを開く処理はテストから呼ばない。
- `cargo fmt --check` は入れていない（既存のコードが整形されていないため。整形するなら別の PR で）。
- Rust の stable の更新で clippy に新しい警告が加わると、コードを変えていなくても失敗することがある。（例：Rust 1.100 で加わった `chunks_exact_to_as_chunks` で 1 回失敗し、`as_chunks` に直した）

#### Windows のビルド（`.github/workflows/build-windows.yml`）

- 手動で実行する（Actions の「Build Windows」→「Run workflow」）。単体テストを先に実行するかを選べる（既定は実行する）。このファイルを変更する PR でも実行する（ビルドの手順の確認のため）。
- `npx tauri build --bundles nsis` で、リリースビルドの exe と NSIS のインストーラーを作る。NSIS のツールはビルド中に Tauri が GitHub からダウンロードする。
- 成果物（ワークフローの Artifacts に 30 日保存。リリースは作らない）：
  - `LatentStudio-<版>-<コミット>-setup.exe`：インストーラー（現在のユーザーへのインストール。WebView2 がなければダウンロードして入れる）
  - `LatentStudio-<版>-<コミット>-portable.zip`：`Latent Studio.exe`、`LICENSE.md`、`README.txt`
  - `SHA256SUMS.txt`
- ポータブル版の制限：設定、ギャラリーの output、バックエンドのデータは、インストール版と同じ `%APPDATA%\LatentStudio` に置く（exe の隣ではない）。WebView2 Runtime が必要（Windows 11 は標準で入っている）。
- コード署名はしていない。初回の実行時に SmartScreen の警告が出る。

#### 確認済み

- ワークフローの記述：actionlint で問題なし。
- Linux のジョブと同じコマンド（`npm run build`、`npm test`、`cargo clippy --all-targets --locked -- -D warnings`、`cargo test --locked`）をエージェントの環境で実行して成功。
- GitHub での実行結果は PR を参照（下の「未確認」も参照）。

#### 未確認

- ビルドしたインストーラーとポータブル版の、Windows 実機での起動とインストール・アンインストール。

### データフォルダの名前の変更（実装済み・Windows 実機での確認は未）

- `%APPDATA%` と `%LOCALAPPDATA%` のフォルダ名を、identifier（`dev.h2ayashiii.latentstudio`）からアプリ名（`LatentStudio`）にした。`tauri.conf.json` の `appDirectoriesOverride`（Tauri 2.13 の機能。config、data、localData、cache、log のすべて）で指定する。identifier は変えていない（インストーラーが同じアプリとして上書きできるように）。
- 古いフォルダは移さない（リリース前のため。一度入れた移動の仕組みは削除した）。
- 確認済み（Linux）：Xvfb でアプリを起動し、データが `LatentStudio` に作られ、古い名前のフォルダが作られないこと。
- 未確認：Windows 実機で `%APPDATA%\LatentStudio` と `%LOCALAPPDATA%\LatentStudio`（WebView2 のデータを含む）が使われること。

### キャッシュの置き場所と output フォルダの変更（実装済み・Windows 実機での確認は未）

- キャッシュ（ギャラリーとモデルの索引、サムネイル、Civitai の情報）を `%APPDATA%` から `%LOCALAPPDATA%` に移した。設定、お気に入り、手入力の情報、ワイルドカードは `%APPDATA%` に残す。古い場所のキャッシュは移さない（新しい場所で作り直す）。
- output フォルダを Images 画面の設定（歯車のボタン）で変えられるようにした。選んだ場所は `%APPDATA%\LatentStudio\output.json`。絶対パスで、ドライブのルートでなく、書き込めるフォルダに限る。起動時に使えなくなっていれば（ドライブを外したなど）既定に戻す。実装：`src-tauri/src/output.rs`、`gallery_output`・`gallery_set_output` のコマンド、`ImageBrowser.tsx` の `OutputSettings`。
  - 変えると、ギャラリーの索引を作り直し、変更の検知とアセットプロトコルの許可を新しいフォルダに切り替える。保存済みの画像は移さない。お気に入りはフォルダ内のパスで残る。
  - バックエンドは ComfyUI の起動のたびに output フォルダをマウントする（以前「セットアップのやり直しが必要」と書いたのは誤り）。起動中の ComfyUI が古いフォルダをマウントしているときは、設定画面に「Restart ComfyUI」を出す（`BackendInfo.mountedOutputDir` で判定）。
- 確認済み（Linux）：単体テスト（output フォルダの選択・既定へ戻す・再起動後も保持・使えないフォルダの拒否と既定への戻し、フォルダを変えた後の一覧・保存・お気に入り）。画面：ブラウザで Tauri の API を模擬して、フォルダの選択、再起動の案内と「Restart ComfyUI」、既定へ戻すこと。
- 未確認：Windows 実機での動作。特に、空白を含むパス（例：`D:\Pictures\Latent Studio`）を wslc の `-v` でマウントできるか、OneDrive の同期対象のフォルダを output にしたときの動作。

### バックエンドの画面の整理（実装済み・Windows 実機での確認は未）

- タイトルバーのランプ：未インストール（セットアップが必要、または wslc がない）は赤で「Install backend」。クリックでインストール画面を開く。インストール済みは緑（起動中は塗りつぶし、停止中は輪）で、停止中はクリックで起動、起動中はクリックで「Stop ComfyUI」のメニュー。横の歯車でインストール画面を開く。セットアップ・起動・停止の途中は黄色。
- インストール画面（`BackendDialog.tsx`）：必要なもののチェック、PyTorch の種類、ComfyUI のバージョン、Install（再セットアップ）・Cancel・Uninstall、ログ。モデルフォルダ、ポート、GPU、自動起動、追加の引数は設定画面に移した（どれも ComfyUI の起動時に使うので、セットアップの前に決める必要がない）。
- 必要なもののチェック（`src-tauri/src/backend/checks.rs`、`backend_checks`）：Windows のビルド（22000 以上を Windows 11 とする）、`wsl.exe --version`、wslc、`nvidia-smi` の GPU 名・メモリ・ドライバ、PyTorch の種類とドライバ（CUDA 13.0 はドライバ 580 以上、未満なら CUDA 12.6 を勧める警告）、空き容量（20 GB 未満で警告。目安の値）。wslc がないときだけエラーで、Install を押せない。各コマンドは 15 秒で打ち切り、コンソールの窓は出さない。
- ComfyUI のバージョン：GitHub の `/tags`（名前順で 100 件までのため新しい版が漏れうる）から `/releases`（下書きとプレリリースを除く）に変えた。画面は入力欄と datalist（入力中の値で候補が絞られ、1 件しか出なかった）から select にし、画面を開いたときに読む。
- 設定画面（`SettingsDialog.tsx`、⋮ →「Settings...」）：モデルフォルダ（Change...・Default・Open）、ポート、GPU の使用、アプリと同時に起動、追加の引数。起動中の ComfyUI が古いモデルフォルダや設定のままなら「Restart ComfyUI」を出す（`BackendInfo.mountedModelsDir` など）。Models 画面の「Change」も設定画面を開く。
- モデルフォルダ：既定を `ドキュメント\LatentStudio\Models` にし、ComfyUI の models フォルダの構成だけにした（Stability Matrix の構成と、構成の選択を削除）。既定のときはサブフォルダを作る。ComfyUI の起動のたびにマウントするので、変えた後は再起動だけでよい。設定ファイルの古い `modelLayout` は読み飛ばす。
- 確認済み（Linux）：Rust の単体テスト（既定のモデルフォルダとその変更、サブフォルダの作成、リリース一覧の読み取り、チェックの各判定）、clippy、Windows 向けの `cargo check`。画面：ブラウザで Tauri の API を模擬して、赤いランプからのインストール、バージョンの select、チェックの表示、歯車、設定画面のモデルフォルダの変更と再起動の案内、ランプからの停止。
- 未確認：Windows 実機での `wsl.exe --version` と `nvidia-smi` の出力の読み取り、GitHub の releases の取得（この環境からは GitHub の API に届かない）、ドキュメントを OneDrive に移している環境でのモデルフォルダ。

### 不具合の修正（実装済み・Windows 実機での確認は未）

- ComfyUI のバージョン一覧で、しばらくすると「GitHub answered 403 Forbidden」になる：
  - 原因：インストール画面が、描画のたびに GitHub への問い合わせと必要なもののチェックを繰り返していた。`useBackend` が関数を描画ごとに作り直し、それに依存する effect が毎回走っていたため。ログが流れると描画されるので、ログ 300 行で 303 回になった（ブラウザで模擬して確認）。GitHub はサインインなしの問い合わせを 1 時間 60 回までに制限しているので、すぐに 403 になる。
  - 修正：
    - `useBackend` の関数を固定した。
    - 一覧は画面を開いたときに 1 回だけ読む。
    - Rust 側で読んだ一覧を 1 時間覚え、同時の呼び出しは 1 回の問い合わせにまとめる（`versions.rs`）。読めないときは前の一覧を使う。
    - 制限に達したときは、あと何分で試せるかを表示する。
- バックエンドの画面が、ログが流れると大きくなる：画面の高さを固定し、ログが残りの高さを使うようにした。
- バックエンドの画面を開くとログが一番上になる：ターミナルのように、開いたときは一番下を表示し、新しい行に追従する。上にスクロールしている間は追従しない。下まで戻すと追従を再開する。
- シード：ランダムにする設定のときは、生成の完了後ではなく、生成を始めるとき（繰り返しのときは毎回）に新しいシードにする。画面のシードは、生成中の画像のシードになる。
- Ctrl+Enter：生成中に押すと停止する（Generate の画面で。押しっぱなしの繰り返しは無視する）。
- wslc の後片付け（Stability Matrix フォークとの比較で足りなかったもの）：
  - セットアップの成功後に、土台のイメージ（`nvidia/cuda:13.0.0-base-ubuntu24.04`）のタグを外す。いまは自分のイメージが同じレイヤーを使うので空きは増えないが、Dockerfile の土台を変えたときに古い土台を残さないため。
  - セットアップの最後に `~/.cache` の pip と uv のキャッシュを消す。セットアップ中の uv のキャッシュも `/pipcache`（終われば消すボリューム）に向けた。
  - セットアップの失敗・中止のときに、pip のダウンロードのキャッシュのボリュームと、新しく作り始めた venv のボリュームを消す。インストール済みの venv は消さない。イメージは残す。やり直すときは、PyTorch などを再びダウンロードする。
- モデル画面の「Get info from Civitai」：まだ調べていないモデルのうち、情報かプレビューのないものだけを調べる（`.cm-info.json` とプレビュー画像がそろっているモデルは調べない）。
- モデル画面の「Open on Civitai」が反応しない：URL を開く許可の範囲（scope）がなく、`openUrl` が拒否されていた（エラーは画面に出ていなかった）。`https://civitai.com/*` だけを許可した。ボタン名は「Civitai ↗」。開けないときと「Show in folder」が失敗したときはエラーを表示する。
- config、output（既定）、Dockerfile の置き場所を `%APPDATA%\LatentStudio` から `ドキュメント\LatentStudio`（`Config`、`Output`、`wslc`）に移した。（Dockerfile は後に `%LOCALAPPDATA%\LatentStudio\wslc-build` に移した）モデルフォルダ（`Models`）と同じ場所。設定とキャッシュは `%APPDATA%`・`%LOCALAPPDATA%` に残す。古い場所のファイルは移さない（リリース前のため）。Linux でドキュメントフォルダが決まっていないときは `~/Documents` を使う。
- ComfyUI が動いたままウィンドウを閉じると、wslc のコンテナが残る：
  - アプリの終了時に止める処理（`RunEvent::Exit`）はあったが、利用者の環境では残った。原因は Windows 実機で確認していない（不明）。
  - 修正：ComfyUI が起動中・起動途中のときは、Rust 側でウィンドウを閉じるのを止め（`CloseRequested` の `prevent_close`）、画面に確認を出す（`CloseDialog.tsx`）。
    - 選択肢は「Stop and quit」（既定。Enter で選ぶ）、「Cancel」（Esc でも可）、「Quit and leave it running」の 3 つ。
    - 「Stop and quit」は、止め終わるまで確認の画面のまま「Stopping the backend... The app closes when it has stopped.」を表示する。止め終わったら終了する（`app_quit`）。
  - 残したコンテナは、次の起動時に引き継ぐ（`adopt_running`）。ポートが使われていて、`wslc container inspect latent-studio-comfyui` が成功し、`/system_stats` が答えるときに、起動中として扱う。止めるときは `wslc stop` と `rm -f`。ポートが空いていれば wslc を呼ばない。
- タイトルバーのバックエンドと ComfyUI のボタン：1 つのボタンに見えて、左から設定（歯車）、主な操作、（動いているときだけ）停止（電源）の部分に分かれている形にした（`SplitControl`）。部分ごとにクリックできる。
  - バックエンド：歯車でインストール画面を開く。主な操作は、未インストールなら「Install backend」（インストール画面）、停止中なら「Start backend」。起動中は「Backend running」の表示と電源（停止）。
  - ComfyUI：歯車で接続の設定を開く。主な操作は「Connect ComfyUI」。接続中は「ComfyUI connected」の表示と電源（切断）。以前の「Connect / Disconnect」ボタンと接続の表示はこれにまとめた。
- 確認済み（Linux）：
  - Rust の単体テスト（制限のメッセージ、失敗時の後片付けのコマンド、残したコンテナの引き継ぎと停止、空いたポートでは wslc を呼ばないこと、残すと選んだときに終了時に止めないこと）と clippy。
  - ブラウザで模擬して、タイトルバーの各部分の動作（歯車、インストール・起動、電源での停止、接続の設定）と、終了の確認（Enter で「Stop and quit」、Esc で取り消し、止めている間の表示）。
  - Xvfb でアプリを起動し、`~/Documents/LatentStudio` に `Models`（サブフォルダ付き）と `Output` ができ、アプリのデータフォルダに `output` ができないこと。
  - ブラウザで模擬して、「Get info from Civitai」が情報かプレビューのないモデルだけを送ること、「Civitai ↗」と「Show in folder」がコマンドを呼ぶこと。許可の範囲 `https://civitai.com/*` が Civitai の URL に合い、ほかのホストに合わないこと（glob の照合で確認）。
  - ブラウザで模擬して、画面のサイズが変わらないこと、ログの追従、問い合わせとチェックが 1 回ずつになること（修正前は 303 回）。
  - 模擬の生成で、押したときにシードが変わることと Ctrl+Enter で止まること。
- 未確認：
  - Windows 実機の wslc で、使用中の土台のイメージの `image rm` がタグを外すだけで成功するか（失敗してもログに出るだけ）。
  - 「Quit and leave it running」で、アプリの終了後もコンテナが動き続けるか（wslc の `run` のプロセスが終わったときの動作）。`wslc container inspect` が使えるか（使えなければ引き継がず、以前どおり「ポートが使用中」になる）。
  - ウィンドウを閉じたときに、確認が出て、止め終わってから閉じること。
  - GitHub の実際の制限での動作。

### 画面の使い勝手の修正（実装済み・Windows 実機での確認は未）

- インストール先：NSIS のインストーラーを全ユーザー用（`installMode: perMachine`）にし、既定のインストール先を `C:\Program Files\Latent Studio` にした。インストールには管理者の権限が要る。設定とデータは利用者ごとの `%APPDATA%`・`%LOCALAPPDATA%`・ドキュメントのまま。
- バックエンドの画面の「Uninstall…」を、文字のリンクから「Uninstall」のボタンにした（確認の手順は以前のまま）。
- Generate の枠：
  - 拡大（実寸表示）、繰り返し生成、グリッド表示のボタンを削除した。Image Output は常に枠に合わせて表示する。
  - 代わりに 1 つボタンを足した。押すと、Config の Steps（HiresFix、Upscaler など）をすべてオンにした設定で 1 回生成する。プロジェクトの設定は変えない。Image Output に画像があれば、そのシードを使う（気に入った画像に後処理をかけ直す使い方のため）。Steps が空のときは押せない。
  - Generate の枠を Prompt の下から Image Output の下に移した。
- Config の Model の下の「Workflow」の行（中身は Auto だけ）と、その行の「推奨設定」（予定）のボタンを削除した。パラメータの `workflow` は保存済みの画像との互換のため残す。
- プロジェクトのタブ：タイトルバーから、生成画面の左端の縦の列（`ProjectTabs.tsx`）に移した。上寄せで、文字は横向き（90 度回して上から下へ読む）。タブの下に追加の「+」。プロジェクトが増えて入りきらないときは、タブを縮めて名前を省略する（スクロールしない）。1 つあたりの高さが 96px を切ると、種類（t2i・i2i）と、選んでいないタブの閉じるボタンを隠す。中クリックでも閉じられる。
- 画像の右クリックのメニュー（`ContextMenu.tsx`、`imageMenu.ts`）：
  - 以前は WebView のメニュー（戻る、再読み込み、名前を付けて画像を保存など）が出ていた。このメニューの「名前を付けて画像を保存」は、一覧に表示しているサムネイルを保存し、ファイル名にパス（アセットの URL）が入っていた。
  - Images 画面の画像と詳細のプレビュー：View、Use parameters、Send to Image to Image、Save image as...、Copy image、Copy prompt、Copy seed、お気に入り、Show in folder、ファイル名の書式での名前の変更、ごみ箱へ移動。選択中の画像を右クリックしたときは、お気に入り・名前の変更・削除が選択中のすべてに効く。選択外の画像は、その画像を選んでからメニューを出す。
  - 生成画面の Gallery 欄と Image Output の画像にも同じメニュー（その場にない操作を除く）。
  - 「Save image as...」：保存先を選ぶ画面を出し、output フォルダの画像は元のファイルをそのままコピーする（`gallery_export`。埋め込んだパラメータも残る）。保存していない画像（このセッションだけの画像）は画像のデータを書く（`gallery_export_bytes`）。名前の候補はフォルダを含まない元のファイル名（保存していない画像は `seed-<シード>.png`）。
  - 画像以外の場所では、デスクトップアプリ（リリースビルド）では WebView のメニューを出さない。入力欄と文字を選んでいるときは、コピー・貼り付けのために出す。F5・Ctrl+R（再読み込みで開いているプロジェクトが消える）と Ctrl+P（印刷）も無効にした。
- Models 画面の左の列の下にあったモデルフォルダの表示と「Change」を、Models 画面の設定（歯車。Civitai の設定と同じ所）に移した。「Change...」は以前どおり設定画面を開く（起動中の ComfyUI の再起動の案内がそこにあるため）。
- 一般的なアプリの機能で足りなかったもの：
  - ウィンドウの大きさ・位置・最大化を覚えて、次の起動で戻す（tauri-plugin-window-state。`%APPDATA%\LatentStudio\.window-state.json`）。
  - 二重起動の防止（tauri-plugin-single-instance）。2 つ目を起動すると、起動中のアプリのウィンドウを前に出す。2 つのアプリが同じ ComfyUI（ポート、コンテナ）を取り合わないため。
  - 入れなかったもの（動作への影響が大きいため）：開いていたプロジェクトと設定の復元、自動更新、トレイへの常駐。
- 画像の操作（追加分）：
  - 生成結果の拡大（`ZoomImage.tsx`）：Image Output の画像をマウスホイールでポインタの位置に向けて拡大する。最小は枠いっぱい（縮小はしない）、最大は 8 倍。拡大中はドラッグで動かし、ダブルクリックか右上の倍率の表示で枠いっぱいに戻す。画像が変わると戻す。
  - 生成画像の置き場所：output フォルダ（Images 画面で見るフォルダ）の既定を `ドキュメント\LatentStudio\Output` から `ドキュメント\LatentStudio\Image` に変え、新しい画像の入るフォルダ（フォルダの書式）の既定を `LatentStudio/{date}`（日付ごと）から `Output` に変えた。ComfyUI の `filename_prefix` は `Output/img`。書式は Images 画面の設定で変えられ、`Output/{date}` で日付ごとにできる。以前の場所の画像は移さない（リリース前のため。見るには自分で `Image` に移す）。設定を保存したことがある場合は、保存した書式（`{date}` など）がそのまま使われる。
  - 画像のドロップ：生成画面に画像（PNG、JPEG、WebP）をドロップすると、パラメータ（このアプリの JSON、A1111 形式、ComfyUI のグラフ）を読み（`image_metadata`）、いまのプロジェクトに使う（Images 画面の「Use parameters」と同じ）。読めるパラメータがないときは、その旨の警告を一時表示する。Input Image などの画像の欄へのドロップは、以前どおりその欄の画像になる。ドラッグ中は「Drop a PNG to use its parameters in this project」を表示する。
  - ドラッグ＆ドロップを画面（HTML）で受けるため、ウィンドウの `dragDropEnabled` を false にした（Windows の WebView2 は、true のままだと画面の中のドラッグ＆ドロップを受けない）。ドロップできる場所以外に落としたファイルは開かない。
  - Images 画面のフォルダ：左の列に「Folders」（output フォルダと、その中のフォルダ。件数はそのフォルダの直下の画像）を出し、クリックで絞り込む。真ん中の画像をフォルダにドラッグすると移動する（`gallery_move`。Windows のファイルも移動。選択中の画像をドラッグすると選択中のすべて。同じ名前があれば `-1` などを付ける。お気に入りは引き継ぐ）。「+」で新しいフォルダを作る（`gallery_create_folder`。`a/b` でサブフォルダ）。日付ごとの一覧は「Dates」に残した。
- 生成画面のギャラリーと画像の表示（追加分）：
  - Gallery 欄の画像が、枚数が増えるたびに縦に縮んで切れていた（縦並びの要素が縮む設定のため）。縮まないようにし、画像は切らずに全体を表示して、はみ出した分はスクロールする。
  - Gallery 欄は、新しい画像の入るフォルダ（既定は `Output`。フォルダの書式の最初のフォルダ）の画像と、このセッションの保存していない画像だけを表示する。ほかのフォルダに移した画像は Images 画面で見る。
  - Gallery 欄の画像を Config か Prompt にドラッグすると、その画像のパラメータをプロジェクトに使う。
  - ドロップを受ける範囲（と表示）を、生成画面全体から Config と Prompt の部分だけにした（Image Output と Gallery は外）。CSS の subgrid で、列の幅は以前のまま。
  - Gallery 欄のクリックと Images 画面のダブルクリック（と「View」）は、Image Output（生成結果の欄）に出さず、ポップアップ（`ImageViewer.tsx`）で表示する。アプリのウィンドウの縦横 90% までに収め、拡大はしない。中ではホイールで拡大し、拡大中はドラッグで動かせる（`ZoomImage` を共用）。外側のクリック、Esc、ウィンドウのフォーカスが外れたときに閉じる。右クリックのメニューと詳細の「Open in Generate」は「View」にした。
  - 重くしないために：Gallery 欄のサムネイルは以前どおり見える範囲だけ読み、最大 200 枚。拡大は CSS の transform だけで行う。
- 確認済み（Linux）：
  - Rust の単体テスト（画像のコピー、output フォルダの外を指すパスの拒否、フォルダの作成と画像の移動（同じ名前、お気に入り、output フォルダの外の拒否）、ドロップした画像のバイト列からのパラメータの読み取り）、clippy、Windows 向けの `cargo check`。画面の単体テスト（保存のファイル名、メニューの区切りと選択中の画像への操作）。
  - ブラウザで Tauri の API を模擬して：Gallery 欄の画像が縦横比のまま表示されスクロールすること、Output 以外のフォルダの画像を出さないこと、ドロップの表示が Config と Prompt だけに出ること、Gallery 欄からのドラッグでパラメータが入ること、ポップアップの表示・拡大・ドラッグ・外側のクリックと Esc で閉じること、Images 画面のダブルクリックでポップアップが出ること。
  - ブラウザで Tauri の API を模擬して：ホイールでの拡大（枠いっぱいより小さくならないこと、ドラッグでの移動、戻すこと）、画像のドロップでパラメータが入ることとパラメータのない画像の警告、フォルダへのドラッグで `gallery_move` が呼ばれ件数が変わること、フォルダの作成。
  - ブラウザで Tauri の API を模擬して：タブを 15 個にしても列からはみ出さないこと（ウィンドウの高さ 820px と 700px）、中クリックで閉じること、Steps をすべてオンにした生成が表示中の画像のシードを使うこと、生成中はそのボタンを押せないこと、右クリックのメニューの項目、「Save image as...」が元のファイル名で保存先を聞き `gallery_export` を呼ぶこと、Models 画面の設定のモデルフォルダ、Uninstall のボタン。
- 未確認：
  - Windows 実機での、Program Files へのインストール（管理者の確認が出ること）とアンインストール。
  - ウィンドウの位置の復元（複数のモニターで、モニターを外したときを含む）と二重起動の防止。
  - WebView2 での画像のコピー（`navigator.clipboard.write`）と保存の画面。
  - Steps をすべてオンにした生成を、実際の ComfyUI で（模擬の生成では Steps の処理はしない）。
  - Windows 実機の WebView2 での、エクスプローラーからの画像のドロップと、画面の中のドラッグ（`dragDropEnabled: false` で動くこと）。
  - 実際の ComfyUI が `Image\Output` に保存すること。

### wslc のセッションとボリュームの修正（実装済み・Windows 実機での確認は未）

- アプリ専用の wslc のセッション（`session.rs`）：
  - wslc はイメージ、コンテナ、ボリュームをセッションごとに持ち、セッションごとに VM とディスク（VHD）が別になる。`--session` なしの wslc は利用者の既定のセッション（`wslc-cli-<ユーザー名>`）を使う。以前の版はそこにインストールしていた。
  - wslc の CLI は既存のセッションを `--session <名前>` で開けるだけで、名前付きのセッションを作れない（`session enter` は対話シェル付きの一時セッション）。そこで WSL Containers SDK（`wslcsdk.dll`、MIT。nuget.org の `Microsoft.WSL.Containers` 3.1.0）の `WslcCreateSession` で `latent-studio` を作る。ディスクは `%LOCALAPPDATA%\LatentStudio\wslc\session`。設定は wslc の既定のセッションに合わせた（CPU はすべての論理プロセッサ、メモリは搭載量の半分、ディスクは最大 1 TB、GPU を使う。SDK の既定は CPU 2、メモリ 2 GB、ディスク 32 GB で、ComfyUI には小さい）。
  - SDK はセッションを作るのにだけ使い、ビルド・起動・停止などは以前どおり wslc の CLI に `--session latent-studio` を付けて実行する（SDK にはイメージのビルドがない）。
  - SDK で作るセッションは、開いているプロセスがある間だけ続く。アプリは最初の wslc の操作で作って終了時に閉じる。COM のオブジェクトなので、専用のスレッド（マルチスレッドのアパートメント）で扱う。セッションが外から終了されたときは（終了のイベントで）作り直す。同じ名前のセッションがすでにある（「ComfyUI を動かしたまま終了」で `wslc run` が開いたまま）ときは、それを CLI でそのまま使う。
  - DLL：`scripts/fetch-wslcsdk.mjs` が nuget.org から取得し、パッケージと DLL の SHA-256 を確かめて `src-tauri/wslcsdk/`（git には入れない）に置く。Tauri の `beforeBuildCommand`・`beforeDevCommand` で、対象が Windows のときだけ実行する。`build.rs` が DLL と `NOTICE.txt` をアプリに埋め込み、実行時に `%LOCALAPPDATA%\LatentStudio\wslc\sdk\` に書き出して読み込む（ポータブル版も exe 1 つのまま）。DLL のない Windows ビルド（CI のテストなど）は、セッションを作るときにその旨のエラーになる。
  - 以前の版のインストール（既定のセッション）からの移行：セットアップの状態に、インストールしたセッションを記録する（以前の状態は既定のセッション扱い）。既定のセッションにインストールされていると「セットアップが必要」になり、新しいセッションへのセットアップの成功後に、既定のセッションからこのアプリのもの（名前とラベルで特定したコンテナ、ボリューム、イメージ）を消す。
  - Uninstall：セッションを閉じて、ディスク（`wslc\session`）ごと消す。消せないとき（ほかのプロセスが開いている）は、中のイメージとボリュームを消す。既定のセッションにも残っていればそれも消す。
- ボリューム：`~/.cache` の `latent-studio-cache` ボリュームをやめ、イメージで `/root/.cache` を `/app/.cache`（app ボリューム）へのシンボリックリンクにした。ボリュームは app と venv の 2 つ（セットアップ中だけ pipcache）。Dockerfile が変わるので、セットアップのやり直しが必要（セッションの移行でどのみち必要）。
- 容量の確認と削除（`StorageSection.tsx`、`backend_storage_usage`、`backend_clean_storage`）：バックエンドの画面に「Storage in WSL」を足した。「Show sizes」を押したときだけ、`/app` 全体、`/app/.cache`、`/app/input/latent-studio`、`/app/custom_nodes/comfyui_controlnet_aux/ckpts`、`/venv` の大きさ（`du -skx`）と、セッションのディスクの VHD のファイルの大きさを表示する（ComfyUI が動いていればそのコンテナで `exec`、止まっていれば一時的なコンテナ）。消せるのは中の 3 つ（ダウンロードのキャッシュ、送った入力画像、前処理のモデル）で、チェックして「Remove checked」で中身を消す（ComfyUI が止まっているときだけ。前処理のモデルは大きいので既定ではチェックしない）。消すフォルダはアプリが決めた一覧からだけ選ぶ（画面から渡す ID で絞る）。
- イメージの確認：Docker でビルドして中を見た。apt のキャッシュと一覧、`/tmp`、`/root/.cache` は消えていて、大きな無駄はなかった（`/var/cache` 1.6 MB、`/usr/share/doc` 6.7 MB）。apt のログ（`/var/log/apt`、`dpkg.log`）も消すようにした。
  - 無駄だったのはビルドのキャッシュ（BuildKit）で、以前の版の後処理の `builder prune -f` は wslc にないコマンドのため消せていなかった（失敗はログに出さない作りだった）。手元の Docker では、このイメージのビルドで約 0.9 GB のキャッシュが残った。いまはセットアップの成功後に `wslc --session latent-studio system session run /usr/bin/docker builder prune -a -f`（セッションの VM の中の Docker）で消す。アプリ専用のセッションなので、利用者のほかのビルドのキャッシュは消さない。
- イメージのビルドに使う Dockerfile を `ドキュメント\LatentStudio\wslc\` から、キャッシュのフォルダ（`%LOCALAPPDATA%\LatentStudio\wslc-build\`）に移し、ビルドの後に消すようにした。以前の `wslc\Dockerfile` は起動時に消す（`wslc` フォルダは空なら消す）。
- 確認済み（Linux）：
  - Rust の単体テスト（セッションの保存先とメモリの計算とエラーの文、コマンドに `--session` が付かない既定の動作、以前のセットアップ状態の読み込みとセットアップが必要になること、容量のコマンドで消せないフォルダが選ばれないこと、容量と削除のスクリプトを手元のフォルダで実行、古い Dockerfile の削除）、clippy（Linux と Windows 向け）、Windows 向けの `cargo check` で DLL が埋め込まれること。
  - Docker を wslc の代わりにして：イメージのビルド、`~/.cache` が app ボリュームの `.cache` に入ること、容量の確認（各フォルダの大きさ）、削除（チェックしたものだけ消え、Python packages は選んでも消えない）。
  - ブラウザで Tauri の API を模擬して：「Storage in WSL」の表示、チェックの既定、確認の文、削除の後の表示、ComfyUI の起動中は削除できないこと、以前の版のインストール（セットアップが必要）でも Uninstall を押せること。
- 未確認（Windows 実機が必要）：
  - SDK でのセッションの作成（`wslcsdk.dll` の読み込み、COM、インストール済みの WSL と SDK 3.1.0 の組み合わせ）と、`wslc --session latent-studio` でのビルド・起動・GPU・ポートの公開・Windows のフォルダのマウント。
  - `system session run /usr/bin/docker builder prune -a -f` が VM の中で動くこと（引数の渡り方、Docker の接続先）。失敗してもログに出るだけで、セットアップは成功扱い。
  - 既定のセッションからの移行と、Uninstall でのディスクの削除。
  - 「ComfyUI を動かしたまま終了」の後の再起動でのセッションの扱い。

## 7. 動作確認の分担

| 確認 | 場所 |
|---|---|
| 画面のビルド、型チェック、単体テスト | エージェントの環境（Linux） |
| Rust のビルド | エージェントの環境（Linux、webkit2gtk を入れて確認） |
| ワークフローの検証（ComfyUI の `/prompt` が受け付けるか） | エージェントの環境（CPU 版 ComfyUI、モデルはダミーのファイル） |
| PR ごとの型チェック、単体テスト、Rust のテスト（Linux、Windows） | GitHub Actions（`ci.yml`） |
| Windows のインストーラーとポータブル版のビルド | GitHub Actions（`build-windows.yml`、手動） |
| Windows での起動、実際の画像生成、wslc、GPU | 利用者の Windows 実機 |
