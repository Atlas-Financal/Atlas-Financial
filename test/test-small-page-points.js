'use strict';
// Small page points: invented payroll 2,000, Budget 900 + 100, no budget
// spending, gift 100 and returned 20 in Savings (not Budget). Running and
// next 1,000; finished 2,000. Display-only zero is not a Forecast actual.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const H = require('./acceptance/harness');
const { loadStackPage, stripMarkup } = require('./lib/budget-page-harness');
const F = require('../public/forecast');
const Packet = require('../scripts/assistant-packet');
const Refresh = require('../scripts/period-history-refresh-capture');
const Timer = require('../scripts/period-history-auto-capture');
const Pg = require('../scripts/private-period-history-postgres');
const { createHash } = require('node:crypto');
const vm = require('node:vm'), fs = require('node:fs'), path = require('node:path');
const DAY = '2026-10-14', PERIOD = { start: '2026-10-09', end: '2026-10-22' };
function world({ day = DAY, ownerPaid = false, refund = 'Invented refund & Shop' } = {}) {
  const w = H.baseWorld(day);
  w.income[0].amount = 2000;
  w.budget[0].plannedPayday = 900; w.budget[1].plannedPayday = 100;
  w.accounts.find(a => a.id === 'savings').value = 300; w.savingsPool = {};
  w.commitments = [
    { id: 'done', label: 'Invented completed goal', date: '2026-10-10', amount: 100, confidence: 'confirmed', sinkingFund: true,
      ...(ownerPaid ? { settledOn: '2026-10-12' } : {}) },
    { id: 'open', label: 'Invented open goal', date: '2026-11-20', amount: 200, confidence: 'confirmed', sinkingFund: true },
  ];
  w.tags = [{ id: 701, name: 'Invented goal tag' }];
  w.links = [{ tagId: 701, goalRef: { kind: 'commitment', id: 'done' }, occurrenceDate: '2026-10-10',
    effectiveFrom: '2026-09-01', effectiveThrough: '2026-12-31' }];
  w.transactions.push(...['2026-10-09', '2026-10-23'].filter(date => date <= day).map((date, i) =>
    H.lm({ id: 91000 + i, date, amount: -2000, category: 'Payroll', account: 'chequing-a', payee: 'Invented employer' })),
    H.lm({ id: 91002, date: '2026-10-09', amount: 100, category: 'Trip', tagIds: [701], account: 'savings', payee: 'Invented shop' }),
    H.lm({ id: 91003, date: '2026-10-10', amount: -20, category: 'Trip', tagIds: [701], account: 'savings', payee: refund }));
  return w;
}
const summary = data => F.recommend(data.plan, F.budgetAsOf(data),
  F.budgetRecommendInputs(data, { periods: { monthly: [] } })).payPeriodViews;
const view = (data, role) => summary(data).find(v => v.timelineRole === role);
const packet = data => Packet.buildPacket({ data, periods: null, env: {}, questionsMarkdown: '' }).forecast;
async function rendered(options) {
  H.resetCaptures(); const { data, error } = H.dataOf(world(options)); assert.ifError(error);
  const before = JSON.stringify(data), advice = JSON.stringify(summary(data)), assistant = JSON.stringify(packet(data));
  assert.equal(view(data, 'current').stackSummary.surplus.amount, 1000);
  assert.equal(view(data, 'next').stackSummary.surplus.amount, 1000);
  const page = await loadStackPage({ data, periods: { monthly: [] } });
  assert.equal(page.status(), 'rendered');
  return { data, page, check() {
    assert.equal(JSON.stringify(data), before, 'render never edits source observation');
    assert.equal(JSON.stringify(summary(data)), advice, 'render never edits Forecast advice');
    assert.equal(JSON.stringify(packet(data)), assistant, 'render never edits assistant publication');
  } };
}
const budgetRow = html => html.match(/data-stack-sheet="budget:groceries"[\s\S]*?<\/li>/)?.[0] || '';
const savingsCard = html => html.slice(html.indexOf('data-stack-card="savings"'));
const doneSheet = page => page.sandbox.StackSheet.html(page.context(), 'savings:commitment:done');
const refundLine = html => html.match(/<li>[^]*?−\$20<\/span><\/li>/)?.[0] || '';
test('upcoming projected Budget prints zero / 900 without changing its null actual', async () => {
  const r = await rendered(), upcoming = view(r.data, 'next');
  const row = upcoming.householdBudget.find(c => c.id === 'groceries');
  assert.equal(row.spent, null); assert.equal(row.projected, true);
  assert.equal(r.page.selectPeriod(upcoming.start), upcoming.start);
  const html = budgetRow(r.page.blockHtml('cards')); assert.ok(html, 'Groceries row present');
  assert.match(stripMarkup(html), /\$0 \/ \$900/, 'display-only zero for upcoming projection');
  r.check();
});
test('upcoming exact completed occurrence follows open rows inside COMPLETED partition', async () => {
  const r = await rendered(), cur = view(r.data, 'current'), next = view(r.data, 'next');
  const currentDetail = cur.stackSummary.savings.details.find(x => x.key === 'commitment:done');
  const nextDetail = next.stackSummary.savings.rowDetails.find(x => x.key === 'commitment:done');
  assert.deepEqual(nextDetail.members, currentDetail.members);
  assert.equal(currentDetail.completed.plannedCost, 100); assert.equal(nextDetail.completed, undefined);
  r.page.selectPeriod(next.start);
  const html = savingsCard(r.page.blockHtml('cards'));
  const open = html.indexOf('Invented open goal'), closed = html.indexOf('class="sc-completed"'), done = html.indexOf('Invented completed goal');
  assert.ok(open >= 0 && closed > open && done > closed, 'completed goal is in the completed group after the open row');
  assert.match(html.slice(closed), /Completed/);
  assert.match(stripMarkup(html.slice(closed)), /\$80 spent of \$100/);
  r.check();
});
test('owner-closed sheet prints known completed amount, not Amount not given', async () => {
  const r = await rendered({ ownerPaid: true }), detail = view(r.data, 'current').stackSummary.savings.details.find(x => x.key === 'commitment:done');
  assert.equal(detail.completed.plannedCost, 100); assert.equal(detail.commitmentCost.paid.status, 'unavailable');
  const html = doneSheet(r.page); assert.ok(html, 'sheet opens');
  assert.match(html, /<dt>Completed<\/dt><dd[^>]*>\$100<\/dd>/);
  assert.doesNotMatch(html, /Amount not given/); assert.match(html, /<dt>Spent<\/dt><dd[^>]*>\$80<\/dd>/);
  r.check();
});
test('goal refund prints existing safe shop field and signed amount, never invented name', async () => {
  const r = await rendered(), detail = view(r.data, 'current').stackSummary.savings.details.find(x => x.key === 'commitment:done');
  const tx = detail.commitmentCost.taggedSpend.recon.find(x => x.amount === -20);
  assert.equal(tx.refundName, 'Invented refund & Shop'); assert.equal(tx.displayedPayee, null);
  const html = doneSheet(r.page), line = refundLine(html);
  assert.match(line, /<span class="stack-sheet-txl">Invented refund &amp; Shop<\/span>/);
  assert.match(line, /−\$20/); assert.match(html, /Invented shop/); r.check();
  const unknown = await rendered({ refund: 'Invented bad <script>alert(1)</script>' });
  const unknownRow = refundLine(doneSheet(unknown.page));
  assert.match(unknownRow, /<span class="stack-sheet-txl"><\/span>/);
  assert.doesNotMatch(unknownRow, /script|alert\(1\)/); unknown.check();
});
// The same renderer over a deliberately withheld publication: false zero
// and false completion would be wrong even though the display-only cases work.
function changedCards(page, change) {
  const context = { ...page.context(), recommendation: structuredClone(page.context().recommendation) };
  change(context.recommendation.payPeriodViews.find(v => v.start === context.selectedPeriodKey));
  const sandbox = page.sandbox, old = sandbox.module;
  try {
    sandbox.module = { exports: {} };
    vm.runInContext(fs.readFileSync(path.join(__dirname, '../public/stack-cards.js'), 'utf8'), sandbox);
    return sandbox.module.exports.buildCardsHTML(context);
  } finally { sandbox.module = old; }
}
test('unknown or held amounts and a different Savings roster never acquire display facts', async () => {
  const r = await rendered(), next = view(r.data, 'next');
  r.page.selectPeriod(next.start);
  for (const alter of [
    c => { c.withheldReason = 'ledger-budget-unavailable'; },
    c => { c.projected = false; },
    c => { c.spent = undefined; },
  ]) {
    const html = changedCards(r.page, v => alter(v.householdBudget.find(c => c.id === 'groceries')));
    assert.ok(budgetRow(html), 'negative control row exists');
    assert.doesNotMatch(stripMarkup(budgetRow(html)), /\$0 \/ \$900/);
  }
  // The next row cannot borrow completion of another occurrence.
  const wrong = changedCards(r.page, v => { v.stackSummary.savings.rowDetails.find(x => x.key === 'commitment:done').members = ['different@2026-11-10']; });
  assert.doesNotMatch(savingsCard(wrong), /class="sc-completed"/);
  r.check();
});
test('known completed funding zero is a real amount; a withheld completion stays a dash', async () => {
  const r = await rendered({ ownerPaid: true }), context = r.page.context();
  function sheetWith(completed) {
    const copy = { ...context, recommendation: structuredClone(context.recommendation) };
    const v = copy.recommendation.payPeriodViews.find(v => v.start === copy.selectedPeriodKey);
    v.stackSummary.savings.details.find(d => d.key === 'commitment:done').completed = completed;
    return r.page.sandbox.StackSheet.html(copy, 'savings:commitment:done');
  }
  assert.match(sheetWith({ plannedCost:100, funded:0, trust:'calculated' }), /<dt>Completed<\/dt><dd[^>]*>\$0<\/dd>/);
  assert.match(sheetWith({ plannedCost:null, funded:null, trust:'unknown' }), /<dt>Completed<\/dt><dd[^>]*>—<\/dd>/);
  assert.match(sheetWith(undefined), /Amount not given/, 'no completion fact preserves ordinary Paid behavior');
  r.check();
});
test('390px-only mobile styling leaves the very small layout and unrelated cards unchanged', () => {
  const css = fs.readFileSync(path.join(__dirname, '../public/stack-cards.css'), 'utf8');
  assert.match(css, /\.sc-savings\[open\] \.sc-f\{min-width:0;white-space:normal;overflow-wrap:anywhere\}/, 'original 320 wrap retained');
  assert.match(css, /@media \(min-width:360px\) and \(max-width:420px\)\{html\.stack-view \.sc-savings\[open\]>summary \.sc-f\{font-size:clamp\(28px,8\.5vw,36px\);white-space:nowrap;overflow-wrap:normal\}\}/,
    'single-line policy applies only to open Savings at normal phone widths');
});
function archive() {
  const rows = [];
  return { rows, read: async () => rows, claimWindow: async () => true, retire: async () => {}, onLoss: () => () => {},
    append: async ({ candidate }) => { rows.push(Pg.project(candidate)); return { status: 'appended' }; } };
}
test('both real saver entry points retain 2,000 and immutable record bytes through rendering', async () => {
  const w = world({ day: '2026-10-25' }); H.productionOpening(w);
  const input = { data: H.canonicalOf(w, H.planOf(w)), payload: H.rawPayload(w),
    accountMap: H.accountMapOf(w), identity: H.identityOf(w), periods: [] };
  const refresh = archive(), timer = archive(), now = () => new Date(Date.parse(input.payload.fetchedAt) + 60000);
  await Refresh.captureOnce({ input: structuredClone(input), store: refresh, now });
  await Timer.runOnce({ canonical: input.data, period: PERIOD, windowStart: input.payload.fetchedAt, now,
    openStore: async () => timer, observe: async () => ({ qualified: true, evidence: { payload: input.payload } }),
    buildInput: () => structuredClone(input) });
  const close = a => a.rows.filter(r => r.content.kind === 'closing' && r.content.period.start === PERIOD.start);
  for (const a of [refresh, timer]) {
    assert.equal(close(a).length, 1, 'one close per saver');
    assert.equal(close(a)[0].content.publication.closeStackSurplus.amount, 2000);
  }
  const bytes = JSON.stringify([close(refresh), close(timer)]);
  const { data } = require('../scripts/live-plan').fromObservation(structuredClone(input));
  for (const a of [refresh, timer]) {
    const page = await loadStackPage({ data: { ...data, periodHistory: a.rows }, periods: { monthly: [] } });
    assert.equal(page.status(), 'rendered');
    assert.equal(page.selectPeriod(PERIOD.start), PERIOD.start);
    assert.match(stripMarkup(page.blockHtml('waterfall')), /\$2,000/);
  }
  assert.equal(JSON.stringify([close(refresh), close(timer)]), bytes);
  console.log('Archive byte proof', createHash('sha256').update(bytes).digest('hex'));
});
