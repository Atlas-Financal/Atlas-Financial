'use strict';
// Other income receipts carry their ledger name and item line through a RECEIPT-ONLY projection (liveOverlay.otherIncomeReceipts),
// and only that. Invented data only, through the real observer -> live overlay -> Forecast -> served Stack page path.
//   positive: counted receipts from two income-flagged categories show their display name and the first-line item description;
//   boundary: scheduled pay, own-account transfers, card rows, expense credits, non-income credits, debits and non-household
//   rows get no identity; the generic transaction rows, saved pictures, the assistant packet, the figures snapshot and the
//   logs are unchanged by it; an id that cannot be joined uniquely, and a retained view, show date and amount only.
const assert = require('node:assert/strict');
const H = require('./acceptance/harness');
const F = require('../public/forecast.js');
const Pictures = require('../scripts/retained-picture-store');
const Assistant = require('../scripts/assistant-packet');
const Snapshot = require('../scripts/figures-snapshot');
const Fixture = require('./fixtures/budget-surface-data');
const { loadStackPage } = require('./lib/budget-page-harness');

const NAMES = ['Invented gift giver', 'Invented second payer', 'Invented plain note payer', 'Invented employer', 'SY001 TFR-FR BILLSA',
  'Invented expense credit', 'Invented card credit', 'Invented debit shop', 'Invented non-income credit'];
const NOTES = ['Invented gift', 'plain note about the deposit', 'RAW SECRET NOTE'];

function world(withNames = true) {
  const w = H.baseWorld();
  w.categories.push({ id: 120, name: 'Windfall', is_income: true }, { id: 121, name: 'Odd money in', is_income: true });
  const p = (name) => withNames ? name : 'Anonymous';
  w.transactions = [
    H.lm({ date: '2026-10-09', amount: -1400, category: 'Payroll', account: 'chequing-a', payee: p('Invented employer') }),
    H.lm({ date: '2026-10-12', amount: -300, category: 120, account: 'chequing-a', payee: p('Invented gift giver'), notes: 'item: Invented gift' }),
    H.lm({ date: '2026-10-13', amount: -125, category: 121, account: 'chequing-a', payee: p('Invented second payer') }),
    H.lm({ date: '2026-10-13', amount: -60, category: 120, account: 'chequing-a', payee: p('Invented plain note payer'), notes: 'plain note about the deposit' }),
    H.lm({ date: '2026-10-12', amount: -80, category: 120, account: 'chequing-a', payee: 'SY001 TFR-FR BILLSA' }),
    H.lm({ date: '2026-10-12', amount: -40, category: 'Groceries', account: 'chequing-a', payee: p('Invented expense credit'), notes: 'RAW SECRET NOTE' }),
    H.lm({ date: '2026-10-12', amount: -55, category: 120, account: 'card-a', payee: p('Invented card credit') }),
    H.lm({ date: '2026-10-12', amount: 22, category: 'Groceries', account: 'chequing-a', payee: p('Invented debit shop') }),
    H.lm({ date: '2026-10-12', amount: -35, category: 'Gifts', account: 'chequing-a', payee: p('Invented non-income credit'), notes: 'item: Invented not counted' }),
  ];
  return w;
}
const served = (withNames = true) => { const r = H.dataOf(world(withNames)); assert.ifError(r.error); return r.data; };
const idOf = (data, payeeAmount) => data.liveOverlay.currentPeriodActuals.transactions.find(t => t.amount === payeeAmount).id;
const publish = data => {
  const o = data.liveOverlay;
  const adv = F.recommend(data.plan, data.meta.asOf, F.budgetRecommendInputs(data, { periods: null }));
  return adv.payPeriodViews.find(p => p.timelineRole === 'current' || p.role === 'active');
};

(async () => {
  const data = served();
  const receipts = data.liveOverlay.otherIncomeReceipts;
  // 1. the projection: exactly the counted receipts that carry a name or an item line
  assert.ok(Array.isArray(receipts), 'projection present');
  const byId = new Map(receipts.map(r => [r.id, r]));
  assert.equal(receipts.length, 3, 'three receipts projected: ' + JSON.stringify(receipts));
  assert.deepEqual(byId.get(idOf(data, -300)), { id: idOf(data, -300), name: 'Invented gift giver', note: 'Invented gift' });
  assert.deepEqual(byId.get(idOf(data, -125)), { id: idOf(data, -125), name: 'Invented second payer' });
  assert.deepEqual(byId.get(idOf(data, -60)), { id: idOf(data, -60), name: 'Invented plain note payer' }, 'a non-item note never becomes a note');
  // no identity for scheduled pay, a transfer leg, an expense credit, a card row, a non-income credit or a debit
  for (const amount of [-1400, -80, -40, -55, 22, -35]) assert.ok(!byId.has(idOf(data, amount)), 'no identity for ' + amount);
  assert.ok(!JSON.stringify(receipts).includes('RAW') && !JSON.stringify(receipts).includes('plain note about'), 'no raw note text');

  // 2. the generic transaction rows still carry no ledger text for these credits (they are redacted exactly as before)
  const rows = data.liveOverlay.currentPeriodActuals.transactions;
  for (const amount of [-1400, -300, -125, -60, -80, -55]) {
    const row = rows.find(t => t.amount === amount);
    assert.ok(row && !row.displayedPayee && !row.originalMerchant && !row.displayedNote && !row.bankDescription && !row.notes && !row.note,
      'the generic row for ' + amount + ' carries no ledger text');
  }
  const generic = JSON.stringify(data.liveOverlay.currentPeriodActuals);
  for (const text of ['Invented gift giver', 'Invented second payer', 'Invented plain note payer', 'Invented employer', 'Invented card credit']
    .concat(NOTES)) assert.ok(!generic.includes(text), 'generic payload has no "' + text + '"');

  // 3. Forecast publishes name and item line on the counted rows only; held, duplicated and unknown ids give date and amount
  const view = publish(data);
  const items = view.stackSummary.income.other.items;
  assert.equal(items.reduce((s, i) => s + Math.round(i.counted * 100), 0), Math.round(view.stackSummary.income.other.amount * 100), 'list sums to the line');
  const named = items.filter(i => i.name);
  assert.deepEqual(named.map(i => [i.name, i.note || null, i.counted]).sort(), [['Invented gift giver', 'Invented gift', 300], ['Invented plain note payer', null, 60], ['Invented second payer', null, 125]].sort());
  assert.ok(items.every(i => i.counted !== null), 'these are counted rows');
  // a projection that is duplicated or names an uncounted id adds nothing
  const forged = { ...data, liveOverlay: { ...data.liveOverlay, otherIncomeReceipts: [
    { id: idOf(data, -300), name: 'Dup one' }, { id: idOf(data, -300), name: 'Dup two' }, { id: idOf(data, -1400), name: 'Pay name' }, { id: 'tx-none', name: 'Nobody' }] } };
  const forgedItems = publish(forged).stackSummary.income.other.items;
  assert.ok(forgedItems.every(i => !i.name), 'no unique join, no identity: ' + JSON.stringify(forgedItems));
  // a retained view passes none
  const retained = { ...data, liveOverlay: { ...data.liveOverlay, retainedRefresh: { observedAt: '2026-10-14T12:00:00Z', asOf: '2026-10-14' } } };
  assert.ok(!('otherIncomeReceipts' in F.budgetRecommendInputs(retained, { periods: null })), 'a retained view carries no projection');

  // 3b. a held (To confirm) pay credit: the observer may project its text (Forecast classifies the unlinked credit as Other income),
  // but a period holding it publishes no income split at all, so no list and no name is published, and the served page prints none
  const heldWorld = H.baseWorld();
  heldWorld.transactions = [H.lm({ date: '2026-10-09', amount: -1400, category: 'Payroll', account: 'chequing-b', payee: 'Invented held payer' })];
  const heldRun = H.dataOf(heldWorld), heldData = heldRun.data;
  assert.deepEqual(heldData.liveOverlay.otherIncomeReceipts.map(r => r.name), ['Invented held payer'], 'the observer projects the held credit');
  const heldView = F.recommend(heldData.plan, heldData.meta.asOf, { currentPeriodActuals: heldRun.packet, debts: heldData.debts,
    otherIncomeReceipts: heldData.liveOverlay.otherIncomeReceipts }).payPeriodViews.find(p => p.start === '2026-10-09');
  assert.ok(!JSON.stringify(heldView.stackSummary).includes('Invented held payer'), 'a held receipt publishes no identity');
  assert.ok(!('items' in heldView.stackSummary.income.other), 'no list where income is withheld');
  const heldPage = await loadStackPage({ data: heldData });
  assert.ok(!heldPage.blockHtml('waterfall').includes('Invented held payer'), 'the served page prints no held identity');

  // 4. the served page: names and item lines print as text; the unnamed counted rows keep date and amount
  const page = await loadStackPage({ data });
  const html = page.blockHtml('waterfall');
  for (const shown of ['Invented gift giver', 'Invented gift', 'Invented second payer', 'Invented plain note payer']) assert.ok(html.includes(shown), 'page shows ' + shown);
  for (const hidden of ['Invented employer', 'SY001 TFR-FR BILLSA', 'Invented expense credit', 'Invented card credit', 'Invented debit shop', 'Invented non-income credit', 'RAW SECRET NOTE', 'plain note about the deposit', 'Invented not counted']) {
    assert.ok(!html.includes(hidden), 'page never shows ' + hidden);
  }

  // 5. a saved picture never holds the projection, saved or restored
  const picture = { context: { accountMap: { invented: true }, categoryMapping: [] }, householdAccountId: 7, lastBudgetAccountId: 7,
    credentialSource: 'env', checkedAt: Fixture.payload().fetchedAt, data: Fixture.served() };
  picture.data.liveOverlay.otherIncomeReceipts = [{ id: 'tx-9', name: 'Invented saved name', note: 'Invented saved note' }];
  const saved = Pictures.encode(picture);
  assert.ok(typeof saved === 'string', 'the picture encodes');
  assert.ok(!saved.includes('Invented saved') && !saved.includes('otherIncomeReceipts'), 'saved text has no projection');
  const injected = JSON.parse(saved); injected.picture.data.liveOverlay.otherIncomeReceipts = [{ id: 'tx-9', name: 'Invented foreign name' }];
  const restored = Pictures.decode(JSON.stringify(injected));
  assert.ok(restored && !('otherIncomeReceipts' in restored.data.liveOverlay), 'a restored picture carries no projection');

  // 6. the assistant packet and the figures snapshot are the same with and without the projection
  const without = JSON.parse(JSON.stringify(data)); delete without.liveOverlay.otherIncomeReceipts;
  const packetOf = d => Assistant.buildPacket({ data: d, periods: null, questionsMarkdown: '', env: {}, now: '2026-10-14T18:00:00Z' });
  const strip = o => JSON.stringify(o).replace(/tx-\d+/g, 'tx');
  assert.equal(strip(packetOf(data)), strip(packetOf(without)), 'assistant packet unchanged');
  for (const name of NAMES.concat(NOTES)) assert.ok(!JSON.stringify(packetOf(data)).includes(name) || ['Invented debit shop', 'Invented expense credit', 'Invented non-income credit'].includes(name), 'assistant packet has no "' + name + '"');
  const snapOf = d => Snapshot.buildFiguresSnapshot(d, d.periods || null);
  assert.equal(strip(snapOf(data)), strip(snapOf(without)), 'figures snapshot unchanged');

  // 7. nothing is logged
  const lines = []; const log = console.log, err = console.error, warn = console.warn;
  console.log = console.error = console.warn = (...a) => lines.push(a.join(' '));
  try { served(); } finally { console.log = log; console.error = err; console.warn = warn; }
  for (const name of NAMES.concat(NOTES)) assert.ok(!lines.join('\n').includes(name), 'no log line has "' + name + '"');

  process.stdout.write('PASS Other income receipt names (receipt-only projection)\n');
})().catch(error => { console.error(error); process.exitCode = 1; });
