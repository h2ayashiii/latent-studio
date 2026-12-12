# 段階 3：バックエンドのセットアップと起動（wslc）（実装済み・Windows 実機では未確認）

- SM フォークの ComfyUI-WSLC パッケージで実装・確認した手順を、Rust で書き直す（コードは独自に書く。手順と、wslc の挙動について分かったことを使う）。
  - ComfyUI の取得（git）、コンテナイメージのビルド、venv ボリュームへの依存のインストール、モデルフォルダのマウント、`-p 127.0.0.1:<port>:8188` での起動、停止、後処理。
- 初回起動時のセットアップ画面、アプリ起動・終了に合わせた ComfyUI の起動・停止。
- 確認：Windows 実機（wslc、GPU）でのセットアップと起動。この段階はエージェントの環境では確認できない。
- 実装：`src-tauri/src/backend/`（`plan.rs` コマンドとイメージ、`settings.rs` 設定と状態、`process.rs` wslc の実行、`core.rs` セットアップ・起動・停止・削除、`mod.rs` Tauri のコマンド）、`src/lib/backend.ts`、`src/components/BackendDialog.tsx`。

## 構成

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

- アプリのデータフォルダ：Windows では `%APPDATA%\LatentStudio`（以前は `dev.h2ayashiii.latentstudio`。[architecture.md](../architecture.md) を参照）。設定とセットアップの状態は `backend.json`。
- 起動：`wslc run --rm --name latent-studio-comfyui --gpus all -p 127.0.0.1:<port>:8188 -v ... latent-studio-comfyui:<タグ> /venv/bin/python main.py --listen 0.0.0.0 --port 8188 --extra-model-paths-config /config/extra_model_paths.yaml --preview-method auto <追加の引数>`。準備完了は `/system_stats` が応答したことで判定する（最大 10 分）。
- 停止：`wslc stop` → 20 秒待っても終わらなければ wslc のプロセスを終了 → `wslc rm -f`。アプリの終了時にも停止する。
- セットアップ：イメージがなければビルド → 一時コンテナで ComfyUI の取得（あれば指定バージョンへ切り替え）、venv の作成、PyTorch（`--index-url https://download.pytorch.org/whl/<cu130|cu126|cpu>`）、`requirements.txt` → 後処理（pip キャッシュのボリューム、置き換えた古い venv とイメージ、このアプリのラベルの付いたタグなしイメージ、ビルドのキャッシュ（アプリ専用のセッションの VM の中で `docker builder prune`。wslc に `builder prune` はない））。wslc のコマンドにはすべて `--session latent-studio` を付ける（「wslc のセッションとボリュームの修正」）。
- 再セットアップが必要になる条件：未セットアップ、イメージのタグが変わった（アプリの更新で Dockerfile が変わった）、ComfyUI のバージョンか PyTorch の種類を変えた。
- 設定画面（タイトルバーの「Backend」）：モデルフォルダ（SM の Models フォルダか ComfyUI の models フォルダの構成を選ぶ。※のちに ComfyUI の構成だけにし、画面を分けた。下の「バックエンドの画面の整理」）、PyTorch の種類、ポート、GPU の使用、アプリと同時に起動、ComfyUI のバージョン、追加の引数。セットアップの実行と中止、起動・停止、ログ、出力フォルダを開く、wslc 内のデータの削除（設定、モデル、出力は残す）。
- 初回起動時は設定画面を開く。セットアップ済みで「Start with the app」が有効なら起動し、準備ができたら接続する。
- wslc.exe は `%ProgramFiles%\WSL\wslc.exe`、なければ PATH から探す。環境変数 `LATENT_STUDIO_WSLC` で別の実行ファイルを指定できる（テスト用。Docker 互換の CLI を使う）。

## 確認済み（エージェントの環境、Linux）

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

## 未確認（Windows 実機で確認する）

- wslc がこの使い方を受け付けるか：名前付きボリューム、`-e`、`-w`、`-p 127.0.0.1:<port>:8188`、Windows パスのバインドマウント（`C:\...:/models`）、`image inspect`、`image prune --filter label=...`、`builder prune -f`、`volume rm`、`rm -f`。SM フォークでも未確認の項目を含む。
- セットアップから生成までの通し（GPU、cu130）。`-base` イメージで GPU が使えるか（SM フォークでも未確認）。
- `wslc stop` で止まるか、止まらないときに wslc のプロセスの終了で後片付けできるか。
- アプリ終了時の停止。
- フォルダ選択ダイアログ。
