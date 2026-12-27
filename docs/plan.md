# 実装計画

Latent Studio の目的、範囲、実装の手順と設計方針をまとめたものです。進めながら更新します。

## 1. 目的

- Stability Matrix（以下 SM）の Inference 画面（アプリ内での画像生成）に当たる部分だけを、単独のデスクトップアプリとして作る。
- 推論のバックエンドは、WSL コンテナ（wslc）で動かす ComfyUI だけに固定する。
- 背景：SM のフォーク（ComfyUI-WSLC パッケージを追加したもの）で、ComfyUI を wslc で動かせることは確認済み。SM の他の機能（パッケージ管理、モデルブラウザなど）は使わないため、必要な部分だけを持つアプリにする。

## 2. 範囲

| 機能 | 範囲 |
|---|---|
| 生成画面 | Text to Image と Image to Image。パラメータの指定は SM と同じ水準を目指す |
| 生成画像の管理 | SM と同等でなくてよい。一覧、検索、パラメータの呼び戻し、i2i への送信、削除を一定水準で |
| モデル管理 | ダウンロードはしない。あらかじめ置いたモデルを一覧・管理するだけ。できればメタ情報の検索 |
| バックエンド | アプリに組み込み、初回起動時だけ wslc のセットアップを行う。インストール内容は固定 |
| 対象外 | 任意のワークフローの編集、他のパッケージ、モデルのダウンロード、その他 SM の機能 |

## 3. ライセンスとコードの扱い

- ライセンスは MIT に Commons Clause v1.0 を付したもの（販売は不可。使用・改変・無償の再配布は可）。以前は PolyForm Strict 1.0.0 だった（[history/16-license.md](history/16-license.md)）。
- SM は AGPL-3.0 のため、SM のコードはコピー・移植しない。SM は画面構成と機能の挙動の参考にとどめる。
- ComfyUI のノード名・入力名・API は ComfyUI 側の仕様として使う（ComfyUI 本体のソースで確認する）。ComfyUI は別プロセスとして HTTP/WebSocket で使うだけで、コードは取り込まない。

## 4. 全体の構成

```
Latent Studio（Tauri）
├─ フロントエンド（React + TypeScript）
│   ├─ 生成画面（Config / Prompt / Image Output / Gallery）
│   ├─ ワークフローの組み立て（パラメータ → ComfyUI の API 形式のグラフ）
│   └─ ComfyUI クライアント（キュー投入、進捗、画像の送受信）
└─ バックエンド（Rust）
    ├─ ComfyUI への HTTP / WebSocket の中継
    ├─ wslc の管理（イメージ、venv ボリューム、起動・停止、後処理）
    └─ ファイル操作（モデルフォルダの走査、生成画像の保存）
          │
          ▼  http://127.0.0.1:8188
    ComfyUI（wslc のコンテナ内）
```

### 4.1 ComfyUI との通信は Rust を経由する

- ComfyUI は、ループバックアドレスで待ち受けているとき、`Origin` ヘッダーのホストが `Host` と違うリクエストや `Sec-Fetch-Site: cross-site` のリクエストを 403 で拒否する（`server.py` の `create_origin_only_middleware`）。Tauri の画面（オリジン `http://tauri.localhost` など）から直接 `fetch` すると、これに当たる。
- `--enable-cors-header` を付ければ通るが、`*` にすると、ブラウザで開いた任意のサイトからもローカルの ComfyUI にジョブを投入できるようになる。
- そのため、HTTP と WebSocket は Rust 側から送る（`Origin` を付けない）。Rust 側は接続先をループバックアドレスに限定し、画面から任意の URL への中継に使えないようにする。
- ブラウザだけで画面を確認する場合（`npm run dev`）は、ブラウザの `fetch` / `WebSocket` を使う。このときだけ ComfyUI 側に `--enable-cors-header http://localhost:1420` が必要。

### 4.2 ワークフローは独自のビルダーでコードから組み立てる

- パラメータからノードのグラフ（API 形式の JSON）をコードで組み立てる。テンプレートの JSON を置き換える方式は、HiresFix や Upscaler の有無・順番でグラフの形が変わるため採らない。
- 処理の途中の状態を「潜在表現（LATENT）か画像（IMAGE）か」で持ち、各ステップが必要な形に変換して使う（VAEDecode / VAEEncode を必要なときだけ挟む）。これでステップの順番を入れ替えても組み立てられる。
- 組み立て結果は単体テストでグラフの形を確認し、実際の ComfyUI に投入して入力の検証（`/prompt` の validation）が通ることも確認する。

## 5. 進み具合

- [x] 段階 0：アプリの土台
- [x] 段階 1：ComfyUI との通信とワークフローの組み立て（Windows 実機での確認は未）
- [x] 段階 2：プロンプトの機能（Windows 実機での確認は未）
- [x] 段階 3：バックエンドのセットアップと起動（wslc）（Windows 実機での確認は未）
- [x] 段階 4：モデル管理（Windows 実機での確認は未）
- [x] 段階 5：生成画像の管理（Windows 実機での確認は未）
- [x] 段階 6：生成機能の追加（Windows 実機での確認は未）
- [x] 段階 7：やり残しのうち、実機なしで作れるものの対応（Windows 実機での確認は未）
- [x] 段階 8：GitHub Actions（PR のテスト、Windows のインストーラーとポータブル版の手動ビルド）（ビルドした exe の実機での起動は未確認）
- [x] アプリのデータフォルダの名前を `LatentStudio` に変更し、構成とファイルの置き場所を [architecture.md](architecture.md) にまとめた（Windows 実機での移動は未確認）
- [x] バックエンドの画面の整理：タイトルバーのランプと歯車、インストール画面の必要なもののチェック、設定画面、モデルフォルダの既定をドキュメントに（Windows 実機での確認は未）
- [x] wslc の修正：アプリ専用のセッション `latent-studio`、cache ボリュームを app ボリュームに統合、容量の確認と削除、ビルドのキャッシュの削除、Dockerfile をキャッシュのフォルダに（Windows 実機での確認は未）
- [x] 不具合の修正：ComfyUI のバージョン一覧の 403、バックエンドの画面のサイズとログの追従、シードの更新のタイミング、Ctrl+Enter での停止、wslc の後片付けの追加、Civitai の情報の取得対象と Civitai を開くボタン、config・output・Dockerfile をドキュメントに、終了時の確認、タイトルバーのボタンの形（Windows 実機での確認は未）
- [x] 画面の使い勝手の修正：プロジェクトのタブ、画像の右クリックのメニュー、画像の拡大・ドロップ・フォルダ、ウィンドウの状態の保存と二重起動の防止（Windows 実機での確認は未）
- [x] v0.1.0 の前の見直し：ファイルの分割、ドキュメントの整理、CSP の設定、Civitai の API キーの送り先の制限（Windows 実機での確認は未）
- [x] ライセンスを MIT + Commons Clause に変更し、第三者ソフトウェアのライセンス表示（`THIRD-PARTY-NOTICES`）を同梱

### 5.1 やり残し

未対応・未確認の項目は issue [#13](https://github.com/h2ayashiii/latent-studio/issues/13) で管理する（このファイルには書かない）。

## 6. 実装の記録

各段階で実装した内容、確認済みの項目、未確認の項目は [history/](history/) に段階ごとに分けて置いている。各段階の「確認」は、その段階を終えたと判断する条件。

| ファイル | 内容 |
|---|---|
| [00-app-foundation.md](history/00-app-foundation.md) | 段階 0：アプリの土台 |
| [01-comfyui-workflow.md](history/01-comfyui-workflow.md) | 段階 1：ComfyUI との通信とワークフローの組み立て |
| [02-prompt.md](history/02-prompt.md) | 段階 2：プロンプトの機能 |
| [03-backend-wslc.md](history/03-backend-wslc.md) | 段階 3：バックエンドのセットアップと起動（wslc） |
| [04-models.md](history/04-models.md) | 段階 4：モデル管理 |
| [05-gallery.md](history/05-gallery.md) | 段階 5：生成画像の管理 |
| [06-generation-addons.md](history/06-generation-addons.md) | 段階 6：生成機能の追加 |
| [07-leftovers.md](history/07-leftovers.md) | 段階 7：やり残しのうち、実機なしで作れるものの対応 |
| [08-github-actions.md](history/08-github-actions.md) | 段階 8：GitHub Actions |
| [09-data-folders.md](history/09-data-folders.md) | データフォルダの名前の変更 |
| [10-cache-and-output.md](history/10-cache-and-output.md) | キャッシュの置き場所と output フォルダの変更 |
| [11-backend-ui.md](history/11-backend-ui.md) | バックエンドの画面の整理 |
| [12-bug-fixes.md](history/12-bug-fixes.md) | 不具合の修正 |
| [13-ux-fixes.md](history/13-ux-fixes.md) | 画面の使い勝手の修正 |
| [14-wslc-session.md](history/14-wslc-session.md) | wslc のセッションとボリュームの修正 |
| [15-release-review.md](history/15-release-review.md) | v0.1.0 の前の見直し（ファイルの構成、ドキュメント、安全性） |
| [16-license.md](history/16-license.md) | ライセンスの変更（MIT + Commons Clause）と第三者ソフトウェアのライセンス表示 |
| [17-ci-trigger.md](history/17-ci-trigger.md) | CI を動かすタイミングの変更（PR の作成時とラベル `run-ci`） |
| [18-release-build.md](history/18-release-build.md) | Windows のビルドとリリース（タグからの GitHub Release） |
| [19-icon-installer.md](history/19-icon-installer.md) | アイコンとインストーラーの画像 |
| [20-images-sidebar-and-model-meta.md](history/20-images-sidebar-and-model-meta.md) | Images 画面のサイドバー改善・フォルダ操作と、Civitai メタ情報のサムネイル PNG 埋め込み |
| [21-gallery-models-performance.md](history/21-gallery-models-performance.md) | Images / Models ギャラリーの高速化とキャッシュ最適化（仮想スクロール・`asset://` サムネイル・メタ情報キャッシュ・監視抑制） |
| [22-prompt-completion.md](history/22-prompt-completion.md) | プロンプトの `<種類:名前>` への統一と、タグの CSV による単語の候補 |
| [23-images-models-ux-fixes.md](history/23-images-models-ux-fixes.md) | Images / Models タブのキーボード操作・状態保持・フィルター/ソート永続化とリセット・Folders UI 修正 |
| [24-generate-ux-fixes.md](history/24-generate-ux-fixes.md) | Generate タブの UX/UI 改善（タブ並び替え、Generate 欄・Batch 配置変更、ボタン幅固定、メタデータ反映修正、Sampler/Scheduler 統一・降順、ユーザー Presets、Seed ロックボタン、Gallery ボタン削除） |
| [25-anima-support.md](history/25-anima-support.md) | Anima 系・単一 TE 拡散モデル対応（Anima / Krea 2 / MOSS-Image 向け `CLIPLoader` `type` 対応、Model 自動判別、`Text Enc.`/`VAE` 動的切替、Flow Shift・CFGZeroStar・Kohya Deep Shrink、メタデータ抽出） |
| [26-generation-queue.md](history/26-generation-queue.md) | プロジェクトごとの生成キュー実装（通常生成・全ステップ実行のプロジェクト別キュー投入、順次実行、Queue ダイアログ・プロジェクトタブ・GenerateBar の状態表示と取り消し） |
| [27-ux-spec-fixes.md](history/27-ux-spec-fixes.md) | 仕様修正（Sampler/Scheduler 昇順化、All-in-One/Split 表記統一、起動時ウィンドウちらつき防止、未接続時ダミー一覧の削除） |
| [28-local-data-and-wildcards.md](history/28-local-data-and-wildcards.md) | 設定・`config` の `%LOCALAPPDATA%` への統一と、`Wildcards` のドキュメントへの移動 |
| [29-high-severity-audit-fixes.md](history/29-high-severity-audit-fixes.md) | コード監査における重要度「高」16項目（セキュリティ・バグ・パフォーマンス）の修正 |
| [30-medium-severity-audit-fixes.md](history/30-medium-severity-audit-fixes.md) | コード監査における重要度「中」18項目（セキュリティ・バグ・パフォーマンス・保守性）の修正 |
| [31-low-severity-perf-fixes.md](history/31-low-severity-perf-fixes.md) | コード監査における重要度「低」パフォーマンス項目の修正 |
| [32-gallery-cache-and-prompt-weight.md](history/32-gallery-cache-and-prompt-weight.md) | ギャラリーサムネイルの `.thumb` 化・キャッシュ削除ボタン追加、プロンプト `Ctrl + ↑ / ↓` 強調倍率調整、タグ補完の発動条件改善 |
| [33-unified-settings.md](history/33-unified-settings.md) | 画面各所に分散していた設定（歯車）をタイトルバー右上のタブ構成 Settings ダイアログ（ComfyUI / Models / Images / Backend）に統合 |

## 7. 動作確認の分担

[testing.md](testing.md) の「動作確認の分担」を参照。
