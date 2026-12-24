'use strict';
// Invented through the observer, live plan and the served Budget page.
const assert = require('node:assert/strict');
const Live = require('../../scripts/live-plan');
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

async function read({ amount = 19, due = DUE, notDue = false } = {}) {
  const statement = (minimum, dueDate) => ({ scheduledDate: DUE, dueDate, minimum,
    currency: 'cad', confidence: 'confirmed', dateConfidence: 'confirmed' });
  const example = loadWorld()([
    ['bills', PEER_MIN, '2026-09-21', 'cash', { payee: 'AB123 TFR-TO C/C', original_name: 'AB123 TFR-TO C/C', category_name: 'Transfer' }],
    ['card', -PEER_MIN, '2026-09-21', 'credit', { payee: 'PAYMENT - THANK YOU', original_name: 'PAYMENT - THANK YOU', category_name: 'Transfer' }],
  ], { asOf: ASOF, minimumDate: DUE, identity, twoCards: true, edit(x) {
    const plan = x.data.plan, min = plan.obligations[0];
    min.amount = PEER_MIN;
    min.statementOccurrences = [statement(PEER_MIN, DUE)];
    const alt = { ...min, id: 'invented-secondary-minimum', label: 'Invented second minimum',
      debtId: bad, date: notDue ? '2026-10-06' : DUE, amount: 19 };
    alt.statementOccurrences = notDue ? [] : [statement(amount, due)];
    plan.obligations.push(alt);
    x.data.debts[1].id = bad;
    x.accountMap.mappings.find(m => m.canonical.id === 'mbna').canonical.id = bad;
    x.payload.accounts[4].name = 'Invented second account';
    for (const a of x.payload.accounts) a.last_fetch = a.plaid_last_successful_update = a.updated_at;
  } });
  const { data } = Live.fromObservation(example);
  const page = await loadStackPage({ data });
  assert.equal(page.status(), 'rendered');
  const view = page.context().recommendation.payPeriodViews.find(v => v.role === 'active');
  const stack = view.stackSummary;
  const lines = stack.credit.lines;
  return { view, stack, peer: lines.find(l => l.id === peer), bad: lines.find(l => l.id === bad),
    html: page.blockHtml('waterfall'),
    sheet: card => page.sandbox.StackSheet.html(page.context(), 'card:' + card) };
}

const record = o => JSON.parse(JSON.stringify(o));
const row = (x, card) => x.html.match(new RegExp('<li[^>]*data-debt-id="' + card + '"[^>]*>.*?</li>'))?.[0] || '';
async function proveFractionalMinimumDoesNotHidePeer() {
  const valid = await read();
  const mixed = await read({ amount: 19.123 });
  assert.equal(valid.peer.minimum.amount, PEER_MIN, 'valid control has a minimum');
  assert.equal(valid.peer.minimumPaid.amount, PEER_MIN, 'the peer has independently proved posted coverage');
  assert.equal(valid.peer.minimumCovered.value, true);
  assert.equal(valid.bad.minimum.amount, 19, 'valid second minimum qualifies');
  for (const key of ['minimum', 'minimumPaid', 'minimumCovered']) {
    assert.deepEqual(record(mixed.peer[key]), record(valid.peer[key]), 'retain exact peer ' + key);
  }
  assert.equal(row(mixed, peer), row(valid, peer), 'served peer row and trust match valid control');
  // The sheet's 'To the minimum ✓' row is gone on seal 2f with no named rule (NEEDS A RULING); its content is still published as
  // Minimum 24 / Paid back 24 / Still owing 0 (hand value: 24 paid of a 24 minimum), asserted exactly here; the check-mark pin below is re-pointed to sheet equality (RULED Q3).
  const plain = html => html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
  assert.match(plain(mixed.sheet(peer)), /Minimum \$24 Paid back \$24 Still owing \$0 Transactions/, 'the peer sheet still shows its covered minimum');
  // RULED Q3 (the shorter Credit card sheet is accepted): the check-mark row is gone from the sheet, so the peer 'remains checked' pin
  // becomes: the peer sheet is byte-identical to the valid control's (same Minimum/Paid back/Still owing; nothing lost to the refused 19.123 on the other card).
  assert.equal(mixed.sheet(peer), valid.sheet(peer), 'the peer sheet is unchanged by the refused fractional minimum on the other card');
  assert.equal(mixed.bad.minimum.amount, null, 'fractional cents are not rounded into a known amount');
  assert.equal(mixed.bad.minimum.trust, 'unavailable');
  assert.ok(!mixed.bad.minimum.reasons.includes('no-minimum-due-in-period'), 'unknown is not no minimum due');
  assert.equal(mixed.bad.minimumPaid.amount, null);
  assert.equal(mixed.bad.minimumCovered.value, 'unknown');
  // Re-point, amendment 3.6: a card row with no known activity prints $0 on each side (display only), not a dash; the
  // refused fractional amount stays unknown in every total below (3.1-1), which is where the dash lives.
  assert.match(plain(row(mixed, bad)), /Invented second account \$0 \/ \$0$/, 'the affected due row prints $0 / $0 (3.6), never the refused 19.123');
  assert.match(plain(row(valid, bad)), /Invented second account \$0 \/ \$19$/, 'where the same amount is readable, the row shows it (3.6)');
  assert.doesNotMatch(mixed.sheet(bad), /✓/, 'the refused amount cannot get a paid cue');
  assert.equal(mixed.stack.credit.totals.minimumsDue.amount, null);
  assert.equal(mixed.stack.credit.totals.minimumsPaidCapped.amount, null);
  assert.equal(mixed.stack.credit.totals.deduction.amount, null);
  assert.equal(mixed.stack.creditBreakdown.total, null);
  assert.equal(mixed.view.periodBillLoad, null);
  assert.equal(mixed.view.balanceAfterDeductions, null);
  assert.equal(mixed.stack.surplus.amount, null);
  assert.equal(mixed.peer.target.amount, null, 'display disclosure is not a new repayment target');
  const future = await read({ notDue: true });
  assert.ok(future.bad.minimum.reasons.includes('no-minimum-due-in-period'));
  assert.match(plain(row(future, bad)), /Invented second account \$0 \/ \$0$/, 'not due this period: the card still lists, $0 / $0 (3.6)');
  const unsafe = await read({ amount: 19.123, due: 'invalid' });
  assert.equal(unsafe.peer.minimum.amount, null, 'the dated-amount exception never accepts an unknown date');
  return { status: 'passed' };
}
module.exports = { proveFractionalMinimumDoesNotHidePeer };
if (require.main === module) proveFractionalMinimumDoesNotHidePeer().then(
  () => console.log('fractional minimum isolation: pass'),
  error => { console.error(error); process.exitCode = 1; });
