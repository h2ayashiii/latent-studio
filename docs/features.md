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
- `embedding:名前` で埋め込みを使えます
- `#` または `//` で始まる行はコメントです
- `<lora:` と `embedding:` の入力中は、ComfyUI の一覧から候補を出します（Enter / Tab で挿入）
- 構文は色分けして表示します
- `__名前__` でワイルドカード（`<アプリのデータフォルダ>/wildcards/名前.txt` の 1 行をシードで選ぶ）、`{a|b}` で選択肢が使えます
- プロンプト欄の Styles でよく使う文をスタイルとして保存・適用できます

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

- 開いたときは既定で「Generated Images」（`Output` フォルダ）を表示します
- 左のサイドバーは上部にビュー（Generated Images / Favorites / All Images）、区切り線の下に「Folders」（`LatentStudio\Image` をルートとし、`Output` とユーザー作成フォルダを表示）を配置しています
- 「Folders」横の「+」でフォルダを作成でき、ユーザー作成フォルダは右クリックから名前変更・削除（確認ダイアログ付き、ごみ箱へ移動）・サブフォルダ作成・エクスプローラーで開くことができます。`Output` フォルダの右クリックからはフォルダの中身をまとめてごみ箱へ移すこともできます
- 画像をサイドバーのフォルダや「Generated Images」にドラッグすると移動します
- 一覧、検索（プロンプト、モデル、シード、ファイル名）、パラメータの呼び戻し、Image to Image への送信、フォルダで表示、削除（ごみ箱へ移動）、お気に入り、名前の一括変更に対応しています
- ダブルクリックで画像をポップアップで表示します（ホイールで拡大）

### 右クリックのメニュー

- パラメータの呼び戻しなどの操作
- 元の画像の保存（「Save image as...」。ファイル名はフォルダを含まない元の名前）
- 画像・プロンプト・シードのコピー

## モデル（タイトルバー左の「Models」）

- モデルフォルダのモデルを種類ごとに一覧・検索できます
- Stability Matrix の `.cm-info.json` があればその情報を使い、なければ「Get info from Civitai」でファイルのハッシュから Civitai の情報とメインのサムネイル 1 枚を取得します（アカウント不要）。取得したサムネイルと Civitai のメタ情報は、モデルと同じフォルダの `<モデル名>.preview.png` に 1 ファイルとして保存します（メタ情報は PNG のテキストチャンクに埋め込みます）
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

- タグの入力補完
- Inpainting
