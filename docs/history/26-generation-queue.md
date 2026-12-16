# 26. プロジェクトごとの生成キュー実装

## 実装した内容

1. **生成キュー管理モジュール（[src/lib/generationQueue.ts](../../src/lib/generationQueue.ts)）**
   - `prepareQueuedGeneration`：プロジェクトごとに生成ジョブ（通常生成および `allSteps: true` の全ステップ生成）をパラメータのスナップショット付きで生成。同一プロジェクトがすでに実行中または待機中の場合は二重投入しない（同一プロジェクト内の複数生成は Batch Size / Batches で扱う前提）。
   - `randomizeSeed` が有効な場合はキュー投入時にシードを決定してプロジェクトに反映し、`allSteps` で表示中の画像がある場合はそのシードを再利用して元のプロジェクト設定は変更しない。
   - `getProjectGenerationState` / `removeQueuedJob` / `removeQueuedProject`：プロジェクト単位のステータス（`idle` / `running` / `queued`）と待機順位・削除操作を提供。

2. **アプリ本体のキュー実行とプロジェクト単位の制御（[src/App.tsx](../../src/App.tsx)）**
   - 単一実行だった `generate` をプロジェクト別キューへ積み、`useEffect` で待機キューから 1 件ずつ順次実行する形に変更。
   - 実行中プロジェクト以外のプロジェクトタブへ切り替えたときは、Generate Image ボタンおよび全ステップ実行ボタン（ロケットアイコン）が有効のままとなり、キューへ追加可能。
   - プロジェクトを閉じたとき（`closeProject`）は、そのプロジェクトが実行中なら中断、待機中ならキューから削除する。
   - `Ctrl+Enter` も表示中のアクティブプロジェクトの状態に応じてキュー投入またはキャンセル／キュー取り消しを行う。

3. **UI の更新**
   - [src/components/GenerateBar.tsx](../../src/components/GenerateBar.tsx)：アクティブプロジェクトが `running` のときは `Cancel`、`queued` のときは `Cancel (#N)` を表示し、Queue ボタンに待機件数バッジを表示。
   - [src/components/QueueDialog.tsx](../../src/components/QueueDialog.tsx)：アプリ内のプロジェクトキュー（実行中・待機中、全ステップ実行表示、個別削除、待機一括クリア）を表示し、ComfyUI 接続時は ComfyUI 側のキューも併せて表示。未接続時のダミー生成でもキューが動作するよう案内を更新。
   - [src/components/ProjectTabs.tsx](../../src/components/ProjectTabs.tsx)：実行中・待機中のプロジェクトタブにステータスインジケーターを表示。

4. **単体テスト（[src/lib/__tests__/generationQueue.test.ts](../../src/lib/__tests__/generationQueue.test.ts)）**
   - パラメータスナップショット、同一プロジェクトの二重投入防止、別プロジェクトのキュー投入、`allSteps` のシード再利用と非破壊性、状態取得・削除のテストを追加。

## 確認したこと

- 実装した全ファイルのコードレビューおよび型・Props 整合性の確認。

## 未確認のこと

- 本環境のネットワーク制限により `npm ci` が完了できず、`npm run build`・`npm test`・`cargo clippy`・`cargo test` は未実行。
- Windows 実機・wslc・GPU・WebView2・ComfyUI 実接続での動作確認は未実施。
