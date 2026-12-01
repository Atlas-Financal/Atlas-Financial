'use strict';
/* #1760 (Dale, owner decision #821 7291589235): BOTH — the ledger
 * category decides the budget row, and the owner tag also counts the
 * purchase toward that person's guilt-free allowance. Neither overrides
 * the other. A purchase the ledger files under Shopping appears in the
 * Shopping row (not Other spend), and a Dale or Amanda tag adds it to
 * that person's allowance as well.
 *
 * What this proves, with an invented ledger and a synthetic plan:
 *   - classification: a Shopping-filed purchase with owner evidence
 *     keeps categoryId 'shopping' with atlasRow on the guilt-free row;
 *     without owner evidence it is plain Shopping spend.
 *   - calendar budget: the Dale/Amanda guilt-free rows consume the
 *     owner-evidence purchases (allowance), and plain Shopping joins
 *     Other spending once via the non-calendar-category path.
 *   - digest: the Shopping row sums all five Shopping-filed purchases,
 *     while the Dale digest row holds only the Lunch Money Dale
 *     category purchase — the category, not the owner tag, decides
 *     the digest row.
 *   - each purchase is counted once: no id appears on two rows, and
 *     the recon-row sum equals Household Budget Spent.
 *
 * A merchant-identity row labelled Shopping (e.g. a grocery merchant)
 * is NOT covered here: the standing H1 repair still holds such a row
 * for confirmation (label wins — not Groceries — but the row stays
 * visible in Other). See test-current-period-household-budget-
 * classification.js §3/§4/§13 for those pins.
 *
 * Synthetic fixtures only. No provider access, no Lunch Money write.
 *
 * `node test/test-1760-shopping-owner-both.js`
 */
const F = require('../public/forecast.js');

let failures = 0;
const ok = (cond, label, detail = '') => {
  if (!cond) failures++;
  console.log(`  ${cond ? 'PASS' : 'FAIL'}  ${label}${detail ? ' — ' + detail : ''}`);
};
const near = (a, b, eps = 0.005) => Math.abs(Number(a) - Number(b)) <= eps;
const roundCent = n => Math.round((Number(n) || 0) * 100) / 100;

const AS_OF = '2026-09-01';
const DALE_TAG_AMT = 31.00;
const CURSOR_AMT = 20.00;
const AMANDA_TAG_AMT = 17.89;
const AMAZON_TRAVEL_AMT = 14.00;
const PLAIN_AMT = 12.40;
const LM_DALE_AMT = 42.11;
const DALE_SPENT = roundCent(DALE_TAG_AMT + CURSOR_AMT + LM_DALE_AMT);
const AMANDA_SPENT = roundCent(AMANDA_TAG_AMT + AMAZON_TRAVEL_AMT);
const SHOPPING_DIGEST = roundCent(DALE_TAG_AMT + CURSOR_AMT + AMANDA_TAG_AMT + AMAZON_TRAVEL_AMT + PLAIN_AMT);
const HOUSEHOLD_SPENT = roundCent(DALE_SPENT + AMANDA_SPENT + PLAIN_AMT);

function syntheticPlan() {
  return {
    defaults: { targetBuffer: 500 },
    startingCash: {
      breakdown: [{ id: 'chequing-a', label: 'BILLS ACCOUNT', value: 8000 }, { id: 'chequing-b', value: 0 }],
    },
    opening: { asOf: AS_OF, priorAsOf: '2026-08-28', representedEvents: [] },
    income: [{
      id: 'payroll', label: 'Payroll — Seaspan', frequency: 'biweekly',
      anchor: '2026-08-14', amount: 4264, confidence: 'confirmed',
    }],
    bills: [],
    obligations: [],
    commitments: [],
    budget: {
      categories: [
        { id: 'groceries', label: 'Groceries', class: 'essential', plannedWeekly: 450, ownerLine: 'Groceries' },
        { id: 'fuel', label: 'Fuel', class: 'essential', from: ['Fuel'], plannedPayday: 325, ownerLine: 'Fuel' },
        { id: 'household', label: 'Household', class: 'essential', plannedPayday: 37.5, ownerLine: 'Household' },
        { id: 'pets', label: 'Pets', class: 'essential', plannedPayday: 100, ownerLine: 'Dog food' },
        { id: 'restaurants', label: 'Dining', class: 'discretionary', from: ['Restaurants', 'Dining', 'Fast Food', 'Food Delivery'], plannedPayday: 200, ownerLine: 'Eating out' },
        { id: 'dale-guilt-free', label: 'Dale guilt-free spending', class: 'discretionary', from: ['Dale'], plannedPayday: 150, ownerLine: 'Dale guilt-free spending' },
        { id: 'amanda-guilt-free', label: 'Amanda guilt-free spending', class: 'discretionary', from: ['Amanda'], plannedPayday: 150, ownerLine: 'Amanda guilt-free spending' },
        { id: 'shopping', label: 'Shopping', class: 'discretionary', from: ['Shopping', 'Personal'], plannedPayday: 200 },
        { id: 'health', label: 'Health', class: 'essential', from: ['Health'] },
      ],
      excluded: [{ from: 'Business', why: 'Amanda coaching, not household' }],
    },
  };
}

const debts = [
  { id: 'tdcc', label: 'TD personal Visa', secured: false, structure: 'Revolving', balance: 90, rate: 24.99, payment: 94.03, pending: 0 },
  { id: 'heloc', label: 'HELOC', secured: true, structure: 'Interest-only revolving', balance: 1000, rate: 4.9, payment: 0, pending: 0, cashPayment: 0, interestTreatment: 'capitalised' },
  { id: 'mortgage', label: 'Mortgage', secured: true, structure: 'Amortising', balance: 5000, rate: 3.64, payment: 1600, pending: 0 },
];

function tx(extra) {
  return Object.assign({
    date: '2026-08-31',
    pending: false,
    accountRole: 'household-cash',
    displayedPayee: 'Invented Store',
    originalMerchant: 'Invented Store',
  }, extra);
}

function actualsPacket(txs) {
  return {
    schema: 'atlas-current-period-actuals/v1',
    observationAsOf: AS_OF,
    coverageStart: '2026-07-01',
    coverageThrough: AS_OF,
    pendingCoverage: 'complete',
    transactionCoverage: 'complete',
    representedActuals: [],
    transactions: txs,
  };
}

function recommend(packet) {
  return F.recommend(syntheticPlan(), AS_OF, {
    targetBuffer: 500,
    debts,
    currentPeriodActuals: packet,
  });
}

function period(view, id) {
  return ((view && view.calendarPeriods) || []).find(p => p.id === id);
}
function budgetRow(p, id) {
  return ((p && p.householdBudget) || []).find(r => r.id === id) || null;
}
function otherRow(p) {
  return ((p && p.householdBudget) || []).find(r => r && r.otherSpending) || null;
}
function reconSum(row) {
  return roundCent(((row && row.recon) || []).reduce((s, r) => s + (Number(r && r.amount) || 0), 0));
}
function rowHas(row, id) {
  return ((row && row.recon) || []).some(r => r && r.id === id);
}
function reconIds(p) {
  const ids = [];
  for (const row of (p && p.householdBudget) || []) {
    for (const item of row.recon || []) {
      if (item && item.id) ids.push(item.id);
    }
  }
  return ids;
}
function householdSpent(p) {
  return roundCent(((p && p.householdBudget) || []).reduce((s, row) => {
    return s + (Number(row && row.spent) || 0);
  }, 0));
}
function digestRow(view, id) {
  return ((view && view.budgetDigest && view.budgetDigest.rows) || []).find(r => r.id === id) || null;
}

const daleTagTx = tx({
  id: 'tx-dale-tag', amount: DALE_TAG_AMT, categoryLabel: 'Shopping',
  displayedPayee: 'Invented Store A', originalMerchant: 'Invented Store A',
  note: 'Dale', tags: [{ name: 'Dale' }],
});
const cursorTx = tx({
  id: 'tx-cursor', amount: CURSOR_AMT, categoryLabel: 'Shopping',
  accountRole: 'revolving-credit',
  displayedPayee: 'Cursor', originalMerchant: 'Cursor',
});
const amandaTagTx = tx({
  id: 'tx-amanda-tag', amount: AMANDA_TAG_AMT, categoryLabel: 'Shopping',
  displayedPayee: 'Invented Store B', originalMerchant: 'Invented Store B',
  note: 'Amanda', tags: [{ name: 'Amanda' }],
});
const amazonTravelTx = tx({
  id: 'tx-amazon-travel', amount: AMAZON_TRAVEL_AMT, categoryLabel: 'Shopping',
  accountRole: 'revolving-credit', atlasAccountId: 'travelvisa', account: 'travelvisa',
  displayedPayee: 'Amazon', originalMerchant: 'Amazon',
});
const plainTx = tx({
  id: 'tx-plain', amount: PLAIN_AMT, categoryLabel: 'Shopping',
  displayedPayee: 'Invented Store C', originalMerchant: 'Invented Store C',
});
const lmDaleTx = tx({
  id: 'tx-lm-dale', amount: LM_DALE_AMT, categoryLabel: 'Dale',
  displayedPayee: 'Bookstore', originalMerchant: 'Bookstore',
});

console.log('\n=== independent fixture arithmetic ===');
ok(near(DALE_TAG_AMT + CURSOR_AMT + LM_DALE_AMT, DALE_SPENT)
    && near(AMANDA_TAG_AMT + AMAZON_TRAVEL_AMT, AMANDA_SPENT)
    && near(DALE_TAG_AMT + CURSOR_AMT + AMANDA_TAG_AMT + AMAZON_TRAVEL_AMT + PLAIN_AMT, SHOPPING_DIGEST)
    && near(DALE_SPENT + AMANDA_SPENT + PLAIN_AMT, HOUSEHOLD_SPENT)
    && near(DALE_SPENT, 93.11) && near(AMANDA_SPENT, 31.89)
    && near(SHOPPING_DIGEST, 95.29) && near(HOUSEHOLD_SPENT, 137.40),
  'Dale $93.11, Amanda $31.89, Shopping digest $95.29, household $137.40');

console.log('\n=== 1. classification: category decides the row, owner evidence rides atlasRow ===');
{
  const plan = syntheticPlan();
  const daleTag = F.classifyCurrentPeriodTransaction(daleTagTx, plan);
  const cursor = F.classifyCurrentPeriodTransaction(cursorTx, plan);
  const amandaTag = F.classifyCurrentPeriodTransaction(amandaTagTx, plan);
  const amazonTravel = F.classifyCurrentPeriodTransaction(amazonTravelTx, plan);
  const plain = F.classifyCurrentPeriodTransaction(plainTx, plan);
  const lmDale = F.classifyCurrentPeriodTransaction(lmDaleTx, plan);
  ok(daleTag.kind === 'spend' && daleTag.categoryId === 'shopping'
      && daleTag.atlasRow === 'dale-guilt-free'
      && daleTag.includeReason === 'owner-evidence-dale' && daleTag.needsConfirmation !== true,
    'Dale-tagged Shopping is Shopping with a Dale allowance row',
    JSON.stringify(daleTag));
  ok(cursor.kind === 'spend' && cursor.categoryId === 'shopping'
      && cursor.atlasRow === 'dale-guilt-free'
      && cursor.includeReason === 'owner-evidence-dale' && cursor.needsConfirmation !== true,
    'Cursor on Shopping is Shopping with a Dale allowance row',
    JSON.stringify(cursor));
  ok(amandaTag.kind === 'spend' && amandaTag.categoryId === 'shopping'
      && amandaTag.atlasRow === 'amanda-guilt-free'
      && amandaTag.includeReason === 'owner-evidence-amanda' && amandaTag.needsConfirmation !== true,
    'Amanda-tagged Shopping is Shopping with an Amanda allowance row',
    JSON.stringify(amandaTag));
  ok(amazonTravel.kind === 'spend' && amazonTravel.categoryId === 'shopping'
      && amazonTravel.atlasRow === 'amanda-guilt-free'
      && amazonTravel.includeReason === 'owner-evidence-amanda' && amazonTravel.needsConfirmation !== true,
    'Amazon + travelvisa on Shopping is Shopping with an Amanda allowance row',
    JSON.stringify(amazonTravel));
  ok(plain.kind === 'spend' && plain.categoryId === 'shopping'
      && plain.atlasRow === 'shopping'
      && plain.includeReason === 'category:shopping' && plain.needsConfirmation !== true,
    'Shopping with no owner evidence is plain Shopping spend',
    JSON.stringify(plain));
  ok(lmDale.kind === 'spend' && lmDale.categoryId === 'dale-guilt-free'
      && lmDale.includeReason === 'lunchmoney-category-dale' && lmDale.needsConfirmation !== true,
    'Lunch Money Dale category is still Dale guilt-free, unchanged',
    JSON.stringify(lmDale));
}

console.log('\n=== 2. calendar budget: allowances consumed, plain Shopping in Other, each id once ===');
{
  const packet = actualsPacket([daleTagTx, cursorTx, amandaTagTx, amazonTravelTx, plainTx, lmDaleTx]);
  const advice = recommend(packet);
  const active = period(advice.defaultView, 'this-pay-period');
  const dale = budgetRow(active, 'dale-guilt-free');
  const amanda = budgetRow(active, 'amanda-guilt-free');
  const other = otherRow(active);
  ok(dale && near(dale.spent, DALE_SPENT) && near(reconSum(dale), DALE_SPENT)
      && rowHas(dale, 'tx-dale-tag') && rowHas(dale, 'tx-cursor') && rowHas(dale, 'tx-lm-dale')
      && !rowHas(dale, 'tx-amanda-tag') && !rowHas(dale, 'tx-amazon-travel') && !rowHas(dale, 'tx-plain'),
    'Dale spent is the Dale tag + Cursor + Lunch Money Dale ($93.11)',
    JSON.stringify(dale && dale.recon.map(r => r.id)));
  ok(amanda && near(amanda.spent, AMANDA_SPENT) && near(reconSum(amanda), AMANDA_SPENT)
      && rowHas(amanda, 'tx-amanda-tag') && rowHas(amanda, 'tx-amazon-travel')
      && !rowHas(amanda, 'tx-dale-tag') && !rowHas(amanda, 'tx-cursor') && !rowHas(amanda, 'tx-plain'),
    'Amanda spent is the Amanda tag + Amazon travelvisa ($31.89)',
    JSON.stringify(amanda && amanda.recon.map(r => r.id)));
  ok(other && near(other.spent, PLAIN_AMT) && near(reconSum(other), PLAIN_AMT)
      && rowHas(other, 'tx-plain')
      && !rowHas(other, 'tx-dale-tag') && !rowHas(other, 'tx-cursor')
      && !rowHas(other, 'tx-amanda-tag') && !rowHas(other, 'tx-amazon-travel'),
    'Other spending is only the plain Shopping purchase ($12.40)',
    JSON.stringify(other && other.recon.map(r => r.id)));
  const ids = reconIds(active);
  ok(ids.length === new Set(ids).size,
    'no transaction id appears on two Household Budget rows', JSON.stringify(ids));
  ok(near(householdSpent(active), HOUSEHOLD_SPENT)
      && near(reconSum(dale) + reconSum(amanda) + reconSum(other), HOUSEHOLD_SPENT),
    'Household Budget Spent is $137.40, counted once',
    String(householdSpent(active)));
}

console.log('\n=== 3. digest: Shopping row sums all five Shopping-filed purchases ===');
{
  const packet = actualsPacket([daleTagTx, cursorTx, amandaTagTx, amazonTravelTx, plainTx, lmDaleTx]);
  const advice = recommend(packet);
  const view = advice.defaultView;
  const shopping = digestRow(view, 'shopping');
  const dale = digestRow(view, 'dale-guilt-free');
  const amanda = digestRow(view, 'amanda-guilt-free');
  ok(view.budgetDigest && view.budgetDigest.spentReady === true
      && view.budgetDigest.actualsIncomplete === false,
    'digest actuals are precise for the invented packet');
  ok(shopping && near(shopping.spent, SHOPPING_DIGEST),
    'Shopping digest row is all five Shopping-filed purchases ($95.29)',
    JSON.stringify(shopping));
  ok(dale && near(dale.spent, LM_DALE_AMT),
    'Dale digest row is the Lunch Money Dale purchase only ($42.11)',
    JSON.stringify(dale));
  ok(amanda && near(amanda.spent, 0),
    'Amanda digest row is $0: Shopping-filed Amanda purchases are not Amanda-category spend',
    JSON.stringify(amanda));
}

if (failures) {
  console.error(`\n${failures} failed`);
  process.exit(1);
}
console.log('\n#1760 Shopping-owner-both proofs passed.');
