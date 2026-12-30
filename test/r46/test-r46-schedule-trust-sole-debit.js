'use strict';
// Invented Bills opening 958.38, income 1,000, minimum 25, Budget pot 150.
// CITATIONS.md:14: identify the occurrence by a recurring link or qualifying bill history.
// TL-DECISIONS-OPEN.md:25 and :215: item notes qualify; unsupported debits stay in Other.
// 3.1-1 (keep uncertainty local) and 3.3 decision 1 (Surplus is a planning figure and shows a number): from Sep 24 the invented
// pay has not arrived, so it counts 0 and Surplus = 0 - bill - Budget 150 - card minimum 25, estimated.
const reg = require.resolve('../../docs/connectivity/transaction-identity.json');
const identity = { rules: [], billPaymentPayees: [] };
require.cache[reg] = { id: reg, loaded: true, exports: identity };
const { world } = require('../fixtures/card-coverage-aggregate-world');
const { printed: inDollars } = require('../lib/whole-dollars');
const Live = require('../../scripts/live-plan');
const ownerConfirmation = require('./owner-confirmed-fixture');
const { buildPacket } = require('../../scripts/assistant-packet');
const { loadStackPage } = require('../lib/budget-page-harness');

let failures = 0, checks = 0;
const ok = (cond, label, detail = '') => { checks++; if (!cond) failures++; console.log(`  ${cond ? 'PASS' : 'FAIL'}  ${label}${detail !== '' ? ' - ' + detail : ''}`); };
const plain = html => String(html || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
const LABEL = { 'youtube-premium': 'Invented video', spotify: 'Invented music', 'invented-chat-n1': 'Invented chat N1',
  'invented-chat-n2': 'Invented chat N2', 'icloud-storage': 'Invented cloud' };
// Synthetic rules preserve the five independent bill identities and the recurring-link controls.
const RECURRING = { 'youtube-premium': 3709406, spotify: 3709355, 'invented-chat-n1': 901001,
  'invented-chat-n2': 901002, 'icloud-storage': 901003 };
const ruleOf = id => ({
  eventId: id, atlasAccountId: 'chequing-a', direction: 'debit', settlesWhen: 'schedule-trust-on-due',
  lunchMoneyRecurringIds: [String(RECURRING[id])], linkedFrom: '2026-08-01',
});
const billOf = (id, amount = 17.23, day = 19) => ({ id, label: LABEL[id], amount, frequency: 'monthly', day,
  firstDue: '2026-08-' + String(day).padStart(2, '0'), confidence: 'confirmed', payingAccount: 'chequing-a', householdObligation: true });
const DEBIT = (amount = 17.23, date = '2026-09-19', payee = 'Invented merchant', extra = {}) => ['bills', amount, date, 'purchase',
  { payee, category_name: 'Subscriptions', ...extra }];

// The expected text gives the amount to the cent; the page prints it in whole dollars (Dale, 2026-12-29).
const exactOf = text => Number(text.replace('\u2212', '-').replace(/[+$,]/g, ''));
const figureOf = f => f && [f.amount, f.terms?.income, f.terms?.bills, f.terms?.household, f.terms?.mortgage, f.terms?.credit, f.trust, f.incomeBasis];
const overdue = (r, name, bill, amount) => ok(JSON.stringify(figureOf(r.figure)) === JSON.stringify([amount, 0, bill, 150, 0, 25, 'estimated', 'verified-only']),
  `${name}: Surplus is estimated, overdue pay counted as 0`, JSON.stringify(figureOf(r.figure)));

async function read(rows, { bills, rules, asOf, windowStart, prior, reviewedRecurringId }) {
  identity.rules = rules;
  const input = world(rows, { identity, asOf, windowStart, edit(w) {
    w.data.plan.bills = (w.data.plan.bills || []).concat(bills);
    w.payload.accounts[0].balance = Math.round((w.payload.accounts[0].balance + 458.38) * 100) / 100;
    if (reviewedRecurringId) {
      const debit = w.payload.transactions[0];
      w.payload.recurringItems = {
        status: 'read',
        read: {
          unexpectedPaginationEvidence: false,
          items: [{
            providerId: reviewedRecurringId,
            status: 'reviewed',
            unavailableFields: [],
            matches: {
              expectedOccurrenceDates: [debit.date],
              missingTransactionDates: [],
              foundTransactions: [{ transactionId: debit.id, date: debit.date }],
            },
          }],
        },
      };
    }
    if (prior) {
      w.payload.transactions.push({ ...w.payload.transactions[0], id: 990001, date: prior, amount: 17.23, recurring_id: 3709406 });
    }
    for (const a of w.payload.accounts) a.last_fetch = w.asOf + 'T17:00:00Z'; } });
  const { data } = Live.fromObservation({ ...input, periods: [] });
  const packet = buildPacket({ data, periods: { monthly: [] }, questionsMarkdown: '', env: {}, now: input.asOf + 'T18:00:00Z' });
  const cur = (packet.forecast?.payPeriodTotals?.periods || []).find(p => p.offset === 0);
  const close = cur && cur.billsEndingBalance && cur.billsEndingBalance.status === 'ok' ? cur.billsEndingBalance.amount : null;
  const page = await loadStackPage({ data });
  const cards = plain(page.blockHtml('cards'));
  const actuals = data.liveOverlay.currentPeriodActuals;
  const receipt = id => actuals.representedActuals.filter(row => row.id === id && row.date === '2026-09-19' && row.transactionId != null)
    .map(row => actuals.transactions.find(tx => tx.id === row.transactionId)?.amount);
  return { status: page.status(), cards, close, receipt,
    budget: /Budget spent \/ budget (\$[\d,.]+ \/ \$[\d,.]+)/.exec(cards)?.[1] ?? null,
    other: /Other spending (\$[\d,.]+)/.exec(cards)?.[1] ?? null,
    bill: label => new RegExp(label.replace(/ /g, ' ') + ' (Paid|Due) ').exec(cards)?.[1] ?? null,
    surplus: /Surplus after deductions (\S+)/.exec(plain(page.blockHtml('waterfall')))?.[1] ?? null,
    figure: page.context().recommendation.payPeriodViews.find(v => v.role === 'active')?.stackSummary.surplus };
}
function expect(r, name, { close, budget, other, bills, surplus = '+$807.77' }) {
  ok(r.status === 'rendered' && typeof r.close === 'number' && r.close === close,
    `${name}: the packet's Bills ending balance (current period) is ${close.toFixed(2)}`, String(r.close));
  ok(typeof r.budget === 'string' && r.budget === budget, `${name}: the Budget card prints spent / budget ${budget}`, String(r.budget));
  ok(r.cards.length > 0 && /Budget spent/.test(r.cards) && r.other === other,
    `${name}: Other spending ${other === null ? 'is not printed' : 'prints ' + other}`, String(r.other));
  for (const [label, state] of bills) ok(r.bill(label) === state, `${name}: the bill "${label}" prints ${state}`, String(r.bill(label)));
  ok(r.figure?.amount === exactOf(surplus) && r.surplus === inDollars(exactOf(surplus), true), `${name}: Surplus is ${surplus}, printed in whole dollars`, r.figure?.amount + ' ' + r.surplus);
}
const BOUND = label => ({ close: 766.15, budget: '$0 / $150', other: null, bills: [[label, 'Paid']] });
const OWED = (label, spent = '$17') => ({ close: 783.38, budget: `${spent} / $150`, other: spent, bills: [[label, 'Due']] });

(async () => {
  console.log('B1-B5 schedule-trusted bill with a single amount-only debit remains due');
  for (const id of Object.keys(LABEL)) {
    // D57 (TL-DECISIONS-OPEN.md:215): no identity, no receipt. Cash 941.15 - 25 - (150 - 17.23) = 783.38.
    const reading = await read([DEBIT()], { bills: [billOf(id)], rules: [ruleOf(id)] });
    expect(reading, `${id} amount-only`, OWED(LABEL[id]));
    ok(reading.receipt(id).length === 0, `${id}: zero paid receipts`);
  }
  const video = 'youtube-premium';
  const merchant = 'Invented video processor';
  const merchantRule = { ...ruleOf(video), payeePatterns: [merchant] };
  // D24 (TL-DECISIONS-OPEN.md:25): the merchant without an earlier payment is only a name.
  // Posting on the due day or within the window leaves 17.23 in Other and the bill Due.
  for (const day of ['2026-09-19', '2026-09-20']) {
    const noHistory = await read([DEBIT(17.23, day, merchant)], { bills: [billOf(video)], rules: [merchantRule] });
    expect(noHistory, 'merchant without history ' + day, OWED(LABEL[video]));
    ok(noHistory.receipt(video).length === 0, 'merchant without history ' + day + ': zero paid receipts');
  }

  // D59 (TL-DECISIONS-OPEN.md:232) preserves direct recurring linkage.
  // Both reviewed provider forms link the 17.23 debit without a row recurring ID or history.
  // Bills close is 958.38 - 17.23 - 25 - 150 = 766.15, Other is zero, and the bill is Paid.
  const reviewedRecurringId = '901100';
  const reviewedRule = { ...merchantRule, lunchMoneyRecurringIds: [reviewedRecurringId] };
  for (const [kind, rule] of [
    ['foundOnly', reviewedRule],
    ['pair', { ...reviewedRule, settlementFrom: 'lunchmoney-matched-occurrences' }],
  ]) {
    const reviewed = await read([DEBIT(17.23, '2026-09-19', merchant)], {
      bills: [billOf(video)], rules: [rule], reviewedRecurringId,
    });
    expect(reviewed, kind, BOUND(LABEL[video]));
    ok(JSON.stringify(reviewed.receipt(video)) === '[17.23]', kind + ': one 17.23 receipt',
      JSON.stringify(reviewed.receipt(video)));
  }

  // D24 and D59 (TL-DECISIONS-OPEN.md:25,232): a 12 debit with only a merchant match leaves the bill Due.
  // 958.38 - 12 - 25 - (150 - 12) = 783.38, with all 12 in Other and no receipt.
  const short = await read([DEBIT(12, '2026-09-19', merchant)], {
    bills: [billOf(video)], rules: [merchantRule],
  });
  expect(short, 'below plan without history', OWED(LABEL[video], '$12'));
  ok(short.receipt(video).length === 0, 'below plan without history: zero receipts');

  // D24 and D59 (TL-DECISIONS-OPEN.md:25,232): prior linked history supplies identity.
  // The posted 12 remains one partial receipt, with 5.23 of 17.23 due.
  // Bills close is 958.38 - 12 - 25 - 150 = 771.38 and the debit is absent from Other.
  const shortWithHistory = await read([DEBIT(12, '2026-09-19', merchant)], {
    bills: [billOf(video)], rules: [merchantRule], windowStart: '2026-08-18', prior: '2026-08-19',
  });
  expect(shortWithHistory, 'below plan with qualifying history', {
    ...BOUND(LABEL[video]), close: 771.38, bills: [[LABEL[video], 'Due']],
  });
  ok(JSON.stringify(shortWithHistory.receipt(video)) === '[12]', 'below plan with qualifying history: one 12 receipt',
    JSON.stringify(shortWithHistory.receipt(video)));

  // CITATIONS.md:14 and TL-DECISIONS-OPEN.md:25: one prior linked occurrence in August
  // qualifies the current same-merchant September debit. Its receipt is 17.23, Other is zero.
  const history = await read([DEBIT(17.23, '2026-09-20', merchant)], {
    bills: [billOf(video)], rules: [merchantRule], windowStart: '2026-08-18', prior: '2026-08-19',
  });
  expect(history, 'merchant with qualifying history', BOUND(LABEL[video]));
  ok(JSON.stringify(history.receipt(video)) === '[17.23]', 'merchant with qualifying history: one 17.23 receipt',
    JSON.stringify(history.receipt(video)));

  // TL-DECISIONS-OPEN.md:25: a specific item note identifies the bill. Same 17.23 receipt and zero Other.
  const noted = await read([DEBIT(17.23, '2026-09-20', 'Invented merchant', { notes: 'item: Invented video' })],
    { bills: [billOf(video)], rules: [ruleOf(video)] });
  expect(noted, 'specific bill note', BOUND(LABEL[video]));
  ok(JSON.stringify(noted.receipt(video)) === '[17.23]', 'specific bill note: one 17.23 receipt',
    JSON.stringify(noted.receipt(video)));

  // D24/D57: a different amount buys no receipt. 941.14 - 25 - (150 - 17.24) = 783.38.
  console.log('C1 a debit of another amount (17.24) binds nothing');
  expect(await read([DEBIT(17.24)], { bills: [billOf('youtube-premium')], rules: [ruleOf('youtube-premium')] }),
    'another amount', OWED(LABEL['youtube-premium']));
  // D57: two unlinked debits, both in Other. 923.92 - 25 - (150 - 34.46) = 783.38.
  console.log('C2 two candidate debits of 17.23 bind nothing');
  const twoDebits = await read([DEBIT(), DEBIT(17.23, '2026-09-20')],
    { bills: [billOf(video)], rules: [ruleOf(video)] });
  expect(twoDebits, 'two candidates', OWED(LABEL[video], '$34'));
  ok(twoDebits.receipt(video).length === 0, 'two candidates: zero paid receipts');
  // CITATIONS.md:14: timing alone proves neither +3 nor +2. Each is 17.23 in Other.
  console.log('C3 a debit 3 days and 2 days after the due date both lack bill identity (as of Sep 24)');
  for (const [date, name] of [['2026-09-22', 'outside the window (+3 days)'], ['2026-09-21', 'inside the window (+2 days)']]) {
    const late = await read([DEBIT(17.23, date)], { asOf: '2026-09-24', bills: [billOf('youtube-premium')], rules: [ruleOf('youtube-premium')] });
    expect(late, name, { ...OWED(LABEL['youtube-premium']), surplus: '−$192.23' });
    overdue(late, name, 17.23, -192.23);
  }
  // D24: merchant name without earlier history settles nothing. 943.38 - 25 - (150 - 15) = 783.38.
  console.log('C4 a name alone with another amount (15.00, payee named like the bill) binds nothing');
  expect(await read([DEBIT(15, '2026-09-19', 'Invented video')], { bills: [billOf('youtube-premium')], rules: [ruleOf('youtube-premium')] }),
    'name only', OWED(LABEL['youtube-premium'], '$15'));
  // CITATIONS.md:14: one unaffiliated debit cannot pay either of two bills. Surplus 1,000 - 25 - 150 - 34.46 = 790.54.
  console.log('C5 one debit fits two schedule-trust bills of the same amount: nothing binds');
  expect(await read([DEBIT()], { bills: [billOf('youtube-premium'), billOf('icloud-storage')],
    rules: [ruleOf('youtube-premium'), ruleOf('icloud-storage')] }), 'one debit, two bills',
  { ...OWED(LABEL['youtube-premium']), bills: [[LABEL['youtube-premium'], 'Due'], [LABEL['icloud-storage'], 'Due']], surplus: '+$790.54' });
  // CITATIONS.md:14: a specific recurring link retains the existing 17.23 receipt.
  console.log('C6 the debit is already linked to the bill by its provider recurring link (Spotify item 3709355): unchanged, counted once');
  expect(await read([['bills', 17.23, '2026-09-19', 'purchase', { payee: 'Invented merchant', category_name: 'Subscriptions', recurring_id: 3709355 }]],
    { bills: [billOf('spotify')], rules: [ruleOf('spotify')] }), 'recurring-linked', BOUND(LABEL.spotify));
  // CITATIONS.md:14: a link to another item is no proof for this one. The 17.23 remains in Other.
  console.log('C8 the debit carries a provider recurring link to another item: binds nothing');
  expect(await read([['bills', 17.23, '2026-09-19', 'purchase', { payee: 'Invented merchant', category_name: 'Subscriptions', recurring_id: 4000001 }]],
    { bills: [billOf('youtube-premium')], rules: [ruleOf('youtube-premium')] }), 'linked elsewhere', OWED(LABEL['youtube-premium']));
  // Existing explicit settlement at provider-observe.js:5870. Invented cash 935.77 - 25 - 150 = 760.77.
  console.log('C7: explicit owner-confirmed item remains linked to its occurrence');
  const special = await ownerConfirmation.withOwnerConfirmation(() => read(
    [DEBIT(ownerConfirmation.amount, '2026-09-22', ownerConfirmation.payee)],
    { asOf: '2026-09-24', bills: [billOf('spotify', ownerConfirmation.amount, 23)], rules: [ruleOf('spotify')] },
  ));
  expect(special, 'explicit owner-confirmed item',
    { close: 760.77, budget: '$0 / $150', other: null, bills: [[LABEL.spotify, 'Paid']], surplus: '−$197.61' });
  overdue(special, 'explicit owner-confirmed item', 22.61, -197.61);
  console.log(`\n${checks - failures}/${checks} passed`);
  process.exit(failures ? 1 : 0);
})().catch(e => { console.error(e); process.exit(2); });
