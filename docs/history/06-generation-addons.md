# 段階 6：生成機能の追加（実装済み・Windows 実機での確認は未）

- SM の Inference にある Addons、FaceDetailer、Styles を、ComfyUI のノードで実装する。ノード名と入力は ComfyUI 本体と各カスタムノードのソース（下の表のコミット）で確認した。
- 実装：`src/lib/comfy/workflow.ts`（グラフの組み立て）、`src/lib/comfy/nodes.ts`（カスタムノードの判定）、`src/components/ConfigPanel.tsx`（Addons と FaceDetailer の設定）、`src/components/PromptPanel.tsx` と `src/lib/styles.ts`（Styles）、`src-tauri/src/backend/plan.rs`（カスタムノードのインストール、モデルフォルダ）。

## 内容

| 機能 | 使うノード | 設定 |
|---|---|---|
| FreeU | `FreeU_V2`（本体） | B1、B2、S1、S2 |
| RescaleCFG | `RescaleCFG`（本体） | Multiplier |
| PAG（Perturbed-Attention Guidance） | `PerturbedAttentionGuidance`（本体） | Scale |
| SAG（Self-Attention Guidance） | `SelfAttentionGuidance`（本体） | Scale、Blur sigma |
| ControlNet（複数可） | `ControlNetLoader`、`ControlNetApplyAdvanced`（本体）、前処理は `Canny`（本体）か `AIO_Preprocessor`（controlnet_aux） | モデル、画像、前処理（なし＝画像がそのままヒント）、解像度、強さ、開始・終了 |
| IPAdapter（複数可） | `IPAdapterUnifiedLoader`、`IPAdapterAdvanced`（IPAdapter_plus） | プリセット、画像、強さ、Weight type、開始・終了 |
| LayerDiffuse（透過画像） | `LayeredDiffusionApply`、`LayeredDiffusionDecodeRGBA`（layerdiffuse） | 設定（SD1.5 / SDXL、Attention / Conv Injection）、強さ |
| FaceDetailer（ステップ） | `UltralyticsDetectorProvider`（Impact Subpack）、`SAMLoader`、`FaceDetailer`（Impact Pack） | 検出モデル、SAM（なしも可）、Guide / Max size、ステップ数、Denoise、しきい値、Dilation、Crop factor、Feather、Cycles、顔用のプロンプト（空ならメインのプロンプト） |
| Styles | （プロンプトの文字列の置き換え） | 保存したスタイルを選んで適用。`{prompt}` があればそこにプロンプトを入れ、なければ末尾に `, ` で追加。否定プロンプトも同じ |

- Addons は一覧の順にモデルへ適用する。ControlNet は条件付け（positive / negative）に順に連結し、HiresFix の再サンプリングにも同じ条件付けを使う。LayerDiffuse は最後に適用し、最後の VAEDecode の代わりに `LayeredDiffusionDecodeRGBA` で透過 PNG にする（最後の状態が画像のとき（Upscaler や FaceDetailer の後）は透過にならず、警告を出す）。
- ControlNet と IPAdapter の画像は、生成のたびに ComfyUI へアップロードする（ギャラリーの画像はアプリの ComfyUI なら `[output]` で参照）。PNG に埋め込むパラメータには画像のデータを入れない。
- カスタムノードがない ComfyUI（外部の ComfyUI など）では、設定欄に必要なノードを表示し、生成時にエラーにする（`/object_info` で判定）。
- 保存したスタイルはアプリの localStorage（`latent-studio.styles`）に置く。SM の既定のスタイルはライセンスのため同梱しない（空から作る）。

## カスタムノード

- 段階 3 のセットアップで、次のリポジトリをコミットを固定して `/app/custom_nodes/<名前>` に取得し（`git fetch --depth 1 <コミット>`）、`requirements.txt` があれば venv に入れる。すでにそのコミットなら取得しない。アプリにはコードを含めない（実行時にダウンロードする）。各ライセンスはそれぞれのリポジトリのもの。
- 一覧（`CUSTOM_NODES`）が変わるとセットアップの記録（`customNodes`）と合わなくなり、「The extra nodes changed」としてセットアップをやり直す。段階 5 までにセットアップした環境も 1 回やり直しになる。

| フォルダ | リポジトリ | コミット | ライセンス |
|---|---|---|---|
| comfyui_controlnet_aux | Fannovel16/comfyui_controlnet_aux | c2655d2 | Apache-2.0 |
| ComfyUI_IPAdapter_plus | cubiq/ComfyUI_IPAdapter_plus | a0f451a | GPL-3.0 |
| ComfyUI-Impact-Pack | ltdrdata/ComfyUI-Impact-Pack | 18ca64f | GPL-3.0 |
| ComfyUI-Impact-Subpack | ltdrdata/ComfyUI-Impact-Subpack | b4bf952 | AGPL-3.0 |
| ComfyUI-layerdiffuse | huchenlei/ComfyUI-layerdiffuse | b4f6a9e | Apache-2.0 |

## モデルフォルダ（`extra_model_paths.yaml` に追加）

| ComfyUI のキー | SM の構成 | ComfyUI の構成 |
|---|---|---|
| ipadapter | IpAdapter、IpAdapters15、IpAdaptersXl | ipadapter |
| clip_vision（IPAdapter が使う。既存） | ClipVision | clip_vision |
| ultralytics / ultralytics_bbox / ultralytics_segm | Ultralytics、Ultralytics/bbox、Ultralytics/segm | ultralytics、ultralytics/bbox、ultralytics/segm |
| sams | Sams | sams |
| layer_model | （コンテナ内の `/app/models/layer_model`） | layer_model |

- 利用者が置くもの：ControlNet のモデル、IPAdapter のモデルと CLIP Vision（ファイル名は IPAdapter_plus の README のとおり）、FaceDetailer の検出モデル（例：`Ultralytics/bbox/face_yolov8m.pt`。既定値はこの名前）、SAM（任意）。
- 自動でダウンロードされるもの：LayerDiffuse のモデル（初回使用時に Hugging Face から）、controlnet_aux の前処理のモデル（初回使用時に Hugging Face から `custom_nodes/comfyui_controlnet_aux/ckpts` へ）。どちらもコンテナからのネットワーク接続が必要。

## 確認済み（エージェントの環境、Linux）

- 単体テスト（TypeScript）：各 Addon のグラフ（順番、ControlNet 2 つの連結と前処理、HiresFix が ControlNet の条件付けを使うこと、IPAdapter、画像やノードがないときのエラー、LayerDiffuse の透過のデコードと警告、FaceDetailer、Styles の適用）。
- 単体テスト（Rust）：セットアップの環境変数に `CUSTOM_NODES` が入ること、コミットの固定、カスタムノードが変わったときにセットアップが必要と判定すること、モデルフォルダの YAML。
- 実際の ComfyUI（CPU、ダミーのモデル）：本体のノード（FreeU、RescaleCFG、PAG、SAG、ControlNet と Canny、HiresFix）のグラフが `/prompt` の検証を通ること（`npm run test:integration`）。
- セットアップのスクリプトのカスタムノードの部分：コミットを指定した取得と、2 回目は取得しないこと（pip は除いて実行）。
- 実際の ComfyUI（CPU、ダミーのモデル）に 5 つのカスタムノード（上の表のコミット）と各 `requirements.txt` を入れて：すべて読み込みに失敗せず、`pip check` で依存関係の不整合がなく、torch が置き換わらないこと。カスタムノードのグラフ（AIO_Preprocessor の ControlNet、IPAdapter、FaceDetailer、LayerDiffuse）が `/prompt` の検証を通ること（`COMFY_CUSTOM_NODES=1 npm run test:integration`）。
- 画面：ブラウザで Addons の追加・設定、Styles のメニュー。Windows 向けの型チェック。

## 未確認

- 実際のモデルでの実行（検証はダミーのモデルで、グラフの形と入力の値まで）。
- opencv が 3 種類（opencv-python、opencv-contrib-python、opencv-python-headless）同時に入る。Linux の CPU 版では `import cv2` は動いたが、GPU 版のコンテナでの動作は未確認。
- onnxruntime-gpu（controlnet_aux の一部の前処理）が CUDA 13 の torch と合うか。
- Windows 実機での実際の生成（各 Addon の効果、FaceDetailer、透過 PNG）。
