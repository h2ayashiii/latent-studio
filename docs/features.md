# 機能

v0.1.0 の時点でできることをまとめたもの。

## 生成画面

- 列の構成：左端のプロジェクトのタブ（縦）、Config、Prompt、Image Output（下に Generate）、Gallery
- タブの下の「+」で Text to Image / Image to Image のプロジェクトを追加します。プロジェクトが多いときはタブが縮みます（スクロールしません）
- 生成結果の画像はマウスホイールで拡大できます（ドラッグで移動、ダブルクリックで戻す）
- PNG などの画像をドロップすると、その画像のパラメータをいまのプロジェクトに使います
- Generate の横のボタンで、Config の Steps をすべてオンにして 1 回生成します（表示中の画像のシードを使い、設定は変えません）
- Ctrl+Enter で生成、生成中は停止します

## ComfyUI への接続と生成

- 起動時に `http://127.0.0.1:8188` へ自動で接続を試みます。接続先はタイトルバーの接続状態の表示（または右上のメニュー）から変更できます
- 接続中は ComfyUI で生成します：モデル、VAE、CLIP Skip、サンプラー、スケジューラー、ステップ数、CFG、サイズ、シード、バッチ、i2i の入力画像と Denoise、HiresFix、Upscaler
- 生成中は進捗と（ComfyUI 側で有効なら）プレビューを表示し、キャンセルできます
- 未接続のときは Generate Image が**ダミー**の画像を出します
- モデル・VAE・アップスケールモデル・サンプラー・スケジューラーの一覧は、接続中は ComfyUI から取得します（未接続のときはサンプルの値）
- タイトルバーの Queue で ComfyUI のキューの確認・削除、Help で構文とキー操作を表示します

## Addons と Steps

- Addons：FreeU、RescaleCFG、PAG、SAG、ControlNet（前処理付き、複数可）、IPAdapter（複数可）、LayerDiffuse（透過 PNG）
- ステップ：HiresFix、Upscaler、FaceDetailer、Refiner。HiresFix の Latent の拡大方法を選べます
- 追加の機能のため、セットアップで次のカスタムノードを GitHub から入れます（アプリには含みません。ライセンスは各リポジトリのもの）：comfyui_controlnet_aux、ComfyUI_IPAdapter_plus、ComfyUI-Impact-Pack、ComfyUI-Impact-Subpack、ComfyUI-layerdiffuse
- ControlNet・IPAdapter・検出モデル（`ultralytics/bbox/face_yolov8m.pt` など）はモデルフォルダに置いてください

## プロンプト

- `<lora:名前:強さ>` で LoRA を使えます
- `<embedding:名前>` で埋め込みを使えます（`<embedding:名前:1.2>` で強さを付けられます。送るときに ComfyUI の `embedding:名前` に直します。これまでの `embedding:名前` もそのまま使えます）
- `<wildcard:名前>` でワイルドカード（`<アプリのデータフォルダ>/wildcards/名前.txt` の 1 行をシードで選ぶ。`__名前__` もそのまま使えます）、`{a|b}` で選択肢が使えます
- `#` または `//` で始まる行はコメントです
- 外部のファイルを読むものは `<種類:名前>` にそろえています（LoRA・埋め込み・ワイルドカードの 3 つ）
- 構文は色分けして表示します
- プロンプト欄の Styles でよく使う文をスタイルとして保存・適用できます

### 入力補完

- `<` と 1 文字（`<l`、`<e`、`<w`）で、種類（`<lora:`、`<embedding:`、`<wildcard:`）の候補を出します
- `<lora:`・`<embedding:`・`<wildcard:` の後は、それぞれの一覧から名前の候補を出します。LoRA と埋め込みは ComfyUI の一覧、ワイルドカードは `wildcards` フォルダのファイル名です。選ぶと最後の `>` まで入ります（LoRA は強さ `1` も入り、`<lora:名前:1>` になります）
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
- 3 文字以上で、タグの先頭が一致するもの → 単語の途中（`_` の後）が一致するもの → 別名が一致するもの、の順に、それぞれ `count` の多い順に最大 30 件出します。入力は `blue eyes` のようにスペースでも `blue_eyes` でも探せます
- 選ぶと、`_` はスペースに直して入れます（`blue_eyes` → `blue eyes`）。`(` と `)` は ComfyUI で強調と取られないように `\(` `\)` にします

## 生成画像（Gallery 欄と Images 画面）

### 置き場所

- ComfyUI の output フォルダがそのままギャラリーです。既定は `ドキュメント\LatentStudio\Image` で、新しい画像は `Image\Output` に入ります。Images 画面の設定で変えられます
- アプリは画像をコピーしません
- ファイル名とフォルダは Images 画面の設定で `{date}_{time}_{seed}` のような書式で決められます（変数はシード、モデルハッシュ、日付、時刻、プロンプト、モデル名、幅、高さ）
- output フォルダの変更は自動で検知します

### パラメータ

- 生成時のパラメータを PNG に埋め込みます。PNG には A1111 形式の `parameters` も書くので、他のツールや Civitai も読めます
- 他のツールの画像（PNG、JPEG・WebP の EXIF）や ComfyUI のグラフだけの画像からもパラメータを読み取ります

### Gallery 欄（生成画面）

- `Output` の画像を表示します
- Config や Prompt にドラッグすると、その画像のパラメータを使います
- クリックで画像をポップアップで表示します（ホイールで拡大）

### Images 画面（タイトルバー左の「Images」）

- 一覧、検索（プロンプト、モデル、シード、ファイル名）、パラメータの呼び戻し、Image to Image への送信、フォルダで表示、削除（ごみ箱へ移動）ができます
- お気に入り、名前の一括変更に対応しています
- ダブルクリックで画像をポップアップで表示します（ホイールで拡大）
- 左の列にフォルダが出て、画像をドラッグするとそのフォルダに移ります（ファイルも移動します。「+」でフォルダを作れます）

### 右クリックのメニュー

- パラメータの呼び戻しなどの操作
- 元の画像の保存（「Save image as...」。ファイル名はフォルダを含まない元の名前）
- 画像・プロンプト・シードのコピー

## モデル（タイトルバー左の「Models」）

- モデルフォルダのモデルを種類ごとに一覧・検索できます
- Stability Matrix の `.cm-info.json` があればその情報を使い、なければ「Get info from Civitai」でファイルのハッシュから Civitai の情報とプレビュー画像を取得します（アカウント不要）。Civitai のプレビュー画像は複数枚表示します
- Checkpoint・VAE の設定、LoRA・Embedding のプロンプトへの追加もここからできます
- 名前・トリガーワード・メモを手で編集できます（アプリのデータフォルダの `models/user.json`）
- モデルフォルダの場所と変更は、Models 画面の設定（歯車）にあります。モデルフォルダの変更は自動で検知します

## バックエンド（ComfyUI を wslc で動かす）

ComfyUI を WSL Containers（wslc）で動かします。前提は README の「動作環境」、構成とファイルの置き場所は [architecture.md](architecture.md) にあります。

### タイトルバーのボタン

- バックエンドのボタン：左の歯車でインストール画面を開きます。中央は、未インストールなら「Install backend」、停止中なら「Start backend」です。起動中は右の電源のボタンで止めます
- ComfyUI の接続のボタンも同じ形で、歯車で接続の設定、中央で接続、電源で切断です

### インストール画面

- 必要なもの（Windows、WSL、wslc、NVIDIA GPU、PyTorch の種類とドライバ、空き容量）のチェック
- インストール、再セットアップ、アンインストール、ログ
- WSL の中の容量の確認と削除（「Storage in WSL」）

### 設定（⋮ →「Settings...」）

- モデルフォルダ、ポート、GPU の使用、アプリと同時に起動、追加の引数をいつでも変えられます

### 終了時の動作

- ComfyUI が動いたままウィンドウを閉じると、止めてから終了するか、取り消すか、動かしたまま終了するかを聞きます（動かしたままのものは次の起動時に引き継ぎます）

### 自分で起動した ComfyUI を使う場合

- タイトルバーの接続設定から、自分で起動した ComfyUI に接続できます。Stability Matrix フォークの「ComfyUI (WSL Container)」なども `127.0.0.1:8188` で使えます
- その場合は Settings の「Start with the app」を外し、ポートが重ならないようにしてください

## アプリ全般

- ウィンドウの大きさ・位置・最大化を覚えて、次の起動で戻します
- 二重起動を防ぎます（2 つ目を起動すると、起動中のアプリのウィンドウを前に出します）

## 未対応

- Inpainting
