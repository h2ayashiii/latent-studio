# 段階 4：モデル管理（実装済み・Windows 実機での確認は未）

- モデルフォルダの走査、種類ごとの一覧、サムネイル、メタデータ（ファイル横の JSON など）の表示と検索。
- 必要ならモデルのハッシュからの情報取得（外部 API を使うかは別途判断）。→ Civitai の API を使う。
- 実装：`src-tauri/src/models/`（`scan.rs` 走査とハッシュ、`info.rs` 情報ファイルの読み取り、`civitai.rs` Civitai の API、`store.rs` 保存とサムネイル、`mod.rs` コマンド）、`src/lib/models.ts`（一覧の型、検索・絞り込み）、`src/components/ModelBrowser.tsx`（モデル画面）。

## 内容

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

## Civitai への接続に必要なもの

- 公開モデルの情報の取得（by-hash、models）とプレビュー画像の取得には、Civitai のアカウントも API キーも不要（実際の Civitai で確認済み）。アプリの設定で API キーを入力した場合だけ `Authorization: Bearer` で送る（ログインしないと見えないモデル用。キーは Civitai のアカウント設定で作る）。
- 接続先：`civitai.com`（API）、`image.civitai.com`（画像）、`blobs-b2.civitai.com`（画像のリダイレクト先）。利用者の PC で通信を制限している場合はこの 3 つを許可する。
- 応答の知らない項目や欠けた項目は無視する。

## 確認済み（エージェントの環境、Linux）

- 単体テスト：SM 形式・ComfyUI 形式の走査と情報ファイル・プレビューの検出、SHA256、Civitai の応答と `.cm-info.json` の読み取り、保存、サムネイルの縮小。
- 模擬の Civitai サーバーを使ったテスト：ハッシュの計算、見つかる場合と見つからない場合、API キーの送信、プレビュー画像の取得とサムネイル、問い合わせ済みのファイルの省略、`.cm-info.json` の SHA256 の利用、モデルフォルダの外のパスを拒否すること。
- 画面：ブラウザで Tauri の API を模擬して、一覧、種類と検索での絞り込み、詳細、説明の表示（スクリプトのタグは除く）、LoRA のプロンプトへの追加、Checkpoint の設定、Civitai の問い合わせ結果の通知。
- Windows 向けの型チェック。
- 実際の Civitai（`LATENT_STUDIO_REAL_CIVITAI=1 cargo test --lib real_civitai -- --ignored`）：Detail Tweaker XL の SHA256 で、API キーなしでモデル名・バージョン・種類・ベースモデル・Civitai のページの URL が取れること、モデルの API からタグと作者が取れること、縮小版のプレビュー画像（約 46 KB）の取得とサムネイルの作成、未登録のハッシュが「見つからない」になること。

## 未確認

- Civitai のレート制限にかかったときの挙動（多数のモデルを一度に問い合わせた場合）。
- Windows 実機での動作（大きなモデルファイルのハッシュの速さ、フォルダで表示、Civitai のページを開く）。
- 数千ファイル規模での一覧の速さ（サムネイルは表示された分だけ読み込む）。
