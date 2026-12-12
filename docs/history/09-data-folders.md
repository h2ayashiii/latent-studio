# データフォルダの名前の変更（実装済み・Windows 実機での確認は未）

- `%APPDATA%` と `%LOCALAPPDATA%` のフォルダ名を、identifier（`dev.h2ayashiii.latentstudio`）からアプリ名（`LatentStudio`）にした。`tauri.conf.json` の `appDirectoriesOverride`（Tauri 2.13 の機能。config、data、localData、cache、log のすべて）で指定する。identifier は変えていない（インストーラーが同じアプリとして上書きできるように）。
- 古いフォルダは移さない（リリース前のため。一度入れた移動の仕組みは削除した）。
- 確認済み（Linux）：Xvfb でアプリを起動し、データが `LatentStudio` に作られ、古い名前のフォルダが作られないこと。
- 未確認：Windows 実機で `%APPDATA%\LatentStudio` と `%LOCALAPPDATA%\LatentStudio`（WebView2 のデータを含む）が使われること。
