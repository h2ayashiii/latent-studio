# テスト

テストの種類と実行方法、動作確認の分担をまとめたもの。

## 単体テスト

フロントエンド（`src/` の `__tests__`）：

```bash
npm test
```

Rust（`src-tauri/`）。ComfyUI・wslc・Civitai が必要なテストは `#[ignore]` で除外されます：

```bash
cd src-tauri && cargo test
```

## 実際の ComfyUI に対するテスト

起動中の ComfyUI が必要です。ブラウザ用の通信経路を使うので CORS の指定は不要です（`tests/`）：

```bash
COMFY_URL=http://127.0.0.1:8188 COMFY_CHECKPOINT=<チェックポイント名> npm run test:integration
```

チェックポイントが本物なら `COMFY_EXPECT_IMAGES=1` を付けると、生成まで成功することを確認します。

Rust の中継のテスト（起動中の ComfyUI が必要なものを含む）：

```bash
cd src-tauri && COMFY_URL=http://127.0.0.1:8188 cargo test comfy -- --include-ignored
```

## バックエンドの通しのテスト

セットアップ、起動、停止、削除を通して実行します。数 GB をダウンロードします。`LATENT_STUDIO_WSLC` に wslc.exe、または Docker 互換の CLI を指定します：

```bash
cd src-tauri && LATENT_STUDIO_WSLC=<wslc のパス> cargo test --lib full_lifecycle -- --ignored --nocapture
```

## GitHub Actions で実行するもの

PR の作成時と、PR にラベル `run-ci` を付けたときに、`.github/workflows/ci.yml` が型チェック、フロントエンドのビルド、単体テスト、Rust の clippy とテスト（Linux、Windows）を実行します。ComfyUI・wslc・Civitai が必要なテストは実行しません。詳細は [development.md](development.md) と [history/08-github-actions.md](history/08-github-actions.md) にあります。

## 動作確認の分担

| 確認 | 場所 |
|---|---|
| 画面のビルド、型チェック、単体テスト | エージェントの環境（Linux） |
| Rust のビルド | エージェントの環境（Linux、webkit2gtk を入れて確認） |
| ワークフローの検証（ComfyUI の `/prompt` が受け付けるか） | エージェントの環境（CPU 版 ComfyUI、モデルはダミーのファイル） |
| PR の型チェック、単体テスト、Rust のテスト（Linux、Windows） | GitHub Actions（`ci.yml`） |
| Windows のインストーラーとポータブル版のビルド | GitHub Actions（`build-windows.yml`、手動とタグからのリリース） |
| Windows での起動、実際の画像生成、wslc、GPU | 利用者の Windows 実機 |
