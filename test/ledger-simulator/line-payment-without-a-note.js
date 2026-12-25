'use strict';
// OD-044 (Amendments 3.3 and 3.11, manual 12.3): a line-of-credit payment that carries no ledger note counts ONCE. The bank gives
// both sides one reference ("AB123 TFR-TO <the line>" on Bills, "AB123 TFR-FR <Bills>" on the line). Before the repair the line's
// minimum stayed held AND the debit was counted under Other spending: the same money twice.
//
// Invented household (switch-guard-lib): pay 1,400; Budget 400, fully spent; the line's minimum 70, due October 20. Hand arithmetic:
//   nothing paid:                      1,400 - 400 - 70 = 930
//   a payment of the line:             1,400 - 400 - the larger of the payment and 70 (930 for 70, 900 for 100, 930 for 40)
//   a debit nothing ties to the line:  1,400 - 400 - 70 held - the debit (860 for 70, 830 for 100, 890 for 40)
// The part of a payment above the minimum is printed in Budget spent, exactly as for a noted payment.
const L = require('./switch-guard-lib');
const { assert, H, world, money } = L;

const PERIOD = '2026-10-09', NEXT = '2026-10-23', LINE = 'heloc', DAY = '2026-10-13';
const TO_LINE = ' TFR-TO 7000009', FROM_BILLS = ' TFR-FR 7000002';
const row = (date, amount, account, name, extra = {}) => H.lm({ date, amount, category: 'Transfer', payee: name, originalName: name,
  ...(account === LINE ? { account: 'none', providerAccountId: 9006 } : { account }), ...extra });
const sent = (amount = 70, date = DAY, ref = 'AB123', extra = {}) => row(date, amount, 'chequing-a', ref + TO_LINE, extra);
const landed = (amount = 70, date = DAY, ref = 'AB123', extra = {}) => row(date, -amount, LINE, ref + FROM_BILLS, extra);
const drawn = (date, amount = 70) => [row(date, -amount, 'chequing-a', 'AB127 TFR-FR 7000009'), row(date, amount, LINE, 'AB127 TFR-TO 7000002')];
const toSavings = [row(DAY, 70, 'chequing-a', 'AB125 TFR-TO 7000004'), row(DAY, -70, 'savings', 'AB125 TFR-FR 7000002')];
// OD-044, Amendment 3.3(2): an earlier transfer proved the number to be Weekly and a receipt on the line answers the debit.
// The two proofs disagree, so neither moves nor releases anything: the debit counts once, unresolved, whatever day it lands.
const TO_WEEKLY = ' TFR-TO 7000006';
const toWeekly = [row('2026-10-10', 40, 'chequing-a', 'AB120' + TO_WEEKLY), row('2026-10-10', -40, 'chequing-b', 'AB120' + FROM_BILLS)];
const fromWeekly = [row('2026-10-10', 40, 'chequing-b', 'AB121 TFR-TO 7000002'), row('2026-10-10', -40, 'chequing-a', 'AB121 TFR-FR 7000006')];
const toWeeklyNumber = row(DAY, 70, 'chequing-a', 'AB123' + TO_WEEKLY);
// The line's own number, which an earlier transfer wrongly tied to Weekly.
const wrongly = [row('2026-10-10', 40, 'chequing-a', 'XY111' + TO_LINE), row('2026-10-10', -40, 'chequing-b', 'XY111' + FROM_BILLS)];
const earlierLine = [sent(20, '2026-10-11', 'AB121'), landed(20, '2026-10-11', 'AB121')];
const counted = (surplus, spent) => ({ surplus, spent, paid: 0, minimumPaid: 0, available: surplus });
const paidLine = (surplus, spent, paid) => ({ surplus, spent, paid, minimumPaid: 70 });
const UNRESOLVED = [undefined, undefined], LINE_PAYMENT = [undefined, true];
const PROVED = [
  ['sent to Weekly before, receipt on the line next day', [...toWeekly, toWeeklyNumber, landed(70, '2026-10-14')], counted(860, 470), UNRESOLVED],
  ['received from Weekly before, receipt on the line next day', [...fromWeekly, toWeeklyNumber, landed(70, '2026-10-14')], counted(860, 470), UNRESOLVED],
  ['sent to Weekly before, receipt on the line the same day', [...toWeekly, toWeeklyNumber, landed()], counted(860, 470), UNRESOLVED],
  ['sent to Weekly twice before, this one carries the line number', [...toWeekly, row('2026-10-11', 20, 'chequing-a', 'AB122' + TO_WEEKLY),
    row('2026-10-11', -20, 'chequing-b', 'AB122' + FROM_BILLS), sent(), landed()], paidLine(930, 400, 70), LINE_PAYMENT],
  ['the line number once tied to Weekly, 160 on the line next day', [...wrongly, sent(160), landed(160, '2026-10-14')], counted(770, 560), UNRESOLVED],
  ['the line number once tied to Weekly, 160 on the line the same day', [...wrongly, sent(160), landed(160)], counted(770, 560), UNRESOLVED],
  // A number that two payments put on the line proves no own account.
  ['the line number seen on Weekly and twice on the line', [...wrongly, ...earlierLine, sent(160), landed(160, '2026-10-14')],
    paidLine(820, 510, 180), LINE_PAYMENT],
  ['no Weekly history, 160', [sent(160), landed(160, '2026-10-14')], paidLine(840, 490, 160), LINE_PAYMENT],
  ['no Weekly history, 20 then 160', [...earlierLine, sent(160), landed(160, '2026-10-14')], paidLine(820, 510, 180), LINE_PAYMENT],
];
const NOTED = { notes: 'card payment: HELOC' }, PENDING = { pending: true };
const CARD_PAYMENT = 111; // a ledger category that says "a card payment" and names no card

function household(txs, asOf, due) {
  const w = world({ asOf, txs: [
    H.lm({ date: '2026-10-10', amount: 300, category: 'Groceries', account: 'chequing-a', payee: 'Invented market' }),
    H.lm({ date: '2026-10-10', amount: 100, category: 'Restaurants', account: 'chequing-a', payee: 'Invented diner' }),
    ...txs, L.payroll(NEXT)].filter(tx => tx.date <= asOf) });
  w.categories.push({ id: CARD_PAYMENT, name: 'Credit Card Payment' });
  w.obligations = [{ id: 'invented-line-minimum', label: 'Invented line minimum', debtId: LINE, effect: 'payment', frequency: 'once',
    date: due, amount: 70, payingAccount: 'chequing-a', confidence: 'confirmed' }];
  w.accounts.push({ id: LINE, providerId: 9006, collection: 'debts', role: 'heloc', label: 'Invented line', value: 5000, held: true, raw: { type: 'loan' } });
  for (const account of w.accounts) {
    account.value = w.transactions.filter(tx => tx.plaid_account_id === account.providerId && !tx.is_pending)
      .reduce((sum, tx) => sum + (account.id === LINE ? 1 : -1) * Number(tx.amount), account.id === LINE ? 5000 : 0);
    account.raw = { ...account.raw, status: 'active', plaid_last_successful_update: asOf + 'T12:00:00.000Z' };
  }
  w.debts.push({ id: LINE, label: 'Invented line', structure: 'Revolving', secured: true, balance: w.accounts.at(-1).value, rate: 0.06,
    limit: 20000, evidenceDate: asOf, pending: 0 });
  return w;
}

async function read(txs, { asOf = '2026-10-14', due = '2026-10-20' } = {}) {
  const { page, packet } = await L.serve(household(txs, asOf, due));
  const views = page.context().recommendation.payPeriodViews, view = views.find(v => v.start === PERIOD);
  const line = view.stackSummary.credit.lines.find(l => l.id === LINE);
  const spent = /Budget spent \/ budget (\S+) \/ (\S+)/.exec(L.text(page.blockHtml('cards')));
  assert.ok(spent, 'the Budget card prints what is spent');
  const surplus = money(L.waterfallRows(page, PERIOD).surplus);
  assert.equal(view.balanceAfterDeductions, surplus, 'Balance After Deductions agrees with the printed Surplus');
  return { surplus, spent: money(spent[1]), minimumPaid: line.minimumPaid?.amount ?? null, paid: line.paidBack.amount, trust: line.paidBack.trust,
    reason: line.paidBack.reasons[0], available: view.fromTodayFunding?.availableNow,
    next: views.find(v => v.start === NEXT)?.stackSummary.surplus.amount, packet };
}

const once = (surplus, spent, paid, extra) => ({ surplus, spent, paid, minimumPaid: Math.min(paid, 70), trust: 'estimated', ...extra });
const untied = amount => ({ surplus: 930 - amount, spent: 400 + amount, paid: 0, minimumPaid: 0, available: 930 - amount });
const CASES = [
  // One payment, both sides posted: counted once, the minimum met by it, and only estimated without the ledger's own note.
  ['both sides, the minimum', [sent(), landed()], once(930, 400, 70, { available: 930 })],
  ['both sides, 30 past the minimum', [sent(100), landed(100)], once(900, 430, 100, { available: 900 })],
  ['both sides, part of the minimum', [sent(40), landed(40)], once(930, 400, 40, { available: 930 })],
  ['the same with the ledger note', [sent(70, DAY, 'AB123', NOTED), landed()], { ...once(930, 400, 70), trust: 'calculated' }],
  // 2026-12-25 (#2570, OD-044). Two unlinked debits compete for one receipt. Neither pays the minimum.
  // Only the posted transfer enters Spent. $1,400 - $400 - $70 posted - $70 reserved = $860.
  // The unresolved pending transfer blocks Available now. Once both post, $860 - $70 = $790.
  ['two unlinked debits, one pending, one receipt', [sent(), sent(70, DAY, 'AB123', PENDING), landed()],
    { ...once(860, 470, 0), available: undefined }],
  ['both unlinked debits posted, one receipt', [sent(), sent(), landed()], untied(140)],
  // A proved replacement leaves one payment, covering the minimum. $1,400 - $400 - $70 = $930.
  ['the posted payment beside its own old pending copy', [
    sent(70, DAY, 'AB123', { raw: { pending_transaction_id: '81081' } }),
    sent(70, DAY, 'AB123', { ...PENDING, id: 81081 }), landed(),
  ], once(930, 400, 70, { available: 930 })],
  ['a category that says card payment and names no card', [sent(70, DAY, 'AB123', { category: CARD_PAYMENT }), landed()], once(930, 400, 70)],
  ['no category yet', [sent(70, DAY, 'AB123', { category: null }), landed()], once(930, 400, 70)],
  ['a wrong category', [sent(70, DAY, 'AB123', { category: 'Groceries' }), landed()], once(930, 400, 70)],
  // Only the debit: counted once, never neutral, no minimum met. The other side then moves the figure by the part it meets.
  ['only the debit, 70', [sent()], untied(70)],
  ['only the debit, 100', [sent(100)], untied(100)],
  ['only the debit, 40', [sent(40)], untied(40)],
  ['sent on Friday, read on the weekend', [sent(70, '2026-10-16')], untied(70), { asOf: '2026-10-18' }],
  ['sent on Friday, landed on Monday', [sent(70, '2026-10-16'), landed(70, '2026-10-19')], once(930, 400, 70), { asOf: '2026-10-20' }],
  ['the other side is still pending', [sent(), landed(70, DAY, 'AB123', PENDING)], untied(70)],
  // Not proved to be one payment: tied to nothing, counted once, the minimum stays held.
  ['the other side two business days later', [sent(), landed(70, '2026-10-15')], untied(70), { asOf: '2026-10-15' }],
  ['the same amount and day under another reference', [sent(), landed(70, DAY, 'AB124')], untied(70)],
  ['the same reference for another amount', [sent(), landed(71)], untied(70)],
  ['two landings under one reference', [sent(), landed(), landed()], untied(70)],
  ['two debits and two landings under one reference', [sent(), sent(), landed(), landed()], untied(140)],
  ['sent back the next day', [sent(), landed(), ...drawn('2026-10-14')], { ...untied(70), available: 930 }],
  // Two payments, each with its own reference.
  ['two equal payments, both landed', [sent(), landed(), sent(70, DAY, 'AB124'), landed(70, DAY, 'AB124')], once(860, 470, 140)],
  ['two equal payments, one landed', [sent(), sent(70, DAY, 'AB124'), landed(70, DAY, 'AB124')], once(860, 470, 70)],
  // Beside other movements.
  ['a new draw of the same amount a week later', [sent(), landed(), ...drawn('2026-10-20')], once(930, 400, 70), { asOf: '2026-10-21' }],
  ['a transfer of the same amount to Savings stays neutral', [sent(), landed(), ...toSavings], once(930, 400, 70)],
  ['only the transfer to Savings', toSavings, { surplus: 930, spent: 400, paid: 0, minimumPaid: 0 }],
  // OD-044, December 1: while the debit is pending the cash stays held and Credit shows it as pending; it meets nothing yet.
  ['a pending debit', [sent(70, DAY, 'AB123', PENDING), landed()], { surplus: 930, spent: 400, paid: 70, reason: 'includes-pending', minimumPaid: 0 }],
];

async function check([name, txs, expected, when]) {
  const seen = await read(txs, when);
  assert.deepEqual(Object.fromEntries(Object.keys(expected).map(key => [key, seen[key]])), expected, name);
  return seen;
}

// A ledger note always wins: the debit goes to the card it names, and the line keeps its whole minimum.
async function checkNoteNamingACard() {
  const seen = await read([sent(70, DAY, 'AB123', { notes: 'card payment: Travel Visa' }), landed()]);
  const debit = seen.packet.transactions.find(tx => tx.tfrDirection === 'TO');
  assert.deepEqual([debit.cardPaymentNoteDestination, debit.cardPaymentCreditPair, seen.paid, seen.minimumPaid], ['travelvisa', undefined, 0, 0]);
}

// Paid before payday for a minimum due after it: both periods read exactly as with the ledger note.
async function checkPaidEarly() {
  const early = { due: '2026-10-27' };
  const plain = await read([sent(), landed()], early), noted = await read([sent(70, DAY, 'AB123', NOTED), landed()], early);
  assert.deepEqual([plain.surplus, plain.spent, plain.next], [noted.surplus, noted.spent, noted.next]);
  assert.equal(plain.surplus, 930);
}

// Sent the day before payday, landed on payday: the close saved that morning keeps 930, as with the ledger note.
async function checkSavedClose() {
  for (const extra of [{}, NOTED]) {
    H.resetCaptures();
    assert.equal(H.dataOf(household([sent(70, '2026-10-22', 'AB123', extra), landed(70, NEXT)], NEXT, '2026-10-20')).error, null);
    const close = H.capturedRecords().find(record => record.content.kind === 'closing' && record.content.period.start === PERIOD);
    assert.equal(close?.content.publication.closeStackSurplus?.amount, 930);
  }
}

// The figures, and what the packet says about the debit: the account it was proved to reach, or the line's payment.
async function checkProvedElsewhere() {
  for (const [name, txs, expected, proof] of PROVED) {
    const seen = await check([name, txs, expected]);
    const debit = seen.packet.transactions.find(tx => tx.atlasAccountId === 'chequing-a' && tx.date === DAY && tx.tfrDirection === 'TO');
    assert.deepEqual([debit.tfrCounterpartyAccountId, debit.cardPaymentCreditPair], proof, name);
  }
}

// The rule itself: one clean pair is tied; any single doubt on either row, or a third row of the reference, ties nothing.
function checkDoubts() {
  const { lineOfCreditPayments } = require('../../public/forecast').classifyCurrentPeriodTransaction;
  const base = { date: DAY, currency: 'cad', pending: false, savingsPostingEvidence: 'posted', tfrReference: 'AB123', categoryLabel: 'Transfer' };
  const debit = { ...base, id: 'd', amount: 70, tfrDirection: 'TO', accountRole: 'household-cash', atlasAccountId: 'chequing-a' };
  const receipt = { ...base, id: 'r', amount: -70, tfrDirection: 'FR', accountRole: LINE, atlasAccountId: LINE, bankTfrReceipt: true };
  const tied = rows => [...lineOfCreditPayments(rows)];
  assert.deepEqual(tied([debit, receipt]), [['d', LINE]]);
  assert.deepEqual(tied([{ ...debit, payingSideCardPaymentKind: true }, receipt]), [['d', LINE]], 'a bare payment kind names no card');
  const either = [{ currency: 'usd' }, { currency: null }, { savingsPostingEvidence: 'unknown' }, { contradictoryEvidence: true }, { pendingPostedAmbiguous: true },
    { coverageCurrencyConflict: true }, { isGroup: true }, { parentId: 'p' }, { accountId: 'other' }, { amount: null }, { date: null }];
  const paying = [{ atlasAccountId: 'chequing-b' }, { accountRole: 'household-reserve', atlasAccountId: 'savings' }, { representedBill: true },
    { nearDueBillCandidate: { id: 'b' } }, { linkedBillMisfit: { id: 'b' } }, { billReturnMate: 'x' }, { outgoingETransferIdentity: true },
    { tdCardPaymentIdentity: true }, { cardPaymentIdentity: true }, { cardPaymentDestination: 'mbna' }, { minimumCategoryDebt: 'travelvisa' },
    { cardMinimumOwned: true }, { cardPaymentNoteDestination: 'travelvisa' }, { cardPaymentNoteDestination: 'unknown' }, { cardPaymentNoteDestination: LINE }];
  for (const doubt of [...either, ...paying]) assert.deepEqual(tied([{ ...debit, ...doubt }, receipt]), [], 'debit ' + JSON.stringify(doubt));
  for (const doubt of [...either, { bankTfrReceipt: undefined }, { accountRole: 'household-cash', atlasAccountId: 'chequing-b' }]) {
    assert.deepEqual(tied([debit, { ...receipt, ...doubt }]), [], 'receipt ' + JSON.stringify(doubt));
  }
  assert.deepEqual(tied([debit, receipt, { ...receipt, id: 's', accountRole: 'household-reserve', atlasAccountId: 'savings' }]), [], 'a third row');
  assert.deepEqual(tied([debit, { ...debit, amount: 5, tfrReference: 'AB199' }, receipt]), [], 'one id on two rows');
}

async function proveLinePaymentWithoutANote() {
  checkDoubts();
  for (const entry of CASES) await check(entry);
  await checkNoteNamingACard();
  await checkPaidEarly();
  await checkSavedClose();
  await checkProvedElsewhere();
}

module.exports = { proveLinePaymentWithoutANote, CASES, check, checkDoubts, checkNoteNamingACard, checkPaidEarly, checkSavedClose, checkProvedElsewhere, PROVED };
if (require.main === module) proveLinePaymentWithoutANote().then(() => console.log('PASS line payment without a note'))
  .catch(error => { console.error(error); process.exitCode = 1; });
