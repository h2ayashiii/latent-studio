# 構成とファイルの置き場所

Latent Studio は、Windows のアプリ（このアプリ）、wslc（WSL Containers）、ComfyUI の 3 つで動く。この文書は、それぞれの関係と実体の場所、モデルや生成画像などのファイルの置き場所をまとめたもの。内容はソースコード（主に `src-tauri/src/backend/plan.rs`）に合わせている。

## 全体図

```
┌─ Windows ────────────────────────────────────────────────────────────┐
│                                                                      │
│  [Latent Studio.exe]  (Tauri アプリ: 画面 + Rust)                    │
│     │                                                                │
│     │ (1) wslc.exe を呼ぶ: セットアップ / 起動 / 停止 / 削除         │
│     │ (2) HTTP / WebSocket で ComfyUI に接続: 127.0.0.1:8188         │
│     ▼                                                                │
│  [wslc.exe]  %ProgramFiles%\WSL\wslc.exe                             │
│     │                                                                │
│  ┌──▼─ WSL の VM (wslc が管理) ──────────────────────────────────┐   │
│  │                                                               │   │
│  │  コンテナ latent-studio-comfyui                               │   │
│  │   └ ComfyUI (python main.py --port 8188)                      │   │
│  │       ポート 8188 → Windows の 127.0.0.1:8188 にだけ公開      │   │
│  │                                                               │   │
│  │  イメージとボリューム (VM のディスク内)                       │   │
│  │   ├ image  latent-studio-comfyui:<タグ>  CUDA, Python, git    │   │
│  │   ├ volume latent-studio-app     → /app   ComfyUI 本体        │   │
│  │   ├ volume latent-studio-venv-*  → /venv  PyTorch など        │   │
│  │   └ volume latent-studio-cache   → /root/.cache               │   │
│  └───────────────────────────────────────────────────────────────┘   │
│        ▲ マウント (Windows のフォルダをコンテナから見せる)           │
│        │                                                             │
│  ・モデルフォルダ (設定で指定)          → /models                    │
│  ・output フォルダ (設定で指定)         → /app/output                │
│      既定: %APPDATA%\LatentStudio\output                             │
│  ・%APPDATA%\LatentStudio\config        → /config                    │
│                                                                      │
│  GPU: --gpus all で Windows の NVIDIA ドライバ経由で使う             │
└──────────────────────────────────────────────────────────────────────┘
```

| 要素 | 役割 |
|---|---|
| Latent Studio（このアプリ） | 画面、生成のパラメータ、ギャラリー、モデル管理。画像は自分では生成せず、ComfyUI にワークフロー（API 形式のグラフ）を送って結果を受け取る |
| wslc | コンテナの実行環境。アプリは wslc を通して、ComfyUI の入ったコンテナのセットアップ・起動・停止・削除をする |
| ComfyUI | コンテナの中で動く生成エンジン |

自分で起動した別の ComfyUI に接続する場合、wslc は使わない（アプリと ComfyUI の 2 つで動く）。

## Windows 側に置かれるもの（すべて）

| 場所 | 中身 | 作るもの |
|---|---|---|
| アプリのインストール先 | `Latent Studio.exe` など。インストール版は NSIS のインストーラー（現在のユーザー用）の既定の場所（実機で未確認）。ポータブル版は zip を展開した場所 | インストーラー |
| `%APPDATA%\LatentStudio\` | 設定などのアプリのデータ（下の表） | アプリ |
| `%LOCALAPPDATA%\LatentStudio\` | 作り直せるキャッシュ（下の表）と、WebView2 のデータ（`EBWebView`）。画面の保存データ（接続先の URL、Styles）は WebView2 の localStorage にあり、ここに入る | アプリ、WebView2 |
| output フォルダ | 生成画像。既定は `%APPDATA%\LatentStudio\output`。Images 画面の設定で変えられる | ComfyUI、アプリ |
| 設定したモデルフォルダ | モデル。アプリは読むだけで、書き込み・移動・削除はしない | 利用者 |
| ごみ箱 | ギャラリーで削除した画像（ごみ箱へ移動する） | アプリ |
| wslc の VM のディスク | コンテナのイメージとボリューム。Windows のどのファイルにあたるかは不明（WSL が管理する） | wslc |

- 以前の版は、フォルダ名が `dev.h2ayashiii.latentstudio`（Tauri の identifier）だった。いまは `tauri.conf.json` の `appDirectoriesOverride` でアプリ名にしている（identifier はインストーラーが同じアプリとして上書きできるように変えていない）。新しい版の初回起動時に、`%APPDATA%` と `%LOCALAPPDATA%` の古いフォルダを `LatentStudio` に名前を変えて移す（新しいフォルダがすでにあるときは何もしない）。名前の変更に失敗したとき（ファイルが使用中など）は、移した分を元に戻し、その回は古いフォルダを使う（次の起動で再び試す）。

### `%APPDATA%\LatentStudio\` の中身（設定と、利用者が作ったもの）

| パス | 中身 |
|---|---|
| `backend.json` | バックエンドの設定（モデルフォルダ、モデルフォルダの構成、ポート、PyTorch の種類、ComfyUI のバージョンなど）とセットアップの状態 |
| `output.json` | output フォルダを変えたときの場所（既定のときは空） |
| `output\` | 生成画像の既定の置き場所（下の「生成画像の置き場所」） |
| `config\extra_model_paths.yaml` | ComfyUI にモデルフォルダの構成を伝えるファイル（アプリが書く） |
| `gallery\` | お気に入り（`favorites.json`）、ファイル名とフォルダの書式（`settings.json`） |
| `models\` | モデル画面の設定（`settings.json`）、手入力の情報（`user.json`） |
| `wildcards\*.txt` | ワイルドカードのファイル（`__名前__` → `名前.txt`） |
| `wslc\Dockerfile` | コンテナのイメージのビルドに使う Dockerfile（セットアップのときにアプリが書く） |

### `%LOCALAPPDATA%\LatentStudio\` の中身（作り直せるもの）

| パス | 中身 |
|---|---|
| `gallery\` | ギャラリーの索引（`index.json`。各画像のパラメータを読んだ結果）、サムネイル（`thumbs\`） |
| `models\` | モデルの索引（`index.json`。ファイルのハッシュ）、Civitai から取得した情報（`civitai\`）、サムネイル（`thumbs\`） |
| `EBWebView\` | WebView2 のデータ（画面の localStorage を含む） |

- キャッシュを消しても、次に開いたときに作り直す（モデルのハッシュの計算と Civitai からの取得はやり直しになる）。
- 以前の版は、これらのキャッシュも `%APPDATA%` に置いていた。起動時に `%LOCALAPPDATA%` へ移す（移せないものはそのまま残し、新しい場所で作り直す）。

## wslc 側（VM の中）に置かれるもの

| 名前 | コンテナ内 | 中身 |
|---|---|---|
| イメージ `latent-studio-comfyui:<タグ>` | | `nvidia/cuda:13.0.0-base-ubuntu24.04` に git、Python、ビルドツール。タグは Dockerfile の内容のハッシュ |
| ボリューム `latent-studio-app` | `/app` | ComfyUI のソース、`custom_nodes`、`input`（アップロードした入力画像）、`user` |
| ボリューム `latent-studio-venv-<タグ>-<cu130 など>` | `/venv` | Python の venv（PyTorch、ComfyUI とカスタムノードの依存） |
| ボリューム `latent-studio-cache` | `/root/.cache` | カスタムノードがダウンロードするファイル（Hugging Face のキャッシュなど） |
| ボリューム `latent-studio-pipcache` | `/pipcache` | セットアップ中の pip のキャッシュ。セットアップが終わると削除 |
| コンテナ `latent-studio-comfyui` | | 起動中だけ存在する（`--rm` で起動するので、停止すると消える） |

- ComfyUI のソースは Windows のフォルダには置かない。
- Backend 設定の「wslc 内のデータの削除」で、上のイメージとボリュームを消す（Windows 側の設定、モデル、生成画像は残る）。

## モデルの置き場所

- Backend 設定で指定したモデルフォルダ（Windows の任意のフォルダ）に置く。コンテナ内では `/models` に見える。
- フォルダの構成は、Stability Matrix の Models フォルダの構成か、ComfyUI の models フォルダの構成を設定で選ぶ。

| 種類 | Stability Matrix の構成 | ComfyUI の構成 |
|---|---|---|
| Checkpoint | `StableDiffusion` | `checkpoints` |
| LoRA | `Lora`、`LyCORIS` | `loras` |
| VAE | `VAE` | `vae` |
| Embedding | `Embeddings` | `embeddings` |
| アップスケーラー | `ESRGAN`、`RealESRGAN`、`SwinIR` | `upscale_models` |
| ControlNet | `ControlNet`、`T2IAdapter` | `controlnet`、`t2i_adapter` |
| IPAdapter | `IpAdapter`、`IpAdapters15`、`IpAdaptersXl` | `ipadapter` |
| CLIP Vision | `ClipVision` | `clip_vision` |
| FaceDetailer の検出モデル | `Ultralytics\bbox`、`Ultralytics\segm` | `ultralytics\bbox`、`ultralytics\segm` |
| SAM | `Sams` | `sams` |
| その他 | `Diffusers`、`TextEncoders`、`ApproxVAE`、`GLIGEN`、`Hypernetwork`、`DiffusionModels`、`StyleModels` | `diffusers`、`text_encoders`（`clip`）、`vae_approx`、`gligen`、`hypernetworks`、`diffusion_models`（`unet`）、`style_models`、`configs`、`latent_upscale_models`、`photomaker`、`model_patches` |

- 自動でダウンロードされるモデル：LayerDiffuse のモデルと、ControlNet の前処理（controlnet_aux）のモデル。初回の使用時に Hugging Face から、ボリュームの中（`/app` の下）に入る。ComfyUI の構成では `layer_model` もモデルフォルダに登録しているが、LayerDiffuse がどちらにダウンロードするかは未確認。
- モデルの隣にある Stability Matrix の情報ファイル（`.cm-info.json`）とプレビュー画像は、モデルフォルダから読む。Civitai から取得した情報とサムネイルは `%LOCALAPPDATA%\LatentStudio\models\` に置く。

## 生成画像の置き場所

- output フォルダ：既定は `%APPDATA%\LatentStudio\output`。Images 画面の設定（歯車のボタン）の「Output folder」で、ピクチャやドキュメントなどほかのフォルダに変えられる（ドライブのルートは不可）。変えた後の新しい画像だけが新しいフォルダに入り、保存済みの画像は元のフォルダに残る（ギャラリーに出したいときは自分で移す）。お気に入りはフォルダ内のパスで覚えているので、同じ構成で移せば引き継がれる。
- このアプリが起動した ComfyUI（wslc）：ComfyUI がコンテナ内の `/app/output/LatentStudio/<フォルダの書式（既定は日付）>/img_*.png` に保存する。これは Windows の output フォルダそのもの（ComfyUI の起動時にマウントする）。output フォルダを変えたときは ComfyUI の再起動が必要で、設定画面に「Restart ComfyUI」が出る（セットアップのやり直しは不要）。アプリはそのファイルに A1111 形式のパラメータを書き足し、設定したファイル名に変える（コピーは作らない）。
- 別の ComfyUI に接続した場合：その ComfyUI の output と、このアプリの output フォルダの 2 か所に残る（アプリは ComfyUI から受け取った画像を自分の output フォルダに 1 回だけ書く）。
- output フォルダにあるほかの画像（ComfyUI の画面で生成したものなど）もギャラリーに表示する。
- i2i、ControlNet、IPAdapter の入力画像：ComfyUI の input にアップロードする（wslc ではボリューム内の `/app/input/latent-studio`。Windows のフォルダには出ない）。ギャラリーの画像を使うときは、アップロードせずに output のファイルを直接参照する。

## 通信と起動の流れ

1. アプリの起動時（「Start with the app」が有効なとき）に、`wslc run --rm --name latent-studio-comfyui --gpus all -p 127.0.0.1:<ポート>:8188 -v ... latent-studio-comfyui:<タグ> /venv/bin/python main.py ...` でコンテナを起動する。
2. `/system_stats` が応答したら準備完了として接続する。
3. 生成時は、アプリがワークフローを ComfyUI の `/prompt` に送り、進捗とプレビューを WebSocket で受け取る。通信は Rust 側で中継し、接続先はループバック（127.0.0.1 など）に限る。
4. アプリの終了時に `wslc stop` でコンテナを止める（コンテナは消える。イメージとボリュームは残るので、次回はすぐ起動できる）。
