'use strict';
// Invented through the observer, live plan and the served Budget page.
const assert = require('node:assert/strict');
const Live = require('../../scripts/live-plan');
const Forecast = require('../../public/forecast');
const { loadStackPage } = require('../lib/budget-page-harness');
const ASOF = '2026-09-23', DUE = '2026-09-25', PEER_MIN = 24;
const peer = 'travelvisa', bad = 'cashback';
const identity = { rules: [], billPaymentPayees: [] };
// The registered gate forbids reading the repo identity file even as a
// fixture default. Bind the invented identity before loading the fixture.
function loadWorld() {
  const ids = [require.resolve('../../docs/connectivity/transaction-identity.json'),
    require.resolve('../fixtures/card-backfill-data'), require.resolve('../fixtures/card-coverage-aggregate-world')];
  const prior = ids.map(id => require.cache[id]);
  require.cache[ids[0]] = { id: ids[0], loaded: true, exports: identity };
  try { return require(ids[2]).world; }
  finally { ids.forEach((id, i) => { if (prior[i]) require.cache[id] = prior[i]; else delete require.cache[id]; }); }
}

async function read({ unknown = false, next = false, noncanonical = false, disabled = false, authoredNull = false, statementElsewhere = false, heloc = false, billGap = false, represented = false, dueAt = null } = {}) {
  const due = dueAt || (next ? '2026-10-06' : DUE);
  const statement = minimum => ({ scheduledDate: due, dueDate: due, minimum,
    currency: 'cad', confidence: 'confirmed', dateConfidence: 'confirmed' });
  const example = loadWorld()([
    ['bills', PEER_MIN, '2026-09-21', 'cash', { payee: 'AB123 TFR-TO C/C', original_name: 'AB123 TFR-TO C/C', category_name: 'Transfer' }],
    ['card', -PEER_MIN, '2026-09-21', 'credit', { payee: 'PAYMENT - THANK YOU', original_name: 'PAYMENT - THANK YOU', category_name: 'Transfer' }],
  ], { asOf: ASOF, minimumDate: DUE, identity, twoCards: true, edit(x) {
    const plan = x.data.plan, min = plan.obligations[0];
    Object.assign(min, { amount: PEER_MIN, frequency: 'once', date: due, payingAccount: 'chequing-a', confidence: 'confirmed', statementOccurrences: [statement(PEER_MIN)] });
    const alt = { ...min, id: 'invented-secondary-minimum', label: 'Invented second minimum',
      debtId: noncanonical ? 'invented-unknown-debt' : heloc ? 'heloc' : bad, date: due, amount: 19 };
    delete alt.statementOccurrences;
    if (unknown) delete alt.amount;
    if (authoredNull) alt.amount = null;
    if (statementElsewhere) alt.statementOccurrences = [{ ...statement(19), scheduledDate: '2026-09-18', dueDate: '2026-09-18' }];
    const scheduled = { effect: 'payment', frequency: 'once', date: due, payingAccount: 'chequing-a', confidence: 'confirmed' };
    plan.obligations.push(alt, { ...scheduled, id: 'invented-mortgage', debtId: 'mortgage', label: 'Invented mortgage', amount: 81 });
    plan.bills = [{ ...scheduled, id: 'invented-bill', label: 'Invented bill', amount: billGap ? null : 17 }];
    x.data.debts[1].id = bad;
    x.data.debts.push({ id: 'mortgage', label: 'Invented mortgage', structure: 'Amortizing', secured: true, balance: 7000, pending: 0, rate: .05, interestTreatment: 'paid-in-payment' });
    x.accountMap.mappings.find(m => m.canonical.id === 'mbna').canonical.id = bad;
    x.payload.accounts[4].name = 'Invented second account';
    for (const a of x.payload.accounts) a.last_fetch = a.plaid_last_successful_update = a.updated_at;
  } });
  const { data } = Live.fromObservation(example);
  function recommend(plan, asOf, opts) {
    const actuals = opts.currentPeriodActuals;
    return Forecast.recommend(plan, asOf, { ...opts,
      ...(disabled ? { disabled: ['invented-secondary-minimum'] } : {}),
      ...(represented ? { currentPeriodActuals: { ...actuals, representedActuals: [
        ...(actuals?.representedActuals || []),
        { id: 'invented-secondary-minimum', date: due, actual: 19, postedOn: ASOF },
      ] } } : {}),
    });
  }
  const page = await loadStackPage({ data, ...((disabled || represented) ? { Forecast: { ...Forecast, recommend } } : {}) });
  assert.equal(page.status(), 'rendered');
  const view = page.context().recommendation.payPeriodViews.find(v => (dueAt ? v.start <= due && due <= v.end : v.role === (next ? 'future' : 'active')));
  if (next || dueAt) page.selectPeriod(view.start);
  const stack = view.stackSummary;
  const lines = stack.credit.lines;
  const current = page.context().recommendation.payPeriodViews.find(v => v.role === 'active');
  return { view, current, stack, peer: lines.find(l => l.id === peer), bad: lines.find(l => l.id === bad),
    html: page.blockHtml('waterfall'),
    billsHtml: page.sandbox.StackCards?.buildCardsHTML?.(page.context()) || page.blockHtml('cards'),
    sheet: card => page.sandbox.StackSheet.html(page.context(), 'card:' + card) };
}


const record = o => JSON.parse(JSON.stringify(o));
async function proveUnknownMinimumDisclosure() {
  for (const next of [false, true]) {
    const valid = await read({ next });
    const mixed = await read({ unknown: true, next });
    const label = next ? 'next' : 'current';
    const rows = mixed.view.bills.filter(row => row.id === 'invented-secondary-minimum');
    assert.equal(rows.length, 1, label + ': dated unknown minimum appears once');
    for (const key of ['planned', 'amount', 'actual', 'remaining']) assert.equal(rows[0][key], null, key);
    assert.notEqual(rows[0].stackBillPaid, true);
    assert.notEqual(rows[0].status, 'PAID');
    assert.equal(mixed.bad.minimum.amount, null);
    assert.equal(mixed.bad.minimumPaid.amount, null);
    assert.equal(mixed.bad.minimumCovered.value, 'unknown');
    assert.ok(!mixed.bad.minimum.reasons.includes('no-minimum-due-in-period'));
    assert.equal(valid.peer.minimum.amount, PEER_MIN);
    assert.equal(valid.bad.minimum.amount, 19);
    for (const key of ['minimum', 'minimumPaid', 'minimumCovered']) {
      assert.deepEqual(record(mixed.peer[key]), record(valid.peer[key]), label + ': independent peer ' + key);
    }
    assert.equal(mixed.stack.bills.minimumGapDisplay.other.amount, 17);
    assert.equal(mixed.stack.bills.minimumGapDisplay.mortgage.amount, 81);
    assert.match(mixed.html, /data-source="stackSummary.bills.minimumGapDisplay.other.amount">[^<]*17/);
    assert.match(mixed.html, /data-source="stackSummary.bills.minimumGapDisplay.mortgage.amount">[^<]*81/);
    const cardRow = mixed.html.match(/<li[^>]*data-debt-id="cashback"[^>]*>.*?<\/li>/)?.[0] || '';
    // SWITCH2g re-point (candidate pinned = WIP-31; TL C8 ruling 4 and amendment 3.6, via the coordinator 2026-12-18): a withheld or unknown minimum is
    // printed $0, never a dash, on a CURRENT-period Credit row: the row reads '$0 / $0'. The published figures behind it stay unknown (the null assertions
    // above and below are unchanged: the page prints 0, no figure is made 0). A NEXT-period row reads the same pair (rulings of 2026-12-21).
    assert.match(cardRow, /<span class="n">\$0<\/span> <i[^>]*> \/ <\/i> <span class="n">\$0<\/span>/, label + ': the row reads $0 / $0');
    assert.doesNotMatch(cardRow, /data-unpublished|\u2014/, label + ': no dash and no unpublished marker on a Credit row');
    // The peer's known 24 is its total in both periods; only the unknown one is 0. Its 24 transfer is not yet in the next period.
    const peerRow = (mixed.html.match(/<li[^>]*data-debt-id="travelvisa"[^>]*>.*?<\/li>/)?.[0] || '').replace(/<[^>]*>/g, '');
    assert.match(peerRow, /\/\s*\$24$/, label + ': the known minimum stays the total beside it');
    assert.match(mixed.billsHtml, /Invented bill/);
    assert.ok(!mixed.view.bills.find(row => row.id === 'invented-bill').stackBillPart, 'do not promote a canonical Bills row into the assistant packet');
    assert.equal(mixed.stack.credit.totals.minimumsDue.amount, null);
    assert.equal(mixed.stack.credit.totals.minimumsPaidCapped.amount, null);
    assert.equal(mixed.stack.credit.totals.deduction.amount, null);
    assert.equal(mixed.stack.creditBreakdown.total, null);
    assert.equal(mixed.view.periodBillLoad, null);
    assert.equal(mixed.view.balanceAfterDeductions, null);
    assert.equal(mixed.stack.surplus.amount, null);
  }
  // #2445: the third and fourth pay periods read the same as the first two. By hand, everything dated in the period: bill 17,
  // mortgage 81, the first card's 24, the second card listed without an amount; no load, Balance After Deductions or Surplus.
  for (const dueAt of ['2026-10-20', '2026-11-03']) {
    const later = await read({ unknown: true, dueAt });
    assert.equal(later.view.role, 'future');
    assert.ok(later.view.start > '2026-10-02', dueAt + ': past the next period');
    assert.equal(later.stack.bills.minimumGapDisplay?.other.amount, 17, dueAt + ': bills');
    assert.equal(later.stack.bills.minimumGapDisplay?.mortgage.amount, 81, dueAt + ': mortgage');
    assert.equal(later.peer.minimum.amount, PEER_MIN, dueAt + ': the other card keeps its minimum');
    assert.equal(later.bad.minimum.amount, null);
    assert.equal(later.bad.minimumCovered.value, 'unknown');
    const rows = later.view.bills.filter(row => row.id === 'invented-secondary-minimum');
    assert.equal(rows.length, 1, dueAt + ': the unknown minimum is listed once');
    assert.deepEqual([rows[0].amount, rows[0].remaining], [null, null]);
    assert.match(later.html, /data-source="stackSummary.bills.minimumGapDisplay.other.amount">[^<]*17/);
    assert.match(later.html, /data-source="stackSummary.bills.minimumGapDisplay.mortgage.amount">[^<]*81/);
    assert.deepEqual([later.view.periodBillLoad, later.view.balanceAfterDeductions, later.stack.surplus.amount,
      later.stack.credit.totals.minimumsDue.amount, later.stack.credit.totals.deduction.amount], [null, null, null, null, null],
      dueAt + ': nothing that needs the missing amount is released');
  }
  const futureOnly = await read({ unknown: true, next: true });
  assert.ok(!futureOnly.current.bills.some(row => row.id === 'invented-secondary-minimum'),
    'a Next occurrence is not brought forward to Current');
  const disabled = await read({ unknown: true, disabled: true });
  assert.ok(!disabled.view.bills.some(row => row.id === 'invented-secondary-minimum'),
    'a disabled occurrence does not appear');
  assert.equal(disabled.stack.bills.minimumGapDisplay, undefined);
  for (const [shape, input] of [
    ['explicit malformed null', { authoredNull: true }],
    ['noncanonical obligation', { noncanonical: true }],
    ['cash HELOC obligation', { heloc: true }],
    ['statement at another occurrence', { statementElsewhere: true }],
  ]) {
    const refusal = await read({ unknown: true, ...input });
    assert.equal(refusal.stack.bills.minimumGapDisplay, undefined, shape);
    assert.ok(!refusal.view.bills.some(row => row.id === 'invented-secondary-minimum'), shape + ': no extra row');
  }
  const representedOnly = await read({ unknown: true, represented: true });
  const unknownRow = representedOnly.view.bills.find(row => row.id === 'invented-secondary-minimum');
  assert.ok(unknownRow, 'represented evidence does not hide the unpriced occurrence');
  assert.equal(unknownRow.actual, null, 'represented-only evidence cannot set an occurrence price');
  assert.notEqual(unknownRow.status, 'PAID', 'represented-only evidence cannot give the unpriced occurrence a paid cue');
  const combined = await read({ unknown: true, billGap: true });
  assert.equal(combined.stack.bills.minimumGapDisplay, undefined, 'independent bill price gap prevents partial split disclosure');
  assert.equal(combined.peer.minimum.amount, null, 'joint price gaps cannot release peer minimums');
}
module.exports = { proveUnknownMinimumDisclosure };
if (require.main === module) proveUnknownMinimumDisclosure().then(
  () => console.log('unknown minimum isolation: pass'),
  error => { console.error(error); process.exitCode = 1; });
