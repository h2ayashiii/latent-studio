# Latent Studio

ComfyUI をバックエンドにした、画像生成用のデスクトップアプリ（Tauri）です。個人での検証用のプロジェクトです。

## 主な機能

- Text to Image / Image to Image の生成（モデル、VAE、サンプラー、HiresFix、Upscaler、LoRA、埋め込み、ワイルドカード、ControlNet、IPAdapter、FaceDetailer、Refiner など）
- ComfyUI の WSL Containers（wslc）でのセットアップ・起動・停止（アプリから操作）。自分で起動した ComfyUI にも接続できます
- 生成画像の一覧・検索・パラメータの呼び戻し（ComfyUI の output フォルダをそのままギャラリーとして使い、画像をコピーしません）
- モデルフォルダのモデルの一覧・検索と、Civitai の情報の取得
- ComfyUI に未接続のときはダミーの画像を出します

機能の詳しい説明は [docs/features.md](docs/features.md) にあります。

## 動作環境

- Windows 11 と、WSL Containers（`wslc.exe`）を含む WSL
- NVIDIA の GPU。PyTorch の CUDA 13.0 版にはドライバ 580 以上が必要です（古い場合は設定画面で CUDA 12.6 版を選びます）
- モデルフォルダの既定は `ドキュメント\LatentStudio\Models`（ComfyUI の models フォルダの構成）です
- 自分で起動した ComfyUI に接続して使うこともできます（[docs/features.md](docs/features.md) の「自分で起動した ComfyUI を使う場合」）

## インストール

[Releases](https://github.com/h2ayashiii/latent-studio/releases) のインストーラー（`-setup.exe`）かポータブル版（`-portable.zip`）を使います。署名はしていないので、初回の実行時に SmartScreen の警告が出ます。開発中の版は GitHub Actions の「Build Windows」の手動実行で作れます（[docs/development.md](docs/development.md)）。

## 開発

```bash
npm install
```

```bash
npm run tauri dev
```

開発環境、ソースの構成、ビルドは [docs/development.md](docs/development.md) に、テストは [docs/testing.md](docs/testing.md) にあります。

## ドキュメント

| ファイル | 内容 |
|---|---|
| [docs/features.md](docs/features.md) | 機能の説明 |
| [docs/architecture.md](docs/architecture.md) | アプリ・wslc・ComfyUI の関係と、モデルや生成画像などのファイルの置き場所 |
| [docs/development.md](docs/development.md) | 開発環境、ソースの構成、GitHub Actions でのビルド |
| [docs/testing.md](docs/testing.md) | テストの実行方法と動作確認の分担 |
| [docs/plan.md](docs/plan.md) | 目的、範囲、設計方針、進み具合 |
| [docs/history/](docs/history/) | 段階ごとの実装の記録（確認済み・未確認の項目） |
| [CHANGELOG.md](CHANGELOG.md) | 版ごとの変更点 |
| [AGENTS.md](AGENTS.md) | AI コーディングエージェント向けの指示（英語。`CLAUDE.md` はこれを読み込むだけ） |

## ライセンス

[Commons Clause License Condition v1.0](https://commonsclause.com/) を付した MIT ライセンスで公開しています。全文は [LICENSE](LICENSE) を参照してください。

| できること | できないこと |
| --- | --- |
| 個人・法人を問わず、業務でも自由に使う | 販売する（有償バンドル、SaaS 化、有償サポートを含む） |
| ソースを改変する | 対価を得る形で提供する |
| 改変版を**無償で**再配布・公開する | |

MIT が与える権利から「Sell する権利」だけを取り除いたものです。使うこと自体は商用・非商用を問わず自由ですが、Latent Studio やその派生物の機能を実質的な価値の源泉として対価を得ることはできません。

OSI 承認のオープンソースライセンスではないため、本プロジェクトは「オープンソース」ではなく**ソースコード公開（source-available）**と表現しています。

配布物に含まれる第三者ソフトウェアのライセンス表示は [THIRD-PARTY-NOTICES](THIRD-PARTY-NOTICES) にあります（作り直し方は [docs/development.md](docs/development.md) の「第三者ソフトウェアのライセンス表示」）。`LICENSE` と `THIRD-PARTY-NOTICES` は、インストールしたアプリ（インストール先の `resources`）とポータブル版にも同梱します。

ComfyUI と、セットアップ時に取得するカスタムノードはアプリに含みません（ライセンスは各リポジトリのもの）。

このリポジトリのコードは独自に書いたものです。Stability Matrix（AGPL-3.0）のコードは取り込みません。
