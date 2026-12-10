# Latent Studio

ComfyUI をバックエンドにした、画像生成用のデスクトップアプリ（Tauri）です。個人での検証用のプロジェクトです。

## 現在の状態

画面の土台だけを実装しています。ComfyUI には接続していません。

- 生成画面：Config、Prompt、Image Output、Gallery の4列。上部のタブで Text to Image / Image to Image のプロジェクトを開けます
- Generate Image は**ダミー**です。ステップ数に合わせて進捗を表示し、シードから作った仮の画像を出力します（Image to Image では入力画像を重ねます）
- Gallery：生成した画像の一覧（このセッション内のみ）。プロンプトとシードで検索、パラメータの呼び戻し、Image to Image への送信、削除
- モデル・VAE・アップスケーラーの一覧はサンプルの値です
- バックエンド（WSL コンテナ上の ComfyUI）の管理は未実装です。Rust 側は状態を返すコマンドの枠だけあります

## 今後の予定

1. ComfyUI との通信（キュー投入、進捗、画像の取得・アップロード）
2. ワークフローの組み立て（t2i / i2i、HiresFix、Upscaler、LoRA など）
3. 初回起動時のバックエンドのセットアップ（wslc）
4. モデルフォルダの読み込みとメタ情報の検索
5. 生成画像の保存と管理

## 開発環境（Windows）

- Node.js（LTS）
- Rust（rustup、MSVC ツールチェーン）
- Visual Studio Build Tools の「C++ によるデスクトップ開発」
- WebView2（Windows 11 は標準で入っています）

```bash
npm install
```

```bash
npm run tauri dev
```

画面だけをブラウザで確認する場合は `npm run dev` で http://localhost:1420 を開きます（タイトルバーに「Browser preview」と表示されます）。

## 構成

| パス | 内容 |
|---|---|
| `src/App.tsx` | 画面全体と、プロジェクト・ギャラリー・生成の状態 |
| `src/components/` | 各パネル（Config、Prompt、Generate、Image Output、Gallery、タイトルバー）と共通部品 |
| `src/defaults.ts` | サンプラー、スケジューラー、サイズのプリセット、初期値 |
| `src/lib/backend.ts` | Rust 側へのバックエンド状態の問い合わせ |
| `src/lib/mockGenerator.ts` | ダミーの画像生成（ComfyUI 接続までの仮実装） |
| `src-tauri/` | Tauri（Rust）。`src/backend.rs` がバックエンド管理の置き場所 |

## ライセンス

Copyright (c) 2026 h2ayashiii

[PolyForm Strict License 1.0.0](LICENSE.md) で提供します。非商用の目的での利用のみ認め、改変・派生物の作成・再配布は認めません。

このリポジトリのコードは独自に書いたものです。Stability Matrix（AGPL-3.0）のコードは取り込みません。
