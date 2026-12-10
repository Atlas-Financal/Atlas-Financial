'use strict';

const assert = require('node:assert/strict');
const { loadStackPage } = require('../lib/budget-page-harness');
const { date, world } = require('./household');
const { observation } = require('./replay');

// Credit stack, Dale 2026-12-09 (#821 7562394748): a card with NO transaction feed (a hand-entered statement) never dashes. Its
// "owed" is its latest reported balance and its "paid back" is the ledger-noted payments to it in the period; the head sums
// those same pairs. Dot's FINISH boundary (#2307): the balance is at most estimated and is never reduced by the payments or read
// as spending; a payment counts only through an authoritative note (never inferred by amount, never receipt-only); a zero is
// published only when the payer evidence proves no payment; a card with no balance at all is an evidence gap, not a zero and
// not left out. A fed card that only temporarily lacks its feed is NOT balance-only. Invented household only.
// The simulator household's manual cards: MBNA (balance 4105.00 dated 2026-10-09) and Triangle (no reported balance).
const SEED = 73, DAY = 9, WHEN = 6;

// A Bills debit to the manual card, noted the ledger's way or left unnoted. Signs follow the journal: a positive leg leaves.
function debit(cents, note) {
  return { start: WHEN, entries: [{ key: 'bills', day: WHEN, cents }],
    rows: [{ id: 940001, when: WHEN, sync: WHEN, key: 'bills', cents, pending: false, label: 'Payment, Transfer',
      ...(note ? { notes: note } : {}), payee: 'ZZ123 TFR-TO C/C' }] };
}

async function credit(events) {
  const input = world(SEED, DAY, events);
  const reading = await observation(SEED, DAY, events, null, input);
  assert.ok(reading.qualified, 'the invented reading is qualified');
  const page = await loadStackPage({ data: reading.data });
  assert.equal(page.status(), 'rendered');
  const view = page.context().recommendation.payPeriodViews.find(row => row.start === date(0));
  const summary = view.stackSummary.credit;
  const line = id => summary.lines.find(item => item.id === id);
  const html = page.blockHtml('credit');
  return { summary, line, totals: summary.totals, html, text: html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim() };
}

async function proveCreditHeadBalanceOnlyCards() {
  // (1) No payment at all: MBNA owes its reported balance (estimated, dated), and paid back is a proved zero.
  const quiet = await credit([]);
  const mbna = quiet.line('mbna').headPair;
  assert.ok(mbna, 'a hand-entered statement card publishes its own pair');
  assert.equal(mbna.owed.amount, 4105);
  assert.equal(mbna.owed.trust, 'estimated', 'a hand-entered dated balance is at most estimated');
  assert.equal(mbna.owed.asOf, '2026-10-09', 'the balance keeps its date');
  assert.equal(mbna.repaid.amount, 0);
  assert.equal(mbna.repaid.trust, 'estimated', 'a zero says only that no payment is confirmed');
  assert.equal(quiet.line('mbna').spent.amount, null, 'the balance never qualifies as spending');
  assert.match(quiet.text, /Invented manual \$0 \/ \$4,105/, 'the row prints paid back over owed, no dash');

  // (2) A payment the ledger noted for it: paid back is that payment, calculated; the balance is not reduced by it.
  const noted = await credit([debit(5000, 'card payment: MBNA')]);
  const pair = noted.line('mbna').headPair;
  assert.equal(pair.repaid.amount, 50);
  assert.equal(pair.repaid.trust, 'calculated');
  assert.equal(pair.owed.amount, 4105, 'the reported balance is not reduced again by the payment');
  assert.match(noted.text, /Invented manual \+\$50 \/ \$4,105/);
  assert.equal(noted.line('mbna').headPair.owed.amount, quiet.line('mbna').headPair.owed.amount);

  // (3) A Bills debit that looks like a card payment but carries no authoritative note: not proved, so paid back is
  // withheld (a dash), never a zero and never counted by amount.
  const unnoted = await credit([debit(5000)]);
  assert.equal(unnoted.line('mbna').headPair.repaid.amount, null, 'an unnoted debit does not prove a payment or a zero');
  assert.match(unnoted.text, /Invented manual — \/ \$4,105/);

  // (3b) The same noted payment still pending: a payment is in flight, so the period's zero is not proved. Paid back is withheld,
  // never a known $0 beside a $50 in flight (Codex P2 on #2396).
  const pendingDebit = debit(5000, 'card payment: MBNA');
  pendingDebit.rows[0].pending = true;
  const inFlight = await credit([pendingDebit]);
  const inFlightPaid = inFlight.line('mbna').headPair.repaid;
  assert.equal(inFlightPaid.amount, null, 'a noted payment still pending is not a proved zero');
  assert.ok(inFlightPaid.reasons.includes('no-payment-not-proved'));
  assert.doesNotMatch(inFlight.text, /Invented manual \+?\$0 \/ \$4,105/);

  // (4) No balance at all (Triangle here) is an evidence gap: its owed is withheld, never zero and never left out of the head.
  const triangle = quiet.line('triangle').headPair;
  assert.equal(triangle.owed.amount, null);
  assert.ok(triangle.owed.reasons.includes('balance-unavailable'));
  assert.match(quiet.text, /Triangle (?:— \/ —|\$0 \/ —)/);

  // (5) The head sums every non-HELOC card's pair, so one withheld pair (Triangle's balance, and Emerald, a fed card whose own
  // transaction evidence is missing and is NOT balance-only) withholds the head whole: no known-card subtotal.
  assert.equal(quiet.totals.currentSpent.amount, null);
  assert.equal(quiet.totals.currentRepaid.amount, null);
  assert.equal(quiet.line('tdcc').headPair, undefined, 'a fed card missing its feed is not turned into a balance-only card');
  assert.equal(quiet.line('tdcc').spent.amount, null);
  assert.match(quiet.html, /data-stack-credit-total data-unpublished>—</);
  assert.match(quiet.html, /<span class="stack-credit-sr">paid back \/ owed<\/span>/, 'the screen-reader phrase says what the head is');

  // (6) The HELOC has no pair, and none of this moves the existing totals or deductions.
  assert.equal(quiet.line('heloc').headPair, undefined);
  for (const [name, view] of [['noted', noted], ['unnoted', unnoted]]) {
    assert.equal(view.totals.target.amount, quiet.totals.target.amount, name + ': the repayment target total is unchanged');
    assert.equal(view.line('mbna').deduction.amount, quiet.line('mbna').deduction.amount, name + ': no new cash deduction');
  }

  // (7) The head's sums, on invented complete lines: a fed card adds its spending and its proved repayment, a balance-only card adds
  // the pair it publishes (the balance at most estimated, the noted payments), the HELOC is outside, and the weakest trust carries.
  const Cards = require('../../public/forecast-card-period');
  const figure = (amount, trust = 'calculated') => ({ amount, trust, reasons: amount == null ? ['withheld'] : [] });
  const base = { paidBack: figure(0), target: figure(0), targetCovered: { value: false, trust: 'calculated', reasons: [] }, minimum: figure(0),
    minimumPaid: figure(0), minimumCovered: { value: false, trust: 'calculated', reasons: [] }, stillToPayBack: figure(0), paid: figure(0) };
  const fed = (id, spent, repaid) => ({ id, ...base, spent: figure(spent), currentPurchaseRepayment: figure(repaid) });
  const manual = (id, owed, repaid, owedTrust = 'estimated') => ({ id, ...base, spent: figure(null), currentPurchaseRepayment: figure(null),
    headPair: { owed: figure(owed, owedTrust), repaid: figure(repaid) } });
  const mixed = Cards.creditHeadTotals([fed('a', 100, 60), manual('m', 4105, 50), fed('heloc', 999, 999)], []);
  assert.deepEqual([mixed.currentSpent.amount, mixed.currentRepaid.amount], [4205, 110], 'fed pair plus balance-only pair; HELOC outside');
  assert.equal(mixed.currentSpent.trust, 'estimated', 'the balance-only owed side carries its estimated trust into the head');
  const noBalance = Cards.creditHeadTotals([fed('a', 100, 60), manual('m', null, 50)], []);
  assert.deepEqual([noBalance.currentSpent.amount, noBalance.currentRepaid.amount], [null, null], 'a card with no balance withholds the head whole, never a subtotal');
  const unprovedPayment = Cards.creditHeadTotals([fed('a', 100, 60), manual('m', 4105, null)], []);
  assert.deepEqual([unprovedPayment.currentSpent.amount, unprovedPayment.currentRepaid.amount], [null, null], 'an unproved payment side withholds the head whole');
  const heldFed = Cards.creditHeadTotals([fed('a', 100, null), manual('m', 4105, 50)], []);
  assert.equal(heldFed.currentSpent.amount, null, 'a fed card on hold keeps the head withheld');
  // A line with no pair (a retained or held line) reads its own spent and repayment, exactly as before.
  const legacy = Cards.creditHeadTotals([fed('a', 100, 60), fed('b', 40, 40)], []);
  assert.deepEqual([legacy.currentSpent.amount, legacy.currentRepaid.amount], [140, 100]);
  // The pair is not a payoff claim and moves nothing else: the existing totals ignore it.
  assert.equal(mixed.paidBack.amount, 0, 'paid back total is the same as without the pair');
  assert.equal(mixed.target.amount, 0, 'the repayment target total is unchanged');
}

module.exports = { proveCreditHeadBalanceOnlyCards };
