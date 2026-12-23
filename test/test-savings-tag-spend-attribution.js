'use strict';
const { grouped, nativeRefundGroup } = require('./ledger-simulator/savings-refund-posting');


// Invented provider payloads travel through the live overlay and the same
// Forecast entry point Budget uses. The expected cents below are independent
// of both the Savings tally and the Budget classifier.
const assert = require('node:assert/strict');
const F = require('../public/forecast');
const H = require('./acceptance/harness');
const Live = require('../scripts/live-plan');
const { world: cardWorld } = require('./fixtures/card-coverage-aggregate-world');

const date = '2026-11-20';
const trip = { id: 'trip', label: 'Invented trip', date, amount: 500, confidence: 'confirmed', sinkingFund: true };
const link = (id = 'trip', tagId = 201) => ({ tagId, goalRef: { kind: 'commitment', id },
  occurrenceDate: date, effectiveFrom: '2026-09-18', effectiveThrough: '2026-12-04' });
const tag = { tagIds: [201] };
const purchase = extra => H.lm({ date: '2026-10-10', amount: 100, category: 'Trip', payee: 'Invented shop', ...extra });
const income = () => H.lm({ date: '2026-10-09', amount: -1400, category: 'Payroll', account: 'chequing-a', payee: 'Invented employer' });

function cashWorld(transactions, { links = [link()], pool = true, window, asOf, windowStart, pendingCoverage, anchor = false, editPlan } = {}) {
  const w = H.baseWorld(asOf);
  if (windowStart) w.windowStart = windowStart;
  if (pendingCoverage) w.pendingCoverage = pendingCoverage;
  if (pool) w.savingsPool = {};
  if (window) w.coverage = window;
  w.commitments = [trip, { ...trip, id: 'gift', label: 'Invented gift' }];
  w.bills = [{ id: 'ordinary-bill', label: 'Invented bill', payee: 'Invented utility', amount: 40,
    frequency: 'biweekly', anchor: '2026-10-12', confidence: 'confirmed' }];
  w.links = links;
  w.tags = [{ id: 201, name: 'Invented trip' }, { id: 202, name: 'Invented gift' }];
  w.transactions = [income(), ...transactions];
  w.planPatch = plan => {
    // The confirmed revision the link names is unavailable. The observed
    // Savings balances still exist, while the tag supplies no Paid proof.
    if (!anchor && plan.savingsEarmarks) plan.savingsEarmarks.history = [];
    plan.opening.paydaySnapshot = { periodStart: '2026-10-09', asOf: '2026-10-09', opening: 2000 };
    plan.opening.representedEvents = [{ id: 'payroll', date: '2026-10-09' }];
    if (editPlan) editPlan(plan);
  };
  // Each world is its own household: the harness must not hand it the previous world's saved close.
  H.resetCaptures();
  const result = H.dataOf(w);
  if (result.error) throw result.error;
  return result.data;
}

function read(data, qualifiedAmounts) {
  const { plan } = data;
  const asOf = F.budgetAsOf(data);
  const opts = F.budgetRecommendInputs(data);
  const packet = opts.currentPeriodActuals;
  const amounts = (F.savingsLinkTarget.taggedEvidence(plan, asOf, packet)?.evidence || [])
    .filter(item => item.state === 'posted' || item.state === 'pending')
    .map(item => packet.transactions.find(row => row.id === item.transactionRef)?.amount);
  assert.deepEqual(amounts.sort((a, b) => a - b), [...qualifiedAmounts].sort((a, b) => a - b));
  const advice = F.recommend(plan, asOf, opts);
  const period = advice.payPeriodViews.find(row => row.role === 'active');
  const pub = F.savingsFundingPublication(advice.savingsFunding, { asOf, advice });
  return { advice, period, pub, classOf(amount, date) {
    const tx = packet.transactions.find(row => row.amount === amount && (date === undefined || row.date === date));
    return F.classifyCurrentPeriodTransaction(tx, plan, { packet });
  }, packet };
}

const budgetRow = (result, id) => result.period.householdBudget.find(row => row.id === id);
const householdAmounts = result => result.period.householdBudget.flatMap(row => row.recon.map(tx => tx.amount));
const cost = result => result.pub.rows.find(row => row.key === 'commitment:trip').commitmentCost;

{
  const bill = H.lm({ date: '2026-10-12', amount: 40, account: 'chequing-a', payee: 'Invented utility', ...tag });
  // An earlier payment of the same bill, so its payee settles this one (OD-050; without history, note or link the bill stays due:
  // lead ruling, D147, checked below).
  const earlier = H.lm({ date: '2026-09-28', amount: 40, account: 'chequing-a', payee: 'Invented utility' });
  const txs = [
    earlier,
    purchase({ ...tag, pending: true, raw: { plaid_metadata: { transaction_id: 'invented-authorization' } } }),
    purchase({ ...tag, raw: { plaid_metadata: { transaction_id: 'invented-posting', pending_transaction_id: 'invented-authorization' } } }),
    purchase({ ...tag, amount: -30, date: '2026-10-12', payee: 'Invented refund' }),
    purchase({ amount: 20 }),
    purchase({ ...tag, amount: 55, category: 'Groceries', payee: 'Invented market' }),
    purchase({ amount: 15, category: 'Groceries', payee: 'Invented market' }),
    bill,
  ];
  const attributed = read(cashWorld(txs), [100, -30, 55]);
  const { tag_ids, ...untaggedBill } = bill;
  const control = read(cashWorld([...txs.slice(0, -1), untaggedBill]), [100, -30, 55]);
  const unlinked = read(cashWorld(txs, { links: null }), []);
  assert.equal(attributed.packet.transactions.filter(tx => tx.amount === 100).length, 1,
    'provider-confirmed pending replacement leaves one posting');
  for (const amount of [100, -30, 55]) assert.equal(attributed.classOf(amount).kind, 'savings-item');
  assert.equal(attributed.classOf(40, '2026-10-12').kind, 'bill', 'a tagged bill retains its existing settlement identity');
  assert.deepEqual([budgetRow(attributed, 'groceries').spent, budgetRow(attributed, 'other-spending').spent], [15, 20]);
  assert.deepEqual([budgetRow(unlinked, 'groceries').spent, budgetRow(unlinked, 'other-spending').spent], [70, 120]);
  assert.deepEqual(householdAmounts(attributed).sort((a, b) => a - b), [15, 20], 'the similar untagged purchases still appear');
  // Independent cash proof: 100 - 30 + 55 = 125 on the item. Budget is one pot (Amendment 3.7): 300 + 100 = 400 planned,
  // 15 + 20 = 35 spent, so 400 is held and the unplanned 20 is inside it.
  // #1804: the tagged spending is paid from the item's pot, so the
  // current-period close is 2,000 + 1,400 - 40 - 400 = 2,960, with no item term.
  const terms = attributed.period.plannedPeriodCloseTerms;
  assert.deepEqual([terms.periodBillLoad, terms.budgetHold, terms.savingsItemSpending, attributed.period.plannedPeriodClose],
    [40, 400, undefined, 2960]);
  assert.equal(attributed.period.balanceAfterDeductions, 960);
  const billOf = result => result.period.bills.find(row => row.id === 'ordinary-bill' && row.date === '2026-10-12');
  assert.deepEqual([billOf(attributed).status, billOf(attributed).remaining], ['PAID', 0]);
  const noHistory = read(cashWorld(txs.slice(1)), [100, -30, 55]);
  assert.deepEqual([billOf(noHistory).status, billOf(noHistory).remaining, noHistory.period.plannedPeriodCloseTerms.periodBillLoad],
    ['still due', 40, 40], 'its name alone settles nothing: the bill stays due and wholly reserved');
  assert.equal(attributed.advice.savingsFunding.stock.reportedStock.amount, 1000);
  assert.equal(cost(attributed).confirmedLinkedPaid.amount, null, 'tag evidence supplies no proof of Paid');
  assert.equal(cost(attributed).taggedSpend.amount, 125);
  assert.deepEqual(attributed.period, control.period, 'the bill tag changes no cash close or Budget row');
  assert.deepEqual(cost(attributed).taggedSpend, cost(control).taggedSpend);
}

{
  const tx = purchase({ tagIds: [201, 202] });
  const conflict = read(cashWorld([tx], { links: [link(), link('gift', 202)] }), []);
  const missing = read(cashWorld([tx], { links: null }), []);
  for (const result of [conflict, missing]) {
    assert.equal(budgetRow(result, 'other-spending')?.spent, 100, 'an unresolved or absent exact link leaves the purchase in Budget');
    assert.equal(result.period.plannedPeriodCloseTerms.savingsItemSpending, undefined);
  }
}

{
  const tx = purchase({ ...tag, pending: true });
  const pending = read(cashWorld([tx]), [100]);
  assert.equal(pending.classOf(100).kind, 'savings-item');
  assert.equal(pending.period.plannedPeriodCloseTerms.savingsItemSpending, undefined, 'a pending tagged charge is paid from the pot too (#1804)');
  assert.equal(cost(pending).confirmedLinkedPaid.amount, null);
  assert.equal(cost(pending).taggedSpend.pendingAmount, 100);

  const partial = read(cashWorld([purchase(tag)], { pool: false, window: { complete: false, hasMore: true } }), []);
  assert.equal(partial.period.balanceAfterDeductions, null, 'coverage loss still withholds the actuals-dependent remainder');
  assert.equal(partial.period.plannedPeriodCloseTerms.savingsItemSpending, undefined, 'thin evidence supplies no retail deduction');
  assert.equal(partial.classOf(100).kind, 'unclassified', 'thin tag coverage leaves the row in ordinary Budget routing');
  assert.equal(partial.period.plannedPeriodClose, null, 'coverage loss does not publish an exact close from partial inputs');
}

function taggedCardWorld(rows) {
  return cardWorld(rows, { reserveSavings: true, savingsOpening: 250, edit(x) {
    x.data.plan.commitments = [trip];
    x.data.plan.savingsEarmarks.pools[0].goalRefs = [link().goalRef];
    x.accountMap.savingsLinks = { version: 1, anchorRevision: 2, links: [link()] };
    x.payload.tags = [{ id: 201, name: 'Invented trip' }];
    x.payload.accounts[3].last_fetch = x.asOf + 'T17:00:00Z';
  } });
}

{
  const input = taggedCardWorld([['card', 100, null, 'purchase', { tag_ids: [201] }]]);
  const withTag = read(Live.fromObservation(input).data, [100]);
  const withoutTag = read(Live.fromObservation({ ...input, accountMap: { ...input.accountMap, savingsLinks: undefined } }).data, []);
  assert.equal(withTag.classOf(100).kind, 'savings-item');
  assert.equal(withTag.advice.cardPurchaseCoverage.reservedCash, 100, 'the card ledger still protects the unpaid charge');
  assert.equal(withoutTag.advice.cardPurchaseCoverage.reservedCash, 100);
  const card = withTag.period.stackSummary.credit.lines.find(row => row.id === 'travelvisa');
  // #1893 (Dale, #821 7287669800): the pot will pay the $100, nothing above deducts it, and no payment has reached the card, so
  // the $25 minimum stays reserved: cash target max(25, 100 - 100, 0) = 25, nothing counted above, deduction 25.
  assert.deepEqual([card.balance.amount, card.spent.amount, card.deduction.alreadyCounted, card.deduction.amount], [500, 100, 0, 25],
    'the $100 stays in card debt and Spent, but the unpaid $25 minimum stays reserved');
  assert.equal(withTag.period.balanceAfterDeductions, 1000 - 25 - 150, 'Balance After Deductions: 1,000 payroll - 25 minimum - 150 budget');
  assert.equal(withTag.period.plannedPeriodCloseTerms.savingsItemSpending, undefined, 'the tagged card charge is paid from the pot (#1804)');
  assert.equal(withTag.period.plannedPeriodCloseTerms.earlierCardPurchaseReserve, undefined, 'and no card reserve deducts it instead');
  assert.equal(withTag.period.plannedPeriodClose, 1325, '500 opening + 1,000 payroll - 25 minimum - 150 budget');
  assert.equal(withTag.advice.savingsFunding.stock.reportedStock.amount, 250, 'tag evidence cannot draw the Savings reserve');
  assert.equal(cost(withTag).confirmedLinkedPaid.amount, null);
}


{
  for (const tags of [[201], [201, 202]]) {
    const row = purchase({ tagIds: tags });
    const result = read(cashWorld([row], { anchor: true, links: [link(), link('trip', 202)] }), []);
    assert.equal(cost(result).confirmedLinkedPaid.amount, 100, 'the existing anchored settlement reading is separate');
    assert.equal(cost(result).taggedSpend.status, 'withheld');
    assert.equal(budgetRow(result, 'other-spending').spent, 100);
    assert.equal(result.period.plannedPeriodCloseTerms.savingsItemSpending, undefined);
  }
  const lateDate = '2026-09-29';
  const row = purchase({ ...tag, date: '2026-10-14' });
  const category = { categoryId: 106, goalRef: link().goalRef, occurrenceDate: lateDate,
    effectiveFrom: '2026-09-18', effectiveThrough: '2026-12-04' };
  const tagLink = { ...link(), occurrenceDate: lateDate };
  const editPlan = plan => { plan.commitments[0].date = lateDate; };
  const closed = read(cashWorld([row], { anchor: true, links: [tagLink], editPlan }), []);
  const independent = read(cashWorld([row], { anchor: true, links: [tagLink, category], editPlan }), []);
  assert.deepEqual([cost(closed).taggedSpend.amount, cost(closed).confirmedLinkedPaid.amount,
    budgetRow(closed, 'other-spending').spent, closed.period.plannedPeriodCloseTerms.savingsItemSpending],
  [0, 100, 100, undefined], 'the expired tag supplies no Budget membership');
  // One tag per savings item (OD-062): a category link alone makes no goal purchase, so with the tag expired the 100 is Budget
  // spending, exactly as without the category link.
  assert.deepEqual([cost(independent).taggedSpend.amount, cost(independent).confirmedLinkedPaid.amount,
    budgetRow(independent, 'other-spending').spent, independent.period.plannedPeriodCloseTerms.savingsItemSpending],
  [0, 100, 100, undefined], 'a category link alone does not own the spending');
  assert.notEqual(independent.classOf(100).kind, 'savings-item');
  assert.equal(independent.period.plannedPeriodClose, closed.period.plannedPeriodClose, 'either ownership deducts the charge once');
}

{
  const groupLink = { ...link(), goalRef: { kind: 'group', id: 'club' } };
  const editGroup = (otherDate) => plan => {
    plan.groups = [{ id: 'club', label: 'Invented club', planSpendSummary: true }];
    Object.assign(plan.commitments[0], { group: 'club' });
    Object.assign(plan.commitments[1], { group: 'club', date: otherDate });
  };
  const row = purchase(tag);
  const grouped = read(cashWorld([row], { links: [groupLink], editPlan: editGroup('2026-11-27') }), [100]);
  const ambiguous = read(cashWorld([row], { links: [groupLink], editPlan: editGroup(date) }), []);
  assert.equal(grouped.pub.rows.find(goal => goal.key === 'group:club').commitmentCost.taggedSpend.amount, 100);
  assert.equal(grouped.classOf(100).occurrenceKey, 'trip@' + date, 'the group tag identifies a unique native member');
  assert.equal(grouped.period.plannedPeriodCloseTerms.savingsItemSpending, undefined, 'paid from the pot (#1804)');
  assert.equal(ambiguous.pub.rows.find(goal => goal.key === 'group:club').commitmentCost.taggedSpend.status, 'withheld');
  assert.equal(budgetRow(ambiguous, 'other-spending').spent, 100, 'an ambiguous group tag leaves the Budget owner intact');
}

{
  const { fixture, observe, raw, link: observerLink } = require('./test-savings-link-foundation');
  for (const effectiveThrough of ['2027-01-11', '2027-01-31']) {
    const x = fixture();
    const id = 'christmas-2026', occurrenceDate = '2026-12-25';
    Object.assign(x.plan.commitments[0], { id, date: occurrenceDate, label: 'Invented seasonal item' });
    x.plan.savingsEarmarks.pools[0].goalRefs[0].id = id;
    x.plan.savingsEarmarks.history[0].pools[0].allocations[0].goalRef.id = id;
    x.asOf = x.data.meta.asOf = '2027-01-11';
    x.payload.fetchedAt = '2027-01-11T12:00:00.000Z';
    x.payload.transactionWindow = { startDate: '2026-12-20', endDate: x.asOf, complete: true, hasMore: false };
    x.map.savingsLinks.links = [{ ...observerLink('tag', id, occurrenceDate),
      effectiveFrom: '2026-12-20', effectiveThrough }];
    x.payload.transactions = [
      raw({ date: '2026-12-26', amount: '40.00' }),
      raw({ id: 'invented-seasonal-refund', date: '2027-01-10', amount: '-9.00' }),
      raw({ id: 'invented-late-purchase', date: '2027-01-11', amount: '12.00' }),
    ];
    x.payload.transactions.push(nativeRefundGroup(x.payload.transactions.slice(0, 2)));
    const packet = observe(x);
    const tagged = F.savingsLinkTarget.taggedEvidence(x.plan, x.asOf, packet);
    assert.equal(tagged.links[0].effectiveThrough, '2027-01-10');
    assert.deepEqual(tagged.evidence.map(row => row.date), ['2026-12-26', '2027-01-10']);
    const classifications = packet.transactions.filter(tx => !tx.isGroup).map(tx => F.classifyCurrentPeriodTransaction(tx, x.plan, { packet }).kind);
    assert.deepEqual(classifications, ['savings-item', 'savings-item', 'unclassified']);
    const item = F.savingsItemLedger(x.plan, x.asOf, { currentPeriodActuals: packet }).items
      .find(row => row.occurrenceKey === id + '@' + occurrenceDate);
    assert.equal(item.spent.cents, 3100, 'January 10 refund nets against the purchase; January 11 is ordinary spend');
  }
}

{
  for (const kind of ['budget-reserve', 'yearly-bill']) {
    const id = 'invented-reserve';
    const goalRef = { kind, id };
    const editPlan = plan => {
      if (kind === 'budget-reserve') plan.budget.categories.push({ id, class: 'reserve', label: 'Invented reserve',
        planningDate: date, plannedAmount: 250, confidence: 'confirmed' });
      else plan.bills.push({ id, label: 'Invented yearly bill', frequency: 'yearly', month: 11, day: 20, firstDue: date,
        amount: 250, jointCash: false, confidence: 'confirmed' });
      plan.savingsEarmarks.pools[0].goalRefs.push(goalRef);
    };
    const rows = [
      purchase({ ...tag, amount: 29 }), purchase({ ...tag, amount: -4, payee: 'Invented return' }),
      purchase({ ...tag, amount: 35, category: 'Groceries', payee: 'Invented grocery' }),
      purchase({ amount: 13, category: 'Groceries' }), purchase({ amount: 7 }),
    ];
    const result = read(cashWorld(rows, { anchor: true, links: [{ ...link(), goalRef }], editPlan }), [29, -4, 35]);
    const goal = result.pub.rows.find(row => row.key === kind + ':' + id);
    assert.ok(goal, 'the plan publishes the requirement');
    // #1798 (Dot's revised FINISH, #2307 7620471387) supersedes the earlier "no retail tally" reading for these two kinds: the item detail
    // now carries the existing qualified tally (29 - 4 + 35 = 60, the same rows the commitment kind counts). Ordinary Budget ownership below
    // is unchanged, and the plan-close item spending stays undefined (the tally feeds the detail only, never Budget or the close).
    assert.equal(goal.commitmentCost?.taggedSpend?.status, 'known', 'the requirement shows its qualified retail tally');
    assert.equal(goal.commitmentCost.taggedSpend.amount, 60, 'tagged Spent is 29 - 4 + 35');
    assert.equal(JSON.stringify(goal.commitmentCost.taggedSpend.recon.map(row => row.amount)), '[29,-4,35]', 'the counted rows, once each');
    assert.deepEqual([budgetRow(result, 'groceries').spent, budgetRow(result, 'other-spending').spent,
      result.period.plannedPeriodCloseTerms.savingsItemSpending], [48, 36, undefined],
    'ordinary Budget ownership survives the tag');
  }
}

{
  const row = purchase({ ...tag, amount: 81 });
  const fresh = cashWorld([row], { anchor: true, asOf: '2026-10-13' });
  const trimmed = cashWorld([row], { anchor: true, windowStart: '2026-09-19' });
  const pendingIncomplete = cashWorld([row], { anchor: true, pendingCoverage: { complete: false } });
  const older = read(fresh, [81]);
  for (const data of [trimmed, pendingIncomplete]) {
    const result = read(data, []);
    assert.equal(cost(result).taggedSpend.status, 'withheld');
    assert.equal(budgetRow(result, 'other-spending').spent, 81, 'the dated row stays in its ordinary Budget owner');
    assert.equal(result.period.plannedPeriodCloseTerms.savingsItemSpending, undefined);
  }
  const display = F.savingsLinkTarget.taggedDisplay(fresh, older.advice);
  const prior = display.rows.find(row => row.key === 'commitment:trip');
  assert.equal(prior.spend.amount, 81);
  const retainedSavingsSpend = { version: display.version, anchorRevision: display.anchorRevision,
    rows: [{ key: prior.key, members: prior.members, asOf: display.asOf,
      spend: { ...prior.spend, recon: prior.spend.recon.map(({ id, ...entry }) => entry) } }] };
  const retained = { ...trimmed, liveOverlay: { ...trimmed.liveOverlay, retainedSavingsSpend } };
  const result = read(retained, []);
  assert.deepEqual(result.advice, read(trimmed, []).advice, 'the retained display changes no financial publication');
  const goal = result.pub.rows.find(row => row.key === 'commitment:trip');
  const shown = F.savingsLinkTarget.displaySpend(goal, F.budgetAsOf(retained), retained.liveOverlay);
  assert.deepEqual([shown.amount, shown.retainedAsOf, shown.recon[0].id], [81, '2026-10-13', undefined]);
}

{
  const input = taggedCardWorld([
    ['bills', 129, null, 'purchase', { tag_ids: [201], payee: 'Invented market A' }],
    ['card', 35, null, 'purchase', { tag_ids: [201], payee: 'Invented market B' }],
    ['bills', -4, null, 'refund', { tag_ids: [201], payee: 'Invented return' }],
  ]);
  input.payload.transactions.push(nativeRefundGroup(input.payload.transactions.filter(tx => [129, -4].includes(Number(tx.amount)))));
  input.payload.accounts.forEach(account => { account.last_fetch = input.asOf + 'T17:00:00Z'; });
  input.data.debts.push({ id: 'heloc', label: 'Invented HELOC', structure: 'Interest-only revolving - never amortises',
    secured: true, balance: 6000, pending: 0, rate: 4.9, limit: 10000, statementCloseDay: 17 });
  input.data.plan.obligations.push({ ...input.data.plan.obligations[0], id: 'invented-heloc-minimum', debtId: 'heloc',
    label: 'Invented HELOC minimum', amount: 70 });
  input.accountMap.mappings.push({ providerAccountId: '3007', atlasRole: 'heloc', canonical: { collection: 'debts', id: 'heloc' } });
  input.payload.accounts.push({ ...input.payload.accounts[3], id: 3007, name: 'Invented HELOC', subtype: 'line_of_credit',
    balance: 5900, credit_limit: 10000 });
  input.payload.accounts[0].balance -= 100;
  const posted = { date: input.asOf, currency: 'cad', is_pending: false, status: 'reviewed', category_name: 'Payment, Transfer' };
  const receipt = { ...posted, id: 91002, account_id: 3007, amount: -100, payee: 'ZX123 TFR-FR Invented Bills',
    original_name: 'ZX123 TFR-FR Invented Bills' };
  input.payload.transactions.push(
    { ...posted, id: 91001, account_id: 3001, amount: 100, payee: 'ZX123 TFR-TO Invented HELOC',
      original_name: 'ZX123 TFR-TO Invented HELOC', notes: 'card payment: HELOC' },
    receipt,
  );
  const observeInput = source => {
    const data = Live.fromObservation(source).data;
    const result = read(data, [129, 35, -4]);
    const heloc = result.period.stackSummary.credit.lines.find(row => row.id === 'heloc');
    const billsCash = data.plan.startingCash.breakdown.find(row => row.id === 'chequing-a').value;
    assert.notEqual(result.classOf(-100).kind, 'savings-item');
    assert.equal(result.classOf(-4).kind, 'savings-item');
    assert.equal(result.period.plannedPeriodCloseTerms.heldOutflowSpending, 100 - 70,
      'only the payment above the scheduled HELOC minimum is a held outflow');
    return [billsCash, heloc.balance.amount, heloc.paidBack.amount, cost(result).taggedSpend.amount,
      result.period.plannedPeriodCloseTerms.savingsItemSpending, result.period.balanceAfterDeductions, result.period.plannedPeriodClose];
  };
  const tagged = structuredClone(input);
  tagged.payload.transactions.at(-1).tag_ids = [201];
  const ordinary = observeInput(input);
  const retailNet = 129 + 35 - 4;
  // #1804: the tagged retail is paid from the pot, so neither period figure deducts it.
  // #1893: the Travel card's own $25 minimum stays reserved (the pot pays the tagged $35, and no payment has reached that
  // card), beside the HELOC's $100: 1,000 - 150 - 100 - 25. The close is the opening plus that remainder.
  const periodRemainder = 1000 - 150 - 100 - 25;
  const billsClose = 500 + periodRemainder;
  assert.deepEqual(ordinary, [500 - 129 + 4 - 100, 6000 - 100, 100, retailNet, undefined, periodRemainder, billsClose]);
  assert.deepEqual(observeInput(tagged), ordinary, 'a redundant HELOC receiving tag changes neither cash nor repayment nor actual retail spending');
}

console.log('Savings tag spending routes once through Budget and the cash close, while the card and Savings evidence retain their authorities.');
