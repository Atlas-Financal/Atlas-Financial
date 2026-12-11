'use strict';
/* #2461 (Dot's FINISH, #2307 7614230579): a native Lunch Money group header never proves an income receipt.
 *
 * Failure: a posted group parent with no members, a generic refund label and no income flag was the only credit matching a scheduled
 * benefit's account, amount and window, and Forecast marked the benefit received; the one-off planned-income matcher could likewise settle
 * a row from a header. One rule for both matchers: a header (isGroup) cannot itself prove receipt or settle an occurrence, whether it is
 * parent-only, carries income metadata, or carries only child references. A real member (a non-group row that passes the existing
 * independent rules) still qualifies, once. Invented data only; the expected state of every case is worked by hand from the plan below.
 *
 * `node test/test-native-group-header-no-income-receipt.js`
 */
const F = require('../public/forecast.js');

let failures = 0;
const ok = (cond, label, detail = '') => {
  if (!cond) failures++;
  console.log(`  ${cond ? 'PASS' : 'FAIL'}  ${label}${detail ? ' — ' + detail : ''}`);
};

const ASOF = '2026-09-18';
const PAYDAY = '2026-09-11';
const CCB_DUE = '2026-09-20';
const CCB = 219.45;
const ONE_OFF = 175;
const debts = [{ id: 'cashback', label: 'Synthetic card', secured: false, structure: 'Revolving — test', balance: 200, rate: 19.99, payment: 20, pending: 0 }];

function plan(extraIncome) {
  return {
    defaults: { targetBuffer: 0 },
    startingCash: { amount: 1000, breakdown: [{ id: 'chequing-a', label: 'BILLS ACCOUNT', value: 700 }, { id: 'chequing-b', label: 'WEEKLY SPENDING', value: 300 }] },
    nextDollar: { policy: 'true-surplus-highest-interest', provenance: 'owner-stated' },
    opening: { asOf: ASOF, priorAsOf: PAYDAY, representedEvents: [] },
    income: [
      { id: 'payroll', label: 'Dale income', frequency: 'biweekly', anchor: '2026-08-14', amount: 2000, confidence: 'confirmed' },
      { id: 'childBenefit', label: 'Child benefit', frequency: 'monthly', day: 20, amount: CCB, confidence: 'confirmed' },
    ].concat(extraIncome || []),
    bills: [], obligations: [], commitments: [], budget: { categories: [] },
  };
}
const packet = (txs, representedActuals) => ({ schema: 'atlas-current-period-actuals/v1', observationAsOf: ASOF, coverageStart: PAYDAY,
  coverageThrough: ASOF, pendingCoverage: 'complete', transactions: txs, representedActuals: representedActuals || [] });
// A posted cash credit on the benefit's account, worded as a refund and not flagged income unless the case says so.
const credit = (id, amount, extra) => Object.assign({ id, date: ASOF, amount: -amount, pending: false, categoryLabel: 'Invented credit',
  accountRole: 'household-cash', atlasAccountId: 'chequing-b', displayedPayee: 'Invented payer ' + id, originalMerchant: 'Invented payer ' + id }, extra || {});
// A native Lunch Money header: the observer sets isGroup and isLedgerGroup together. A legacy split parent carries isGroup alone.
const header = (id, amount, extra) => credit(id, amount, Object.assign({ isGroup: true, isLedgerGroup: true }, extra || {}));
const legacySplit = (id, amount, extra) => credit(id, amount, Object.assign({ isGroup: true }, extra || {}));
const member = (id, amount, parentId) => credit(id, amount, { parentId });
const pay = (p, txs, reps) => F.recommend(p, ASOF, { targetBuffer: 0, debts, currentPeriodActuals: packet(txs, reps) });
// The identity path reads a benefit already due: observe on the 21st, after the 20th.
const LATE = '2026-09-21';
const payLate = (txs, reps) => { const p = plan(); p.opening.asOf = LATE;
  return F.recommend(p, LATE, { targetBuffer: 0, debts, currentPeriodActuals: Object.assign(packet(txs, reps), { observationAsOf: LATE, coverageThrough: LATE }) }); };
const active = advice => ((advice.defaultView && advice.defaultView.calendarPeriods) || []).find(p => p && p.id === 'this-pay-period');
const benefit = advice => (active(advice).income || []).find(r => r && r.id === 'childBenefit' && r.date === CCB_DUE);
const oneOff = advice => ((active(advice).otherIncome && active(advice).otherIncome.items) || []).find(r => r && r.id === 'planned-refund');
const received = row => !!row && (row.status === 'received' || row.settlement === 'represented' || row.alreadyInCash === true);

console.log('=== 1. Scheduled benefit: a group header cannot settle it ===');
{
  // Control: the same credit as a standalone row of exactly the benefit's amount settles it, once (existing rule, unchanged).
  const solo = pay(plan(), [credit('tx-solo', CCB)]);
  ok(received(benefit(solo)) && (active(solo).income || []).filter(r => r.id === 'childBenefit').length === 1,
    'control: a standalone exact credit marks the benefit received, one row', benefit(solo) && benefit(solo).status);
  const bare = pay(plan(), [header('tx-hdr', CCB)]);
  ok(!received(benefit(bare)) && benefit(bare), 'a parent-only header with the exact amount, account and window leaves the benefit unreceived',
    benefit(bare) && `${benefit(bare).status}/${benefit(bare).settlement}`);
  const meta = pay(plan(), [header('tx-hdr', CCB, { isIncome: true, categoryLabel: 'Income', displayedPayee: null, originalMerchant: null })]);
  ok(!received(benefit(meta)), 'a header carrying income metadata leaves the benefit unreceived', benefit(meta) && benefit(meta).status);
  const refs = pay(plan(), [header('tx-hdr', CCB, { children: [{ id: 'tx-kid' }] })]);
  ok(!received(benefit(refs)), 'a header carrying only child references leaves the benefit unreceived');
  const wrong = pay(plan(), [header('tx-hdr', CCB + 5)]);
  ok(!received(benefit(wrong)), 'a header of another amount also leaves it unreceived (unchanged)');
  // Identity path: the observer's identity record names a header as the receipt of the scheduled benefit.
  const idRec = id => [{ id: 'childBenefit', date: CCB_DUE, transactionId: id, actual: -CCB }];
  const idSolo = payLate([credit('tx-solo', CCB, { date: '2026-09-19' })], idRec('tx-solo'));
  ok(received(benefit(idSolo)), 'control: an identity-linked standalone credit still marks the benefit received', benefit(idSolo) && benefit(idSolo).status);
  const idHdr = payLate([header('tx-hdr', CCB, { date: '2026-09-19' })], idRec('tx-hdr'));
  ok(!received(benefit(idHdr)), 'an identity-linked native header does not mark the benefit received', benefit(idHdr) && `${benefit(idHdr).status}/${benefit(idHdr).settlement}`);
  // Legacy split parents keep the base behaviour: only a native header is vetoed.
  const legacy = pay(plan(), [legacySplit('tx-split', CCB)]);
  const legacyBase = pay(plan(), [credit('tx-split', CCB)]);
  ok(received(benefit(legacy)) === received(benefit(legacyBase)), 'a legacy parent-only split (isGroup alone) is read exactly as before', benefit(legacy) && benefit(legacy).status);
  // A real member of the same group: the header is skipped, the member qualifies through the existing rules, counted once.
  const withMember = pay(plan(), [header('tx-hdr', CCB), member('tx-kid', CCB, 'tx-hdr')]);
  ok(received(benefit(withMember)) && (active(withMember).income || []).filter(r => r.id === 'childBenefit').length === 1,
    'a genuine member credit still settles the benefit, once', benefit(withMember) && benefit(withMember).status);
  ok(Math.abs(active(withMember).incomeTotal - active(solo).incomeTotal) < 0.005, 'header plus member counts the same total as the standalone credit',
    `${active(withMember).incomeTotal} vs ${active(solo).incomeTotal}`);
}

console.log('\n=== 2. One-off planned income: a group header cannot settle it ===');
{
  const planned = { id: 'planned-refund', label: 'Planned refund', frequency: 'once', date: '2026-09-22', amount: ONE_OFF, confidence: 'estimated', incomeClass: 'other' };
  const run = txs => pay(plan([planned]), txs);
  const solo = run([credit('tx-solo', ONE_OFF)]);
  ok(oneOff(solo) && oneOff(solo).status === 'received' && oneOff(solo).reconciledFrom === 'unique-exact-amount-credit',
    'control: a standalone unflagged exact credit settles the one-off (existing rule, unchanged)', oneOff(solo) && oneOff(solo).reconciledFrom);
  const bare = run([header('tx-hdr', ONE_OFF)]);
  ok(oneOff(bare) && oneOff(bare).status !== 'received' && oneOff(bare).reconciledFrom == null && oneOff(bare).alreadyInCash !== true,
    'a parent-only header of the planned amount leaves the one-off unreceived', oneOff(bare) && `${oneOff(bare).status}/${oneOff(bare).reconciledFrom}`);
  const meta = run([header('tx-hdr', ONE_OFF, { isIncome: true, categoryLabel: 'Income' })]);
  ok(oneOff(meta) && oneOff(meta).reconciledFrom !== 'unique-exact-amount-credit' && oneOff(meta).reconciledFrom !== 'unique-unmatched-same-date',
    'a header carrying income metadata does not settle the one-off through either unique rule', oneOff(meta) && String(oneOff(meta).reconciledFrom));
  const sameDay = run([header('tx-hdr', ONE_OFF, { isIncome: true, categoryLabel: 'Income', date: '2026-09-22' })]);
  ok(oneOff(sameDay) && oneOff(sameDay).reconciledFrom == null, 'a same-date income-flagged header does not settle it by date and amount',
    oneOff(sameDay) && String(oneOff(sameDay).reconciledFrom));
  const idRows = [{ id: 'planned-refund', date: '2026-09-22', transactionId: 'tx-hdr' }];
  const viaIdentity = pay(plan([planned]), [header('tx-hdr', ONE_OFF)], idRows);
  ok(oneOff(viaIdentity) && oneOff(viaIdentity).reconciledFrom !== 'identity-qualified-receipt', 'an identity record pointing at a header does not qualify it',
    oneOff(viaIdentity) && String(oneOff(viaIdentity).reconciledFrom));
  // The incumbent split-parent exclusion stays: a legacy split parent (isGroup alone) whose child is present is never an identity-qualified receipt.
  const viaLegacy = pay(plan([planned]), [legacySplit('tx-split', ONE_OFF), member('tx-split-kid', 30, 'tx-split')], [{ id: 'planned-refund', date: '2026-09-22', transactionId: 'tx-split' }]);
  ok(oneOff(viaLegacy) && oneOff(viaLegacy).reconciledFrom !== 'identity-qualified-receipt', 'an identity link to a legacy split parent that has a child present is still refused (incumbent rule kept)',
    oneOff(viaLegacy) && String(oneOff(viaLegacy).reconciledFrom));
  // An identity record naming the real member (not the header) still qualifies it, once. The observer links one row, so this is injected directly.
  const viaMember = pay(plan([planned]), [header('tx-hdr', ONE_OFF), member('tx-kid', ONE_OFF, 'tx-hdr')], [{ id: 'planned-refund', date: '2026-09-22', transactionId: 'tx-kid' }]);
  ok(oneOff(viaMember) && oneOff(viaMember).reconciledFrom === 'identity-qualified-receipt', 'an identity record naming the real member still qualifies it',
    oneOff(viaMember) && String(oneOff(viaMember).reconciledFrom));
  const withMember = run([header('tx-hdr', ONE_OFF), member('tx-kid', ONE_OFF, 'tx-hdr')]);
  ok(oneOff(withMember) && oneOff(withMember).status === 'received' && oneOff(withMember).reconciledFrom === 'unique-exact-amount-credit',
    'a genuine member credit still settles the one-off through the existing rule', oneOff(withMember) && String(oneOff(withMember).reconciledFrom));
  ok(Math.abs(active(withMember).incomeTotal - active(solo).incomeTotal) < 0.005, 'header plus member counts once, the same total as the standalone credit',
    `${active(withMember).incomeTotal} vs ${active(solo).incomeTotal}`);
}

if (failures) { console.log(`\n${failures} FAILED`); process.exit(1); }
console.log('\nAll passed');
