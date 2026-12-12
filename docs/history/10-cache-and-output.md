# キャッシュの置き場所と output フォルダの変更（実装済み・Windows 実機での確認は未）

- キャッシュ（ギャラリーとモデルの索引、サムネイル、Civitai の情報）を `%APPDATA%` から `%LOCALAPPDATA%` に移した。設定、お気に入り、手入力の情報、ワイルドカードは `%APPDATA%` に残す。古い場所のキャッシュは移さない（新しい場所で作り直す）。
- output フォルダを Images 画面の設定（歯車のボタン）で変えられるようにした。選んだ場所は `%APPDATA%\LatentStudio\output.json`。絶対パスで、ドライブのルートでなく、書き込めるフォルダに限る。起動時に使えなくなっていれば（ドライブを外したなど）既定に戻す。実装：`src-tauri/src/output.rs`、`gallery_output`・`gallery_set_output` のコマンド、`ImageBrowser.tsx` の `OutputSettings`。
  - 変えると、ギャラリーの索引を作り直し、変更の検知とアセットプロトコルの許可を新しいフォルダに切り替える。保存済みの画像は移さない。お気に入りはフォルダ内のパスで残る。
  - バックエンドは ComfyUI の起動のたびに output フォルダをマウントする（以前「セットアップのやり直しが必要」と書いたのは誤り）。起動中の ComfyUI が古いフォルダをマウントしているときは、設定画面に「Restart ComfyUI」を出す（`BackendInfo.mountedOutputDir` で判定）。
- 確認済み（Linux）：単体テスト（output フォルダの選択・既定へ戻す・再起動後も保持・使えないフォルダの拒否と既定への戻し、フォルダを変えた後の一覧・保存・お気に入り）。画面：ブラウザで Tauri の API を模擬して、フォルダの選択、再起動の案内と「Restart ComfyUI」、既定へ戻すこと。
- 未確認：Windows 実機での動作。特に、空白を含むパス（例：`D:\Pictures\Latent Studio`）を wslc の `-v` でマウントできるか、OneDrive の同期対象のフォルダを output にしたときの動作。
