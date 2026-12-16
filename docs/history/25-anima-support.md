# 25: Anima 系モデル・単一 Text Encoder 拡散モデルへの対応と Addon 追加

## 実装した内容

1. **ComfyUI の Anima / 単一 Text Encoder 拡散モデル向けワークフロー構築と SD/SDXL の Text Encoder 差し替え対応**
   - `src/lib/comfy/workflow.ts`: `workflow === "anima"` 向けに、`CheckpointLoaderSimple` の代わりに `UNETLoader`（拡散モデル、`weight_dtype`）・`CLIPLoader`（Text Encoder、`type` 指定可、任意の `device`）・`VAELoader`（必須 VAE）を組み立てるようにした。
   - SD / SDXL モデルでも `textEncoder` を指定したときは `CLIPLoader`（`clipType` / `clipDevice` 指定可）で差し替え、`""`（`Default (from model)`）のときは checkpoint 内蔵 CLIP を使うようにした。
   - Anima 等の LoRA は `LoraLoaderModelOnly` でモデルにのみ適用し、クラッシュ原因となる `CLIPSetLastLayer`（CLIP Skip）を省略した。
   - Text to Image（`EmptyLatentImage`）と Image to Image（`LoadImage` → `ImageScale` → `VAEEncode`）の両方に対応した。
   - SD/SDXL 専用の Addons（FreeU / Kohya Deep Shrink / PAG / SAG / ControlNet / IPAdapter / LayerDiffuse）および Refiner ステップを互換性判定（`isAddonSupported`, `isStepSupported`）で保護し、非対応時は生成前に明示的なエラーを返すようにした。HiresFix で `Latent` 拡大が選ばれた場合は警告を出す。

2. **追加モデル不要な ComfyUI 標準ノードによる Addon 拡充**
   - **Flow Shift**（`ModelSamplingAuraFlow`）：Flow Matching 系モデル向けの timestep shift 調整を追加した。
   - **CFGZeroStar**（`CFGZeroStar`）：SD / SDXL と Anima 等の双方で利用できる CFG 安定化補正を追加した。
   - **Kohya Deep Shrink**（`PatchModelAddDownscale`）：SD / SDXL の高解像度生成で人物の分裂・重複を抑えるパッチを追加した（`src/types.ts`, `src/defaults.ts`, `src/lib/comfy/workflow.ts`, `src/components/ConfigPanel.tsx`）。

3. **Krea 2 / MOSS-Image 向け `CLIPLoader` `type` 拡張・自動推論**
   - `src/lib/useComfy.ts`, `src/lib/optionLists.ts`, `src/defaults.ts`: `CLIPLoader` の `type` 選択肢（`stable_diffusion`, `krea2`, `moss_image`, `qwen_image`, `lumina2`, `chroma`, `flux2` 等）を `/object_info` から取得して `CLIP_TYPES` ラベルと統合し、`inferClipType` によりモデル名や Text Encoder 名から自動設定されるようにした。
   - `src/defaults.ts`: `Option.group`、`er_sde` / `dpmpp_2m_sde_gpu` サンプラー、`qwen_image_vae.safetensors` を追加し、`SIZE_PRESETS` のグループ表記を `SDXL / Anima` に更新した。

4. **モデル先選びによる自動判別・動的 UI と Models 連携**
   - `src/components/Controls.tsx`, `src/components/ConfigPanel.tsx`, `src/styles/config.css`: `Select` に `<optgroup>` グループ表示を追加し、`Model` 欄から `SD / SDXL (Checkpoints)` と `Diffusion Models (Anima / Krea 2 / MOSS)` を統合選択して自動判別するようにした。
   - 選んだモデルに応じて第 1 層の `Text Enc.` と `VAE` の挙動を動的に切り替えるようにした（SD / SDXL 時は `Default (from model)` 既定・差し替え可、Anima / Krea 2 / MOSS 時は `Default (from model)` を除外して選択必須化）。
   - 歯車メニュー内に Anima 系向け `Precision` / `TE Type` / `TE Device`、SD/SDXL 向け `CLIP Skip`（および外部 Text Encoder 指定時の `TE Type` / `TE Device`）を配置した。
   - `src/components/modelMenu.ts`, `src/components/ModelBrowser.tsx`, `src/components/ConnectionDialog.tsx`, `src/App.tsx`: `diffusion_models` と `text_encoders` を Models タブからアクティブプロジェクトへ設定でき、`{model_hash}` 計算でも `diffusion_models` を参照するようにした。

5. **メタデータ抽出・詳細表示・テスト**
   - `src-tauri/src/gallery/meta.rs`, `src/lib/gallery/metadata.ts`, `src/components/imageBrowser/Details.tsx`: ComfyUI グラフから `workflow: "anima"`, `textEncoder`, `clipType`, `vae`, `weightDtype`, `clipDevice` を抽出・復元し、詳細パネルにアーキテクチャ・TE Type を表示するようにした（Anima 系画像では CLIP Skip を非表示）。
   - `src/lib/comfy/__tests__/workflow.test.ts`, `src/lib/__tests__/optionLists.test.ts`, `src/lib/__tests__/gallery.test.ts`, `src-tauri/src/gallery/meta.rs` に単体テストを追加した。

## 確認したこと

- 変更したすべての TypeScript / CSS / Rust ファイルの構文および型の整合性・clippy ルールをコード上で確認。
- フロントエンドおよび Rust の単体テストを追加・更新し、GitHub Actions CI（`npm run build`, `npm test`, `cargo clippy --all-targets --locked -- -D warnings`, `cargo test --locked`）で検証。

## 未確認のこと

- 本作業環境がオフラインのため、ローカルでのビルド・テストは実行できていない（GitHub Actions CI で検証）。
- Windows 11 実機、wslc、GPU、WebView2 上での画面表示および Anima / Krea 2 / MOSS-Image 実モデルによる画像生成は未確認。
