# meetrail-site

スマートフォンアプリ **ミトレル (Meetrail)** の公式サイト。

- 公開 URL: https://sekai-nina.github.io/meetrail-site/
- アプリ本体のリポジトリ: [sekai-nina/meet-greet-app](https://github.com/sekai-nina/meet-greet-app)

<p align="left">
  <img src="assets/icon.png" alt="ミトレル アイコン" width="110">
</p>

## このサイトの目的

1. **App Store 審査の必須リンクを用意する** — プライバシーポリシー URL とサポート URL
2. **アプリを紹介する** — 「〇〇したいとき」のユースケース単位で、何ができるかを伝える
3. **使い方を説明する** — 問い合わせの前に自己解決してもらう

ミトレルは日向坂46 のミート&グリート (ミーグリ) の記録・計画アプリで、**ファンによる非公式アプリ**。
そのため全ページのフッターに非公式である旨の注記を入れている。

## ページ構成

| ファイル | 用途 | 備考 |
|---|---|---|
| `index.html` | LP | ヒーロー / ユースケース / 画面 / 記録の扱い |
| `guide.html` | 使い方 | はじめかた (フロー) + 機能一覧 (タブ別) |
| `faq.html` | よくある質問 | |
| `support.html` | お問い合わせ | **App Store の「サポート URL」に指定する** |
| `privacy.html` | プライバシーポリシー | **App Store の「プライバシーポリシー URL」に指定する** |
| `terms.html` | 利用規約 | |
| `posting-rules.html` | 投稿の決まり | アプリの公開レポからも開く |
| `delete-account.html` | データの削除について | Google Play のデータ削除 URL 要件にも対応 |
| `changelog.html` | 更新履歴 | 公開後に追記していく |
| `assets/style.css` | 共通スタイル | 色トークンはアプリの確定トーンを移植 |
| `assets/shots/` | スクリーンショット置き場 | LP の「画面」に使う 6 枚。アプリ側 `scripts/appstore/capture-all.sh` の撮影から 600px 幅に縮小 |

ビルド不要の素の HTML。`main` ブランチの root をそのまま GitHub Pages で配信する。

## デプロイ

`main` に push すれば反映される。GitHub Pages の設定は次のとおり。

- Settings → Pages → Source: **Deploy from a branch**
- Branch: **main** / フォルダ: **/ (root)**

`.nojekyll` を置いているため Jekyll のビルドは走らず、ファイルがそのまま配信される。

## ローカルでの確認

```bash
python3 -m http.server 8000
# → http://localhost:8000/
```

`file://` で直接開いても表示できるが、相対パスの挙動を本番と揃えるためサーバー経由を推奨。

## リリース時にやること

公開前に差し替えが必要な箇所には、HTML 内にコメントを入れてある。

- [ ] `index.html` のヒーロー CTA — `<span class="btn btn--disabled">App Store で近日公開</span>` を App Store へのリンクに差し替える
- [ ] `index.html` の「まもなく公開します」セクションを、公開後の文面に書き換える
- [ ] `assets/shots/` にスクリーンショットを入れ、`index.html` の `.shot__frame` の中身を `<img>` に差し替える
- [ ] `changelog.html` に初回リリースの項目を追加する
- [x] `faq.html` の Android 版に関する記述を、実際の方針に合わせて更新する

## デザイン

アプリの「確定トーン」パレットをそのまま Web に移植している。値の出典はアプリ側の
`tailwind.config.js` / `lib/theme-colors.ts`。

| 用途 | 色 |
|---|---|
| 背景 (紙) | `#FBF8F1` |
| 文字 (茶系 ink) | `#2A2520` |
| ブランド (空色) | `#5BBEE5` |
| アクセント (計画金) | `#C9A24B` |
| リンク | `#42A8C9` |
| 罫線 | `#E2DACB` |

フォントは Google Fonts の **LINE Seed JP** (アプリと同一)。

## 運営者

- 運営者: 世界新奈
- 連絡先: sekainina.project@gmail.com

---

ミトレル (Meetrail) はファンが個人で開発している非公式アプリです。日向坂46 およびその運営・関係各社とは一切関係がありません。

## 応援金と開発・運営費

`support-finances.json` が公式サイトと Web 版ミトレルの共通データ。月ごとに確認済みの数値を手入力する。金額は円の整数。未入力の月を 0 円として追加しない。

- `version`: 形式の版。現在は `1`。
- `updatedAt`: 最終更新日（`YYYY-MM-DD`）、未公開なら `null`。
- `paymentUrl`: 承認済みの Stripe Payment Links（`https://buy.stripe.com/…` / `https://donate.stripe.com/…`）。未設定なら `null`。
- `supporters`: 応援してくださった方のうち、掲載してよいと答えた方の名前 (文字列の配列。手入力と、確認待ちの PR のマージで増える)。本人が掲載用に指定した表示名だけを入れ、メールアドレスや決済の情報は入れない。並べた順に「応援してくださった方」の欄に出す。空なら欄ごと出さない。前後の空白は落とし、空や 31 文字以上の名前は飛ばす。掲載をやめてほしいと言われたら消す。
- `supporterCount`: 応援してくださった人数 (名前を載せていない方も含む)。自動更新が、単発・毎月・差し替える前のすべての決済リンクの支払い済みの決済から数える。同じ人の複数回・毎月の応援は 1 人 (決済ページのメールアドレスでそろえ、無ければ Stripe の顧客 ID)。人数だけを書き、メールアドレスは書かない。1 以上なら「応援してくださった方」の欄の見出しのすぐ下に出す。
- `supporterReviewed`: 決済ページで入力された名前のうち、確認待ちの PR に出したものの印 (Checkout Session ID の SHA-256 の先頭 16 文字)。自動更新が書く。手で消さない (消すとその名前がまた確認待ちに出る)。
- `retiredPaymentUrls`: 差し替える前の単発の決済リンク (任意)。ページには出さず、自動更新がそのリンクで受け取った応援金と名前を数え続けるためだけに使う。単発のリンクを新しくしたら、前の URL をここへ移す (消すと前のリンクで受け取った分が応援金から抜ける)。
- `retiredMonthlyUrls`: 差し替える前の毎月の決済リンク (任意)。`retiredPaymentUrls` と同じく、ページには出さず自動更新が数えるためだけに使う。前のリンクで始まった毎月の応援は差し替えた後も請求が続くので、`monthlyPayments` の URL を新しくしたら前の URL をここへ移す。
- `closedPaymentLinks`: 数えるのを途中でやめた決済リンク (任意)。`{ "url", "kind": "oneTime" | "monthly", "countUntil": ISO 8601 の日時 }` の配列。ページには出さず、自動更新は `countUntil` より前に始まった決済だけを応援金と人数に数える (毎月の応援はその後の請求も数える)。世界新奈の応援用のリンクを誤ってボタンにつないでいた間 (2026-12-05) の分を数え続けるために使っている。
- `months`: 月ごとの `month`（`YYYY-MM`）、`inProgress`（任意、`true` なら「集計中」として途中経過の表示にする）、`supportYen`（その月の運営費に充てた応援金。受け取った月とは限らない）、`actualExpenseYen`（実費）、`estimatedExpenseYen`（利用割合から算出した共通費などの概算）。同月は一度だけ登録する。

例（説明用。公開ファイルには実際の確認済みの金額だけを入れる）:

```json
{"version":1,"updatedAt":"2026-11-23","paymentUrl":null,"months":[{"month":"2026-11","supportYen":1000,"actualExpenseYen":2000,"estimatedExpenseYen":500}]}
```

### 応援金の自動更新

`.github/workflows/update-support.yml` が `scripts/update-support.mjs` を実行し、`paymentUrl` の決済リンク経由の応援金を Stripe から集計して `supportYen` に書く (手数料と返金を引いた手取り)。毎時 17 分に Supabase (meet-greet) の pg_cron が workflow_dispatch で起動する。ワークフロー自身の 30 分ごとの schedule は GitHub 側でほぼ動かないので、予備でしかない。

- 応援の受付開始月 (`supportStartMonth`) から今月までに受け取った手取りを合計し、受け取った月ではなく、まだまかなえていない古い月の運営費 (実費 + 概算) から順に `supportYen` へ充てる。最後の月まで埋まった余りは最後の月に足す (合計の行は受け取った総額と一致する)
- 書き換えるのは JSON に載っている月だけ。運営費が未入力の月は足さない (その月に入った応援金は、前の月の不足分に充てる。運営費を入れた後の実行で余りが回る)
- Secrets `STRIPE_SUPPORT_READ_KEY` に Stripe の**読み取り専用の制限付きキー** (`rk_...`) を入れる。権限は Checkout Sessions / Payment Links / PaymentIntents / Charges / Balance transactions の読み取りのみ
- 同じ実行で、決済リンクの任意の入力欄 (キー `supportername`、またはラベルに「名前」を含むテキスト欄) に入った名前を集め、まだ確認していないものを確認待ちの PR (ブランチ `supporters-review`) に足す。main には直接書かない。PR をマージしたら載り、載せない名前は PR 上で `supporters` から消してからマージする。名前は Actions のログに出さない。PR を作るには、リポジトリの Settings → Actions → General の「Allow GitHub Actions to create and approve pull requests」が要る
- 手で回すときは Actions の「応援金の自動更新」→ Run workflow。ローカルでは回さない (キーを手元に置かない)
- 60 日間リポジトリに動きが無いと GitHub が定時実行を止める。止まったら Actions 画面から有効にし直す

実費と概算を混同しない。支援者や開発者の個人情報は記入しない (`supporters` の、本人が掲載に同意した表示名だけは例外)。決済手数料・返金や費用の対象範囲は公開前に決め、集計を揃える。Stripe の受取主体・受付可否を確認できるまではリンクを設定しない。
