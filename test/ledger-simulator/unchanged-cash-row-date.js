'use strict';

// #1769: a dated opening cash row whose value today's bank reading confirms unchanged (a reconcile MATCH, so no
// overlay applies) kept the canonical opening's date. On a later day the surfaces that need a current chequing balance
// were then withheld (the savings proposal, cash needed / available now) although the account had not moved. The live
// plan now dates such a row by the reading that confirmed it, as #1742 dates a row an overlay replaced.
//
// The simulator's invented household (seed 73) read on Oct 14, five days after its Oct 9 opening, with the invented
// pay not yet received, so the Bills account has not moved since the opening: its bank balance equals the stored
// opening, through the production observer and live plan. The independent expectation is main's own rules applied
// to the same reading with the Bills row dated that day by hand: the served page and Forecast's output must equal that
// exactly, so no figure or tag is stronger than a correctly dated row already gets. Controls: a Bills reading with no
// balance date, and one dated before today, never date the row today.
const assert = require('node:assert/strict');
const path = require('node:path');
const { world, providerId, date } = require('./household');
const { observation } = require('./replay');
const F = require('../../public/forecast');
const { capturePages } = require('../../scripts/figures-page-capture');

const ROOT = path.join(__dirname, '..', '..');
const SEED = 73;
const DAY = 5;
const BILLS_ID = 'chequing-a';
const NOT_CURRENT = 'This chequing balance is not current for the proposal date.';

const text = html => String(html || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();

// The invented pay has not landed: drop the Bills account's postings since the opening, so its balance is the opening.
async function reading(mutate, undatedRow = false) {
  const input = world(SEED, DAY, []);
  const opening = input.data.plan.startingCash.breakdown.find(row => row.id === BILLS_ID);
  const bills = input.payload.plaid_accounts.find(a => a.id === providerId('bills'));
  input.payload.transactions = input.payload.transactions.filter(t =>
    !(t.plaid_account_id === bills.id && t.date >= opening.evidenceDate));
  bills.balance = String(opening.value);
  if (mutate) mutate(bills);
  const kept = { ...opening };
  if (undatedRow) delete opening.evidenceDate;
  return { input, opening: kept, obs: await observation(SEED, DAY, [], null, input) };
}

function served({ input, obs }) {
  const advice = F.recommend(obs.data.plan, obs.data.meta.asOf, F.budgetRecommendInputs(obs.data, { periods: input.periods }));
  const { runs: [page] } = capturePages(obs.data, input.periods, ROOT, { instrument: false, recordHtml: true });
  assert.deepEqual(page.loadErrors, [], '#1769: the Budget page scripts load');
  const state = page.states.at(-1);
  assert.equal(state.error, null, '#1769: the Budget page renders');
  return { advice, html: state.html, shown: text(state.html['operating-surface-body']) };
}

const billsRow = obs => (obs.data.plan.startingCash.breakdown || []).find(row => row.id === BILLS_ID);

async function proveUnchangedCashRowDate() {
  const still = await reading();
  assert.ok(still.obs.qualified, 'precondition: the later-day reading is qualified');
  const day = still.obs.data.meta.asOf;
  assert.equal(day, date(DAY));
  assert.ok(still.opening.evidenceDate < day, 'precondition: the opening is older than the reading');
  assert.ok(!still.obs.data.liveOverlay.overlays.some(o => o.locator === 'cash:' + BILLS_ID),
    'precondition: the unchanged balance is a MATCH, with no overlay row');
  const row = billsRow(still.obs);
  assert.equal(row.value, still.opening.value, 'precondition: the Bills row holds the unchanged opening balance');
  assert.equal(row.evidenceDate, day, '#1769: the unchanged Bills row is dated by the reading that confirmed it');

  const page = served(still);
  // By hand: the invented pay is due on the opening day (anchor Oct 9, every 14 days) and the reading is five days later with no pay
  // posted (the Bills balance equals the opening), so the pay is overdue and held To confirm. No Savings transfer amount may come from
  // pay nobody has confirmed (amendment 3.3, decision 4), so the proposal is withheld, and the stated reason is the overdue pay: not
  // that the chequing balance is not current, which is the #1769 fault this proof guards (the not-current note is checked below).
  assert.equal(page.advice.savingsFunding.status, 'unavailable', '#1769: the savings proposal waits for the overdue pay, not for the cash row');
  assert.equal(page.advice.savingsFunding.reason, 'Confirm the overdue payroll deposit before planning a Savings transfer.',
    '#1769: the proposal is withheld for the overdue pay alone');
  assert.ok(page.advice.payPeriodViews.some(v => v.fromTodayFunding?.status === 'ready'),
    '#1769: cash needed / available now is published');
  assert.ok(!page.shown.includes(NOT_CURRENT), '#1769: no false "not current" note');

  // Independent expectation: main's rules on the same reading with the Bills row dated that day by hand.
  const byHand = await reading();
  billsRow(byHand.obs).evidenceDate = day;
  const dated = served(byHand);
  assert.deepEqual(page.advice, dated.advice, '#1769: Forecast\'s output equals main\'s rules on a correctly dated row');
  assert.deepEqual(page.html, dated.html, '#1769: the served page equals main\'s rules on a correctly dated row');

  // Control: a Bills reading with no balance date proves nothing; the row keeps the opening's date.
  const undated = await reading(bills => { bills.balance_last_update = null; });
  const undatedRow = billsRow(undated.obs);
  assert.ok(!undatedRow || undatedRow.evidenceDate !== day, 'control: an undated reading never dates the row today');

  // Control: an undated opening row stays undated; the reading dates only a row that already carries a date.
  const undatedOpening = await reading(null, true);
  assert.ok(undatedOpening.obs.qualified, 'control: the reading with an undated opening row is qualified');
  assert.equal(billsRow(undatedOpening.obs).evidenceDate, undefined, 'control: an undated row stays undated');

  // Control: a Bills reading dated before today never dates the row today.
  const earlier = await reading(bills => { bills.balance_last_update = date(DAY - 1) + 'T12:00:00Z'; });
  const earlierRow = billsRow(earlier.obs);
  assert.ok(!earlierRow || earlierRow.evidenceDate !== day, 'control: a reading from before today never dates the row today');
}

module.exports = { proveUnchangedCashRowDate };

if (require.main === module) {
  proveUnchangedCashRowDate().then(() => console.log('PASS an unchanged cash row takes its confirming reading\'s date (#1769)'), error => {
    console.error(error);
    process.exitCode = 1;
  });
}
