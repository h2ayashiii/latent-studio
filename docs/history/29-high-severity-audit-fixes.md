# コード監査における重要度「高」16項目の修正（実装済み・CI / Windows 実機での確認は未）

## 実装した内容

### セキュリティ
1. **ComfyUI HTTP リレーの SSRF 対策**（[src-tauri/src/comfy.rs](../../src-tauri/src/comfy.rs)）
   - `ComfyState::default()` の `reqwest::Client` に `.redirect(reqwest::redirect::Policy::none())` を設定し、3xx リダイレクトによるループバック外ホストへの遷移を禁止した。
2. **画像エクスポートの保存ダイアログを Rust 側へ移行・画像ヘッダ検証追加**（[src-tauri/src/gallery/commands.rs](../../src-tauri/src/gallery/commands.rs)、[src/lib/imageActions.ts](../../src/lib/imageActions.ts)、[src-tauri/capabilities/default.json](../../src-tauri/capabilities/default.json)）
   - `gallery_export` / `gallery_export_bytes` でフロントエンド指定の任意保存先パスを受け取るのを廃止し、Rust 側で `tauri_plugin_dialog::DialogExt` の OS 保存ダイアログを開いて選択先へ書き込む構造に変更した。
   - `gallery_export_bytes` に PNG/JPEG/WebP/GIF マジックバイト検証を追加し、不要になった `dialog:allow-save` 権限を `capabilities/default.json` から削除した。
3. **Civitai API URL 上書きの本番ビルド無効化**（[src-tauri/src/models/civitai.rs](../../src-tauri/src/models/civitai.rs)）
   - `LATENT_STUDIO_CIVITAI_URL` の読み取りおよび `self.base` オリジン許可を `#[cfg(test)]` に限定し、本番ビルドでは常に `https://civitai.com`（HTTPS）のみへ API キーを送信するようにした。

### Rust バックエンドのバグ修正・パフォーマンス改善
4. **Windows 大文字・小文字のみ異なる保存／リネーム時のデータ消失防止**（[src-tauri/src/gallery/mod.rs](../../src-tauri/src/gallery/mod.rs)）
   - `same_path_entry()` を追加し、`free_name` / `free_name_lazy` での同一ファイル判定および `Gallery::store` の `remove_file(&source)` 前チェックで Windows の大文字・小文字同一実体を誤削除しないようにした。
5. **セットアップ後クリーンアップ中のキャンセルによる新規 venv 破損防止**（[src-tauri/src/backend/core.rs](../../src-tauri/src/backend/core.rs)）
   - `run_setup()` が `SetupCommit` を返す形に改め、`backend.json` の保存とセットアップ後クリーンアップを `tokio::select!` の外へ移動した。
6. **`Backend::start()` と `watch_exit()` の競合による `Phase::Running` 永久固着の防止**（[src-tauri/src/backend/core.rs](../../src-tauri/src/backend/core.rs)）
   - `start()` で `Phase::Running` へ遷移する際、`self.shared.lock()` 内で `shared.run.is_some()` をアトミックに検証し、既に終了していればエラーとして `idle_status` へ戻すようにした。
7. **`process::run_quiet` の子プロセス孤立防止**（[src-tauri/src/backend/process.rs](../../src-tauri/src/backend/process.rs)）
   - `.kill_on_drop(true)` を追加し、タイムアウトやキャンセル時に `wslc` 子プロセスが残留しないようにした。
8. **先頭語 1 文字タグ（`t_shirt`, `1_girl`, `v_neck` 等）の検索インデックス修正**（[src-tauri/src/tags.rs](../../src-tauri/src/tags.rs)）
   - `add_word_prefixes()` で `split('_')` ではなく先頭および各 `'_'` 直後から `prefix2(&name[start..])` を登録するよう修正し、単体テストを追加した。
9. **モデルフォルダのシンボリックリンク／NTFS ジャンクション・大文字小文字差異への対応**（[src-tauri/src/models/scan.rs](../../src-tauri/src/models/scan.rs)、[src-tauri/src/models/tests.rs](../../src-tauri/src/models/tests.rs)）
   - `inspect_model_file()` で各 `model_folders()` を個別に `canonicalize()` して `strip_prefix` するよう変更し、単体テストを追加した。
10. **Civitai API / `.cm-info.json` の JSON `null` 配列対応**（[src-tauri/src/models/info.rs](../../src-tauri/src/models/info.rs)、[src-tauri/src/models/tests.rs](../../src-tauri/src/models/tests.rs)）
    - `deserialize_null_default` を導入して `trained_words` / `images` / `tags` 等の `null` を空 `Vec` として読み込めるようにし、単体テストを追加した。
11. **`models` / `gallery` のブロッキング I/O・長時間ロック・二重 JSON パース・EXIF 全量読み込みの改善**（[src-tauri/src/models/mod.rs](../../src-tauri/src/models/mod.rs)、[src-tauri/src/models/info.rs](../../src-tauri/src/models/info.rs)、[src-tauri/src/models/store.rs](../../src-tauri/src/models/store.rs)、[src-tauri/src/gallery/mod.rs](../../src-tauri/src/gallery/mod.rs)、[src-tauri/src/gallery/meta.rs](../../src-tauri/src/gallery/meta.rs)、[src-tauri/src/gallery/commands.rs](../../src-tauri/src/gallery/commands.rs)）
    - `info::from_civitai_value` / `merge_civitai_model_value` を追加して `Value::to_string()` による二重シリアライズを廃止し、`ModelManager::list` の Civitai JSON 読み込みを `self.index` ロック外へ移動した。
    - `ModelManager::hash` / `fetch_civitai` / `ensure_hash` / `fetch_one` のディスク I/O と `models_save_user_info` / `models_settings` / `models_save_settings`、`gallery_set_output` / `gallery_settings` / `gallery_save_settings` を `tokio::task::spawn_blocking` で実行するよう変更した。
    - `Gallery::list_with_prune` の `meta::read` を `self.index` ロック外へ移動し、`meta::read` の JPEG/WebP EXIF 読み取りを `BufReader` + `Seek` のストリーミング方式に変更した。

### フロントエンドのバグ修正・パフォーマンス改善
12. **`loadWildcards` の `<wildcard:name>` 構文対応**（[src/lib/generation.ts](../../src/lib/generation.ts)）
    - `__` だけでなく `/<wildcard:/i` も判定対象に追加した。
13. **`useComfy.connect()` の競合状態・WebSocket リーク対策**（[src/lib/useComfy.ts](../../src/lib/useComfy.ts)）
    - `attemptRef` 世代カウンタを導入し、並列接続・切断・アンマウント時の古い接続破棄と `refreshOptions` の接続一致検証を追加した。
14. **生成画像の Object URL (`blob:`) リーク対策**（[src/lib/generation.ts](../../src/lib/generation.ts)、[src/App.tsx](../../src/App.tsx)）
    - ギャラリー保存成功時は返却されたファイル URL（`storedItem.url`）を再利用して `Blob` URL を生成しないようにし、未保存画像で作った `blob:` URL は途中失敗・出力置換・タブ閉鎖時に未参照のものを `URL.revokeObjectURL` で解放するようにした。
15. **UI コンポーネントの操作不能・状態破損バグ 4 件の修正**（[src/components/Controls.tsx](../../src/components/Controls.tsx)、[src/components/ZoomImage.tsx](../../src/components/ZoomImage.tsx)、[src/components/ImageBrowser.tsx](../../src/components/ImageBrowser.tsx)、[src/components/ContextMenu.tsx](../../src/components/ContextMenu.tsx)、[src/components/PromptPanel.tsx](../../src/components/PromptPanel.tsx)）
    - `NumberBox`: `nudge()` で `setText` も更新するよう修正。
    - `ZoomImage`: `.zoom-label` に `onPointerDown={(e) => e.stopPropagation()}` を追加し、`src` 変更時・`onLostPointerCapture` 時の `drag` リセットと `naturalHeight` ガードを追加。
    - `ImageBrowser` / `ContextMenu`: メニュー表示中のグリッド `onKeyDown` を抑止し、`ContextMenu` の `Escape` で伝播を止めるよう修正。
    - `PromptPanel`: `useLineHeights` に `!collapsed` を渡して再展開時の `ResizeObserver` 再登録・同値更新抑止・折りたたみ時の補完クリアを行うよう修正。
16. **高頻度イベント（ログ・進捗・仮想スクロール）の再レンダリング最適化**（[src/lib/backend.ts](../../src/lib/backend.ts)、[src/components/BackendDialog.tsx](../../src/components/BackendDialog.tsx)、[src/lib/models.ts](../../src/lib/models.ts)、[src/components/ModelBrowser.tsx](../../src/components/ModelBrowser.tsx)、[src/lib/useVirtualGrid.ts](../../src/lib/useVirtualGrid.ts)、[src/components/ImageBrowser.tsx](../../src/components/ImageBrowser.tsx)、[src/components/Gallery.tsx](../../src/components/Gallery.tsx)）
    - `backend.logs`（rAF バッチ付き）と `models.progress` を `useSyncExternalStore` の外部ストア（`useBackendLogs` / `useModelsProgress`）へ分離し、ルート `App` の不要な再レンダリングを排除した。
    - `useVirtualGrid` が計算済み `VirtualGridMetrics` を同値比較付きで保持するよう変更し、`ImageBrowser` / `ModelBrowser` の線形検索を `useMemo` 化、日時フォーマットを共有 `Intl.DateTimeFormat` に統一した。

## 確認済み

- 変更全 28 ファイルおよび追加テストの静的レビュー・差分確認。

## 未確認

- ローカル環境はネットワーク制限により `registry.npmjs.org` および `index.crates.io` に接続できず `node_modules` / Cargo クレートを取得できないため、`npm run build` / `npm test` / `cargo clippy --all-targets --locked -- -D warnings` / `cargo test --locked` は未実行（PR 作成時の GitHub Actions CI またはオンライン環境で実行予定）。
- Windows 11 実機・wslc・GPU・WebView2・ComfyUI 実生成・Civitai 実 API での動作確認。
