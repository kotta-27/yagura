# yagura

構成と使い方は README.md。

## 変更を確かめる

- 動いている yagura（この会話もその中で動いていることが多い）を再起動・終了しない。確認は別インスタンスで行う
- `cd app && npm test` — agent ペインの単体テスト
- `cd app && npm run check [-- シナリオ名…]` — 別インスタンスで画面を操作して確認。`-- --for=変えたファイル,…` で、そのファイルを動かすシナリオだけを流す（全部を流すのは、共有部分を変えたときだけでよい。`--for` が自分で判断する）。新しい UI にはシナリオ（`app/scripts/scenarios/`）を足す。出たスクリーンショットは目で見る
- `cd app && npm run check:map` — どのシナリオがどのソースを動かすかを記録し直す（`app/scripts/scenario-map.json`）。シナリオや画面のファイルを足したあとに流す
- `cd app && npm run check:skewed [-- シナリオ名…]` — 同じものを、ウィンドウを拡大し別の時間帯で流す。座標・大きさ・時刻を扱う変更のあとに流す
- `cd bridge && npm run probe -- "指示"` — bridge が出すイベントを実際のセッションで見る（利用枠を使うので必要なときだけ）
- `cd bridge && npx tsc` — bridge の型チェック
- 1 つのコマンドで何分も黙らない: 長い確認は裏で流す（`run_in_background`、または確認役を裏で）。進み具合は yagura のステータスバーに出る
- renderer だけの変更は開発モードならそのまま反映される（`npm run reload`）。main・preload・bridge の変更はアプリの再起動が要るので、ユーザーに伝える
- 確認は `verifier` サブエージェント（`.claude/agents/verifier.md`）に回す。テスト・型チェック・関係するシナリオを流してスクリーンショットを見て、落ちたものと見た目のおかしい点だけを返す。変えたファイルと変更の狙いを伝える。小さな変更で確認が 1 つだけなら、自分で流してよい
- 確認を流さずにターンを終えようとすると、`.claude/hooks/verify.ts` が一度だけ引き止めて、残っている確認を伝える。流す必要がない変更なら、理由を一言書いて終えてよい

## 画面（app/src/renderer）の書き方

- 動くのは Electron 45 の Chromium 156 だけ。Baseline でなくても Chromium 156 にある機能は、代替コードなしで使ってよい
  （確認済み: `appearance: base-select`、`<dialog closedby>`、popover、アンカー位置指定、`commandfor`、`interestfor`、`setHTML()`、`field-sizing`）
- 画面の文言（ラベル・メニュー・ダイアログ・通知）と README は英語で書く（画面は短く、文頭だけ大文字）
- 自前の JS で作る前に、同じことをするネイティブの要素・CSS がないか探す
- `Enter` で何かを確定する入力欄は、`isComposing` のときは何もしない（日本語入力の変換確定と区別する）
