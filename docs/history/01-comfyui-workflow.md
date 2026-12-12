# 段階 1：ComfyUI との通信とワークフローの組み立て（実装済み・Windows 実機での生成は未確認）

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
