# アイコンとインストーラーの画像（実装済み・インストーラーの画面は Windows 実機での確認は未）

v0.1.0 の前に、アプリのアイコンを新しいデザインに替え、インストーラーに画像を入れた。インストーラーの設定は sView（`h2ayashiii/sView` の PR #64）の Windows の部分と同じ。

## 内容

- アイコン：利用者から受け取った 1024×1024 px の PNG から `npx tauri icon` で `src-tauri/icons/` の全ファイルを作り直した（`icon.ico` は 16・24・32・48・64・256 px）。macOS・Microsoft Store 用で使わないファイル（`icon.icns`、`64x64.png`、`Square*Logo.png`、`StoreLogo.png`）と、同時に作られた `android/` と `ios/` は消し、`bundle.icon` から `icon.icns` を外した。PNG（`32x32.png`、`128x128.png`、`128x128@2x.png`）は CI の Linux のビルドで使うので残した
- インストーラーの画像：受け取った PNG（164×314 px と 150×57 px、透過なし）を 24 bit の BMP にした（`src-tauri/installer/nsis-sidebar.bmp`、`nsis-header.bmp`）。色は変えていない
- `tauri.conf.json` の `bundle.windows.nsis` に `installerIcon`・`uninstallerIcon`（どちらも `icons/icon.ico`）、`sidebarImage`、`headerImage` を足した
  - インストーラー専用のアイコンにしないのは、管理者権限で動く setup.exe には Windows が右下に盾のマークを重ねるため（sView と同じ判断）
  - アンインストーラーは指定しないと NSIS の標準のアイコンになる。アンインストーラーの画面にはサイドバーは出ず、ヘッダーの画像だけが出る
- `docs/development.md` に「アイコンとインストーラーの画像」を足し、古くなっていた「版の番号」（リポジトリでバージョンを上げる手順）をタグで決まる形に直した

## 確認済み

- 画像のサイズ（1024×1024、164×314、150×57）と、BMP が 24 bit で元の PNG と同じ画素であること
- `icon.ico` に 6 つのサイズが入っていること。16〜256 px を並べて見え方を確かめた（16 px では四角の粒はつぶれ、円が主になる）
- アイコンを減らした後も、Linux で `cargo check` と clippy が通ること
- Build Windows の手動実行で、この設定でインストーラーが作れること（結果は PR を参照）

## 未確認

- インストーラーとアンインストーラーの画面での表示、exe とショートカットのアイコンの表示（Windows 実機が必要）
