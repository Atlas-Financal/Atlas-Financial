'use strict';

// #2458: an independently issuer-identified rewards credit keeps its rewards classification when the only
// difference is a bare native group flag (Dot's FINISH, #2307 7614239249). A bare flag is the ledger's group marker on
// the credit itself, with no member rows and no parent: it proves no purchase, so it can neither make the credit a
// refund nor change anything the household reads. Invented world (income 1,000.00, one 25.00 card minimum, a 150.00
// groceries hold, a 65.00 grocery purchase, a 20.00 rewards credit); every expected figure is hand arithmetic:
//   Spent = 65 (the credit is no spending and no refund), Paid = 0, Target = max(25, 65) = 65, Still to pay back = 65,
//   reserve = 65, Balance After Deductions = 1,000 - 25 - 150 = 825: identical with and without the flag.
// Before the fix the flagged credit read as a grouped refund with no proved purchase: listed as an unmatched
// refund and purpose-unconfirmed on the card, which withheld Spent.
// Controls: a generic credit with the same flag is still unmatched; a credit that is a proved member of a group
// (parent, purchase, credit) still nets once under the existing cap.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Forecast = require('../../public/forecast');
const Live = require('../../scripts/live-plan');

const INCOME = 1000, MINIMUM = 25, GROCERIES = 150, PURCHASE = 65, REWARD = 20;
const IDENTITY_FILE = path.resolve(__dirname, '../../docs/connectivity/transaction-identity.json');
const IDENTITY = { rules: [], billPaymentPayees: [] };

function inventedWorld() {
  const read = fs.readFileSync;
  fs.readFileSync = function (file, ...args) {
    if (typeof file === 'string' && path.resolve(file) === IDENTITY_FILE) return JSON.stringify(IDENTITY);
    return read.call(this, file, ...args);
  };
  try { return require('../fixtures/card-coverage-aggregate-world').world; } finally { fs.readFileSync = read; }
}

const credit = (extra = {}) => ['card', -REWARD, null, 'credit',
  { payee: 'REWARDS REDEMPTION', original_name: 'REWARDS REDEMPTION', category_name: 'Groceries', ...extra }];
const generic = (extra = {}) => ['card', -REWARD, null, 'credit',
  { payee: 'Invented merchant', original_name: 'Invented merchant', category_name: 'Groceries', ...extra }];
const purchase = ['card', PURCHASE, null, 'purchase'];

function read(world, rows, cardBalance) {
  const x = world(rows, { edit(example) {
    if (cardBalance != null) example.payload.accounts.find(account => account.id === 3004).balance = cardBalance;
    example.identity = IDENTITY;
    for (const account of example.payload.accounts) {
      account.last_fetch = example.asOf + 'T17:00:00Z';
      account.plaid_last_successful_update = example.asOf + 'T17:00:00Z';
    }
  } });
  const { data } = Live.fromObservation(x);
  const ov = data.liveOverlay;
  const advice = Forecast.recommend(data.plan, x.asOf, { debts: data.debts, currentPeriodActuals: ov.currentPeriodActuals,
    cardPeriodBalanceEvidence: ov.cardPeriodBalanceEvidence, cardLiveOverlay: { applied: true, overlays: ov.overlays } });
  const view = advice.payPeriodViews.find(row => row.role === 'active');
  return { view, packet: ov.currentPeriodActuals, line: view.stackSummary.credit.lines.find(row => row.id === 'travelvisa') };
}

const figures = r => ({
  spent: r.line.spent.amount, paid: r.line.paid.amount, target: r.line.target.amount,
  back: r.line.stillToPayBack.amount, covered: r.line.minimumCovered.value,
  kinds: r.line.transactions.map(row => row.kind),
  reserve: r.view.cardPurchaseCoverage.reservedCash, after: r.view.balanceAfterDeductions,
  available: r.view.fromTodayFunding && r.view.fromTodayFunding.availableNow,
  groceries: r.view.householdBudget.find(row => row.id === 'groceries').spent,
  refunds: r.view.unlinkedRefunds ? r.view.unlinkedRefunds.total : null,
});

function proveRewardsCreditKeepsClassificationWithGroupFlag() {
  const world = inventedWorld();
  const plain = read(world, [purchase, credit()]);
  const flagged = read(world, [purchase, credit({ is_group_parent: true })]);
  assert.ok(flagged.packet.transactions.some(row => row.tdRewardsRedemptionCredit === true && row.isGroup === true),
    'the flag reaches the classifier on the rewards credit');
  const want = figures(plain);
  assert.equal(want.spent, PURCHASE); assert.equal(want.paid, 0); assert.equal(want.target, PURCHASE);
  assert.equal(want.back, PURCHASE); assert.equal(want.reserve, PURCHASE); assert.equal(want.covered, false);
  assert.equal(want.after, INCOME - MINIMUM - GROCERIES);
  assert.deepEqual(want.kinds, ['charge', 'rewards-redemption']);
  assert.equal(want.refunds, null);
  assert.deepEqual(figures(flagged), want, 'the same reward with a bare group flag changes nothing');

  // A generic credit with the same bare flag proves no purchase and no rewards identity: still unmatched.
  const generic0 = read(world, [purchase, generic()]);
  const genericFlagged = read(world, [purchase, generic({ is_group_parent: true })]);
  assert.equal(genericFlagged.line.transactions.some(row => row.kind === 'rewards-redemption'), false,
    'a generic grouped credit is never a rewards credit');
  assert.equal(generic0.line.spent.amount, null, 'an unflagged generic credit is also purpose-unconfirmed (same disclosure)');
  assert.equal(genericFlagged.line.spent.amount, null, 'a generic unproved grouped credit still withholds Spent');
  assert.deepEqual(genericFlagged.line.spent.reasons, ['parent-coverage-unqualified'], 'its disclosure is the existing unproved-group reason');
  // A flagged rewards credit that has member rows is a real group parent: it keeps the existing grouped reading.
  const withKids = read(world, [purchase, credit({ id: 883000, is_group_parent: true }), generic({ id: 883001, parent_id: 883000 })]);
  assert.equal(withKids.line.transactions.some(row => row.kind === 'rewards-redemption'), false, 'a flagged credit with member rows is not given the bare-flag reading');
  assert.equal(withKids.line.spent.amount, null, 'and its Spent stays withheld as before');

  // Classifier level, on the served packet rows: the bare flag keeps the rewards kind; member rows or a parent keep the grouped reading.
  const plan = Live.fromObservation(world([purchase], { edit(example) { example.identity = IDENTITY; } })).data.plan;
  const classify = (packet, row) => Forecast.classifyCurrentPeriodTransaction(row, plan, { packet });
  const flaggedRow = flagged.packet.transactions.find(row => row.tdRewardsRedemptionCredit === true);
  assert.equal(classify(flagged.packet, flaggedRow).kind, 'rewards-redemption', 'classifier: a bare flag keeps the rewards kind');
  assert.equal(classify(plain.packet, plain.packet.transactions.find(row => row.tdRewardsRedemptionCredit === true)).kind, 'rewards-redemption');
  const withMembers = { transactions: [...flagged.packet.transactions, { id: 'm1', parentId: flaggedRow.id, amount: 5, date: flaggedRow.date }] };
  assert.equal(classify(withMembers, flaggedRow).kind, 'refund', 'classifier: a flag with member rows keeps the grouped reading');
  assert.equal(classify(flagged.packet, { ...flaggedRow, parentId: 'p1' }).kind, 'refund', 'classifier: a member of a group keeps the grouped reading');

  // A flagged rewards credit that is itself a member of a group keeps its existing reading (card line withheld).
  const flaggedMember = read(world, [['card', PURCHASE, null, 'purchase', { id: 884001, parent_id: 884000 }],
    ['card', PURCHASE - REWARD, null, 'purchase', { id: 884000, is_group_parent: true }],
    credit({ id: 884002, parent_id: 884000, is_group_parent: true })], 400 + PURCHASE - REWARD);
  assert.deepEqual(flaggedMember.line.spent.reasons, ['parent-coverage-unqualified'], 'a flagged member of a group is withheld exactly as before');

  // A legacy split parent (has_children, not a native group) and a native header with declared members but no emitted
  // rows keep their existing reading: the exception is for the bare native flag only.
  const legacy = read(world, [purchase, credit({ has_children: true })]);
  assert.deepEqual(legacy.line.spent.reasons, ['parent-coverage-unqualified'], 'a legacy split parent is withheld exactly as before');
  assert.equal(classify(legacy.packet, legacy.packet.transactions.find(row => row.tdRewardsRedemptionCredit === true)).kind, 'refund',
    'classifier: a legacy split parent keeps the grouped reading');
  assert.equal(classify(flagged.packet, { ...flaggedRow, groupDeclaresMembers: true }).kind, 'refund',
    'classifier: a native header that declares members but emits no rows is not bare (pinned: it keeps the existing grouped reading)');

  // Through the real observer: a native header that declares a member but emits no member row is not bare, on both readers.
  const declared = read(world, [purchase, credit({ is_group_parent: true, children: [{ id: 885001 }] })]);
  const declaredRow = declared.packet.transactions.find(row => row.tdRewardsRedemptionCredit === true);
  assert.equal(declaredRow.groupDeclaresMembers, true, 'the observer publishes only that members were declared');
  assert.equal(JSON.stringify(declaredRow).includes('885001'), false, 'no member id leaves the observer');
  assert.deepEqual(declared.line.spent.reasons, ['parent-coverage-unqualified'], 'card line: declared members keep the hold');
  assert.equal(classify(declared.packet, declaredRow).kind, 'refund', 'classifier: declared members keep the grouped reading');
  assert.equal(flaggedRow.groupDeclaresMembers, undefined, 'a bare flag declares nothing');

  // Proved members still follow the existing cap.
  const parent = ['card', PURCHASE - REWARD, null, 'purchase', { id: 882000, is_group_parent: true }];
  const child = [...purchase, { id: 882001, parent_id: 882000 }];
  const member = credit({ id: 882002, parent_id: 882000 });
  const grouped = read(world, [parent, child, member], 400 + PURCHASE - REWARD);
  assert.equal(grouped.view.householdBudget.find(row => row.id === 'groceries').spent, PURCHASE - REWARD,
    'the ledger-linked group nets once with its members');
  assert.equal(grouped.view.unlinkedRefunds, undefined, 'a linked group member is not listed as a standalone refund');
}

module.exports = { proveRewardsCreditKeepsClassificationWithGroupFlag };

if (require.main === module) {
  proveRewardsCreditKeepsClassificationWithGroupFlag();
  console.log('PASS #2458 a rewards credit keeps its classification with a bare group flag');
}
