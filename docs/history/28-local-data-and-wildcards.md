# 設定・`config` の `%LOCALAPPDATA%` への統一と `Wildcards` の移動（実装済み・Windows 実機での確認は未）

## 実装した内容

1. **アプリ管理データの `%LOCALAPPDATA%\LatentStudio\` への統一**
   - [src-tauri/tauri.conf.json](../../src-tauri/tauri.conf.json) の `appDirectoriesOverride` で `config` と `data` を `$LOCALDATA/LatentStudio` に変更した（`%APPDATA%\LatentStudio\` を使わないようにした）。
   - `.window-state.json`、`backend.json`、`output.json`、`gallery\`、`models\` の設定ファイルがすべて `%LOCALAPPDATA%\LatentStudio\` にまとまる。
2. **`extra_model_paths.yaml` の移動**
   - [src-tauri/src/backend/core.rs](../../src-tauri/src/backend/core.rs) の `Backend::config_dir()` を `self.home.join("Config")` から `self.data_dir.join("config")` に変更した。
   - 不要になった `Backend.home` フィールドを削除し、[src-tauri/src/backend/core/tests.rs](../../src-tauri/src/backend/core/tests.rs) のテスト期待パスも `config/extra_model_paths.yaml` に更新した。
3. **`Wildcards` フォルダのドキュメント側への移動**
   - [src-tauri/src/wildcards.rs](../../src-tauri/src/wildcards.rs) の `dir()` を `crate::backend::documents_home(app)?.join("Wildcards")` に変更した（`ドキュメント\LatentStudio\Wildcards\`）。
   - [src/components/HelpDialog.tsx](../../src/components/HelpDialog.tsx) と [src/lib/prompt/wildcards.ts](../../src/lib/prompt/wildcards.ts) の説明・コメントを更新した。
4. **移行方針**
   - 利用者の希望により、既存ファイル（`%APPDATA%\LatentStudio\`、`ドキュメント\LatentStudio\Config\`）の自動移行機能は実装していない（必要なファイルは手動で移動する）。
5. **ドキュメント更新**
   - [docs/architecture.md](../architecture.md)、[docs/features.md](../features.md)、[docs/development.md](../development.md)、[docs/plan.md](../plan.md)、[CHANGELOG.md](../../CHANGELOG.md) を更新した。

## 確認済み

- 差分の目視確認および `tauri.conf.json` の JSON 構文チェック。

## 未確認

- ローカル環境はネットワーク制限により `npm ci` と Tauri 依存ライブラリ（`apt-get`）を取得できなかったため、`npm run build` / `npm test` / `cargo clippy` / `cargo test` は PR 作成時の GitHub Actions CI で確認する。
- Windows 11 実機での `%LOCALAPPDATA%\LatentStudio\` への保存（`tauri-plugin-window-state` の `.window-state.json`、`backend.json`、`config\extra_model_paths.yaml` を含む）、および `%APPDATA%\LatentStudio\` が新規作成されないこと。
- Windows 11 実機（OneDrive 移行環境含む）での `ドキュメント\LatentStudio\Wildcards\` の読み取り・フォルダオープン。
- wslc での `config\extra_model_paths.yaml` の `/config` マウントと ComfyUI 起動。
