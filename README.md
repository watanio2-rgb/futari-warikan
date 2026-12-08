# ふたりの割り勘

二人暮らし向けの割り勘精算Webアプリです。ビルド不要の HTML / CSS / JavaScript でできています。

## できること
- 参加者を名前で追加・削除
- 「誰が・何に・いくら払ったか」を記録・編集・削除（編集した記録には「編集済み」と表示）
- 合計金額と一人あたりの負担額を表示
- 「誰が誰にいくら払えば精算できるか」を表示
- 項目別の集計（食費・日用品・外食・家賃・光熱費・通信費・交通費・娯楽・その他）。項目は記録時に選び、項目のない以前の記録は「未分類」として集計
- **ふたりのスマホでデータを共有**（Firebase を設定した場合。リアルタイムで同期、オフラインでも記録でき、つながると自動送信）

Firebase を設定していない間は、データはそのスマホの中（localStorage）だけに保存されます。

## 計算ルール
- 入力された支払いだけを合計し、参加者の人数で均等に割ります。推測で金額を足したり丸めたりはしません。
- 人数で割り切れない場合は、端数がある旨を画面に表示します。

## 共有の設定手順

### 1. Firebase プロジェクトを作る（無料の Spark プランで足ります）
1. https://console.firebase.google.com/ を開き「プロジェクトを作成」。Google アナリティクスはオフで構いません。
2. 左メニュー「構築 → Authentication」→「始める」→「ログイン方法」タブで **匿名** を有効にして保存。
3. 左メニュー「構築 → Firestore Database」→「データベースを作成」。ロケーションは `asia-northeast1（東京）`、モードは **本番環境モード** を選びます。
4. Firestore の「ルール」タブを開き、中身をこのリポジトリの `firestore.rules` の内容に置き換えて「公開」。
5. 歯車アイコン「プロジェクトの設定」→「マイアプリ」で Web（`</>`）アイコンからアプリを登録（Hosting のチェックは不要）。表示される `firebaseConfig` の `{ ... }` の部分を `firebase-config.js` の `window.FIREBASE_CONFIG = ` の後ろに貼り付けます。

### 2. 公開する（どちらか一方）
- **GitHub Pages**: リポジトリの Settings → Pages → Source を「Deploy from a branch」にし、ブランチ（例：`main`）と `/ (root)` を選んで保存。
  ※ 無料プランでは、リポジトリが **公開（Public）** でないと Pages を使えません。
- **Firebase Hosting**: パソコンでこのリポジトリを開き、`npm install` → `npx firebase login` → `npx firebase use --add`（作ったプロジェクトを選択）→ `npx firebase deploy --only hosting,firestore:rules`。リポジトリは非公開のままで公開できます。

### 3. ふたりで使い始める
1. 公開したURLをスマホで開くと、共有ルームが自動で作られます（それまでスマホに保存していたデータはそのまま引き継がれます）。
2. 画面下の「ふたりで共有」にあるリンクを相手に送ります。
3. 相手がそのリンクを開けば、同じデータを見て記録できます。次回からはリンクなしで開いても同じルームにつながります。

※ リンクを知っている人は誰でも読み書きできます。ふたり以外には送らないでください。

## ファイル構成
- `index.html` … 画面
- `style.css` … スマホ向けデザイン
- `calc.js` … 精算の計算ロジック
- `store.js` … データの保存先（スマホ内 / Firebase 共有）
- `app.js` … 画面の操作
- `firebase-config.js` … Firebase の設定値（未設定なら `null`）
- `firestore.rules` … Firestore のセキュリティルール
- `firebase.json` … Firebase（ルール・Hosting・エミュレーター）の設定

## テスト
- `npm test` … 計算ロジックのテスト
- `npm run test:sync` … 2台のスマホを想定した同期テスト（`npm install` 後、Firebase エミュレーター上で実行。Java が必要）
