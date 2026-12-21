# コード監査における重要度「低」パフォーマンス項目の修正（実装済み・CI / Windows 実機での確認は未）

## 実装した内容

1. **サムネイル遅延読み込みの `IntersectionObserver` 共有化**（[src/lib/observeVisible.ts](../../src/lib/observeVisible.ts)、[src/components/Gallery.tsx](../../src/components/Gallery.tsx)、[src/components/ModelBrowser.tsx](../../src/components/ModelBrowser.tsx)）
   - カードごとに `IntersectionObserver` を生成・破棄していた `GalleryThumb` / `Thumbnail` を、単一の共有 `IntersectionObserver` + `WeakMap` を使う `observeOnceVisible()` へ統一した。
2. **プロンプト補完位置計算のミラー要素再利用と折りたたみ時の行分割スキップ**（[src/components/PromptPanel.tsx](../../src/components/PromptPanel.tsx)）
   - `caretPosition()` でキー入力ごとに `<div>` の生成・スタイルコピー・DOM 追加・削除を繰り返していたのを、モジュール単位の再利用可能な非表示ミラー要素に改め、対象 textarea や幅が変わったときだけスタイル同期するよう最適化した。
   - `useLineHeights()` で折りたたみ中（`!active`）は `value.split("\n")` とミラー DOM の生成をスキップするようにした。
3. **モデルソート・種別集計および画像ブラウザ選択処理の計算量削減**（[src/lib/models.ts](../../src/lib/models.ts)、[src/components/ImageBrowser.tsx](../../src/components/ImageBrowser.tsx)）
   - `sortModels()` でソート比較器内の `modelTitle()`（正規表現置換を含む）を O(N log N) 回呼んでいたのを、事前にタイトルを算出してからソートする形（O(N)）へ変更した。`kindCounts()` の並び順参照も事前構築した `KIND_ORDER` `Map` にした。
   - `ImageBrowser` の `moveTo()` を `Set` 参照で O(N) 化し、選択が空のときに `items` 更新ごとへ走っていた全 ID `Set` 生成をスキップするよう最適化した。
4. **Rust タグ辞書のインデックス構築・正規化におけるヒープ割り当て削減**（[src-tauri/src/tags.rs](../../src-tauri/src/tags.rs)）
   - `TagDictionary` の `tag_buckets` / `alias_buckets` のキーを `String` から `Copy` な `(char, char)` タプルへ変更し、最大 30 万タグ＋エイリアス読み込み時および検索時の大量の `String` ヒープ割り当てを排除した。
   - `normalize()` を中間 `Vec<&str>`・二重 `String` 割り当てなしの単一パス生成へ最適化した。

## 確認済み

- 変更全 6 ファイルおよび新規ファイル（[src/lib/observeVisible.ts](../../src/lib/observeVisible.ts)）の静的レビュー・差分精査。

## 未確認

- ローカル環境はネットワーク制限により `registry.npmjs.org` および `index.crates.io` に接続できず `node_modules` / Cargo クレートを取得できないため、`npm run build` / `npm test` / `cargo clippy --all-targets --locked -- -D warnings` / `cargo test --locked` は未実行（PR 作成時の GitHub Actions CI またはオンライン環境で実行予定）。
- Windows 11 実機・wslc・GPU・WebView2 での動作確認。
