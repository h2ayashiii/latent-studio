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

## 5. 実装の手順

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

### 段階 2：プロンプトの機能

- `<lora:名前:強さ>` の解析と LoraLoader の連結、埋め込み（embedding）、コメント行。
- 入力補完（LoRA・埋め込みの名前、タグ）。
- 確認：解析の単体テスト、組み立てたグラフの検証。

### 段階 3：バックエンドのセットアップと起動（wslc）

- SM フォークの ComfyUI-WSLC パッケージで実装・確認した手順を、Rust で書き直す（コードは独自に書く。手順と、wslc の挙動について分かったことを使う）。
  - ComfyUI の取得（git）、コンテナイメージのビルド、venv ボリュームへの依存のインストール、モデルフォルダのマウント、`-p 127.0.0.1:<port>:8188` での起動、停止、後処理。
- 初回起動時のセットアップ画面、アプリ起動・終了に合わせた ComfyUI の起動・停止。
- 確認：Windows 実機（wslc、GPU）でのセットアップと起動。この段階はエージェントの環境では確認できない。

### 段階 4：モデル管理

- モデルフォルダの走査、種類ごとの一覧、サムネイル、メタデータ（ファイル横の JSON など）の表示と検索。
- 必要ならモデルのハッシュからの情報取得（外部 API を使うかは別途判断）。

### 段階 5：生成画像の管理

- 生成画像のディスクへの保存（ComfyUI の output とは別に、アプリのフォルダに保存するかを決める）、PNG に埋め込んだパラメータの読み取り、一覧・検索・削除。

### 段階 6：生成機能の追加

- SM の Inference にあるモジュールのうち、必要なものを順に追加する（FaceDetailer、ControlNet、IPAdapter、FreeU など）。追加のカスタムノードが必要なものは、段階 3 のセットアップに含める。
- 確認：グラフの検証、Windows 実機での生成。

## 6. 動作確認の分担

| 確認 | 場所 |
|---|---|
| 画面のビルド、型チェック、単体テスト | エージェントの環境（Linux） |
| Rust のビルド | エージェントの環境（Linux、webkit2gtk を入れて確認） |
| ワークフローの検証（ComfyUI の `/prompt` が受け付けるか） | エージェントの環境（CPU 版 ComfyUI、モデルはダミーのファイル） |
| Windows での起動、実際の画像生成、wslc、GPU | 利用者の Windows 実機 |
