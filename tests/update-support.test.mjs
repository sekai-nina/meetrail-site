import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import {
  expandInvoice,
  expandSession,
  jstDate,
  jstMonthRange,
  allocateSupport,
  countSupporters,
  supporterIdentityOf,
  updateSupporterCount,
  monthsBetween,
  netYenOf,
  netYenOfInvoice,
  monthlyUrlsOf,
  oneTimeUrlsOf,
  closedLinksOf,
  sessionsBefore,
  PendingBalanceError,
  proposeSupporterNames,
  proposeSupporters,
  reviewKeyOf,
  supporterNameOf,
  updateSupportFinances,
} from '../scripts/update-support.mjs';

const paid = (net, amountRefunded = 0) => ({
  id: 'cs_test',
  status: 'complete',
  payment_status: 'paid',
  currency: 'jpy',
  payment_intent: {
    latest_charge: {
      amount_refunded: amountRefunded,
      balance_transaction: { currency: 'jpy', net },
    },
  },
});

test('JST の月の境界を Unix 秒で返す', () => {
  const { start, end } = jstMonthRange('2026-11');
  assert.equal(new Date(start * 1000).toISOString(), '2026-10-31T15:00:00.000Z');
  assert.equal(new Date(end * 1000).toISOString(), '2026-11-30T15:00:00.000Z');
  assert.equal(new Date(jstMonthRange('2026-12').end * 1000).toISOString(), '2026-12-31T15:00:00.000Z');
});

test('JST の日付', () => {
  assert.equal(jstDate(new Date('2026-11-25T15:30:00Z')), '2026-11-26');
});

test('手取りは手数料を引いた net、返金分を除く', () => {
  assert.equal(netYenOf(paid(482)), 482);
  assert.equal(netYenOf(paid(482, 200)), 282);
  assert.equal(netYenOf(paid(482, 500)), 0);
});

test('支払いが完了していないセッションは数えない', () => {
  assert.equal(netYenOf({ ...paid(482), status: 'expired' }), 0);
  assert.equal(netYenOf({ ...paid(482), payment_status: 'unpaid' }), 0);
});

test('円以外や残高取引が展開されていなければ止める', () => {
  assert.throws(() => netYenOf({ ...paid(482), currency: 'usd' }), /currency/);
  assert.throws(
    () => netYenOf({ ...paid(482), payment_intent: { latest_charge: { balance_transaction: 'txn_1' } } }),
    /not expanded/
  );
});

async function withJson(data) {
  const dir = await mkdtemp(path.join(tmpdir(), 'support-'));
  const file = path.join(dir, 'support-finances.json');
  await writeFile(file, JSON.stringify(data));
  return file;
}

test('JSON にある月の応援金だけを書き換え、更新日を JST の今日にする', async () => {
  const file = await withJson({
    version: 1,
    updatedAt: '2026-11-25',
    paymentUrl: 'https://buy.stripe.com/abc',
    months: [{ month: '2026-11', supportYen: 0, actualExpenseYen: 10431, estimatedExpenseYen: 0 }],
  });
  const isChanged = await updateSupportFinances({
    path: file,
    apiKey: 'rk_test',
    now: new Date('2026-11-27T00:00:00Z'),
    netYenFor: async (month) => (month === '2026-11' ? 964 : 999),
  });
  assert.equal(isChanged, true);
  const data = JSON.parse(await readFile(file, 'utf8'));
  assert.equal(data.months.length, 1); // 運営費が未入力の月は足さない
  assert.equal(data.months[0].supportYen, 964);
  assert.equal(data.months[0].actualExpenseYen, 10431);
  assert.equal(data.updatedAt, '2026-11-27');
});

test('変わらなければ書き込まない', async () => {
  const original = {
    version: 1,
    updatedAt: '2026-11-25',
    paymentUrl: 'https://buy.stripe.com/abc',
    months: [{ month: '2026-11', supportYen: 964, actualExpenseYen: 10431, estimatedExpenseYen: 0 }],
  };
  const file = await withJson(original);
  const isChanged = await updateSupportFinances({
    path: file,
    apiKey: 'rk_test',
    now: new Date('2026-11-27T00:00:00Z'),
    netYenFor: async () => 964,
  });
  assert.equal(isChanged, false);
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), original);
});

test('展開されなかった charge と残高取引を個別に取り直す', async () => {
  const calls = [];
  const get = async (p) => {
    calls.push(p);
    if (p === '/charges/ch_1') return { id: 'ch_1', amount_refunded: 0, balance_transaction: 'txn_1' };
    if (p === '/balance_transactions/txn_1') return { currency: 'jpy', net: 96 };
    throw new Error(`unexpected ${p}`);
  };
  const session = { ...paid(0), payment_intent: { latest_charge: 'ch_1' } };
  const expanded = await expandSession(session, 'rk_test', get);
  assert.deepEqual(calls, ['/charges/ch_1', '/balance_transactions/txn_1']);
  assert.equal(netYenOf(expanded), 96);
});

test('展開済みなら取り直さない', async () => {
  const expanded = await expandSession(paid(96), 'rk_test', async () => {
    throw new Error('should not fetch');
  });
  assert.equal(netYenOf(expanded), 96);
});

test('残高取引がまだ無ければ保留として止める', async () => {
  const session = { ...paid(0), payment_intent: { latest_charge: { amount_refunded: 0, balance_transaction: null } } };
  await assert.rejects(expandSession(session, 'rk_test', async () => ({})), PendingBalanceError);
});

test('未完了のセッションは取り直さない', async () => {
  const session = { ...paid(0), status: 'expired', payment_intent: 'pi_1' };
  assert.equal(await expandSession(session, 'rk_test', async () => { throw new Error('no'); }), session);
});

const paidInvoice = (net, amountRefunded = 0) => ({
  id: 'in_test',
  status: 'paid',
  currency: 'jpy',
  charge: { amount_refunded: amountRefunded, balance_transaction: { currency: 'jpy', net } },
});

test('毎月の応援の請求書は手数料を引いた net、返金分を除く', () => {
  assert.equal(netYenOfInvoice(paidInvoice(288)), 288);
  assert.equal(netYenOfInvoice(paidInvoice(288, 100)), 188);
  assert.equal(netYenOfInvoice({ ...paidInvoice(288), status: 'open' }), 0);
  assert.equal(netYenOfInvoice({ ...paidInvoice(0), charge: null }), 0);
  assert.throws(() => netYenOfInvoice({ ...paidInvoice(288), currency: 'usd' }), /currency/);
});

test('請求書の charge と残高取引が展開されていなければ取り直す', async () => {
  const calls = [];
  const get = async (p) => {
    calls.push(p);
    if (p === '/charges/ch_9') return { amount_refunded: 0, balance_transaction: 'txn_9' };
    if (p === '/balance_transactions/txn_9') return { currency: 'jpy', net: 288 };
    throw new Error(`unexpected ${p}`);
  };
  const expanded = await expandInvoice({ ...paidInvoice(0), charge: 'ch_9' }, 'rk_test', get);
  assert.deepEqual(calls, ['/charges/ch_9', '/balance_transactions/txn_9']);
  assert.equal(netYenOfInvoice(expanded), 288);
});

test('毎月の応援だけ設定されていても集計する', async () => {
  const file = await withJson({
    version: 1,
    updatedAt: '2026-11-25',
    paymentUrl: null,
    monthlyPayments: [{ yen: 300, url: 'https://buy.stripe.com/m300' }],
    months: [{ month: '2026-12', supportYen: 0, actualExpenseYen: 100, estimatedExpenseYen: 0 }],
  });
  const isChanged = await updateSupportFinances({ path: file, apiKey: 'rk_test', netYenFor: async () => 288 });
  assert.equal(isChanged, true);
  assert.equal(JSON.parse(await readFile(file, 'utf8')).months[0].supportYen, 288);
});

test('受付開始月から今月までの月を古い順に並べる (年をまたぐ)', () => {
  assert.deepEqual(monthsBetween('2026-11', '2027-01'), ['2026-11', '2026-12', '2027-01']);
  assert.deepEqual(monthsBetween('2026-12', '2026-11'), []);
});

test('応援金はまかなえていない古い月から順に充て、余りは最後の月に足す', () => {
  const months = [
    { month: '2026-10', supportYen: 0, actualExpenseYen: 9000, estimatedExpenseYen: 0 },
    { month: '2026-11', supportYen: 0, actualExpenseYen: 1000, estimatedExpenseYen: 0 },
    { month: '2026-12', supportYen: 0, actualExpenseYen: 500, estimatedExpenseYen: 0 },
  ];
  const partial = allocateSupport(months, 1200, '2026-11');
  assert.deepEqual([...partial], [['2026-10', 0], ['2026-11', 1000], ['2026-12', 200]]);
  const surplus = allocateSupport(months, 2000, '2026-11');
  assert.deepEqual([...surplus], [['2026-10', 0], ['2026-11', 1000], ['2026-12', 1000]]);
});

test('運営費が未入力の今月に入った応援金は、前の月の不足分に充てる', async () => {
  const file = await withJson({
    version: 1,
    updatedAt: '2026-11-27',
    paymentUrl: 'https://buy.stripe.com/abc',
    supportStartMonth: '2026-11',
    months: [
      { month: '2026-10', supportYen: 0, actualExpenseYen: 9289, estimatedExpenseYen: 0 },
      { month: '2026-11', supportYen: 2305, actualExpenseYen: 14755, estimatedExpenseYen: 0 },
    ],
  });
  const received = { '2026-11': 2305, '2026-12': 2519 };
  const isChanged = await updateSupportFinances({
    path: file,
    apiKey: 'rk_test',
    now: new Date('2026-12-03T10:00:00Z'),
    netYenFor: async (month) => received[month] ?? 999,
  });
  assert.equal(isChanged, true);
  const data = JSON.parse(await readFile(file, 'utf8'));
  assert.equal(data.months.length, 2);
  assert.equal(data.months[0].supportYen, 0); // 受付開始前の月には充てない
  assert.equal(data.months[1].supportYen, 4824);
  assert.equal(data.updatedAt, '2026-12-03');
});

const named = (id, value, created, extra = {}) => ({
  id,
  created,
  status: 'complete',
  payment_status: 'paid',
  custom_fields: value === undefined ? [] : [{ key: 'supportername', type: 'text', label: { type: 'custom', custom: '応援ページに載せるお名前（任意）' }, text: { value } }],
  ...extra,
});

test('名前の入力欄の値を整えて読む', () => {
  assert.equal(supporterNameOf(named('cs_1', '  ひな\u200bた  ', 1)), 'ひなた');
  assert.equal(supporterNameOf(named('cs_1', 'あ'.repeat(40), 1)), 'あ'.repeat(30));
  assert.equal(supporterNameOf(named('cs_1', '   ', 1)), null);
  assert.equal(supporterNameOf(named('cs_1', null, 1)), null);
  assert.equal(supporterNameOf(named('cs_1', undefined, 1)), null);
});

test('キーが自動で決まった欄でも、ラベルに「名前」があれば読む', () => {
  const session = named('cs_1', 'ひなた', 1);
  session.custom_fields[0].key = 'xyz';
  assert.equal(supporterNameOf(session), 'ひなた');
  session.custom_fields[0].label.custom = 'ひとこと';
  assert.equal(supporterNameOf(session), null);
});

test('支払いが終わっていない決済の名前は読まない', () => {
  assert.equal(supporterNameOf(named('cs_1', 'ひなた', 1, { status: 'expired' })), null);
  assert.equal(supporterNameOf(named('cs_1', 'ひなた', 1, { payment_status: 'unpaid' })), null);
});

test('まだ確認していない名前を古い順に足し、確認済みの印を残す', () => {
  const data = { supporters: ['手入力の人'], supporterReviewed: [reviewKeyOf('cs_old')] };
  const added = proposeSupporters(data, [
    named('cs_new2', 'おひさま', 3),
    named('cs_old', '前に消した人', 1),
    named('cs_new1', 'ひなた', 2),
    named('cs_dup', '手入力の人', 4),
    named('cs_none', undefined, 5),
  ]);
  assert.deepEqual(added, ['ひなた', 'おひさま']);
  assert.deepEqual(data.supporters, ['手入力の人', 'ひなた', 'おひさま']);
  assert.deepEqual(data.supporterReviewed, [reviewKeyOf('cs_old'), reviewKeyOf('cs_new1'), reviewKeyOf('cs_new2'), reviewKeyOf('cs_dup')]);
  assert.ok(!JSON.stringify(data).includes('cs_new1'));
});

test('新しい名前が無ければ JSON を書き換えない', async () => {
  const file = await withJson({ version: 1, supporters: [], supporterReviewed: [reviewKeyOf('cs_1')] });
  const before = await readFile(file, 'utf8');
  const added = await proposeSupporterNames({ path: file, apiKey: 'rk_test', listSessions: async () => [named('cs_1', 'ひなた', 1), named('cs_2', undefined, 2)] });
  assert.deepEqual(added, []);
  assert.equal(await readFile(file, 'utf8'), before);
});

test('確認待ちの名前を JSON に書き、ほかの値は変えない', async () => {
  const file = await withJson({ version: 1, updatedAt: '2026-12-01', supporters: [], months: [] });
  await proposeSupporterNames({ path: file, apiKey: 'rk_test', listSessions: async () => [named('cs_1', 'ひなた', 1)] });
  const data = JSON.parse(await readFile(file, 'utf8'));
  assert.deepEqual(data.supporters, ['ひなた']);
  assert.equal(data.updatedAt, '2026-12-01');
  assert.deepEqual(data.months, []);
});

test('単発のリンクは今のものと差し替える前のものを両方数える', () => {
  assert.deepEqual(oneTimeUrlsOf({ paymentUrl: 'https://buy.stripe.com/new', retiredPaymentUrls: ['https://buy.stripe.com/old'] }), ['https://buy.stripe.com/new', 'https://buy.stripe.com/old']);
  assert.deepEqual(oneTimeUrlsOf({ paymentUrl: null, retiredPaymentUrls: ['https://buy.stripe.com/old'] }), ['https://buy.stripe.com/old']);
  assert.deepEqual(oneTimeUrlsOf({ paymentUrl: 'https://buy.stripe.com/a', retiredPaymentUrls: ['https://buy.stripe.com/a'] }), ['https://buy.stripe.com/a']);
  assert.deepEqual(oneTimeUrlsOf({ paymentUrl: null }), []);
});

test('毎月のリンクは今のものと差し替える前のものを両方数える', () => {
  assert.deepEqual(
    monthlyUrlsOf({ monthlyPayments: [{ yen: 300, url: 'https://buy.stripe.com/m300new' }], retiredMonthlyUrls: ['https://buy.stripe.com/m300old'] }),
    ['https://buy.stripe.com/m300new', 'https://buy.stripe.com/m300old']
  );
  assert.deepEqual(monthlyUrlsOf({ monthlyPayments: [] }), []);
  assert.deepEqual(monthlyUrlsOf({}), []);
});

test('数えるのをやめたリンクは countUntil を Unix 秒にして返す', () => {
  assert.deepEqual(
    closedLinksOf({ closedPaymentLinks: [{ url: 'https://buy.stripe.com/x', kind: 'monthly', countUntil: '2026-12-05T16:40:00+09:00' }] }),
    [{ url: 'https://buy.stripe.com/x', kind: 'monthly', until: Date.UTC(2026, 11, 5, 7, 40) / 1000 }]
  );
  assert.deepEqual(closedLinksOf({}), []);
  assert.throws(() => closedLinksOf({ closedPaymentLinks: [{ url: 'https://buy.stripe.com/x', kind: 'oneTime', countUntil: 'いつか' }] }));
  assert.throws(() => closedLinksOf({ closedPaymentLinks: [{ url: 'https://buy.stripe.com/x', kind: 'other', countUntil: '2026-12-05T16:40:00+09:00' }] }));
});

test('countUntil より前に作られたセッションだけ残す', () => {
  const sessions = [{ id: 'a', created: 99 }, { id: 'b', created: 100 }, { id: 'c', created: 101 }];
  assert.deepEqual(sessionsBefore(sessions, 100).map((item) => item.id), ['a']);
  assert.deepEqual(sessionsBefore(sessions, Infinity).map((item) => item.id), ['a', 'b', 'c']);
});

const session = (id, extra = {}) => ({ id, status: 'complete', payment_status: 'paid', created: 1, ...extra });

test('同じメールアドレスの複数回・毎月の応援は 1 人に数え、未払いは数えない', () => {
  const sessions = [
    session('cs_1', { customer_details: { email: 'Hinata@Example.com' } }),
    session('cs_2', { customer_details: { email: ' hinata@example.com ' }, mode: 'subscription' }),
    session('cs_3', { customer_details: { email: 'ohisama@example.com' } }),
    session('cs_4', { customer_details: { email: 'unpaid@example.com' }, payment_status: 'unpaid' }),
    session('cs_5', { status: 'open', customer_details: { email: 'open@example.com' } }),
    session('cs_6', { customer: 'cus_1' }),
    session('cs_7', { customer: { id: 'cus_1' } }),
    session('cs_8'),
  ];
  assert.equal(countSupporters(sessions), 4);
  assert.equal(supporterIdentityOf(sessions[3]), null);
});

test('人数だけを JSON に書き、変わらなければ書かない', async () => {
  const file = await withJson({ version: 1, updatedAt: '2026-12-01', supporters: ['ひなた'], months: [] });
  const listSessions = async () => [session('cs_1', { customer_details: { email: 'a@example.com' } }), session('cs_2', { customer_details: { email: 'b@example.com' } })];
  const now = new Date('2026-12-05T06:00:00Z');
  assert.deepEqual(await updateSupporterCount({ path: file, apiKey: 'rk_test', now, listSessions }), { isChanged: true, count: 2 });
  const text = await readFile(file, 'utf8');
  const data = JSON.parse(text);
  assert.equal(data.supporterCount, 2);
  assert.equal(data.updatedAt, '2026-12-05');
  assert.deepEqual(data.supporters, ['ひなた']);
  assert.doesNotMatch(text, /example\.com/);
  assert.deepEqual(await updateSupporterCount({ path: file, apiKey: 'rk_test', now, listSessions }), { isChanged: false, count: 2 });
});
