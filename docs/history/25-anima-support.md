# 25: Anima 系モデルへの対応

## 実装した内容

1. **ComfyUI の Anima ワークフロー構築**
   - `src/lib/comfy/workflow.ts`: `workflow === "anima"` 向けに、`CheckpointLoaderSimple` の代わりに `UNETLoader`（拡散モデル、`weight_dtype`）・`CLIPLoader`（Text Encoder、`type: "stable_diffusion"`、任意の `device`）・`VAELoader`（必須 VAE）を組み立てるようにした。
   - LoRA は Qwen3-0.6B にテキストエンコーダ側ターゲットがないため `LoraLoaderModelOnly` でモデルにのみ適用し、クラッシュ原因となる `CLIPSetLastLayer`（CLIP Skip）を省略した。
   - Text to Image（`EmptyLatentImage`）および Image to Image（`LoadImage` → `ImageScale` → `VAEEncode`）の両方に対応した。
   - SD/SDXL 専用の Addons（FreeU / PAG / SAG / ControlNet / IPAdapter / LayerDiffuse）および Refiner ステップを互換性判定（`isAddonSupported`, `isStepSupported`）で保護し、Anima 選択時は実行前に明示的なエラーを返すようにした。HiresFix で `Latent` 拡大が選ばれた場合は警告を出す。
   - 追加ダウンロード不要な ComfyUI 標準ノード `ModelSamplingAuraFlow` を利用する **Flow Shift** Addon を追加した（`src/types.ts`, `src/defaults.ts`, `src/lib/comfy/workflow.ts`）。

2. **ComfyUI オプション取得・サンプラー/プリセット定義**
   - `src/lib/useComfy.ts`, `src/lib/optionLists.ts`: `UNETLoader`（`unet_name`, `weight_dtype`）と `CLIPLoader`（`clip_name`, `device`）の候補を `/object_info` から取得し、未接続時のサンプル一覧・`diffusionModels` / `textEncoders` / `animaVaes` / `weightDtypes` / `clipDevices` を提供するようにした。
   - `src/defaults.ts`: ComfyUI の Anima 推奨設定に合わせて `er_sde` / `dpmpp_2m_sde_gpu` サンプラー、`qwen_image_vae.safetensors`、および `Base`（`er_sde` / `simple` / 30 steps / CFG 4）・`Turbo`（`euler` / `simple` / 10 steps / CFG 1）のプリセットを追加し、`SIZE_PRESETS` のグループ表記を `SDXL / Anima` に更新した。

3. **階層を意識した UI・モデル連携の実装**
   - `src/components/ConfigPanel.tsx`, `src/styles/config.css`: Model カード上部に `SD / SDXL` / `Anima` 切り替えスイッチを追加し、`Anima` 選択時は生成に必須となる `Model`・`Text Enc.`・`VAE` を第 1 層に、`Precision`（`weightDtype`）と `TE Device`（`clipDevice`）を歯車ボタン内の第 2 層（`.model-settings`）に配置した。
   - `SamplerCard` に `Base` / `Turbo` ワンクリックプリセットボタンを追加し、非対応 Addon / Step のメニュー無効化と有効時の警告表示、Flow Shift 設定 UI を追加した。
   - `src/components/modelMenu.ts`, `src/components/ModelBrowser.tsx`, `src/components/ConnectionDialog.tsx`, `src/App.tsx`: `diffusion_models` と `text_encoders` を Models タブから「Use as Anima model」「Use as Text Encoder」またはダブルクリックでアクティブプロジェクトへ設定できるようにし、`{model_hash}` 計算でも `diffusion_models` を参照するようにした。

4. **メタデータ抽出・詳細表示・テスト**
   - `src-tauri/src/gallery/meta.rs`, `src/lib/gallery/metadata.ts`, `src/components/imageBrowser/Details.tsx`: `UNETLoader` + `CLIPLoader`（`type: "stable_diffusion"`）+ `VAELoader` を含む ComfyUI グラフから `workflow: "anima"`, `textEncoder`, `vae`, `weightDtype`, `clipDevice` を抽出・復元できるようにし、Anima 画像では A1111 メタデータおよび詳細パネルの CLIP Skip を非表示にした。
   - `src/lib/comfy/__tests__/workflow.test.ts`, `src/lib/__tests__/optionLists.test.ts`, `src/lib/__tests__/gallery.test.ts`, `src-tauri/src/gallery/meta.rs` に単体テストを追加した。

## 確認したこと

- 変更したすべての TypeScript / CSS / Rust ファイルの構文および型の整合性・clippy ルールをコード上で確認。
- フロントエンドおよび Rust の単体テストを追加・更新。

## 未確認のこと

- 本作業環境がオフラインのため、`npm ci` / `npm run build` / `npm test` および `cargo clippy` / `cargo test` はローカルで実行できていない（PR 作成後の GitHub Actions CI で検証予定）。
- Windows 11 実機、wslc、GPU、WebView2 上での画面表示・実際の Anima モデルによる画像生成は未確認。
