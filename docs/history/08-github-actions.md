# 段階 8：GitHub Actions（実装済み・ビルドした exe の実機での起動は未確認）

## CI（`.github/workflows/ci.yml`）

- PR の作成と、PR のブランチへの push のたびに実行する（Actions の画面から手動でも実行できる）。同じ PR で新しい push があれば、前の実行は取り消す。
- 権限はリポジトリの読み取りだけ（`contents: read`）。何も公開・書き込みしない。

| ジョブ | ランナー | 内容 |
|---|---|---|
| Frontend | Ubuntu 24.04 | `npm ci`、`npm run build`（型チェックと Vite のビルド）、`npm test`（単体テスト） |
| Rust on Linux | Ubuntu 24.04 | Tauri に必要なライブラリを apt で入れ、`cargo clippy --all-targets -- -D warnings`、`cargo test` |
| Rust on Windows | windows-latest | `cargo test`（Windows でのパスなどの扱いの確認） |

- 実行しないもの：ComfyUI・wslc・Civitai が必要なテスト（`tests/` の結合テスト、Rust の `#[ignore]` のテスト）。ランナーの外に何も接続せず、ランナーの外のものを変更しない。
- テストが OS に触れる部分：ファイルはすべて一時フォルダの中に作る。ごみ箱へ移すテストは Linux だけで、ごみ箱の場所を一時フォルダの中に変えて実行する（実際のごみ箱は使わない）。wslc のテストは中身が空の偽のファイルを使い、実行はしない。エクスプローラーを開く処理はテストから呼ばない。
- `cargo fmt --check` は入れていない（既存のコードが整形されていないため。整形するなら別の PR で）。
- Rust の stable の更新で clippy に新しい警告が加わると、コードを変えていなくても失敗することがある。（例：Rust 1.100 で加わった `chunks_exact_to_as_chunks` で 1 回失敗し、`as_chunks` に直した）

## Windows のビルド（`.github/workflows/build-windows.yml`）

- 手動で実行する（Actions の「Build Windows」→「Run workflow」）。単体テストを先に実行するかを選べる（既定は実行する）。このファイルを変更する PR でも実行する（ビルドの手順の確認のため）。
- `npx tauri build --bundles nsis` で、リリースビルドの exe と NSIS のインストーラーを作る。NSIS のツールはビルド中に Tauri が GitHub からダウンロードする。
- 成果物（ワークフローの Artifacts に 30 日保存。リリースは作らない）：
  - `LatentStudio-<版>-<コミット>-setup.exe`：インストーラー（現在のユーザーへのインストール。WebView2 がなければダウンロードして入れる）
  - `LatentStudio-<版>-<コミット>-portable.zip`：`Latent Studio.exe`、`LICENSE.md`、`README.txt`
  - `SHA256SUMS.txt`
- ポータブル版の制限：設定、ギャラリーの output、バックエンドのデータは、インストール版と同じ `%APPDATA%\LatentStudio` に置く（exe の隣ではない）。WebView2 Runtime が必要（Windows 11 は標準で入っている）。
- コード署名はしていない。初回の実行時に SmartScreen の警告が出る。

## 確認済み

- ワークフローの記述：actionlint で問題なし。
- Linux のジョブと同じコマンド（`npm run build`、`npm test`、`cargo clippy --all-targets --locked -- -D warnings`、`cargo test --locked`）をエージェントの環境で実行して成功。
- GitHub での実行結果は PR を参照（下の「未確認」も参照）。

## 未確認

- ビルドしたインストーラーとポータブル版の、Windows 実機での起動とインストール・アンインストール。
