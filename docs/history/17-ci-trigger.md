# CI を動かすタイミングの変更（実装済み）

PR に commit を push するたびに CI がすべて動いていた（細かい修正や docs だけの変更でも、Windows を含む 3 つのジョブ）。PR の作成時と、手動で頼んだときだけ動くようにした。

## 内容

- `ci.yml` の起動の条件を `pull_request` のすべてから、`opened`、`reopened`、`labeled` に変えた。push（`synchronize`）では動かない
- ラベル `run-ci` を付けると実行する。実行の開始時にラベルを外すので、次はまた付ければよい。ほかのラベルでは何もしない
- 結果は、PR の最新の commit（head）に commit status `ci` として書き込む。開始時に `pending`、最後のジョブ（Report）で 3 つのジョブがすべて成功なら `success`、それ以外は `failure`。main のブランチルールで `ci` を必須にする
  - ジョブそのもの（Frontend など）を必須にしない理由：`if` で飛ばしたジョブは成功扱いになる。ジョブを必須にすると、ほかのラベルを付けただけで、テストしていない commit を merge できてしまう
  - CI の後に push した commit には `ci` がないので、`run-ci` で実行し直すまで merge できない
- テストするのは、これまでどおり PR を main に merge した状態（GitHub が作る merge commit）。開始時に、その merge commit が PR の最新の commit から作られたものかを確かめ、違えば失敗にする（push の直後で GitHub がまだ作り直していないときに、古い内容のテストの結果を新しい commit に付けないため）
- 同時に動いたときは新しい実行が古い実行を取り消す（これまでどおり）。ほかのラベルで起動した実行は別のグループにして、動いている実行を取り消さないようにした。取り消された実行は結果を書き込まない
- Actions の画面からの手動実行（`workflow_dispatch`）は残した。`ci` は書き込まない
- 権限：開始のジョブに `pull-requests: write`（ラベルを外す）と `statuses: write`、Report に `statuses: write`。テストのジョブは `contents: read` のまま
- fork からの PR では、トークンに書き込みの権限がないので開始のジョブが失敗し、テストは動かない（いまはほかの人からの PR を受けていないため対象外）
- `build-windows.yml` は変えていない
- `AGENTS.md`、`docs/development.md`、`docs/testing.md` に動かし方を書いた

## 確認済み

- actionlint で `ci.yml` に問題がないこと
- この PR で：作成時に CI が動き、`ci` が付くこと。`run-ci` を付けると動き、ラベルが外れて `ci` が付くこと。ほかのラベルではテストが動かず、`ci` が変わらないこと（結果は PR を参照）

## 未確認

- ブランチルールの必須チェック `ci` で merge が止まること（ブランチルールの設定は利用者が行う）
