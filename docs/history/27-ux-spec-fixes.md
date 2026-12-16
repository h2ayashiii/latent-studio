# 27. UX・仕様修正（Sampler/Scheduler 昇順化・モデル種別表記統一・起動時ちらつき防止・ダミー一覧削除）

## 実装した内容

1. **Sampler / Scheduler の昇順ソート（A→Z）**
   - [src/lib/optionLists.ts](../../src/lib/optionLists.ts) の `sortOptionsDesc` を `sortOptionsAsc` に変更し、`a.label.localeCompare(b.label, "en", { sensitivity: "base" })` で昇順ソートするように修正。
2. **モデル種別表記の統一（`All-in-One (SD15 / SDXL)` / `Split (FLUX / Anima)`）**
   - モデル選択プルダウンのグループ表記を `All-in-One (SD15 / SDXL)` と `Split (FLUX / Anima)` に変更（[src/lib/optionLists.ts](../../src/lib/optionLists.ts)）。
   - Addons / Steps メニューの非対応時ヒント表記（`All-in-One (SD15 / SDXL)`）、無効時警告文、Refiner / HiresFix / Kohya Deep Shrink の注記（[src/components/ConfigPanel.tsx](../../src/components/ConfigPanel.tsx)）、ワークフロー検証エラー・警告文（[src/lib/comfy/workflow.ts](../../src/lib/comfy/workflow.ts)）、画像詳細の Architecture 表記（[src/components/imageBrowser/Details.tsx](../../src/components/imageBrowser/Details.tsx)）を合わせて統一。
3. **起動時のウィンドウちらつき防止**
   - [src-tauri/tauri.conf.json](../../src-tauri/tauri.conf.json) の `main` ウィンドウに `"visible": false` と `"backgroundColor": "#1c1c1c"` を設定し、`tauri-plugin-window-state` によるサイズ・位置復元中の白い初期ウィンドウ表示を防止。
   - [src-tauri/capabilities/default.json](../../src-tauri/capabilities/default.json) に `core:window:allow-show` を追加し、[src/App.tsx](../../src/App.tsx) の初回マウント後（`requestAnimationFrame`）で `getCurrentWindow().show()` を呼ぶように変更。
4. **未接続時のダミー選択肢削除**
   - [src/defaults.ts](../../src/defaults.ts) の `SAMPLE_MODELS` / `SAMPLE_DIFFUSION_MODELS` / `SAMPLE_TEXT_ENCODERS` / `SAMPLE_VAES` / `SAMPLE_UPSCALERS` および `createStepModule` のダミー初期値（Upscaler の `RealESRGAN_x4plus.pth`、FaceDetailer の `bbox/face_yolov8m.pt`）を削除し空文字列化。
   - [src/lib/optionLists.ts](../../src/lib/optionLists.ts) の未接続時リストでファイル系プルダウンを空にし、[src/components/ConfigPanel.tsx](../../src/components/ConfigPanel.tsx) の Refiner Model / Upscaler Model / FaceDetailer Detector に `placeholder=""` を追加。[src/lib/comfy/workflow.ts](../../src/lib/comfy/workflow.ts) の `upscaleWithModel` でモデル未選択時の `WorkflowError` チェックを追加。

## 確認したこと

- 変更箇所のコードレビューおよびテストケース（[src/lib/__tests__/optionLists.test.ts](../../src/lib/__tests__/optionLists.test.ts)、[src/lib/comfy/__tests__/workflow.test.ts](../../src/lib/comfy/__tests__/workflow.test.ts)）の整合確認。

## 未確認のこと

- この作業環境はオフライン（npm / crates.io へ接続不可）のため、`npm run build` / `npm test` / `cargo clippy` / `cargo test` はローカルで未実行（GitHub Actions CI にて検証予定）。
- Windows 11 実機での起動時ウィンドウ表示（WebView2 + `tauri-plugin-window-state` の挙動）、wslc、GPU、実生成。
