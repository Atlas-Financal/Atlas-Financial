'use strict';
/* SWITCH2 guard set, part C: Credit. Invented household built the way credit-dropdown-payment-details builds one (acceptance
 * harness, simulator dates: date(0) = Fri Oct 9, the as-of is date(5) = Oct 14). Two invented cards:
 *   A (travelvisa): balance 400, minimum 25 due Oct 13.   B (cashback): balance 300, minimum 30 due Oct 13.
 * Pay 1,400, Budget hold 400, no bills. Surplus = 1400 - 0 - 400 - 0 - Credit. Everything is read from the served page.
 */
const L = require('./switch-guard-lib');
const { assert, money, loadStackPage, withInventedCards } = L;
const H = L.H;
const opening = require('../fixtures/card-coverage-opening');
const { date } = require('./household');
const { observation } = require('./replay');

const CARDS = {
  A: { id: 'travelvisa', providerId: 9004, label: 'Invented card', note: 'Travel Visa', balance: 400, minimum: 25 },
  B: { id: 'cashback', providerId: 9006, label: 'Invented card two', note: 'Cash Back', balance: 300, minimum: 30 },
};

// cards: [{ ...CARDS.x, payment }]; ambiguous: a Bills debit with no card named, and an issuer receipt on each card for the same amount.
async function read(day, cards, { ambiguous = 0 } = {}) {
  const w = H.baseWorld(date(day));
  const paid = c => c.payment || 0;
  for (const c of cards) w.accounts.push({ id: c.id, providerId: c.providerId, role: 'revolving-credit', collection: 'debts',
    label: c.label, value: c.balance - (ambiguous ? 0 : paid(c)) });
  w.accounts.find(a => a.id === 'chequing-a').value -= cards.reduce((n, c) => n + paid(c), 0) + ambiguous;
  w.debts = withInventedCards(w.asOf, cards.map(c => ({ id: c.id, label: c.label, structure: 'Revolving', balance: c.balance,
    pending: 0, secured: false, rate: 0, limit: 1000, statementCloseDay: 9 })));
  w.obligations = cards.map(c => ({ id: c.id + '-minimum', label: 'Invented minimum', debtId: c.id, effect: 'payment', frequency: 'once',
    date: date(4), amount: c.minimum, payingAccount: 'chequing-a', confidence: 'confirmed' }));
  w.planPatch = plan => { plan.cardPurchaseCoverage = { rule: 'aggregate-per-card-per-pay-period', ...opening(date(0)) }; };
  for (let payday = 0; payday <= day; payday += 14) {
    w.transactions.push(H.lm({ date: date(payday), amount: -1400, account: 'chequing-a', payee: 'Invented employer', category: 'Payroll' }));
  }
  for (const c of cards.filter(paid)) {
    w.transactions.push(H.lm({ date: date(4), amount: c.payment, account: 'chequing-a', category: 'Transfer', payee: 'AB123 TFR-TO C/C',
      notes: 'card payment: ' + c.note }));
    w.transactions.push(H.lm({ date: date(4), amount: -c.payment, account: c.id, providerAccountId: c.providerId, category: 'Transfer', payee: 'PAYMENT - THANK YOU' }));
  }
  if (ambiguous) {
    w.transactions.push(H.lm({ date: date(4), amount: ambiguous, account: 'chequing-a', category: 'Credit Card Payment', payee: 'AB123 TFR-TO C/C' }));
    for (const c of cards) w.transactions.push(H.lm({ date: date(4), amount: -ambiguous, account: c.id, providerAccountId: c.providerId, category: 'Transfer', payee: 'PAYMENT - THANK YOU' }));
  }
  H.productionOpening(w);
  const payload = H.rawPayload(w);
  payload.manual_accounts = [];
  for (const account of payload.plaid_accounts) account.last_fetch = w.asOf + 'T12:00:00Z';
  const input = { asOf: w.asOf, data: H.canonicalOf(w, H.planOf(w)), payload, identity: H.identityOf(w), accountMap: H.accountMapOf(w) };
  const result = await observation(73, day, [], undefined, input);
  assert.ok(result.qualified, 'the invented observation qualifies');
  return result.data;
}

const strip = html => html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().replace(/^data-[a-z-]+="[^"]*">\s*/, '');
async function render(data, start = date(0)) {
  const page = await loadStackPage({ data });
  assert.equal(page.status(), 'rendered');
  assert.equal(page.selectPeriod(start), start);
  const dropdown = page.sandbox.StackWaterfall.html(page.context(), { creditOpen: true });
  const head = strip(dropdown.match(/<li class="wf-line wf-credit[\s\S]*?<\/button>/)[0]);
  const rows = {};
  for (const m of dropdown.matchAll(/data-debt-id="([^"]+)"[\s\S]*?<\/li>/g)) rows[m[1]] = strip(m[0]);
  const stack = {};
  for (const m of page.blockHtml('credit').matchAll(/data-stack-sheet="card:([^"]+)"[^>]*>[\s\S]*?<\/button>/g)) stack[m[1]] = strip(m[0]);
  const surplus = money((/(?:Surplus|Deficit) after deductions (\S+)/.exec(strip(page.blockHtml('waterfall'))) || [])[1]);
  // The line is what Surplus takes off; the pair over the cards is the heading of the Credit card.
  const heading = strip((/data-stack-credit-total[^>]*>([\s\S]*?)<\/span><\/span>/.exec(page.blockHtml('credit')) || [])[1] || '');
  return { head, heading, rows, stack, surplus, page };
}
const pair = row => { const m = /\$([\d,.]+) \/ \$([\d,.]+)$/.exec(row); return m && [Number(m[1].replace(/,/g, '')), Number(m[2].replace(/,/g, ''))]; };

const A = pay => ({ ...CARDS.A, payment: pay }), B = pay => ({ ...CARDS.B, payment: pay });

async function proveCreditDropdownPaidOverTotal() {
  // A paid 20 of its 25; B paid 12 of its 30. Each dropdown row is the card's name then "paid / total": 20 / 25 and 12 / 30, and no
  // date, tick or remainder, and never the word "Minimum" (owner rule of 2026-12-02; SWITCH2e: WIP-31 meets it, so the strict form is registered).
  const r = await render(await read(5, [A(20), B(12)]));
  assert.match(r.rows.travelvisa, /^Invented card \$20 \/ \$25$/);
  assert.match(r.rows.cashback, /^Invented card two \$12 \/ \$30$/);
  for (const id of ['travelvisa', 'cashback']) {
    assert.doesNotMatch(r.rows[id], /Left|Paid back|Target|\u2713|\u2265|[A-Z][a-z]{2} \d{1,2}\b/, id + ': no remainder, date or tick in the dropdown row');
  }
}
async function proveCreditHeadIsSumOfRows() {
  // Rows paid add to 20 + 12 = 32 (the invented zero-balance roster cards add 0); the head's paid figure is that sum. The rows'
  // totals add to 25 + 30 = 55; the head's total is that sum too (SWITCH2e: WIP-31 meets it; the open-faults probe is registered here).
  const r = await render(await read(5, [A(20), B(12)]));
  const rows = Object.values(r.rows).map(pair).filter(Boolean);
  const sum = rows.reduce((t, [p, n]) => [t[0] + p, t[1] + n], [0, 0]);
  assert.deepEqual(sum, [32, 55], 'the rows add to 32 / 55');
  assert.match(r.head, /Credit \$55$/, 'the line takes off the two minimums, 25 + 30');
  assert.equal(r.heading, '$32 / $55', 'the head is the sum of the rows: paid 32 / total 55');
}
async function proveCreditDropdownAgreesWithStack() {
  // The dropdown total for each card is that card's published minimum on the Credit block (25 and 30); the two lists name the same
  // invented cards, and neither shows a figure the other contradicts.
  const r = await render(await read(5, [A(20), B(12)]));
  for (const [id, total] of [['travelvisa', 25], ['cashback', 30]]) {
    assert.equal(pair(r.rows[id])[1], total, id + ' dropdown total');
    // SWITCH2e (WIP-31 refresh): the Credit block row is now name, balance, then the same 'paid / total' pair (no 'Minimum' word).
    const p = pair(r.stack[id] || '');
    assert.ok(p, id + ' is on the Credit block with its paid / total pair: ' + r.stack[id]);
    assert.equal(p[1], total, id + ': the Credit block total is the dropdown total');
    assert.equal(p[0], pair(r.rows[id])[0], id + ': the Credit block paid figure is the dropdown paid figure');
  }
}
async function proveUnpaidMinimumReducesSurplusOnce() {
  // Nothing paid. Credit deduction = 25 + 30 = 55 once. Surplus 1400 - 0 - 400 - 0 - 55 = 945.
  const none = await render(await read(5, [A(0), B(0)]));
  assert.match(none.heading, /^\$0 /, 'nothing paid back');
  assert.match(none.head, /Credit \$55$/);
  assert.equal(none.surplus, 945);
  // A pays 10 of its 25: the 10 is part of the 25, not on top of it. Credit still 55, Surplus still 945 (not 935).
  const part = await render(await read(5, [A(10), B(0)]));
  assert.match(part.heading, /^\$10 /, 'the 10 paid is shown as paid');
  assert.match(part.head, /Credit \$55$/);
  assert.equal(part.surplus, 945, 'a part-payment does not deduct twice');
}
async function proveTwoCandidateCardsCountTowardNeither() {
  // One 43 debit from the Bills account names no card; a 43 receipt lands on A and on B the same day. Two candidate cards for one
  // payment: it counts toward neither. Both rows read paid $0, and both minimums (25 + 30) are still unpaid.
  const r = await render(await read(5, [A(0), B(0)], { ambiguous: 43 }));
  assert.match(r.rows.travelvisa, /\$0 \/ \$25$/, 'card A is not credited with the 43');
  assert.match(r.rows.cashback, /\$0 \/ \$30$/, 'card B is not credited with the 43');
  // Both cards keep their full minimum unpaid. (A payment tied to no card lowers Surplus once: ruled to stand, SWITCH2b.)
  assert.match(r.stack.travelvisa, /Invented card \$400 \$0 \/ \$25$/, 'A still owes its whole balance and minimum');
  assert.match(r.stack.cashback, /Invented card two \$300 \$0 \/ \$30$/, 'B still owes its whole balance and minimum');
}

module.exports = { read, render, A, B, pair, proveCreditDropdownPaidOverTotal, proveCreditHeadIsSumOfRows, proveCreditDropdownAgreesWithStack,
  proveUnpaidMinimumReducesSurplusOnce, proveTwoCandidateCardsCountTowardNeither };
