(async () => {
  const byId = (id) => document.getElementById(id);
  const money = (n) => `${n.toLocaleString('ja-JP')}円`;
  const yearMonth = (m) => { const [y, mo] = m.split('-'); return `${y}年${Number(mo)}月`; };
  const monthLabel = (row) => `${yearMonth(row.month)}${row.inProgress ? '（集計中）' : ''}`;
  const date = (d) => { const [y, mo, da] = d.split('-'); return `${y}年${Number(mo)}月${Number(da)}日`; };
  const isYen = (n) => Number.isSafeInteger(n) && n >= 0;
  const KEYS = ['supportYen', 'actualExpenseYen', 'estimatedExpenseYen'];
  // 実費の内訳は無くてもよい。あれば全件が正しく、合計が実費と一致する (= 内訳と合計を食い違わせない)
  const hasValidItems = (items, actualExpenseYen) => {
    if (items === undefined) return true;
    if (!Array.isArray(items)) return false;
    const isItem = (item) => item && typeof item.label === 'string' && item.label.length > 0 && (item.detail === undefined || typeof item.detail === 'string') && isYen(item.yen);
    return items.every(isItem) && items.reduce((sum, item) => sum + item.yen, 0) === actualExpenseYen;
  };
  // 運営費 (実費 + 概算) のうち応援でまかなえた割合。運営費 0 円なら percent は null
  const coverageOf = (row) => {
    const expenseYen = row.actualExpenseYen + row.estimatedExpenseYen;
    const remainingYen = Math.max(expenseYen - row.supportYen, 0);
    if (expenseYen === 0) return { percent: null, barPercent: 0, expenseYen, remainingYen };
    // 小数第 1 位まで切り捨て (= 少額の応援でも数字が動く)
    const percent = Math.floor((row.supportYen * 1000) / expenseYen) / 10;
    return { percent, barPercent: Math.min(percent, 100), expenseYen, remainingYen };
  };
  // 運営費が 0 円の月は「まかなえた」と言わない (= 応援 0 円でも達成に読める)
  const pct = (n) => `${n.toFixed(1)}%`;
  const coverageMessage = ({ percent, remainingYen }, label, isInProgress = false) => {
    if (percent === null) return isInProgress ? `${label}の運営費はまだありません。` : `${label}の運営費はありません。`;
    if (remainingYen > 0) {
      return isInProgress
        ? `あと ${money(remainingYen)} で現時点の運営費に届きます。今月の請求が追加されることがあります。`
        : `あと ${money(remainingYen)} で${label}の運営費に届きます。`;
    }
    return isInProgress ? '現時点の運営費は応援でまかなえています。' : `${label}の運営費は応援でまかなえています。`;
  };
  const setBar = (bar, fill, barPercent) => {
    fill.style.width = `${barPercent}%`;
    bar.setAttribute('role', 'progressbar');
    bar.setAttribute('aria-valuemin', '0');
    bar.setAttribute('aria-valuemax', '100');
    bar.setAttribute('aria-valuenow', String(barPercent));
  };
  let data;
  try {
    const response = await fetch('support-finances.json', { cache: 'no-cache' });
    if (!response.ok) throw new Error('fetch failed');
    data = await response.json();
    const isNullableString = (v) => v === null || typeof v === 'string';
    if (!data || data.version !== 1 || !Array.isArray(data.months) || !isNullableString(data.updatedAt) || !isNullableString(data.paymentUrl)) throw new Error('invalid data');
    const STRIPE_PAYMENT_URL = /^https:\/\/(buy|donate)\.stripe\.com\/[A-Za-z0-9_-]+$/;
    if (data.paymentUrl && !STRIPE_PAYMENT_URL.test(data.paymentUrl)) throw new Error('invalid payment url');
    // 毎月の応援 (任意)。金額ごとの決済リンクと、解約・変更のためのカスタマーポータル
    const monthly = data.monthlyPayments ?? [];
    if (!Array.isArray(monthly) || !monthly.every((m) => m && Number.isSafeInteger(m.yen) && m.yen > 0 && typeof m.url === 'string' && STRIPE_PAYMENT_URL.test(m.url))) throw new Error('invalid monthly payments');
    if (!(data.supportStartMonth === undefined || data.supportStartMonth === null || (typeof data.supportStartMonth === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(data.supportStartMonth)))) throw new Error('invalid support start month');
    if (!(data.portalUrl === undefined || data.portalUrl === null || (typeof data.portalUrl === 'string' && /^https:\/\/billing\.stripe\.com\/p\/login\/[A-Za-z0-9_]+$/.test(data.portalUrl)))) throw new Error('invalid portal url');
  } catch {
    byId('support-payment-status').textContent = '応援金の受付状況を確認できませんでした。';
    byId('finance-status').textContent = '収支を読み込めませんでした。時間をおいてお試しください。';
    return;
  }
  // 決済リンクは収支と別に出す (= 収支の入力ミスで応援の受付まで止めない)
  if (data.paymentUrl) {
    byId('support-payment').href = data.paymentUrl;
    byId('support-payment-wrap').hidden = false;
    byId('support-payment-status').textContent = 'いただいた応援金は、ミトレルの開発・運営に活用します。';
  }
  const supportStartMonth = data.supportStartMonth ?? null;
  if (supportStartMonth) {
    byId('support-start-note').textContent = `応援の受付は ${yearMonth(supportStartMonth)}から始めました。それより前の運営費は開発者が負担しています。`;
    byId('support-start-note').hidden = false;
  }
  // 解約の入口が無いまま毎月の応援は出さない
  const monthly = data.monthlyPayments ?? [];
  if (monthly.length && data.portalUrl) {
    for (const { yen, url } of monthly) {
      const link = document.createElement('a');
      link.className = 'btn btn--outline';
      link.href = url;
      link.textContent = `月 ${money(yen)}`;
      byId('support-monthly-links').append(link);
    }
    byId('support-portal').href = data.portalUrl;
    byId('support-monthly').hidden = false;
  }
  // 応援してくださった方の名前 (任意、手入力)。収支とは別に出し、不正な名前だけ飛ばす (= 1 件の入力ミスでページを止めない)
  const SUPPORTER_NAME_MAX = 30;
  const supporterNames = (Array.isArray(data.supporters) ? data.supporters : [])
    .filter((name) => typeof name === 'string')
    .map((name) => name.trim())
    .filter((name) => name.length > 0 && [...name].length <= SUPPORTER_NAME_MAX);
  // 応援してくださった人数 (名前を載せていない方も含む)。自動更新が Stripe から数える。1 以上の整数のときだけ出す
  const supporterCount = data.supporterCount;
  const hasSupporterCount = Number.isInteger(supporterCount) && supporterCount > 0;
  if (hasSupporterCount) {
    byId('supporters-count').textContent = `これまでに ${supporterCount.toLocaleString('ja-JP')} 人の方に応援していただきました（お名前を載せていない方も含みます）。`;
    byId('supporters-count').hidden = false;
  }
  for (const name of supporterNames) {
    const li = document.createElement('li');
    li.textContent = name;
    byId('supporters-list').append(li);
  }
  if (supporterNames.length || hasSupporterCount) byId('supporters').hidden = false;
  if (!data.months.length) { byId('finance-status').textContent = '収支の公開は準備中です。'; return; }
  const seen = new Set();
  const total = { supportYen: 0, actualExpenseYen: 0, estimatedExpenseYen: 0 };
  const isValid = data.months.every((row) => {
    if (!row || typeof row.month !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(row.month) || seen.has(row.month) || !KEYS.every((key) => isYen(row[key]))) return false;
    if (row.inProgress !== undefined && typeof row.inProgress !== 'boolean') return false;
    if (!hasValidItems(row.items, row.actualExpenseYen)) return false;
    seen.add(row.month);
    for (const key of KEYS) total[key] += row[key];
    return Object.values(total).every(Number.isSafeInteger) && Number.isSafeInteger(total.actualExpenseYen + total.estimatedExpenseYen);
  }) && (data.updatedAt === null || /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(data.updatedAt));
  if (!isValid) { byId('finance-status').textContent = '収支を表示できませんでした。公開データを確認しています。'; return; }
  // 概算があるときだけ「運営費は実費と概算の合計」と書く (= 「AI 代は 0 円」と読ませない)
  if (total.estimatedExpenseYen > 0) byId('finance-estimated-note').hidden = false;
  const sorted = [...data.months].sort((a, b) => b.month.localeCompare(a.month));
  const isFunded = (row) => supportStartMonth === null || row.month >= supportStartMonth;
  // 運営費を超えた応援金は翌月に繰り越す (= 最新の月は 100% で止め、余りは翌月の行に出す)
  const nextMonth = (m) => { const [y, mo] = m.split('-').map(Number); return mo === 12 ? `${y + 1}-01` : `${y}-${String(mo + 1).padStart(2, '0')}`; };
  const latestExpenseYen = sorted[0].actualExpenseYen + sorted[0].estimatedExpenseYen;
  const carryYen = isFunded(sorted[0]) ? Math.max(sorted[0].supportYen - latestExpenseYen, 0) : 0;
  const carryMonth = nextMonth(sorted[0].month);
  if (carryYen > 0) sorted[0] = { ...sorted[0], supportYen: latestExpenseYen };
  // 最新の月は、運営費のうち応援でまかなえた割合を大きく出す
  const latest = sorted[0];
  const latestCoverage = coverageOf(latest);
  const latestInProgress = Boolean(latest.inProgress);
  const latestLabel = monthLabel(latest);
  byId('coverage-label').textContent = `${latestLabel}の運営費のうち、応援でまかなえた割合`;
  byId('coverage-percent').textContent = latestCoverage.percent === null ? '' : pct(latestCoverage.percent);
  setBar(byId('coverage-bar'), byId('coverage-fill'), latestCoverage.barPercent);
  byId('coverage-amounts').textContent = `応援金 ${money(latest.supportYen)} ／ 運営費 ${money(latestCoverage.expenseYen)}`;
  let carryNote = '';
  if (carryYen > 0) {
    carryNote = latestInProgress
      ? `残りの ${money(carryYen)} は今月の追加請求や${yearMonth(carryMonth)}以降の運営費に充てます。`
      : `余った ${money(carryYen)} は${yearMonth(carryMonth)}に繰り越します。`;
  } else if (latestInProgress && latestCoverage.percent !== null && latestCoverage.remainingYen === 0) {
    carryNote = '今月の請求が追加されることがあります。';
  }
  byId('coverage-remaining').textContent = coverageMessage(latestCoverage, latestLabel, latestInProgress) + carryNote;
  byId('coverage').hidden = false;
  // 月ごとの表
  const cell = (tag, text, className) => {
    const el = document.createElement(tag);
    el.textContent = text;
    if (className) el.className = className;
    if (tag === 'th') el.setAttribute('scope', 'row');
    return el;
  };
  // 応援の受付開始前の月は、割合ではなく「開発者が負担」と出す
  const percentText = (row) => {
    if (supportStartMonth !== null && row.month < supportStartMonth) return '開発者が負担';
    const { percent } = coverageOf(row);
    return percent === null ? '—' : pct(percent);
  };
  if (carryYen > 0) {
    const tr = document.createElement('tr');
    const carryLabel = latestInProgress ? '残り（追加請求・翌月分）' : `${yearMonth(carryMonth)}（繰越）`;
    tr.append(cell('th', carryLabel), cell('td', '—', 'num'), cell('td', money(carryYen), 'num'), cell('td', '—', 'num'));
    byId('finance-rows').append(tr);
  }
  for (const row of sorted) {
    const tr = document.createElement('tr');
    tr.append(
      cell('th', monthLabel(row)),
      cell('td', money(coverageOf(row).expenseYen), 'num'),
      cell('td', money(row.supportYen), 'num'),
      cell('td', percentText(row), 'num')
    );
    byId('finance-rows').append(tr);
  }
  // 合計は応援の受付開始月から (= 開発者が負担した月を分母に入れて割合を低く見せない)
  const funded = sorted.filter(isFunded);
  if (funded.length) {
    const fundedSupportYen = funded.reduce((sum, row) => sum + row.supportYen, 0);
    const fundedExpenseYen = funded.reduce((sum, row) => sum + row.actualExpenseYen + row.estimatedExpenseYen, 0);
    const totalCoverage = coverageOf({ supportYen: fundedSupportYen, actualExpenseYen: fundedExpenseYen, estimatedExpenseYen: 0 });
    const totalRow = document.createElement('tr');
    totalRow.append(
      cell('th', `${yearMonth(funded.at(-1).month)}からの合計`),
      cell('td', money(fundedExpenseYen), 'num'),
      cell('td', money(fundedSupportYen), 'num'),
      cell('td', totalCoverage.percent === null ? '—' : pct(totalCoverage.percent), 'num')
    );
    byId('finance-total-row').append(totalRow);
  }
  // 受付開始前の月の運営費は、開発者が負担した額として注記に出す
  const selfFunded = sorted.filter((row) => !isFunded(row));
  if (selfFunded.length) {
    const first = selfFunded.at(-1).month;
    const last = selfFunded[0].month;
    const lastLabel = first.slice(0, 4) === last.slice(0, 4) ? `${Number(last.slice(5))}月` : yearMonth(last);
    const range = first === last ? yearMonth(first) : `${yearMonth(first)}〜${lastLabel}`;
    const selfFundedYen = selfFunded.reduce((sum, row) => sum + row.actualExpenseYen + row.estimatedExpenseYen, 0);
    byId('support-start-note').textContent = `応援の受付は ${yearMonth(supportStartMonth)}から始めました。それより前の運営費（${range}の ${money(selfFundedYen)}）は開発者が負担しています。`;
  }
  // 月ごとの内訳は折りたたむ (= 表を主にする)
  for (const row of sorted) {
    if (!row.items?.length) continue;
    const details = document.createElement('details');
    details.className = 'finance-detail';
    const summary = document.createElement('summary');
    summary.textContent = `${monthLabel(row)}の内訳（運営費 ${money(coverageOf(row).expenseYen)}）`;
    const list = document.createElement('ul');
    list.className = 'finance-detail__items';
    for (const expense of row.items) {
      const li = document.createElement('li');
      const name = document.createElement('span');
      name.textContent = expense.detail ? `${expense.label}（${expense.detail}）` : expense.label;
      const yen = document.createElement('span');
      yen.textContent = money(expense.yen);
      li.append(name, yen);
      list.append(li);
    }
    details.append(summary, list);
    byId('finance-details').append(details);
  }
  byId('finance-updated').textContent = data.updatedAt ? `更新日 ${date(data.updatedAt)}` : '';
  byId('finance-status').hidden = true;
  byId('finance-content').hidden = false;
})();
