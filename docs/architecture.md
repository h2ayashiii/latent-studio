# 構成とファイルの置き場所

Latent Studio は、Windows のアプリ（このアプリ）、wslc（WSL Containers）、ComfyUI の 3 つで動く。この文書は、それぞれの関係と実体の場所、モデルや生成画像などのファイルの置き場所をまとめたもの。内容はソースコード（主に `src-tauri/src/backend/plan.rs`）に合わせている。

## 全体図

```
┌─ Windows ────────────────────────────────────────────────────────────┐
│                                                                      │
│  [Latent Studio.exe]  (Tauri アプリ: 画面 + Rust)                    │
│     │                                                                │
│     │ (1) wslcsdk.dll でアプリ専用のセッション latent-studio を作る  │
│     │ (2) wslc.exe --session latent-studio ... を呼ぶ:               │
│     │     セットアップ / 起動 / 停止 / 削除 / 容量の確認と削除       │
│     │ (3) HTTP / WebSocket で ComfyUI に接続: 127.0.0.1:8188         │
│     ▼                                                                │
│  [wslc.exe]  %ProgramFiles%\WSL\wslc.exe                             │
│     │                                                                │
│  ┌──▼─ セッション latent-studio の VM (wslc が管理) ─────────────┐   │
│  │   ディスク: %LOCALAPPDATA%\LatentStudio\wslc\session          │   │
│  │                                                               │   │
│  │  コンテナ latent-studio-comfyui                               │   │
│  │   └ ComfyUI (python main.py --port 8188)                      │   │
│  │       ポート 8188 → Windows の 127.0.0.1:8188 にだけ公開      │   │
│  │                                                               │   │
│  │  イメージとボリューム (VM のディスク内)                       │   │
│  │   ├ image  latent-studio-comfyui:<タグ>  CUDA, Python, git    │   │
│  │   ├ volume latent-studio-app     → /app   ComfyUI 本体と      │   │
│  │   │                         .cache (~/.cache のリンク先)      │   │
│  │   └ volume latent-studio-venv-*  → /venv  PyTorch など        │   │
│  └───────────────────────────────────────────────────────────────┘   │
│        ▲ マウント (Windows のフォルダをコンテナから見せる)           │
│        │                                                             │
│  ・モデルフォルダ (設定で変更可)        → /models                    │
│      既定: ドキュメント\LatentStudio\Models                         │
│  ・output フォルダ (設定で変更可)       → /app/output                │
│      既定: ドキュメント\LatentStudio\Image                          │
│  ・ドキュメント\LatentStudio\Config     → /config                    │
│                                                                      │
│  GPU: --gpus all で Windows の NVIDIA ドライバ経由で使う             │
└──────────────────────────────────────────────────────────────────────┘
```

| 要素 | 役割 |
|---|---|
| Latent Studio（このアプリ） | 画面、生成のパラメータ、ギャラリー、モデル管理。画像は自分では生成せず、ComfyUI にワークフロー（API 形式のグラフ）を送って結果を受け取る |
| wslc | コンテナの実行環境。アプリは wslc を通して、ComfyUI の入ったコンテナのセットアップ・起動・停止・削除をする。すべてアプリ専用のセッション `latent-studio` の中で行う（下の「wslc のセッション」） |
| ComfyUI | コンテナの中で動く生成エンジン |

自分で起動した別の ComfyUI に接続する場合、wslc は使わない（アプリと ComfyUI の 2 つで動く）。

## Windows 側に置かれるもの（すべて）

| 場所 | 中身 | 作るもの |
|---|---|---|
| アプリのインストール先 | `Latent Studio.exe` など。インストール版は NSIS のインストーラーの既定で `C:\Program Files\Latent Studio`（全ユーザー用。インストールに管理者の権限が要る。実機で未確認）。ポータブル版は zip を展開した場所 | インストーラー |
| `ドキュメント\LatentStudio\` | 利用者が触るもの：モデル、生成画像、タグ辞書、ワイルドカード（下の表） | アプリ、ComfyUI、利用者 |
| `%LOCALAPPDATA%\LatentStudio\` | 設定などのアプリのデータ、自動生成する ComfyUI の設定、作り直せるキャッシュ、wslc のセッションのディスク（下の表）と、WebView2 のデータ（`EBWebView`）。画面の保存データ（接続先の URL、Styles）は WebView2 の localStorage にあり、ここに入る | アプリ、wslc、WebView2 |
| output フォルダ | 生成画像（Images 画面で見るフォルダ）。既定は `ドキュメント\LatentStudio\Image` で、新しい画像はその中の `Output` に入る。Images 画面の設定で変えられる | ComfyUI、アプリ |
| モデルフォルダ | モデル。既定は `ドキュメント\LatentStudio\Models`（ComfyUI の models フォルダの構成。既定のときはアプリが空のサブフォルダを作る）。「Get info from Civitai」を実行すると、モデルと同じフォルダに `<モデル名>.preview.png`（メインのサムネイルに Civitai のメタ情報を埋め込んだ PNG）を書き込む | 利用者、アプリ |
| ごみ箱 | ギャラリーで削除した画像・フォルダ（ごみ箱へ移動する） | アプリ |
| wslc のセッションのディスク | コンテナのイメージとボリューム。`%LOCALAPPDATA%\LatentStudio\wslc\session\` の VHD（最大 1 TB まで、使った分だけ大きくなる）。中のファイルを消しても、VHD のファイル自体が小さくなるかは不明 | wslc |

- 以前の版は、フォルダ名が `dev.h2ayashiii.latentstudio`（Tauri の identifier）で、設定などを `%APPDATA%` に置いていた。いまは `tauri.conf.json` の `appDirectoriesOverride` で `config` と `data` も `%LOCALAPPDATA%\LatentStudio` に統一している（identifier はインストーラーが同じアプリとして上書きできるように変えていない）。古いフォルダの自動移行は行わない（必要なら手で移すか消す）。

### `ドキュメント\LatentStudio\` の中身

`%USERPROFILE%\Documents\LatentStudio`。ドキュメントを OneDrive などに移しているときはその場所。

| パス | 中身 |
|---|---|
| `Models\` | モデルフォルダの既定の場所（下の「モデルの置き場所」） |
| `Image\` | 生成画像の既定の置き場所（Images 画面で見るフォルダ）。新しい画像は `Image\Output\` に入る。ほかのフォルダは Images 画面で作り、画像をドラッグして移せる（下の「生成画像の置き場所」） |
| `Tags\*.csv` | プロンプトの単語の候補にする CSV（列は `tag,count,aliases`）。利用者がダウンロードして置く。アプリは読むだけで、書き込まない |
| `Wildcards\*.txt` | ワイルドカードのファイル（`<wildcard:名前>` または `__名前__` → `名前.txt`） |

- 以前の版は、イメージのビルドに使う Dockerfile を `wslc\Dockerfile`、`extra_model_paths.yaml` を `Config\` に置いていた。いまはどちらも `%LOCALAPPDATA%\LatentStudio\` 配下に移した。古い `wslc\Dockerfile` はアプリの起動時に消す（`wslc` フォルダはほかに何もなければ消す）。

### `%LOCALAPPDATA%\LatentStudio\` の中身

#### 設定（アプリが管理するもの）

| パス | 中身 |
|---|---|
| `backend.json` | バックエンドの設定（モデルフォルダ（既定のときは空）、ポート、PyTorch の種類、ComfyUI のバージョンなど）とセットアップの状態 |
| `output.json` | output フォルダを変えたときの場所（既定のときは空） |
| `gallery\` | お気に入り（`favorites.json`）、ファイル名とフォルダの書式（`settings.json`） |
| `models\` | モデル画面の設定（`settings.json`）、手入力の情報（`user.json`） |
| `config\extra_model_paths.yaml` | ComfyUI に `/models` のサブフォルダを伝えるファイル（ComfyUI の起動のたびにアプリが書く） |
| `.window-state.json` | ウィンドウの大きさ・位置・最大化（終了時に保存し、次の起動で戻す。tauri-plugin-window-state） |

#### 作り直せるもの・実行環境

| パス | 中身 |
|---|---|
| `gallery\` | ギャラリーの索引（`index.json`。各画像のパラメータを読んだ結果）、サムネイル（`thumbs\*.thumb`。エクスプローラーでプレビューされないよう拡張子を `.thumb` にした JPEG）。Images 画面の設定の「Clear cache」で削除できる |
| `models\` | モデルの索引（`index.json`。ファイルのハッシュ）、Civitai で見つからなかったモデルやプレビュー画像がないモデルのフォールバック記録（`civitai\`） |
| `wslc\session\` | wslc のセッション `latent-studio` のディスク（VHD）。イメージ、ボリューム、ビルドのキャッシュが入る。バックエンドの「Uninstall」で消える。**消すとセットアップのやり直しになる** |
| `wslc\sdk\` | WSL Containers SDK（`wslcsdk.dll`、MIT ライセンス。`NOTICE.txt` を同梱）。アプリに埋め込んであり、セッションを作るときにここに書き出して読み込む |
| `wslc-build\` | イメージのビルド中だけ置く Dockerfile（ビルドが終わると消す） |
| `EBWebView\` | WebView2 のデータ（画面の localStorage を含む） |

- キャッシュ（`gallery\`、`models\` の索引・サムネイル）を消しても、次に開いたときに作り直す（`<モデル名>.preview.png` に埋め込まれた Civitai の情報とハッシュはそのまま残る）。
- 以前の版は、設定ファイルを `%APPDATA%\LatentStudio\` に、`extra_model_paths.yaml` を `ドキュメント\LatentStudio\Config\` に置いていた。自動移行は行わない（必要なファイルは手動で移動する）。

## wslc のセッション

wslc はイメージ、コンテナ、ボリュームをセッションごとに持つ。セッションごとに VM とディスク（VHD）が別になる。`--session` を付けずに `wslc` を実行すると、利用者の既定のセッション（`wslc-cli-<ユーザー名>`、管理者として実行したときは `wslc-cli-admin-<ユーザー名>`）が使われる。

- アプリは自分専用のセッション `latent-studio` を作り、バックエンドのすべての wslc コマンドに `--session latent-studio` を付ける。利用者が自分で使う wslc（既定のセッション）のイメージ、コンテナ、ボリュームには触れない。
- wslc の CLI は、すでにあるセッションを `--session` で開けるだけで、名前付きのセッションを作れない。そのため、セッションは WSL Containers SDK（`wslcsdk.dll`。nuget.org の `Microsoft.WSL.Containers` 3.1.0。ビルド時に `scripts/fetch-wslcsdk.mjs` が SHA-256 を確かめて取得し、アプリに埋め込む）の `WslcCreateSession` で作る。
- セッションの設定は、wslc の既定のセッションに合わせた：CPU はすべての論理プロセッサ、メモリは搭載量の半分、ディスクは最大 1 TB（使った分だけ大きくなる）、GPU を使う。ディスクは `%LOCALAPPDATA%\LatentStudio\wslc\session\`。
- セッションは、それを開いているプロセスがある間だけ続く（SDK で作るセッションは永続しない）。アプリは最初の wslc の操作（セットアップ、起動、容量の確認など）でセッションを作り、終了時に閉じる。中で何も動いていない間は、wslc が VM を止める。ディスクの中身（イメージ、ボリューム）は残るので、次にセッションを作ったときにそのまま使える。
- 「ComfyUI を動かしたまま終了」したときは、ComfyUI を動かしている `wslc run` のプロセスがセッションを開いたままにする。次にアプリを起動したとき、同じ名前のセッションがあれば（作成が「すでにある」で失敗したら）それをそのまま使う。
- セッション名はマシン全体で共通（ほかの Windows ユーザーからも名前が見える）。ほかのユーザーが同じ名前のセッションを開いていると、アプリはセッションを使えない（エラーで知らせる）。
- 以前の版は既定のセッションにインストールしていた。その状態でこの版を起動するとセットアップが必要になり、新しいセッションへのセットアップが成功した後に、既定のセッションからこのアプリのもの（名前が `latent-studio-` で始まるコンテナとボリューム、ラベル `latent-studio=comfyui` のイメージ）を消す。セットアップをせずに「Uninstall」したときも同じものを消す。

## wslc 側（セッション latent-studio の中）に置かれるもの

| 名前 | コンテナ内 | 中身 |
|---|---|---|
| イメージ `latent-studio-comfyui:<タグ>` | | `nvidia/cuda:13.0.0-base-ubuntu24.04` に git、Python、ビルドツール。タグは Dockerfile の内容のハッシュ。`/root/.cache` は `/app/.cache` へのシンボリックリンク |
| ボリューム `latent-studio-app` | `/app` | ComfyUI のソース、`custom_nodes`、`input`（アップロードした入力画像）、`user`、`.cache`（カスタムノードがダウンロードするファイル。Hugging Face のキャッシュなど） |
| ボリューム `latent-studio-venv-<タグ>-<cu130 など>` | `/venv` | Python の venv（PyTorch、ComfyUI とカスタムノードの依存） |
| ボリューム `latent-studio-pipcache` | `/pipcache` | セットアップ中の pip と uv のキャッシュ。セットアップが終わると（失敗・中止でも）削除 |
| コンテナ `latent-studio-comfyui` | | 起動中だけ存在する（`--rm` で起動するので、停止すると消える） |
| コンテナ `latent-studio-setup` | | セットアップ中だけ存在する |
| コンテナ `latent-studio-storage` | | 容量の確認と削除の間だけ存在する |

- ComfyUI のソースは Windows のフォルダには置かない。
- 以前の版は `~/.cache` を別のボリューム `latent-studio-cache` にしていた。いまは app ボリュームの `.cache` にまとめた（イメージが変わるので、セットアップのやり直しが必要）。古いボリュームは「Uninstall」と、既定のセッションからの移行のときに消す。
- 土台のイメージ `nvidia/cuda:13.0.0-base-ubuntu24.04` はビルドのときに取得し、セットアップの成功後にタグを外す（レイヤーは上のイメージが使うので残る）。
- ビルドのキャッシュ（セッションの VM の中の BuildKit のキャッシュ）は、セットアップの成功後に `wslc --session latent-studio system session run /usr/bin/docker builder prune -a -f` で消す。wslc には `builder prune` がないため、VM の中の Docker を使う（アプリ専用のセッションなので、ほかのビルドのキャッシュは消さない）。以前の版の `builder prune -f` は wslc にないコマンドで、消せていなかった。
- イメージの中身：apt のキャッシュと一覧、`/tmp`、`/root/.cache` はビルドの中で消している。ほかに大きな無駄はない（Docker で確認した範囲：`/var/cache` 1.6 MB、`/usr/share/doc` 6.7 MB）。
- セットアップが失敗・中止したときは、新しく作り始めた venv のボリュームも消す（インストール済みの venv とイメージは残す）。
- バックエンドの画面（タイトルバーの歯車）の「Uninstall」で、セッションを閉じてそのディスク（`wslc\session\`）ごと消す（Windows 側の設定、モデル、生成画像は残る）。セッションがほかのプロセスに開かれていてディスクを消せないときは、上のイメージとボリュームを消す。

### 容量の確認と削除（バックエンドの画面の「Storage in WSL」）

「Show sizes」で、次のフォルダの大きさと、セッションのディスク（VHD）のファイルの大きさを表示する。ComfyUI が動いているときはそのコンテナの中で、止まっているときは一時的なコンテナ（`latent-studio-storage`）で `du` を実行する。

| 表示 | 場所 | 消せるか |
|---|---|---|
| ComfyUI volume | `/app` 全体（下の 3 つを含む） | いいえ |
| Download cache | `/app/.cache` | はい。必要になったときに再ダウンロードされる |
| Sent images | `/app/input/latent-studio` | はい。生成のたびに送り直すので影響はない |
| Preprocessor models | `/app/custom_nodes/comfyui_controlnet_aux/ckpts`（comfyui_controlnet_aux の既定の保存先） | はい。次に前処理を使うときに再ダウンロードされる（大きいので既定ではチェックしない） |
| Python packages | `/venv` | いいえ（「Uninstall」で消える） |

- 消すのは ComfyUI が止まっているときだけ（生成中の入力画像を消さないため）。チェックしたフォルダの中身を一時的なコンテナで消す（フォルダ自体は残す）。
- ほかのカスタムノード（Impact-Pack など）が上以外の場所にダウンロードするかは確認していない。そうしたファイルはこの操作では消えない。
- 消した分の空きはセッションのディスクの中で再利用される。VHD のファイルが小さくなるかは不明。

## モデルの置き場所

- 既定は `ドキュメント\LatentStudio\Models`（`%USERPROFILE%\Documents\LatentStudio\Models`。ドキュメントを OneDrive などに移しているときはその場所）。アプリの起動時と ComfyUI の起動時に、下のサブフォルダがなければ作る。
- 設定（タイトルバーの ⋮ →「Settings...」、または Models 画面の「Change」）でほかのフォルダに変えられる。変えたフォルダにはサブフォルダを作らない（存在しないと ComfyUI を起動できない）。コンテナ内では `/models` に見える。ComfyUI の起動のたびにマウントするので、変えた後は ComfyUI の再起動だけでよい（セットアップのやり直しは不要）。
- フォルダの構成は ComfyUI の models フォルダの構成だけ（Stability Matrix の構成は扱わない）。

| 種類 | フォルダ |
|---|---|
| Checkpoint | `checkpoints` |
| LoRA | `loras` |
| VAE | `vae` |
| Embedding | `embeddings` |
| アップスケーラー | `upscale_models` |
| ControlNet | `controlnet`、`t2i_adapter` |
| IPAdapter | `ipadapter` |
| CLIP Vision | `clip_vision` |
| FaceDetailer の検出モデル | `ultralytics\bbox`、`ultralytics\segm` |
| SAM | `sams` |
| その他 | `diffusers`、`text_encoders`（`clip`）、`vae_approx`、`gligen`、`hypernetworks`、`diffusion_models`（`unet`）、`style_models`、`configs`、`latent_upscale_models`、`photomaker`、`model_patches`、`layer_model` |

- 自動でダウンロードされるモデル：LayerDiffuse のモデルと、ControlNet の前処理（controlnet_aux）のモデル。初回の使用時に Hugging Face から、ボリュームの中（`/app` の下）に入る。`layer_model` もモデルフォルダに登録しているが、LayerDiffuse がどちらにダウンロードするかは未確認。
- モデルの隣にある Stability Matrix の情報ファイル（`.cm-info.json`）とプレビュー画像は、モデルフォルダから読む。Civitai から取得したメインのサムネイルとメタ情報は、モデルと同じフォルダに `<モデル名>.preview.png` として 1 ファイルで保存する（メタ情報は PNG のテキストチャンク `latent-studio-model` に埋め込む）。Civitai で見つからなかったモデルやプレビュー画像がない場合のみ `%LOCALAPPDATA%\LatentStudio\models\civitai\` に記録する。

## 生成画像の置き場所

- output フォルダ：既定は `ドキュメント\LatentStudio\Image`。Images 画面はこのフォルダとその中のフォルダを表示する。新しい画像の入るフォルダは Images 画面の設定の「Folder for new images」で決め、既定は `Output`（`Image\Output`）。`Output/{date}` にすると日付ごとのフォルダになる。Images 画面の設定（歯車のボタン）の「Output folder」で、ピクチャやドキュメントなどほかのフォルダに変えられる（ドライブのルートは不可）。変えた後の新しい画像だけが新しいフォルダに入り、保存済みの画像は元のフォルダに残る（ギャラリーに出したいときは自分で移す）。お気に入りはフォルダ内のパスで覚えているので、同じ構成で移せば引き継がれる。
- このアプリが起動した ComfyUI（wslc）：ComfyUI がコンテナ内の `/app/output/<フォルダの書式（既定は Output）>/img_*.png` に保存する。これは Windows の output フォルダそのもの（ComfyUI の起動時にマウントする）。output フォルダを変えたときは ComfyUI の再起動が必要で、設定画面に「Restart ComfyUI」が出る（セットアップのやり直しは不要）。アプリはそのファイルに A1111 形式のパラメータを書き足し、設定したファイル名に変える（コピーは作らない）。
- 別の ComfyUI に接続した場合：その ComfyUI の output と、このアプリの output フォルダの 2 か所に残る（アプリは ComfyUI から受け取った画像を自分の output フォルダに 1 回だけ書く）。
- output フォルダにあるほかの画像（ComfyUI の画面で生成したものなど）もギャラリーに表示する。
- i2i、ControlNet、IPAdapter の入力画像：ComfyUI の input にアップロードする（wslc ではボリューム内の `/app/input/latent-studio`。Windows のフォルダには出ない）。ギャラリーの画像を使うときは、アップロードせずに output のファイルを直接参照する。

## 通信と起動の流れ

1. アプリの起動時（「Start with the app」が有効なとき）に、セッション `latent-studio` を作り（なければ）、`wslc --session latent-studio run --rm --name latent-studio-comfyui --gpus all -p 127.0.0.1:<ポート>:8188 -v ... latent-studio-comfyui:<タグ> /venv/bin/python main.py ...` でコンテナを起動する。
2. `/system_stats` が応答したら準備完了として接続する。
3. 生成時は、アプリがワークフローを ComfyUI の `/prompt` に送り、進捗とプレビューを WebSocket で受け取る。通信は Rust 側で中継し、接続先はループバック（127.0.0.1 など）に限る。
4. アプリの終了時に `wslc --session latent-studio stop` でコンテナを止め、セッションを閉じる（コンテナは消える。イメージとボリュームはセッションのディスクに残るので、次回はすぐ起動できる）。
