# 段階 2：プロンプトの機能（実装済み・Windows 実機での生成は未確認）

- `<lora:名前:強さ>` の解析と LoraLoader の連結、埋め込み（embedding）、コメント行。
- 入力補完（LoRA・埋め込みの名前、タグ）。タグは未対応（[#13](https://github.com/h2ayashiii/latent-studio/issues/13)）。
- 確認：解析の単体テスト、組み立てたグラフの検証。
- 実装：`src/lib/prompt/parse.ts`（解析、LoRA 名の解決）、`src/lib/prompt/completion.ts`（入力補完の候補）、`src/lib/comfy/workflow.ts`（LoraLoader の連結）、`src/components/PromptPanel.tsx`（補完の表示、LoRA の一覧表示、行の折り返し）。
- 構文：
  - `<lora:名前>`、`<lora:名前:強さ>`、`<lora:名前:モデルの強さ:CLIP の強さ>`。タグはテキストから取り除き、チェックポイントと CLIP Skip の間に LoraLoader を連結する
  - 名前は、ComfyUI の LoRA の一覧と照合する。完全一致 → 拡張子なし・大文字小文字・区切り文字（`\` と `/`）を無視した一致 → フォルダを省いたファイル名が 1 つだけ一致、の順。見つからない、または複数に一致するときは生成前にエラー
  - 否定プロンプトの LoRA は無視し、警告を出す
  - `#` または `//` で始まる行はコメントとして送らない
  - 埋め込みは ComfyUI の `embedding:名前`。一覧にない名前は警告（生成は止めない）
- 確認済み（ComfyUI 0.48.0、CPU、ダミーのモデルファイル）：
  - 解析・名前の解決・補完の単体テスト、LoRA の連結を含むグラフの単体テスト
  - LoRA をフォルダなしの名前で書いたグラフが、`/prompt` の検証を通ること（結合テスト）
  - 画面：`<lora:` と `embedding:` の入力で候補が出て、Enter / Tab で挿入できること。LoRA の一覧表示で、見つからない名前が赤く表示され、生成時にエラーになること。長い行の折り返しと行番号がずれないこと
- 未確認：Windows 上の Tauri アプリでの動作、実際の LoRA を使った生成。
