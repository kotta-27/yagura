# yagura

構成と使い方は README.md。

## 変更を確かめる

- 動いている yagura（この会話もその中で動いていることが多い）を再起動・終了しない。確認は別インスタンスで行う
- `cd app && npm test` — agent ペインの単体テスト
- `cd app && npm run check [-- シナリオ名…]` — 別インスタンスで画面を操作して確認。新しい UI にはシナリオ（`app/scripts/scenarios/`）を足す。出たスクリーンショットは目で見る
- `cd bridge && npm run probe -- "指示"` — bridge が出すイベントを実際のセッションで見る（利用枠を使うので必要なときだけ）
- `cd bridge && npx tsc` — bridge の型チェック
- renderer だけの変更は開発モードならそのまま反映される（`npm run reload`）。main・preload・bridge の変更はアプリの再起動が要るので、ユーザーに伝える

## 画面（app/src/renderer）の書き方

- 動くのは Electron 45 の Chromium 156 だけ。Baseline でなくても Chromium 156 にある機能は、代替コードなしで使ってよい
  （確認済み: `appearance: base-select`、`<dialog closedby>`、popover、アンカー位置指定、`commandfor`、`interestfor`、`setHTML()`、`field-sizing`）
- 画面の文言（ラベル・メニュー・ダイアログ・通知）は英語で書く（短く、文頭だけ大文字）。README などの文書は日本語のまま
- 自前の JS で作る前に、同じことをするネイティブの要素・CSS がないか探す
- `Enter` で何かを確定する入力欄は、`isComposing` のときは何もしない（日本語入力の変換確定と区別する）
