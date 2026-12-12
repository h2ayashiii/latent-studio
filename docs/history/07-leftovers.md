# 段階 7：やり残しのうち、実機なしで作れるものの対応（実装済み・Windows 実機での確認は未）

- 当時の 5.1 のやり残し（いまは [#13](https://github.com/h2ayashiii/latent-studio/issues/13)）のうち、実機での確認や利用者の判断がなくても作れるものを実装した。

## 内容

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

## 確認済み（エージェントの環境、Linux）

- 単体テスト（TypeScript、68 件）：Refiner のグラフ（最初のステップ、他のステップの後、i2i、モデル未選択のエラー）、bislerp、ワイルドカードと選択肢、色分け、ファイル名・フォルダの書式、A1111 形式の書き出しと読み戻し、グラフからのパラメータ、モデルの手入力の情報。
- 単体テスト（Rust、45 件）：`parameters` の chunk の追加と置き換え、EXIF の読み取り、グラフからのパラメータ、お気に入りと名前の変更、設定の検証、手入力の情報の保存、タグの並べ替え。`cargo clippy` の警告なし。Windows 向けの `cargo check`。
- 実際の ComfyUI（CPU、ダミーのモデル）：Refiner（t2i、i2i）、bislerp、ワイルドカードを展開したグラフが `/prompt` の検証を通ること、キューの一覧の取得（`npm run test:integration`、カスタムノードを含めて 11 件）。
- 実際の ComfyUI の出力の PNG に `parameters` を加えても、元の chunk が残り、画像として読めること。Pillow で `parameters` を読めること（tEXt、iTXt）。Pillow で書いた JPEG・WebP の UserComment を読めること。

## 未確認

- [#13](https://github.com/h2ayashiii/latent-studio/issues/13) を参照。
