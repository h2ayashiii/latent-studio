# 25: Anima 系モデルへの対応

## 実装した内容

1. **ComfyUI の Anima ワークフロー構築と SD/SDXL の Text Encoder 差し替え対応**
   - `src/lib/comfy/workflow.ts`: `workflow === "anima"` 向けに、`CheckpointLoaderSimple` の代わりに `UNETLoader`（拡散モデル、`weight_dtype`）・`CLIPLoader`（Text Encoder、`type: "stable_diffusion"`、任意の `device`）・`VAELoader`（必須 VAE）を組み立てるようにした。
   - SD / SDXL モデルでも `textEncoder` を指定したときは `CLIPLoader` で差し替え、`""`（`Default (from model)`）のときは checkpoint 内蔵 CLIP を使うようにした。
   - Anima の LoRA は Qwen3-0.6B にテキストエンコーダ側ターゲットがないため `LoraLoaderModelOnly` でモデルにのみ適用し、クラッシュ原因となる `CLIPSetLastLayer`（CLIP Skip）を省略した。
   - Text to Image（`EmptyLatentImage`）と Image to Image（`LoadImage` → `ImageScale` → `VAEEncode`）の両方に対応した。
   - SD/SDXL 専用の Addons（FreeU / PAG / SAG / ControlNet / IPAdapter / LayerDiffuse）および Refiner ステップを互換性判定（`isAddonSupported`, `isStepSupported`）で保護し、Anima 選択時は実行前に明示的なエラーを返すようにした。HiresFix で `Latent` 拡大が選ばれた場合は警告を出す。
   - 追加ダウンロード不要な ComfyUI 標準ノード `ModelSamplingAuraFlow` を利用する **Flow Shift** Addon を追加した（`src/types.ts`, `src/defaults.ts`, `src/lib/comfy/workflow.ts`）。

2. **ComfyUI オプション取得・統合 Model セレクト**
   - `src/lib/useComfy.ts`, `src/lib/optionLists.ts`: `UNETLoader`（`unet_name`, `weight_dtype`）と `CLIPLoader`（`clip_name`, `device`）の候補を `/object_info` から取得し、未接続時のサンプル一覧・`diffusionModels` / `textEncoders`（`Default (from model)` 付き）/ `animaTextEncoders`（`Default` なし）/ `vaes` / `animaVaes` / `weightDtypes` / `clipDevices`、および統合モデルリスト用の `combinedModelOptions` を提供するようにした。
   - `src/defaults.ts`: `Option.group`、`er_sde` / `dpmpp_2m_sde_gpu` サンプラー、`qwen_image_vae.safetensors` を追加し、`SIZE_PRESETS` のグループ表記を `SDXL / Anima` に更新した。

3. **モデル先選びによる自動判別・動的 UI と Models 連携**
   - `src/components/Controls.tsx`, `src/components/ConfigPanel.tsx`, `src/styles/config.css`: `Select` に `<optgroup>` グループ表示を追加し、Model カードでは `SD / SDXL (Checkpoints)` と `Anima (Diffusion Models)` を 1 つの `Model` 欄で選択できるようにした。
   - 選んだモデルに応じて SD/SDXL と Anima を自動判別し、第 1 層に配置した `Text Enc.` と `VAE` の挙動を動的に切り替えるようにした：
     - SD / SDXL 時：既定値を `Default (from model)` にし、別モデルへの差し替えも可能。歯車メニュー内に `CLIP Skip`（と外部 Text Encoder 指定時の `TE Device`）を配置。
     - Anima 時：`Default (from model)` 選択肢を除外してファイル選択を必須化。歯車メニュー内に `Precision`（`weightDtype`）と `TE Device`（`clipDevice`）を配置。
   - Addons メニューでの非対応項目の無効化（`SD / SDXL` ヒント表示）と有効時の警告、Flow Shift 設定 UI を追加した。
   - `src/components/modelMenu.ts`, `src/components/ModelBrowser.tsx`, `src/components/ConnectionDialog.tsx`, `src/App.tsx`: `diffusion_models` と `text_encoders` を Models タブからアクティブプロジェクトへ設定でき、`{model_hash}` 計算でも `diffusion_models` を参照するようにした。

4. **メタデータ抽出・詳細表示・テスト**
   - `src-tauri/src/gallery/meta.rs`, `src/lib/gallery/metadata.ts`, `src/components/imageBrowser/Details.tsx`: ComfyUI グラフから `workflow: "anima"`, `textEncoder`, `vae`, `weightDtype`, `clipDevice` を抽出・復元できるようにし、Anima 画像では A1111 メタデータおよび詳細パネルの CLIP Skip を非表示にした。
   - `src/lib/comfy/__tests__/workflow.test.ts`, `src/lib/__tests__/optionLists.test.ts`, `src/lib/__tests__/gallery.test.ts`, `src-tauri/src/gallery/meta.rs` に単体テストを追加した。

## 確認したこと

- 変更したすべての TypeScript / CSS / Rust ファイルの構文および型の整合性・clippy ルールをコード上で確認。
- フロントエンドおよび Rust の単体テストを追加・更新（初回コミット時は CI Run `49573402414` で全ジョブ通過を確認し、統合モデル選択への改修コミットも CI で再検証）。

## 未確認のこと

- 本作業環境がオフラインのため、`npm ci` / `npm run build` / `npm test` および `cargo clippy` / `cargo test` はローカルで実行できていない（GitHub Actions CI で検証）。
- Windows 11 実機、wslc、GPU、WebView2 上での画面表示・実際の Anima モデルによる画像生成は未確認。
