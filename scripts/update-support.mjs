// 応援金の自動更新 (sekai-nina/meet-greet-app#2159)。
// support-finances.json の決済リンク経由で受け取った応援金を Stripe から読み、
// 応援の受付開始月から今月 (JST) までの手取り (Stripe の手数料と返金を引いた額) を合計して、
// 受け取った月ではなく、まだまかなえていない古い月の運営費から順に supportYen へ充てる。
// 載っている最後の月まで埋まって余った分は、その最後の月に足す (= 受け取った総額は合計の行と一致する)。
// 運営費が未入力の月は JSON に無いので触らない (= 0 円の運営費を作らない。運営費を入れた後の実行で充てる)。
//
// 使い方: STRIPE_API_KEY=<読み取り専用の制限付きキー> node scripts/update-support.mjs
//
// --propose-supporters を付けると、応援金ではなく「応援ページに載せる名前」を集める。
// 決済ページの任意の入力欄に入った名前のうち、まだ確認していないものを supporters に足し、
// 確認済みの印 (セッション ID のハッシュ) を supporterReviewed に足す。
// ワークフローはこれを main ではなく確認待ちのブランチに書き、PR をマージしたら載る (= 確認してから載せる)。
// 応援金と同じ実行で、応援してくださった人数 (名前を載せていない方も含む) を supporterCount に書く。
// 依存なし (Node 20 以上の fetch)。キーは GitHub Actions の Secrets からだけ渡す。

import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const STRIPE_API = 'https://api.stripe.com/v1';
const JST_OFFSET_MS = 9 * 60 * 60 * 1000;
const PAGE_LIMIT = 100;
// 毎月の応援の 2 回目以降は Checkout Session ではなく請求書 (invoice) で入る。
// invoice.charge が残る版に固定する (= 2025-03-31.basil 以降は invoice.payments に変わる)
const INVOICE_API_VERSION = '2024-06-20';

/** `2026-11` → JST のその月の [開始, 翌月開始) を Unix 秒で */
export function jstMonthRange(month) {
  const [year, monthNumber] = month.split('-').map(Number);
  const start = (Date.UTC(year, monthNumber - 1, 1) - JST_OFFSET_MS) / 1000;
  const end = (Date.UTC(year, monthNumber, 1) - JST_OFFSET_MS) / 1000;
  return { start, end };
}

/** JST の日付 `YYYY-MM-DD` */
export function jstDate(now) {
  return new Date(now.getTime() + JST_OFFSET_MS).toISOString().slice(0, 10);
}

/**
 * 1 件の Checkout Session の手取り (円)。支払い完了でなければ 0。
 * 手取り = 残高取引の net (= 金額 − Stripe の手数料) − 返金額。マイナスにはしない。
 */
export function netYenOf(session) {
  if (session.status !== 'complete' || session.payment_status !== 'paid') return 0;
  if (session.currency !== 'jpy') throw new Error(`unexpected currency: ${session.currency}`);
  const charge = session.payment_intent?.latest_charge;
  const transaction = charge?.balance_transaction;
  if (!transaction || typeof transaction !== 'object') {
    throw new Error(`balance transaction is not expanded: ${session.id}`);
  }
  if (transaction.currency !== 'jpy') {
    throw new Error(`unexpected settlement currency: ${transaction.currency}`);
  }
  return Math.max(transaction.net - (charge.amount_refunded ?? 0), 0);
}

async function stripeGet(path, params, apiKey, version) {
  const url = new URL(`${STRIPE_API}${path}`);
  for (const [key, value] of params) url.searchParams.append(key, String(value));
  const headers = { Authorization: `Bearer ${apiKey}`, ...(version ? { 'Stripe-Version': version } : {}) };
  const res = await fetch(url, { headers });
  if (!res.ok) throw new Error(`Stripe ${path} failed: ${res.status} ${await res.text()}`);
  return res.json();
}

async function listAll(path, params, apiKey, version) {
  const items = [];
  let startingAfter;
  for (;;) {
    const page = await stripeGet(
      path,
      [...params, ['limit', PAGE_LIMIT], ...(startingAfter ? [['starting_after', startingAfter]] : [])],
      apiKey,
      version
    );
    items.push(...page.data);
    if (!page.has_more) return items;
    startingAfter = page.data.at(-1).id;
  }
}

/** 公開している URL から決済リンクの ID (plink_...) を引く */
async function findPaymentLinkId(paymentUrl, apiKey) {
  const links = await listAll('/payment_links', [], apiKey);
  const link = links.find((item) => item.url === paymentUrl);
  if (!link) throw new Error(`payment link not found for ${paymentUrl}`);
  return link.id;
}

/** 残高取引がまだ作られていない (= 決済直後など)。次の実行で数え直す */
export class PendingBalanceError extends Error {}

/**
 * 支払い済みのセッションの charge と残高取引を、展開されていなければ個別に取り直す。
 * (= 一覧の expand が深さや権限で効かず ID 文字列のまま返ることがある、2026-11-25 実測)
 */
export async function expandSession(session, apiKey, get = stripeGet) {
  if (session.status !== 'complete' || session.payment_status !== 'paid') return session;
  const paymentIntent = session.payment_intent;
  if (!paymentIntent || typeof paymentIntent !== 'object') {
    throw new Error(`payment intent is not expanded: ${session.id}`);
  }
  let charge = paymentIntent.latest_charge;
  if (typeof charge === 'string') {
    charge = await get(`/charges/${charge}`, [['expand[]', 'balance_transaction']], apiKey);
  }
  if (!charge) throw new PendingBalanceError(`charge is not created yet: ${session.id}`);
  let transaction = charge.balance_transaction;
  if (typeof transaction === 'string') {
    transaction = await get(`/balance_transactions/${transaction}`, [], apiKey);
  }
  if (!transaction) throw new PendingBalanceError(`balance transaction is not created yet: ${session.id}`);
  return {
    ...session,
    payment_intent: { ...paymentIntent, latest_charge: { ...charge, balance_transaction: transaction } },
  };
}

async function netYenForMonth(paymentLinkId, month, apiKey, until = Infinity) {
  const { start } = jstMonthRange(month);
  const end = Math.min(jstMonthRange(month).end, until);
  if (end <= start) return 0;
  const sessions = await listAll(
    '/checkout/sessions',
    [
      ['payment_link', paymentLinkId],
      ['created[gte]', start],
      ['created[lt]', end],
      ['expand[]', 'data.payment_intent.latest_charge.balance_transaction'],
    ],
    apiKey
  );
  let sum = 0;
  for (const session of sessions) sum += netYenOf(await expandSession(session, apiKey));
  return sum;
}

/**
 * 毎月の応援の請求書 1 件の手取り (円)。支払い済みでなければ 0。
 * 手取り = 残高取引の net − 返金額。マイナスにはしない。
 */
export function netYenOfInvoice(invoice) {
  if (invoice.status !== 'paid') return 0;
  if (invoice.currency !== 'jpy') throw new Error(`unexpected currency: ${invoice.currency}`);
  const charge = invoice.charge;
  if (!charge) return 0; // 0 円の請求 (= クーポン等) は charge が無い
  const transaction = charge.balance_transaction;
  if (!transaction || typeof transaction !== 'object') {
    throw new Error(`balance transaction is not expanded: ${invoice.id}`);
  }
  if (transaction.currency !== 'jpy') {
    throw new Error(`unexpected settlement currency: ${transaction.currency}`);
  }
  return Math.max(transaction.net - (charge.amount_refunded ?? 0), 0);
}

/** 請求書の charge と残高取引を、展開されていなければ個別に取り直す */
export async function expandInvoice(invoice, apiKey, get = stripeGet) {
  if (invoice.status !== 'paid' || !invoice.charge) return invoice;
  let charge = invoice.charge;
  if (typeof charge === 'string') {
    charge = await get(`/charges/${charge}`, [['expand[]', 'balance_transaction']], apiKey);
  }
  let transaction = charge.balance_transaction;
  if (typeof transaction === 'string') {
    transaction = await get(`/balance_transactions/${transaction}`, [], apiKey);
  }
  if (!transaction) throw new PendingBalanceError(`balance transaction is not created yet: ${invoice.id}`);
  return { ...invoice, charge: { ...charge, balance_transaction: transaction } };
}

/** 毎月の応援の決済リンクから始まったサブスクリプションの ID */
async function subscriptionIdsOf(paymentLinkId, apiKey, until = Infinity) {
  const sessions = await listAll('/checkout/sessions', [['payment_link', paymentLinkId]], apiKey);
  return sessionsBefore(sessions, until)
    .filter((session) => session.status === 'complete' && session.subscription)
    .map((session) => (typeof session.subscription === 'string' ? session.subscription : session.subscription.id));
}

/** 毎月の応援 (1 回目を含む全請求書) のその月の手取り */
async function monthlyNetYenForMonth(subscriptionIds, month, apiKey) {
  const { start, end } = jstMonthRange(month);
  let sum = 0;
  for (const subscriptionId of subscriptionIds) {
    const invoices = await listAll(
      '/invoices',
      [
        ['subscription', subscriptionId],
        ['status', 'paid'],
        ['created[gte]', start],
        ['created[lt]', end],
        ['expand[]', 'data.charge.balance_transaction'],
      ],
      apiKey,
      INVOICE_API_VERSION
    );
    for (const invoice of invoices) sum += netYenOfInvoice(await expandInvoice(invoice, apiKey));
  }
  return sum;
}

/** `2026-11` から `2027-01` までの月を古い順に */
export function monthsBetween(from, to) {
  const months = [];
  let [year, month] = from.split('-').map(Number);
  for (;;) {
    const key = `${year}-${String(month).padStart(2, '0')}`;
    if (key > to) return months;
    months.push(key);
    month += 1;
    if (month > 12) { month = 1; year += 1; }
  }
}

/**
 * 受け取った応援金の総額を、受付開始月以降の月へ古い順に運営費 (実費 + 概算) まで充てる。
 * 余りは最後の月に足す。受付開始前の月は 0 (= 開発者が負担した月には充てない)。
 * 戻り値は month → 充てた額。
 */
export function allocateSupport(months, totalYen, startMonth) {
  const allocation = new Map(months.map((row) => [row.month, 0]));
  const eligible = months.filter((row) => !startMonth || row.month >= startMonth).sort((a, b) => a.month.localeCompare(b.month));
  if (eligible.length === 0) return allocation;
  let remainingYen = totalYen;
  for (const row of eligible) {
    const yen = Math.min(remainingYen, row.actualExpenseYen + row.estimatedExpenseYen);
    allocation.set(row.month, yen);
    remainingYen -= yen;
  }
  const last = eligible.at(-1).month;
  allocation.set(last, allocation.get(last) + remainingYen);
  return allocation;
}

/**
 * 単発の決済リンク。今のリンクと、差し替える前のリンク (retiredPaymentUrls) の両方。
 * 前のリンクで受け取った応援金を数えなくならないよう、差し替えたら前の URL を retiredPaymentUrls に移す
 */
export function oneTimeUrlsOf(data) {
  return [...new Set([data.paymentUrl, ...(data.retiredPaymentUrls ?? [])].filter(Boolean))];
}

/**
 * 毎月の決済リンク。今のリンクと、差し替える前のリンク (retiredMonthlyUrls) の両方。
 * 前のリンクで始まった毎月の応援は差し替えた後も請求が続くので、前の URL を retiredMonthlyUrls に移して数え続ける
 */
export function monthlyUrlsOf(data) {
  return [...new Set([...(data.monthlyPayments ?? []).map((item) => item.url), ...(data.retiredMonthlyUrls ?? [])].filter(Boolean))];
}

/**
 * 数えるのを途中でやめた決済リンク (closedPaymentLinks)。ページには出さない。
 * countUntil より前に始まった決済 (= 毎月の応援はその後の請求も) だけを数える。
 * 戻り値は { url, kind: 'oneTime' | 'monthly', until (Unix 秒) } の配列
 */
export function closedLinksOf(data) {
  return (data.closedPaymentLinks ?? []).map((link) => {
    const until = Date.parse(link.countUntil) / 1000;
    if (!link.url || !Number.isFinite(until)) throw new Error(`closedPaymentLinks の url か countUntil が不正: ${link.url}`);
    if (link.kind !== 'oneTime' && link.kind !== 'monthly') throw new Error(`closedPaymentLinks の kind が不正: ${link.url}`);
    return { url: link.url, kind: link.kind, until };
  });
}

/** until (Unix 秒) より前に作られたセッションだけ */
export function sessionsBefore(sessions, until) {
  return sessions.filter((session) => session.created < until);
}

/** JSON を更新する。変わったら true */
export async function updateSupportFinances({ path, apiKey, now = new Date(), netYenFor }) {
  const data = JSON.parse(await readFile(path, 'utf8'));
  const monthlyUrls = monthlyUrlsOf(data);
  const closedLinks = closedLinksOf(data);
  if (oneTimeUrlsOf(data).length === 0 && monthlyUrls.length === 0 && closedLinks.length === 0) {
    console.log('決済リンクが未設定なので何もしない');
    return false;
  }
  const resolveNet =
    netYenFor ??
    (await (async () => {
      // 単発はリンク経由の Checkout Session、毎月は請求書で数える (= 1 回目を二重に数えない)
      // 差し替える前のリンク (retiredPaymentUrls / retiredMonthlyUrls) で受け取った分も数え続ける
      // 数えるのをやめたリンク (closedPaymentLinks) は countUntil より前に始まった分だけ
      const oneTimeLinks = [];
      for (const url of oneTimeUrlsOf(data)) oneTimeLinks.push({ id: await findPaymentLinkId(url, apiKey), until: Infinity });
      const subscriptionIds = [];
      for (const url of monthlyUrls) {
        subscriptionIds.push(...(await subscriptionIdsOf(await findPaymentLinkId(url, apiKey), apiKey)));
      }
      for (const link of closedLinks) {
        const id = await findPaymentLinkId(link.url, apiKey);
        if (link.kind === 'oneTime') oneTimeLinks.push({ id, until: link.until });
        else subscriptionIds.push(...(await subscriptionIdsOf(id, apiKey, link.until)));
      }
      return async (month) => {
        let yen = 0;
        for (const link of oneTimeLinks) yen += await netYenForMonth(link.id, month, apiKey, link.until);
        return yen + (await monthlyNetYenForMonth(subscriptionIds, month, apiKey));
      };
    })());
  const sortedMonths = data.months.map((row) => row.month).sort();
  const startMonth = data.supportStartMonth ?? sortedMonths[0];
  if (!startMonth) {
    console.log('月が未入力なので何もしない');
    return false;
  }
  let totalYen = 0;
  for (const month of monthsBetween(startMonth, jstDate(now).slice(0, 7))) {
    const yen = await resolveNet(month);
    console.log(`${month}: 受け取り ${yen}`);
    totalYen += yen;
  }
  const allocation = allocateSupport(data.months, totalYen, data.supportStartMonth ?? null);
  let isChanged = false;
  for (const row of data.months) {
    const supportYen = allocation.get(row.month);
    console.log(`${row.month}: 充当 ${row.supportYen} → ${supportYen}`);
    if (row.supportYen !== supportYen) {
      row.supportYen = supportYen;
      isChanged = true;
    }
  }
  if (!isChanged) return false;
  data.updatedAt = jstDate(now);
  await writeFile(path, `${JSON.stringify(data, null, 2)}\n`);
  return true;
}

// ---- 応援ページに載せる名前 (決済ページの任意の入力欄) ----

/** ページと同じ上限。決済ページの入力欄も 30 文字にしておく */
export const SUPPORTER_NAME_MAX = 30;
/** 入力欄のキー。ダッシュボードで作るとキーは自動で決まるので、ラベルに「名前」を含む欄も受ける */
export const SUPPORTER_NAME_FIELD_KEY = 'supportername';

/** 名前の入力欄の値。支払いが終わっていない・空なら null。制御文字やゼロ幅の文字を落とし、30 文字で切る */
export function supporterNameOf(session) {
  if (session.status !== 'complete' || session.payment_status === 'unpaid') return null;
  const field = (session.custom_fields ?? []).find(
    (item) =>
      item?.type === 'text' &&
      (item.key === SUPPORTER_NAME_FIELD_KEY || (item.label?.custom ?? '').includes('名前'))
  );
  const raw = field?.text?.value;
  if (typeof raw !== 'string') return null;
  const name = raw
    .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!name) return null;
  return [...name].slice(0, SUPPORTER_NAME_MAX).join('');
}

/** 確認済みの印。公開リポジトリに置くのでセッション ID そのものは書かない */
export function reviewKeyOf(sessionId) {
  return createHash('sha256').update(sessionId).digest('hex').slice(0, 16);
}

/**
 * まだ確認していない名前を supporters の末尾に足す (古い決済から)。
 * 既に載っている名前は重ねない。確認済みの印は名前を足した回にまとめて残す
 * (= PR で名前を消してマージしても、印が残るので次の回にまた出さない)。
 * 戻り値は足した名前。足さなければ data を変えない。
 */
export function proposeSupporters(data, sessions) {
  const reviewed = new Set(data.supporterReviewed ?? []);
  const supporters = [...(data.supporters ?? [])];
  const names = new Set(supporters);
  const newKeys = [];
  const added = [];
  for (const session of [...sessions].sort((a, b) => a.created - b.created)) {
    const name = supporterNameOf(session);
    if (!name) continue;
    const key = reviewKeyOf(session.id);
    if (reviewed.has(key)) continue;
    reviewed.add(key);
    newKeys.push(key);
    if (names.has(name)) continue;
    names.add(name);
    added.push(name);
  }
  if (added.length === 0) return [];
  data.supporters = [...supporters, ...added];
  data.supporterReviewed = [...(data.supporterReviewed ?? []), ...newKeys];
  return added;
}

/** 単発・毎月すべての決済リンクのセッション (期間は区切らない。数えるのをやめたリンクは countUntil まで) */
async function allLinkSessions(data, apiKey) {
  const urls = [...oneTimeUrlsOf(data), ...monthlyUrlsOf(data)];
  const sessions = [];
  for (const url of urls) {
    sessions.push(...(await listAll('/checkout/sessions', [['payment_link', await findPaymentLinkId(url, apiKey)]], apiKey)));
  }
  for (const link of closedLinksOf(data)) {
    const linkSessions = await listAll('/checkout/sessions', [['payment_link', await findPaymentLinkId(link.url, apiKey)]], apiKey);
    sessions.push(...sessionsBefore(linkSessions, link.until));
  }
  return sessions;
}

// ---- 応援してくださった人数 (名前を載せていない方も含む) ----

/**
 * 1 人として数えるための鍵。支払いが終わっていなければ null。
 * 同じ人の複数回の単発・毎月の応援は 1 人に数える: 決済ページで必ず入るメールアドレス (小文字にそろえる)、
 * 無ければ Stripe の顧客 ID、それも無ければその決済 1 件。鍵はメモリの中だけで使い、どこにも書かない
 */
export function supporterIdentityOf(session) {
  if (session.status !== 'complete' || session.payment_status === 'unpaid') return null;
  const email = session.customer_details?.email;
  if (typeof email === 'string' && email.trim()) return `email:${email.trim().toLowerCase()}`;
  const customer = typeof session.customer === 'string' ? session.customer : session.customer?.id;
  if (customer) return `customer:${customer}`;
  return `session:${session.id}`;
}

/** 決済リンクのセッションから、応援してくださった人数を数える */
export function countSupporters(sessions) {
  const identities = new Set();
  for (const session of sessions) {
    const identity = supporterIdentityOf(session);
    if (identity) identities.add(identity);
  }
  return identities.size;
}

/**
 * JSON の supporterCount を書き換える。戻り値は { isChanged, count } (人数だけ書き、メールアドレス等は書かない)。
 * ここでは console に書かない (= node --test の子プロセスで日本語のログが報告の通信に混ざり、
 * 「Unable to deserialize cloned data」でテストがときどき落ちた、2026-12-05)。ログは呼び出し側で出す
 */
export async function updateSupporterCount({ path, apiKey, now = new Date(), listSessions = allLinkSessions }) {
  const data = JSON.parse(await readFile(path, 'utf8'));
  const count = countSupporters(await listSessions(data, apiKey));
  if (data.supporterCount === count) return { isChanged: false, count };
  data.supporterCount = count;
  data.updatedAt = jstDate(now);
  await writeFile(path, `${JSON.stringify(data, null, 2)}\n`);
  return { isChanged: true, count };
}

/** JSON に確認待ちの名前を足す。足した名前を返す */
export async function proposeSupporterNames({ path, apiKey, listSessions = allLinkSessions }) {
  const data = JSON.parse(await readFile(path, 'utf8'));
  const added = proposeSupporters(data, await listSessions(data, apiKey));
  if (added.length) await writeFile(path, `${JSON.stringify(data, null, 2)}\n`);
  return added;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const apiKey = process.env.STRIPE_API_KEY;
  if (!apiKey) throw new Error('STRIPE_API_KEY is required');
  if (!apiKey.startsWith('rk_')) throw new Error('読み取り専用の制限付きキー (rk_...) を使う');
  const path = fileURLToPath(new URL('../support-finances.json', import.meta.url));
  if (process.argv.includes('--propose-supporters')) {
    const added = await proposeSupporterNames({ path, apiKey });
    // 名前そのものはログに出さない (= 公開リポジトリの Actions のログに残さない)
    console.log(`確認待ちに足した名前: ${added.length} 件`);
    process.exit(0);
  }
  try {
    const isChanged = await updateSupportFinances({ path, apiKey });
    console.log(isChanged ? 'updated' : 'unchanged');
  } catch (error) {
    // 保留中は失敗にしない (= 書き込まずに終わり、次の実行で数え直す)
    if (!(error instanceof PendingBalanceError)) throw error;
    console.log(`pending: ${error.message}`);
  }
  // 応援金の後に読み直して書く (= 応援金の書き込みを消さない)。保留中の決済があっても人数は数える
  const { isChanged: isCountChanged, count } = await updateSupporterCount({ path, apiKey });
  console.log(`supporter count ${isCountChanged ? 'updated' : 'unchanged'}: ${count}`);
}
