# バックエンドの画面の整理（実装済み・Windows 実機での確認は未）

- タイトルバーのランプ：未インストール（セットアップが必要、または wslc がない）は赤で「Install backend」。クリックでインストール画面を開く。インストール済みは緑（起動中は塗りつぶし、停止中は輪）で、停止中はクリックで起動、起動中はクリックで「Stop ComfyUI」のメニュー。横の歯車でインストール画面を開く。セットアップ・起動・停止の途中は黄色。
- インストール画面（`BackendDialog.tsx`）：必要なもののチェック、PyTorch の種類、ComfyUI のバージョン、Install（再セットアップ）・Cancel・Uninstall、ログ。モデルフォルダ、ポート、GPU、自動起動、追加の引数は設定画面に移した（どれも ComfyUI の起動時に使うので、セットアップの前に決める必要がない）。
- 必要なもののチェック（`src-tauri/src/backend/checks.rs`、`backend_checks`）：Windows のビルド（22000 以上を Windows 11 とする）、`wsl.exe --version`、wslc、`nvidia-smi` の GPU 名・メモリ・ドライバ、PyTorch の種類とドライバ（CUDA 13.0 はドライバ 580 以上、未満なら CUDA 12.6 を勧める警告）、空き容量（20 GB 未満で警告。目安の値）。wslc がないときだけエラーで、Install を押せない。各コマンドは 15 秒で打ち切り、コンソールの窓は出さない。
- ComfyUI のバージョン：GitHub の `/tags`（名前順で 100 件までのため新しい版が漏れうる）から `/releases`（下書きとプレリリースを除く）に変えた。画面は入力欄と datalist（入力中の値で候補が絞られ、1 件しか出なかった）から select にし、画面を開いたときに読む。
- 設定画面（`SettingsDialog.tsx`、⋮ →「Settings...」）：モデルフォルダ（Change...・Default・Open）、ポート、GPU の使用、アプリと同時に起動、追加の引数。起動中の ComfyUI が古いモデルフォルダや設定のままなら「Restart ComfyUI」を出す（`BackendInfo.mountedModelsDir` など）。Models 画面の「Change」も設定画面を開く。
- モデルフォルダ：既定を `ドキュメント\LatentStudio\Models` にし、ComfyUI の models フォルダの構成だけにした（Stability Matrix の構成と、構成の選択を削除）。既定のときはサブフォルダを作る。ComfyUI の起動のたびにマウントするので、変えた後は再起動だけでよい。設定ファイルの古い `modelLayout` は読み飛ばす。
- 確認済み（Linux）：Rust の単体テスト（既定のモデルフォルダとその変更、サブフォルダの作成、リリース一覧の読み取り、チェックの各判定）、clippy、Windows 向けの `cargo check`。画面：ブラウザで Tauri の API を模擬して、赤いランプからのインストール、バージョンの select、チェックの表示、歯車、設定画面のモデルフォルダの変更と再起動の案内、ランプからの停止。
- 未確認：Windows 実機での `wsl.exe --version` と `nvidia-smi` の出力の読み取り、GitHub の releases の取得（この環境からは GitHub の API に届かない）、ドキュメントを OneDrive に移している環境でのモデルフォルダ。
