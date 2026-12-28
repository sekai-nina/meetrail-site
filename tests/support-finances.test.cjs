const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const script = fs.readFileSync(path.join(__dirname, '../assets/support-finances.js'), 'utf8');

async function render(data, ok = true) {
  const elements = {};
  const node = () => ({ hidden: true, textContent: '', href: '', className: '', style: {}, attrs: {}, children: [], append(...kids) { this.children.push(...kids); }, setAttribute(k, v) { this.attrs[k] = v; } });
  const document = { getElementById(id) { return elements[id] ??= node(); }, createElement: node };
  await vm.runInNewContext(script, { document, fetch: async () => ({ ok, json: async () => data }) });
  return elements;
}

test('未入力は0円扱いせず支援ボタンを表示しない', async () => {
  const els = await render({ version: 1, updatedAt: null, paymentUrl: null, months: [] });
  assert.match(els['finance-status'].textContent, /準備中/);
  assert.equal(els['support-payment-wrap'], undefined);
});

test('公開済みの支援額・実費・概算を表示し、差額 (赤字) は出さない', async () => {
  const els = await render({ version: 1, updatedAt: '2026-11-23', paymentUrl: 'https://buy.stripe.com/example', months: [{ month: '2026-11', supportYen: 1000, actualExpenseYen: 2000, estimatedExpenseYen: 500 }] });
  assert.equal(els['support-payment-wrap'].hidden, false);
  assert.equal(els['finance-content'].hidden, false);
  assert.equal(els['finance-balance'], undefined);
  assert.match(els['finance-updated'].textContent, /2026年11月23日/);
});

test('不正な支援先やデータは表示せずエラーにする', async () => {
  const els = await render({ version: 1, updatedAt: null, paymentUrl: 'https://example.com', months: [] });
  assert.equal(els['support-payment-wrap'], undefined);
  assert.match(els['finance-status'].textContent, /読み込めません/);
  assert.match(els['support-payment-status'].textContent, /確認できません/);
});

test('月のデータだけが不正なら収支だけエラーにし、支援ボタンは残す', async () => {
  const els = await render({ version: 1, updatedAt: null, paymentUrl: 'https://buy.stripe.com/example', months: [{ month: '2026-11', supportYen: 1.5, actualExpenseYen: 0, estimatedExpenseYen: 0 }] });
  assert.equal(els['support-payment-wrap'].hidden, false);
  assert.match(els['finance-status'].textContent, /表示できません/);
});

test('概算が 0 円なら概算の行を出さない', async () => {
  const els = await render({ version: 1, updatedAt: '2026-11-25', paymentUrl: null, months: [{ month: '2026-11', supportYen: 0, actualExpenseYen: 10431, estimatedExpenseYen: 0 }] });
  assert.equal(els['finance-estimated-note'], undefined); // 触っていない = HTML の hidden のまま
});

test('概算があれば注記を出し、表の運営費は実費と概算の合計にする', async () => {
  const els = await render({ version: 1, updatedAt: null, paymentUrl: null, months: [{ month: '2026-11', supportYen: 0, actualExpenseYen: 100, estimatedExpenseYen: 50 }] });
  assert.equal(els['finance-estimated-note'].hidden, false);
  assert.equal(els['finance-rows'].children[0].children[1].textContent, '150円');
});

test('最新の月にまかなえた割合と残りを出し、月ごとの表に並べる', async () => {
  const els = await render({ version: 1, updatedAt: null, paymentUrl: null, months: [
    { month: '2026-10', supportYen: 1500, actualExpenseYen: 7500, estimatedExpenseYen: 0 },
    { month: '2026-11', supportYen: 0, actualExpenseYen: 10431, estimatedExpenseYen: 0 },
  ] });
  assert.equal(els['coverage'].hidden, false);
  assert.match(els['coverage-label'].textContent, /2026年11月/);
  assert.equal(els['coverage-percent'].textContent, '0.0%');
  assert.equal(els['coverage-fill'].style.width, '0%');
  assert.match(els['coverage-remaining'].textContent, /あと 10,431円/);
  const rows = els['finance-rows'].children;
  assert.equal(rows.length, 2); // 新しい月から
  assert.deepEqual(rows[1].children.map((c) => c.textContent), ['2026年10月', '7,500円', '1,500円', '20.0%']);
  assert.equal(rows[1].children[1].className, 'num');
  const total = els['finance-total-row'].children[0].children.map((c) => c.textContent);
  assert.deepEqual(total, ['2026年10月からの合計', '17,931円', '1,500円', '8.3%']);
});

test('運営費を超えた応援金は 100% で止め、余りは翌月に繰り越す', async () => {
  const els = await render({ version: 1, updatedAt: null, paymentUrl: null, supportStartMonth: '2026-11', months: [
    { month: '2026-10', supportYen: 0, actualExpenseYen: 9237, estimatedExpenseYen: 0 },
    { month: '2026-11', supportYen: 17498, actualExpenseYen: 14755, estimatedExpenseYen: 0 },
  ] });
  assert.equal(els['coverage-percent'].textContent, '100.0%');
  assert.equal(els['coverage-fill'].style.width, '100%');
  assert.equal(els['coverage-amounts'].textContent, '応援金 14,755円 ／ 運営費 14,755円');
  assert.equal(els['coverage-remaining'].textContent, '2026年11月の運営費は応援でまかなえています。余った 2,743円 は2026年12月に繰り越します。');
  const rows = els['finance-rows'].children.map((r) => r.children.map((c) => c.textContent));
  assert.deepEqual(rows[0], ['2026年12月（繰越）', '—', '2,743円', '—']);
  assert.deepEqual(rows[1], ['2026年11月', '14,755円', '14,755円', '100.0%']);
  const total = els['finance-total-row'].children[0].children.map((c) => c.textContent);
  assert.deepEqual(total, ['2026年11月からの合計', '14,755円', '14,755円', '100.0%']);
});

test('12 月の余りは翌年 1 月に繰り越す', async () => {
  const els = await render({ version: 1, updatedAt: null, paymentUrl: null, months: [
    { month: '2026-12', supportYen: 1200, actualExpenseYen: 1000, estimatedExpenseYen: 0 },
  ] });
  assert.equal(els['finance-rows'].children[0].children[0].textContent, '2027年1月（繰越）');
});

test('運営費に届かなければ繰越の行は出さない', async () => {
  const els = await render({ version: 1, updatedAt: null, paymentUrl: null, months: [
    { month: '2026-11', supportYen: 1000, actualExpenseYen: 1000, estimatedExpenseYen: 0 },
  ] });
  assert.equal(els['finance-rows'].children.length, 1);
  assert.doesNotMatch(els['coverage-remaining'].textContent, /繰り越/);
});

test('運営費も応援も 0 円の月は「まかなえています」と言わない', async () => {
  const els = await render({ version: 1, updatedAt: null, paymentUrl: null, months: [
    { month: '2026-11', supportYen: 0, actualExpenseYen: 0, estimatedExpenseYen: 0 },
  ] });
  assert.equal(els['coverage-percent'].textContent, '');
  assert.match(els['coverage-remaining'].textContent, /運営費はありません/);
});

test('割合は小数第 1 位まで切り捨てで出す', async () => {
  const els = await render({ version: 1, updatedAt: null, paymentUrl: null, months: [
    { month: '2026-11', supportYen: 96, actualExpenseYen: 10431, estimatedExpenseYen: 0 },
  ] });
  assert.equal(els['coverage-percent'].textContent, '0.9%');
});

test('月ごとの実費の内訳を並べる', async () => {
  const els = await render({ version: 1, updatedAt: null, paymentUrl: null, months: [
    { month: '2026-11', supportYen: 0, actualExpenseYen: 600, estimatedExpenseYen: 0, items: [
      { label: 'Supabase', detail: 'データベース', yen: 400 },
      { label: 'Blacksmith', yen: 200 },
    ] },
  ] });
  const details = els['finance-details'].children[0];
  assert.match(details.children[0].textContent, /2026年11月の内訳（運営費 600円）/);
  const list = details.children[1];
  assert.equal(list.children.length, 2);
  assert.equal(list.children[0].children[0].textContent, 'Supabase（データベース）');
  assert.equal(list.children[0].children[1].textContent, '400円');
  assert.equal(list.children[1].children[0].textContent, 'Blacksmith');
});

test('内訳の合計が実費と合わなければ収支を出さない', async () => {
  const els = await render({ version: 1, updatedAt: null, paymentUrl: 'https://buy.stripe.com/example', months: [
    { month: '2026-11', supportYen: 0, actualExpenseYen: 600, estimatedExpenseYen: 0, items: [{ label: 'Supabase', yen: 599 }] },
  ] });
  assert.match(els['finance-status'].textContent, /表示できません/);
  assert.equal(els['support-payment-wrap'].hidden, false);
});

test('合計の見出しに一番古い月を出す', async () => {
  const els = await render({ version: 1, updatedAt: null, paymentUrl: null, months: [
    { month: '2026-11', supportYen: 0, actualExpenseYen: 100, estimatedExpenseYen: 0 },
    { month: '2026-05', supportYen: 0, actualExpenseYen: 100, estimatedExpenseYen: 0 },
  ] });
  assert.equal(els['finance-total-row'].children[0].children[0].textContent, '2026年5月からの合計');
});

const MONTHLY = [
  { yen: 300, url: 'https://buy.stripe.com/m300' },
  { yen: 500, url: 'https://buy.stripe.com/m500' },
];

test('毎月の応援は解約の入口があるときだけ金額ごとのボタンで出す', async () => {
  const els = await render({ version: 1, updatedAt: null, paymentUrl: null, months: [], monthlyPayments: MONTHLY, portalUrl: 'https://billing.stripe.com/p/login/abc123' });
  assert.equal(els['support-monthly'].hidden, false);
  const links = els['support-monthly-links'].children;
  assert.equal(links.length, 2);
  assert.equal(links[0].textContent, '月 300円');
  assert.equal(links[0].href, 'https://buy.stripe.com/m300');
  assert.equal(els['support-portal'].href, 'https://billing.stripe.com/p/login/abc123');
});

test('解約の入口が無ければ毎月の応援を出さない', async () => {
  const els = await render({ version: 1, updatedAt: null, paymentUrl: null, months: [], monthlyPayments: MONTHLY, portalUrl: null });
  assert.equal(els['support-monthly'], undefined);
});

test('毎月の応援のリンクやポータルが Stripe 以外なら全体をエラーにする', async () => {
  const bad = await render({ version: 1, updatedAt: null, paymentUrl: null, months: [], monthlyPayments: [{ yen: 300, url: 'https://example.com/x' }], portalUrl: 'https://billing.stripe.com/p/login/abc' });
  assert.match(bad['support-payment-status'].textContent, /確認できません/);
  const badPortal = await render({ version: 1, updatedAt: null, paymentUrl: null, months: [], monthlyPayments: MONTHLY, portalUrl: 'https://example.com/p/login/abc' });
  assert.match(badPortal['support-payment-status'].textContent, /確認できません/);
});

test('応援の受付開始前の月は割合ではなく「開発者が負担」と出す', async () => {
  const els = await render({ version: 1, updatedAt: null, paymentUrl: null, supportStartMonth: '2026-11', months: [
    { month: '2026-11', supportYen: 96, actualExpenseYen: 13949, estimatedExpenseYen: 0 },
    { month: '2026-10', supportYen: 0, actualExpenseYen: 9010, estimatedExpenseYen: 0 },
  ] });
  const [nov, oct] = els['finance-rows'].children;
  assert.equal(nov.children[3].textContent, '0.6%');
  assert.equal(oct.children[3].textContent, '開発者が負担');
  assert.equal(oct.children[1].textContent, '9,010円');
  assert.match(els['support-start-note'].textContent, /2026年11月から始めました/);
  assert.equal(els['support-start-note'].hidden, false);
});

test('受付開始月が不正なら全体をエラーにする', async () => {
  const els = await render({ version: 1, updatedAt: null, paymentUrl: null, supportStartMonth: '2026/11', months: [] });
  assert.match(els['support-payment-status'].textContent, /確認できません/);
});

test('合計は受付開始月からにし、それより前の運営費は開発者の負担として注記に出す', async () => {
  const els = await render({ version: 1, updatedAt: null, paymentUrl: null, supportStartMonth: '2026-11', months: [
    { month: '2026-05', supportYen: 0, actualExpenseYen: 3959, estimatedExpenseYen: 0 },
    { month: '2026-10', supportYen: 0, actualExpenseYen: 9289, estimatedExpenseYen: 0 },
    { month: '2026-11', supportYen: 8665, actualExpenseYen: 14755, estimatedExpenseYen: 0 },
  ] });
  const total = els['finance-total-row'].children[0].children.map((c) => c.textContent);
  assert.deepEqual(total, ['2026年11月からの合計', '14,755円', '8,665円', '58.7%']);
  assert.equal(els['support-start-note'].textContent, '応援の受付は 2026年11月から始めました。それより前の運営費（2026年5月〜10月の 13,248円）は開発者が負担しています。');
});

test('応援してくださった方の名前を並べ、不正な名前だけ飛ばす', async () => {
  const els = await render({ version: 1, updatedAt: null, paymentUrl: null, supporters: ['  ひなた  ', '', 42, 'あ'.repeat(31), 'おひさま'], months: [] });
  assert.equal(els['supporters'].hidden, false);
  assert.deepEqual(els['supporters-list'].children.map((li) => li.textContent), ['ひなた', 'おひさま']);
});

test('名前が無ければ応援してくださった方の欄を出さない', async () => {
  for (const supporters of [undefined, [], 'ひなた', ['']]) {
    const els = await render({ version: 1, updatedAt: null, paymentUrl: null, supporters, months: [] });
    assert.equal(els['supporters'], undefined); // 触っていない = HTML の hidden のまま
  }
});

test('応援してくださった人数を出す (名前が無くても欄を出す)', async () => {
  const els = await render({ version: 1, updatedAt: null, paymentUrl: null, supporterCount: 1234, months: [] });
  assert.equal(els['supporters'].hidden, false);
  assert.equal(els['supporters-count'].hidden, false);
  assert.equal(els['supporters-count'].textContent, 'これまでに 1,234 人の方に応援していただきました（お名前を載せていない方も含みます）。');
});

test('人数が 0 や不正なら人数を出さない', async () => {
  for (const supporterCount of [undefined, 0, -1, 1.5, '3']) {
    const els = await render({ version: 1, updatedAt: null, paymentUrl: null, supporterCount, months: [] });
    assert.equal(els['supporters-count'], undefined);
    assert.equal(els['supporters'], undefined);
  }
});

test('集計中の月は途中経過として表示し、余りは翌月確定扱いしない', async () => {
  const els = await render({ version: 1, updatedAt: '2026-12-07', paymentUrl: null, supportStartMonth: '2026-11', months: [
    { month: '2026-11', supportYen: 14755, actualExpenseYen: 14755, estimatedExpenseYen: 0 },
    { month: '2026-12', inProgress: true, supportYen: 19992, actualExpenseYen: 7281, estimatedExpenseYen: 0, items: [{ label: 'Supabase', yen: 7281 }] },
  ] });
  assert.equal(els['coverage-label'].textContent, '2026年12月（集計中）の運営費のうち、応援でまかなえた割合');
  assert.equal(els['coverage-remaining'].textContent, '現時点の運営費は応援でまかなえています。残りの 12,711円 は今月の追加請求や2027年1月以降の運営費に充てます。');
  const rows = els['finance-rows'].children.map((r) => r.children.map((c) => c.textContent));
  assert.deepEqual(rows[0], ['残り（追加請求・翌月分）', '—', '12,711円', '—']);
  assert.deepEqual(rows[1], ['2026年12月（集計中）', '7,281円', '7,281円', '100.0%']);
  assert.match(els['finance-details'].children[0].children[0].textContent, /2026年12月（集計中）の内訳（運営費 7,281円）/);
});

test('集計中の月で不足しているとき・ちょうどのときは追加請求の可能性を示す', async () => {
  const under = await render({ version: 1, updatedAt: null, paymentUrl: null, months: [
    { month: '2026-12', inProgress: true, supportYen: 1000, actualExpenseYen: 3000, estimatedExpenseYen: 0 },
  ] });
  assert.equal(under['coverage-remaining'].textContent, 'あと 2,000円 で現時点の運営費に届きます。今月の請求が追加されることがあります。');
  const exact = await render({ version: 1, updatedAt: null, paymentUrl: null, months: [
    { month: '2026-12', inProgress: true, supportYen: 3000, actualExpenseYen: 3000, estimatedExpenseYen: 0 },
  ] });
  assert.equal(exact['coverage-remaining'].textContent, '現時点の運営費は応援でまかなえています。今月の請求が追加されることがあります。');
});

test('inProgress が真偽値以外なら収支をエラーにする', async () => {
  const els = await render({ version: 1, updatedAt: null, paymentUrl: 'https://buy.stripe.com/example', months: [
    { month: '2026-12', inProgress: 'yes', supportYen: 0, actualExpenseYen: 1000, estimatedExpenseYen: 0 },
  ] });
  assert.match(els['finance-status'].textContent, /表示できません/);
  assert.equal(els['support-payment-wrap'].hidden, false);
});
