# ライセンスの変更（実装済み・Windows 実機での確認は未）

ほかのアプリ（sView）と同じライセンスにそろえた。

## 内容

- ライセンスを PolyForm Strict 1.0.0（非商用のみ、改変・再配布不可）から、Commons Clause License Condition v1.0 を付した MIT ライセンスに変えた。販売は認めず、使用・改変・無償の再配布は認める
  - `LICENSE.md` を `LICENSE` に変え、sView と同じ本文にした（Software: Latent Studio）
  - `package.json` は `SEE LICENSE IN LICENSE`、`Cargo.toml` は `license = "LicenseRef-MIT-Commons-Clause"`
  - README のライセンスの節、`docs/plan.md` の 3 章、`AGENTS.md` を書き換えた
- 第三者ソフトウェアのライセンス表示 `THIRD-PARTY-NOTICES` を足した
  - `scripts/gen-third-party-notices.mjs` で生成する。sView の同名のスクリプトをもとに、Windows のターゲットだけの依存（`cargo metadata --filter-platform x86_64-pc-windows-msvc`）、画面に同梱する npm のパッケージ（package-lock.json の dev 以外）、`wslcsdk.dll` を載せるようにした
  - 生成時点：npm 6 件、Rust のクレート 299 件。GPL 系のライセンスはなかった。MPL-2.0 が 5 件（改変せずに利用）
  - インストーラーには `bundle.resources` で、ポータブル版には `build-windows.yml` で、`LICENSE` と一緒に同梱する
- ComfyUI（GPL-3.0）とカスタムノードはセットアップ時に取得するだけで、配布物には含まない（変更なし）

## 確認済み（Linux）

- `npm run build`、`npm test`、`cargo clippy --all-targets --locked -- -D warnings`、`cargo test --locked`
- `bundle.resources` を足した設定で、`tauri build --debug --no-bundle` が通ること

## 未確認

- Windows のインストーラーとポータブル版に `LICENSE` と `THIRD-PARTY-NOTICES` が入ること（`build-windows.yml` の実行で確認する）
