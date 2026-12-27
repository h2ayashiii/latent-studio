# 機能

v0.1.0 の時点でできることをまとめたもの。

## 生成画面

- 列の構成：左端のプロジェクトのタブ（縦、ドラッグ＆ドロップで並び替え可）、Config・Prompt（2 列をまたいだ下に Generate）、Image Output、Gallery
- タブの下の「+」で Text to Image / Image to Image のプロジェクトを追加します。プロジェクトが多いときはタブが縮みます（スクロールしません）
- 生成結果の画像はマウスホイールで拡大できます（ドラッグで移動、ダブルクリックで戻す）。拡大表示中に矢印キーで移動すると、移動先の画像へ切り替わります
- PNG などの画像をドロップすると、その画像のパラメータ（シードやサンプラー等を含む）をいまのプロジェクトに使います
- Generate 欄では、左側にバッチ設定（Batch Size・Batches）、右側に固定幅の Generate Image / Cancel ボタンと全ステップ実行ボタン、Queue ボタン（待機件数バッジ付き）を配置しています
- 生成・全ステップ実行・キャンセルはプロジェクトごとに管理され、あるプロジェクトの生成中に別のプロジェクトへ切り替えて Generate Image または全ステップ実行ボタンを押すと、キューに追加されて順番に実行されます（待機中のプロジェクトは Cancel (#N) でキューから取り消せます）
- Config の Sampler / Scheduler 一覧は表記（スペース区切り・大文字小文字）を統一し、アルファベット昇順（A→Z）で表示します
- Width / Height の Presets では、現在のサイズをユーザー定義プリセット（`User` 表示）として追加・削除できます
- Seed は既定で生成ごとにランダム化され、ランダム化ボタン右隣のロックボタンをオンにしたときだけ固定になります
- Ctrl+Enter で表示中プロジェクトの生成（またはキュー投入）、実行中・待機中はそのプロジェクトの停止・取り消しを行います

## ComfyUI への接続と生成

- 起動時に `http://127.0.0.1:8188` へ自動で接続を試みます。接続先はタイトルバーの接続状態の表示から変更できます
- Config の Model 欄は `All-in-One (SD15 / SDXL)` と `Split (FLUX / Anima)` をまとめて選択でき、選んだモデルに応じて方式と Text Enc. / VAE の扱いを自動で切り替えます
  - `All-in-One (SD15 / SDXL)`：Checkpoint モデル、Text Enc.・VAE（既定は `Default (from model)`、外部ファイルへの差し替え可）、CLIP Skip、各種サンプラー・スケジューラー、ステップ数、CFG、サイズ、シード、バッチ、i2i の入力画像と Denoise、HiresFix、Upscaler、Refiner
  - `Split (FLUX / Anima)`（Anima / Krea 2 / MOSS-Image など単一 Text Encoder モデル）：`UNETLoader`（拡散モデル・精度）、`CLIPLoader`（Text Encoder・TE Type・デバイス選択）、`VAELoader`（外部 VAE）を使用（`Default (from model)` を非表示にして選択必須化）、`LoraLoaderModelOnly`（モデル側 LoRA 適用、CLIP Skip 非使用）
- 生成中は進捗と（ComfyUI 側で有効なら）プレビューを表示し、キャンセルできます
- 未接続のときは Generate Image が**ダミー**の画像を出します
- モデル・拡散モデル・Text Encoder・VAE・アップスケールモデル・検出モデル・サンプラー・スケジューラーの一覧は、接続中は ComfyUI から取得します（未接続のときはファイル一覧を空欄表示）
- Generate 欄の Queue でアプリ側のプロジェクトキュー（実行中・待機中のプロジェクトと全ステップ実行）および ComfyUI のキューの確認・削除、タイトルバーの Help で構文とキー操作を表示します

## Addons と Steps

- Addons：FreeU（All-in-One: SD15 / SDXL）、Kohya Deep Shrink（`PatchModelAddDownscale`、All-in-One: SD15 / SDXL）、RescaleCFG、CFGZeroStar、Flow Shift（`ModelSamplingAuraFlow`）、PAG（All-in-One: SD15 / SDXL）、SAG（All-in-One: SD15 / SDXL）、ControlNet（前処理付き、複数可、All-in-One: SD15 / SDXL）、IPAdapter（複数可、All-in-One: SD15 / SDXL）、LayerDiffuse（透過 PNG、All-in-One: SD15 / SDXL）
- ステップ：HiresFix、Upscaler、FaceDetailer、Refiner（All-in-One: SD15 / SDXL）。HiresFix の Latent の拡大方法を選べます（Split (FLUX / Anima) ではアップスケールモデルの使用を推奨）
- 追加の機能のため、セットアップで次のカスタムノードを GitHub から入れます（アプリには含みません。ライセンスは各リポジトリのもの）：comfyui_controlnet_aux、ComfyUI_IPAdapter_plus、ComfyUI-Impact-Pack、ComfyUI-Impact-Subpack、ComfyUI-layerdiffuse
- ControlNet・IPAdapter・検出モデル（`ultralytics/bbox/face_yolov8m.pt` など）はモデルフォルダに置いてください

## プロンプト

- `<lora:名前:強さ>` で LoRA を使えます
- `<embedding:名前>` で埋め込みを使えます（`<embedding:名前:1.2>` で強さを付けられます。送るときに ComfyUI の `embedding:名前` に直します。これまでの `embedding:名前` もそのまま使えます）
- `<wildcard:名前>` でワイルドカード（`ドキュメント\LatentStudio\Wildcards\名前.txt` の 1 行をシードで選ぶ。`__名前__` もそのまま使えます）、`{a|b}` で選択肢が使えます
- `#` または `//` で始まる行はコメントです
- 外部のファイルを読むものは `<種類:名前>` にそろえています（LoRA・埋め込み・ワイルドカードの 3 つ）
- 構文は色分けして表示します
- `(...)` の中にカーソルがあるときに `Ctrl + ↑` / `Ctrl + ↓` で強調倍率を 0.1 ずつ増減できます（`1.0` のときは `:1` を省き、`(word:0.9)` ⇄ `(word)` ⇄ `(word:1.1)` のように切り替わります）
- プロンプト欄の Styles でよく使う文をスタイルとして保存・適用できます

### 入力補完

- `<` と 1 文字（`<l`、`<e`、`<w`）で、種類（`<lora:`、`<embedding:`、`<wildcard:`）の候補を出します
- `<lora:`・`<embedding:`・`<wildcard:` の後は、それぞれの一覧から名前の候補を出します。LoRA と埋め込みは ComfyUI の一覧、ワイルドカードは `Wildcards` フォルダのファイル名です。選ぶと最後の `>` まで入ります（LoRA は強さ `1` も入り、`<lora:名前:1>` になります）
- 3 文字以上入力すると、タグの CSV から単語の候補を出します（下の「単語の候補（Tags フォルダ）」）
- 候補は ↑ / ↓ で選び、Enter / Tab で挿入、Esc で閉じます。日本語の変換中は出しません
- ComfyUI に未接続でも、種類・ワイルドカード・単語の候補は出ます（LoRA と埋め込みの名前は ComfyUI の一覧が要ります）

### 単語の候補（Tags フォルダ）

- `ドキュメント\LatentStudio\Tags\` に CSV を置くと、プロンプトの単語の候補に使います（Danbooru や e621 のタグの一覧など、利用者が自分でダウンロードして置きます。アプリには同梱しません）。プロンプト欄を初めて触ったときに読み込みます。置いた後は、プロンプト欄の「…」メニューの「Reload tags」で読み直せます（「Open tags folder」でフォルダを開けます）
- 列は `tag,count,aliases` です。1 行目の見出し（`tag,count,aliases`）は付けても付けなくても構いません。`aliases` は別名をカンマで区切って 1 つの欄に入れます（カンマを含むので `"` で囲みます）
  ```csv
  tag,count,aliases
  blue_eyes,1500000,"aqua_eyes,blue_eye"
  hatsune_miku_(vocaloid),200000,"miku,初音ミク"
  ```
- この形式でない CSV は読み込まずに飛ばします（例：`tag,category,count,aliases` の 4 列の tagcomplete 形式、WD Tagger の `selected_tags.csv`）。飛ばしたファイルは「…」メニューの表示で分かります
- 複数のファイルは 1 つにまとめます（同じタグは `count` の大きいほう、別名は足す）。読み込むのは `count` の多い上位 30 万タグまでです
- 3 文字以上で、タグの先頭が一致するもの → 単語の途中（`_` の後）が一致するもの → 別名が一致するもの、の順に、それぞれ `count` の多い順に最大 30 件出します。入力は `blue eyes` のようにスペースでも `blue_eyes` でも探せます。カンマ・括弧・改行などの区切り記号や、`.`・`!`・`?`・`/` などの「記号＋スペース」の後に続く単語でも発動します
- 選ぶと、`_` はスペースに直して入れます（`blue_eyes` → `blue eyes`）。`(` と `)` は ComfyUI で強調と取られないように `\(` `\)` にします

## 生成画像（Gallery 欄と Images 画面）

### 置き場所

- ComfyUI の output フォルダがそのままギャラリーです。既定は `ドキュメント\LatentStudio\Image` で、新しい画像は `Image\Output` に入ります。右上の設定（歯車 → Images タブ）で変えられます
- アプリは画像をコピーしません
- ファイル名とフォルダは右上の設定（歯車 → Images タブ）で `{date}_{time}_{seed}` のような書式で決められます（変数はシード、モデルハッシュ、日付、時刻、プロンプト、モデル名、幅、高さ）
- output フォルダの変更は自動で検知します

### パラメータ

- 生成時のパラメータを PNG に埋め込みます。PNG には A1111 形式の `parameters` も書くので、他のツールや Civitai も読めます
- 他のツールの画像（PNG、JPEG・WebP の EXIF）や ComfyUI のグラフだけの画像からもパラメータを読み取ります

### Gallery 欄（生成画面）

- `Output` の画像を表示します
- Config や Prompt にドラッグすると、その画像のパラメータを使います
- クリックで画像をポップアップで表示します（ホイールで拡大）

### Images 画面（タイトルバー左の「Images」）

- 開いたときは既定で「Generated Images」（`Output` フォルダ）を表示します
- 左のサイドバーは上部にビュー（Generated Images / Favorite Images / All Images）、区切り線の下に「Folders」（`LatentStudio\Image` をルートとし、`Output` とユーザー作成フォルダを表示）を配置しています
- 「Folders」横の「+」でフォルダを作成でき、ユーザー作成フォルダは右クリックから名前変更・削除（確認ダイアログ付き、ごみ箱へ移動）・サブフォルダ作成・エクスプローラーで開くことができます。`Output` フォルダの右クリックからはフォルダの中身をまとめてごみ箱へ移すこともできます
- 画像一覧の余白をマウスドラッグして矩形範囲で複数選択でき、選択した画像をサイドバーのフォルダや「Generated Images」にドラッグすると移動します
- 検索（プロンプト、モデル、シード、ファイル名）、フィルター（Information / Model の区分付き）、並び替え（日付・ファイルサイズ・Steps・CFG の昇順/降順）、パラメータの呼び戻し、Image to Image への送信、フォルダで表示、削除（確認ダイアログ付き、ごみ箱へ移動）、お気に入り、名前の一括変更に対応しています
- 右の詳細パネルの下部に操作ボタンをまとめて配置しており、1 枚選択時の右クリックメニューと同じ操作ができます
- ダブルクリックで画像をポップアップで表示します（ホイールで拡大）
- 右上の設定（歯車 → Images タブ）の「Clear cache」で、ギャラリーの索引（`index.json`）とサムネイルキャッシュ（`thumbs\`。古い `.jpg` も含む）をまとめて削除できます（設定やお気に入りは残ります）

### 右クリックのメニュー

- パラメータの呼び戻しなどの操作
- 元の画像の保存（「Save image as...」。ファイル名はフォルダを含まない元の名前）
- 画像・プロンプト・シードのコピー

## モデル（タイトルバー左の「Models」）

- モデルフォルダのモデルを種類ごとに一覧・検索できます。フィルター（Base model / Kind / Information の区分付き）と並び替え（名前・ファイルサイズ・更新日時の昇順/降順）に対応しています
- Stability Matrix の `.cm-info.json` があればその情報を使い、なければ「Get info from Civitai」でファイルのハッシュから Civitai の情報とメインのサムネイル 1 枚を取得します（アカウント不要）。取得したサムネイルと Civitai のメタ情報は、モデルと同じフォルダの `<モデル名>.preview.png` に 1 ファイルとして保存します（メタ情報は PNG のテキストチャンクに埋め込みます）
- モデルカードの右クリックメニューおよび右の詳細パネル下部のボタンから、モデルの使用、Civitai 情報の取得・更新、ハッシュ計算、手入力情報の編集、Civitai ページを開く、フォルダで表示、ファイル名の変更（サイドカーのプレビューや情報ファイルも追従）、削除（確認ダイアログ付き、ごみ箱へ移動）ができます
- 名前・トリガーワード・メモを手で編集できます（アプリのデータフォルダの `models/user.json`）
- モデルフォルダの場所や Civitai の設定（API キー、NSFW プレビュー）は、右上の設定（歯車 → Models タブ）にあります。モデルフォルダの変更は自動で検知します

## バックエンド（ComfyUI を wslc で動かす）

ComfyUI を WSL Containers（wslc）で動かします。前提は README の「動作環境」、構成とファイルの置き場所は [architecture.md](architecture.md) にあります。

### タイトルバーのボタン

- バックエンドのボタン：未インストールなら「Install backend」（設定の Backend タブを開きます）、停止中なら「Start backend」です。起動中は右の電源ボタンで止めます
- ComfyUI の接続のボタンも同じ形で、未接続時は「Connect ComfyUI」で接続、接続中は右の電源ボタンで切断します
- 右上の歯車ボタンから設定画面（Settings）を開きます

### 設定（右上の歯車ボタン）

タブで 4 つに分かれています（ブラウザ実行時は ComfyUI・Images の 2 タブ）：

- **ComfyUI**：接続先アドレス・接続／切断・モデル一覧の再読み込み、および WSL での起動設定（ポート、GPU の使用、アプリと同時に起動、追加の引数）
- **Models**：モデルフォルダの変更・既定へ戻す・フォルダを開く、Civitai の API キーと NSFW プレビュー設定
- **Images**：output フォルダの変更・既定へ戻す、保存時のファイル名・フォルダの書式、ギャラリーキャッシュの削除（「Clear cache」）
- **Backend**：必要なもの（Windows、WSL、wslc、NVIDIA GPU、PyTorch の種類とドライバ、空き容量）のチェック、PyTorch・ComfyUI バージョンの選択、インストール・再セットアップ・アンインストール、WSL の中の容量の確認と削除（「Storage in WSL」）、ログ

### 終了時の動作

- ComfyUI が動いたままウィンドウを閉じると、止めてから終了するか、取り消すか、動かしたまま終了するかを聞きます（動かしたままのものは次の起動時に引き継ぎます）

### 自分で起動した ComfyUI を使う場合

- 右上の設定（歯車 → ComfyUI タブ）から、自分で起動した ComfyUI に接続できます。Stability Matrix フォークの「ComfyUI (WSL Container)」なども `127.0.0.1:8188` で使えます
- その場合は同じ ComfyUI タブの「Start with the app」を外し、ポートが重ならないようにしてください

## アプリ全般

- ウィンドウの大きさ・位置・最大化を覚えて、次の起動で戻します
- 二重起動を防ぎます（2 つ目を起動すると、起動中のアプリのウィンドウを前に出します）

## 未対応

- Inpainting
