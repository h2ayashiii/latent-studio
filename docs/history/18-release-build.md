# Windows のビルドとリリース（実装済み・タグからのリリースは未確認）

手動のビルドに加えて、タグからリリースを作れるようにした。仕組みは sView（`h2ayashiii/sView` の `build.yml`）にそろえ、Windows だけにした。

## 内容

- `build-windows.yml` の起動：
  - `v` で始まるタグの push（追加）：タグのバージョンでビルドし、単体テストと Rust のテストを実行し、`release` のジョブで GitHub Release を作ってファイルを添付する
  - 手動実行：これまでどおり。Artifacts に置くだけでリリースは作らない
  - `build-windows.yml` を変えた PR：push のたびに動いていたのを、作成時と再オープン時だけにした（CI に合わせた）
- バージョン：
  - `scripts/set-version.mjs` を足した。`tauri.conf.json`、`Cargo.toml`（`[package]` の行だけ）、`Cargo.lock`（このアプリの行だけ）、`package.json` の `version` を書き換える。形は `1.2.3`（`-` の後の部分も可）だけを受け付ける
  - タグのビルドはタグの値。それ以外は `<直近のタグ>-dev.<タグからの commit の数>.g<commit>`（タグがなければ `tauri.conf.json` の値と全 commit の数）。リポジトリのバージョンは上げない
- ファイル：名前を `LatentStudio-<バージョン>-<commit>-…` から `LatentStudio_<バージョン>_x64-setup.exe` と `LatentStudio_<バージョン>_x64-portable.zip` に変えた（開発版はバージョンに commit が入る）。中身（ポータブル版の zip に `LICENSE`、`THIRD-PARTY-NOTICES`、`README.txt`）と `SHA256SUMS.txt` は変えていない。Artifacts の名前は `LatentStudio-<バージョン>-windows`
- リリースノート：`.github/release-notes/<タグ>.md` があればそれ、なければ GitHub の自動生成。同じタグで再実行したときは既存の Release のファイルを上書きする
- 安全性：Action を commit の SHA で固定した（sView と同じ版。SHA が各リポジトリのタグを指すことを確認した）。`GITHUB_TOKEN` は読み取りだけで、`release` のジョブにだけ `contents: write`。checkout は認証情報を残さない。タグの名前はスクリプトに直接埋め込まず、環境変数で渡す
- 同じ ref の実行が重なったら古い方を取り消す（タグを打ち直したときに、2 つの実行が同じ Release に書き込まないように）
- sView との違い：Windows だけ（OS の選択の入力はない）、ポータブル版は exe 単体ではなく zip（`LICENSE` と `THIRD-PARTY-NOTICES` を同梱するため）、`SHA256SUMS.txt` も添付する、テストは手動のときに選べる
- `AGENTS.md`（バージョンを上げない）、`docs/development.md`（「リリースの手順」）、`README.md`（インストールは Releases から）、`CHANGELOG.md` を更新した

## 確認済み

- actionlint で問題がないこと
- `set-version.mjs`：4 つのファイルの `version` だけが変わること、同じ値では変えないこと、`1.2` や `v1.0.0;rm` を受け付けないこと
- 開発版のバージョンの作り方（タグなし、タグから 2 commit、プレリリースのタグの後）
- このブランチでの手動実行（結果は PR を参照）

## 未確認

- タグの push からの実行と、GitHub Release の作成（タグを打つと公開のリリースができるため、試していない）
