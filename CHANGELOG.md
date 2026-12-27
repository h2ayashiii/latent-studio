# 変更履歴

## 0.1.0（未リリース）

最初の版。機能の一覧は [docs/features.md](docs/features.md)、各段階の実装の記録は [docs/history/](docs/history/) にあります。

- 生成画面：Text to Image / Image to Image のプロジェクト（左端タブのドラッグ＆ドロップ並び替え、実行中・待機中インジケーター）、プロジェクトごとの生成・全ステップ実行キュー（複数プロジェクトの順次実行、待機件数バッジ、Queue ダイアログでの一覧・削除・一括クリア）、Model 選択による `All-in-One (SD15 / SDXL)` と `Split (FLUX / Anima)` 等（`UNETLoader` + `CLIPLoader` + `VAELoader`）の自動判別（Text Enc. / VAE の動的必須化・差し替え対応、精度・TE Type・TE Device 選択）、Config・Prompt（下段に Batch 設定付きの Generate 欄、固定幅 Generate/Cancel ボタン）・Image Output・Gallery（不要ボタン削除）、ComfyUI での生成と未接続時のダミー生成（未接続時はモデル等のファイル一覧を空欄表示）、Sampler/Scheduler 表記統一と昇順ソート、ユーザー定義サイズプリセット、Seed ロックボタン、画像ドロップ時の全パラメータ反映、起動時のウィンドウちらつき防止
- プロンプト：LoRA、埋め込み、コメント、入力補完、色分け、ワイルドカード、選択肢、Styles、`(...)` 内での `Ctrl + ↑ / ↓` による強調倍率の 0.1 刻み調整（`1.0` は括弧のみ）。外部のファイルを読むものは `<lora:名前:強さ>`・`<embedding:名前>`・`<wildcard:名前>` にそろえ、`<` と 1 文字で種類、その後に名前の候補を出す。`ドキュメント\LatentStudio\Tags` に置いたタグの CSV（列は `tag,count,aliases`）から、3 文字以上で単語の候補を出す（区切り記号や「記号＋スペース」の後の単語にも対応）
- Addons と Steps：FreeU、Kohya Deep Shrink（`PatchModelAddDownscale`）、RescaleCFG、CFGZeroStar、Flow Shift（`ModelSamplingAuraFlow`）、PAG、SAG、ControlNet、IPAdapter、LayerDiffuse、HiresFix、Upscaler、FaceDetailer、Refiner
- バックエンド：ComfyUI の WSL Containers（wslc）でのセットアップ・起動・停止・アンインストール、必要なもののチェック、アプリ専用のセッション、WSL の中の容量の確認と削除
- 生成画像：output フォルダをそのままギャラリーとして使う一覧・検索・パラメータの呼び戻し、A1111 形式のパラメータの書き込み、Generated Images（Output）を既定としたサイドバー構成、フォルダの作成（右クリックメニュー）・名前変更・削除（ごみ箱へ移動）・移動、お気に入り、名前の一括変更、矢印キーによる移動、タブ切替時の状態記憶・フィルター/ソート永続化とリセットボタン、仮想スクロールと `asset://` サムネイル（`.thumb` 拡張子）・軽量一覧による高速化、設定画面のキャッシュ削除ボタン
- モデル：モデルフォルダの一覧・検索、`.cm-info.json` と Civitai の情報（メインのサムネイル 1 枚にメタ情報を埋め込んだ `<モデル名>.preview.png` をモデルと同じフォルダへ保存）、手入力の情報、タブ切替時のカテゴリ・選択記憶、フィルター/ソート永続化とリセットボタン、仮想スクロール・サイドカーキャッシュ・`asset://` サムネイルによる高速化
- GitHub Actions：PR の作成時とラベル `run-ci` でのテスト、Windows のインストーラーとポータブル版の手動ビルド、タグからのリリース
- アイコンとインストーラー：新しいアプリのアイコン。インストーラーの画面の画像（サイドバーとヘッダー）、インストーラーとアンインストーラーのアイコンをアプリと同じに
- ライセンス：Commons Clause を付した MIT ライセンス。第三者ソフトウェアのライセンス表示（`THIRD-PARTY-NOTICES`）をアプリに同梱
- 保存場所の整理：設定ファイルと自動生成する `extra_model_paths.yaml` を `%LOCALAPPDATA%\LatentStudio\` にまとめ（`%APPDATA%\LatentStudio\` を使用しない）、ワイルドカードを `ドキュメント\LatentStudio\Wildcards\` に移動（既存ファイルの自動移行は行わない）
- 設定画面の統合：タイトルバーの各コントロール・Images 画面・Models 画面に分散していた設定（歯車）をタイトルバー右上の歯車ボタン 1 つに集約し、ComfyUI / Models / Images / Backend のタブ構成に整理
