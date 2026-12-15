# 24: Generate タブの UX/UI 改善とメタデータ反映の修正

## 実装した内容

1. **プロジェクトタブのドラッグ＆ドロップ並び替え**
   - `src/components/ProjectTabs.tsx`, `src/styles/project-tabs.css`, `src/App.tsx`: 左端の縦タブを HTML5 ドラッグ＆ドロップで並び替えできるようにした。ドロップ位置（上側/下側）のインジケーターを表示し、`App.tsx` の `reorderProjects` で状態を更新する。

2. **Generate 欄の配置変更・バッチ移動・ボタン幅固定**
   - `src/styles/layout.css`, `src/App.tsx`: `Generate` パネルを `Image Output` の下から、`Config` と `Prompt` の 2 列をまたぐ下段へ移動した。
   - `src/components/GenerateBar.tsx`, `src/styles/generate.css`, `src/components/ConfigPanel.tsx`: `Config` にあった Batch 設定（Batch Size / Batches）を `Generate` 枠内の Generate Image ボタン左側へコンパクトなサイズで移動した。
   - `src/styles/generate.css`: `.generate-button` の幅を固定（`148px`）し、生成中の `Cancel` 表示へ切り替わってもボタンサイズや周囲のレイアウトが動かないようにした。

3. **メタデータ付き画像ドロップ時のパラメータ反映漏れ修正**
   - `src-tauri/src/gallery/meta.rs`: `graph_params` で `KSampler` / `KSamplerAdvanced` に加えて `SamplerCustom` / `SamplerCustomAdvanced` を対象にし、ノードリンク経由の `seed` / `noise_seed`（`RandomNoise`、`PrimitiveNode`、Seed ノード等）および `CLIPSetLastLayer` の `clipSkip` を抽出するようにした。
   - `src/lib/gallery/metadata.ts`: `paramsFromGraph` で数値文字列（例: 文字列型の `seed`）や `clipSkip` を受け取り、固定リスト外の ComfyUI サンプラー / スケジューラー名も落とさず反映するようにした。

4. **Sampler / Scheduler 一覧の表記統一とアルファベット降順ソート**
   - `src/lib/optionLists.ts`: `formatAlgorithmLabel` により、ComfyUI から取得する識別子のアンダースコア区切りと大文字小文字混在をスペース区切り・統一表記へ正規化し、`sortOptionsDesc` で Sampler と Scheduler をアルファベット降順に並べるようにした。

5. **Width / Height Presets のユーザー追加対応**
   - `src/lib/browserPrefs.ts`, `src/components/Controls.tsx`, `src/styles/menu.css`, `src/components/ConfigPanel.tsx`: `localStorage` にユーザー定義プリセットを保存できるようにし、Presets メニューへ `+ Add W × H`（グループ表示 `User`）と個別削除ボタンを追加した。

6. **Seed ロックボタン化（既定ランダム・ON 時のみ固定）**
   - `src/components/ConfigPanel.tsx`, `src/components/Icon.tsx`, `src/styles/config.css`: 「Randomize for each generation」チェックボックスを廃止し、ランダム化ボタンの右隣に同じサイズ（`32×32`）のロック ON/OFF ボタンを配置した。既定（OFF）では毎回ランダム、ON のときのみシードを固定する。

7. **右サイドメニュー Gallery の不要ボタン削除**
   - `src/components/Gallery.tsx`: ツールバーにあった Image ブラウザ（Images タブ）を開くボタンを削除した。

8. **拡大ビュー表示中のキーボード移動同期**
   - `src/components/ImageBrowser.tsx`, `src/components/Gallery.tsx`, `src/components/imageBrowser/types.ts`, `src/App.tsx`: `ImageViewer` で画像を拡大表示している間に矢印キーで移動したとき、移動先の画像が拡大ビューにも反映されるようにした。

9. **Gallery / Images 右クリックメニューの整理**
   - `src/components/imageMenu.ts`, `src/App.tsx`, `src/components/__tests__/imageMenu.test.ts`: `View` 項目を削除し、上段にパラメータ操作（`Send to Text to Image`・`Send to Image to Image`・`Copy positive prompt`・`Copy negative prompt`・`Copy seed`）、中段に画像/ファイル操作（`Save image as...`・`Copy image`・`Rename with the file name format`・`Show in folder`・お気に入り追加/解除）、下段に削除を配置した。生成タブの Gallery からもリネームとお気に入り操作を行えるようにした。

10. **Images タブ詳細パネル下部ボタンの統一と Favorite の ★ 削除**
   - `src/components/imageBrowser/Details.tsx`, `src/styles/browser.css`: 詳細パネル下部の機能ボタンを右クリックメニューと同じ構成・区切りに統一し、お気に入りボタンの `★` / `☆` 表記を削除した。

11. **Queue ボタンの Generate 欄への移動と Generate 欄のデザイン整理**
   - `src/components/TitleBar.tsx`, `src/components/GenerateBar.tsx`, `src/styles/generate.css`, `src/App.tsx`: タイトルバー右上の Queue ボタンを `Generate` 欄のステップボタン（ロケット）右隣へ移動し、二重の枠（`.generate-bar-inner`）を廃して Batch 設定・区切り線・Generate/Cancel・ステップ・Queue ボタンが同一レイヤーで揃うよう整理した。

12. **タイトルバー右上三点リーダーメニューの重複削除**
   - `src/components/TitleBar.tsx`: すでにタイトルバーや接続ダイアログ上に存在する `Backend (install / uninstall)`、`Connection settings`、`Reload model lists` を三点リーダーメニューから削除し、`Settings...` のみとした。

## 確認したこと

- 変更したすべての TypeScript / CSS / Rust ファイルの構文および型の整合性をコード上で確認。
- ユニットテスト（`src/lib/__tests__/optionLists.test.ts`, `src/lib/__tests__/browserPrefs.test.ts`, `src/lib/__tests__/gallery.test.ts`, `src/components/__tests__/imageMenu.test.ts`）を追加・更新。

## 未確認のこと

- 本作業環境がオフラインのため、`npm ci` / `npm run build` / `npm test` および `cargo clippy` / `cargo test` はローカルで実行できていない（PR 作成後の GitHub Actions CI で検証予定）。
- Windows 11 実機、wslc、GPU、WebView2 上での画面表示・ドラッグ＆ドロップ・生成動作は未確認。
