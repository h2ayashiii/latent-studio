# 設定画面の統合とタブ整理（実装済み・Windows 実機での確認は未）

## 実装した内容

1. **タイトルバー右上の設定ボタンへの集約**
   - [src/components/TitleBar.tsx](../../src/components/TitleBar.tsx) の `BackendControl` と `ComfyControl` から歯車ボタン（`.split-settings`）を削除し、右上の `⋮` メニュー（`Settings...` のみ）を常時表示の歯車ボタン（`Settings`）に置き換えた。
   - [src/components/ImageBrowser.tsx](../../src/components/ImageBrowser.tsx) と [src/components/ModelBrowser.tsx](../../src/components/ModelBrowser.tsx) からツールバーの歯車ボタンとインライン設定パネルを削除した（Generate 画面の `ConfigPanel` 内にあるプロジェクト単位のモデルパラメータ切替はアプリ設定ではないため維持）。
   - [src/App.tsx](../../src/App.tsx) の個別ダイアログ状態（`showConnection` / `showBackend` / `showSettings`）を `settingsTab: SettingsTab | null` に統合し、初回起動時のセットアップ案内や Models 空状態からのフォルダ選択も該当タブで直接開くようにした。
2. **タブ構成の統合設定ダイアログ**
   - [src/components/SettingsDialog.tsx](../../src/components/SettingsDialog.tsx) を固定サイズのタブ構成ダイアログに変更し、役割ごとに以下 4 つのタブに分割した（ブラウザ実行時は `ComfyUI` と `Images` の 2 タブを表示）：
     - **ComfyUI**（[src/components/settings/ComfySettingsTab.tsx](../../src/components/settings/ComfySettingsTab.tsx)）：接続先アドレス・接続／切断・読み込み済み一覧の再取得、および WSL 起動設定（Port・Use the GPU・Start with the app・Extra arguments・再起動案内）
     - **Models**（[src/components/settings/ModelsSettingsTab.tsx](../../src/components/settings/ModelsSettingsTab.tsx)）：モデルフォルダ（Change... / Default / Open / 再起動案内）と Civitai 設定（API キー・NSFW プレビュー）
     - **Images**（[src/components/settings/ImagesSettingsTab.tsx](../../src/components/settings/ImagesSettingsTab.tsx)）：output フォルダ（Change... / Default / 再起動案内）、保存ファイル名・フォルダ書式と変数一覧、ギャラリーキャッシュ削除（Clear cache）
     - **Backend**（[src/components/settings/BackendSettingsTab.tsx](../../src/components/settings/BackendSettingsTab.tsx)）：WSL コンテナの状態・要件チェック・PyTorch / ComfyUI バージョン選択・Install / Uninstall・Storage in WSL・ログ
   - 統合に伴い不要となった `src/components/BackendDialog.tsx`、`src/components/ConnectionDialog.tsx`、`src/components/imageBrowser/Settings.tsx` を削除した。
3. **スタイルとドキュメント**
   - [src/styles/backend.css](../../src/styles/backend.css) にタブバー・タブパネル・セクション区切りのスタイルを追加し、[src/styles/title-bar-controls.css](../../src/styles/title-bar-controls.css) から不要になった `.split-settings` を削除した。
   - [src/components/HelpDialog.tsx](../../src/components/HelpDialog.tsx)、[docs/features.md](../features.md)、[docs/development.md](../development.md)、[docs/plan.md](../plan.md)、[CHANGELOG.md](../../CHANGELOG.md) を更新した。

## 確認済み

- TypeScript ソースコードおよび CSS の全変更箇所の目視・参照チェック（不要な import / prop / 参照が残っていないこと）。

## 未確認

- ローカル VM のネットワーク制限により `npm ci` および crates.io 取得が実行できなかったため、`npm run build` / `npm test` / `cargo clippy --all-targets --locked -- -D warnings` / `cargo test --locked` は PR の GitHub Actions CI で確認する。
- Windows 11 実機 / WebView2 での設定ダイアログの表示・タブ切替・各設定項目の保存・ComfyUI 再起動案内・wslc セットアップログ追従の動作確認。
