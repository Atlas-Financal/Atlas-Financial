'use strict';
// Credit stack, owner rule (Dale, 2026-12-10, #821 7573481997; Dot's FINISH on #2307): the combined paid back / spent line sums the
// fed cards whose spending is observed, the same roster on both sides. A fed card whose own period spending is a PROVED zero has
// nothing this period that a payment could have repaid, so its paid back is 0 (never surer than estimated) even when another
// card's payment is unconfirmed; before this, that card's paid back stayed unavailable and withheld the whole head while its own
// row already showed its Minimum. Held, missing or unproved spending is untouched. Invented data only.

// Credit stack, Dale 2026-12-09 (Grok Bot's ledger answer, rule 17; Dot's FINISH on #2307): the stack measures card
// spending not yet paid back. A card with known spending and no paying-side debit publishes a KNOWN ZERO repaid
// (estimated: never surer than the paying-side total, which only says "no confirmed payment") only when the period's
// payment evidence is complete AND every outgoing Bills debit in the window, posted or pending, whatever its category, is
// accounted for: an authoritative card note assigns it to another card, or Lunch Money marks it reviewed (the observer's
// literal savingsSpendReviewUncertain === false; a missing bit is not reviewed). Reviewed is not repayment proof. Invented
// data only: a 40 purchase, debits of 12 and 20.
const assert = require('node:assert/strict');
const Live = require('../../scripts/live-plan');
const { loadStackPage } = require('../lib/budget-page-harness');
const identity = { rules: [], billPaymentPayees: [] };
const registry = require.resolve('../../docs/connectivity/transaction-identity.json');
const worldPath = require.resolve('../fixtures/card-coverage-aggregate-world');
const backfill = require.resolve('../fixtures/card-backfill-data');
const DAY = '2026-10-06';
const purchase = ['card', 40, '2026-10-03', 'purchase'];
const named = { payee: 'AB123 TFR-TO C/C', original_name: 'AB123 TFR-TO C/C', category_name: 'Transfer', notes: 'card payment: Travel Visa' };
const unnamed = { payee: 'AB123 TFR-TO C/C', original_name: 'AB123 TFR-TO C/C', category_name: 'Transfer' };
const grocer = { payee: 'Corner Grocer', original_name: 'Corner Grocer', category_name: 'Groceries' };
const receipt = { payee: 'PAYMENT - THANK YOU', original_name: 'PAYMENT - THANK YOU', category_name: 'Transfer' };
const unreviewed = { status: 'cleared' };
const pending = { is_pending: true, status: 'pending' };
function loadWorld() {
  const modules = [registry, backfill, worldPath];
  const prior = modules.map(id => require.cache[id]);
  require.cache[registry] = { id: registry, loaded: true, exports: identity };
  try { return require(worldPath).world; }
  finally {
    modules.forEach((id, i) => { if (prior[i]) require.cache[id] = prior[i]; else delete require.cache[id]; });
  }
}
// linked: the observation carries a savings-link block, so the real observer emits the reviewed bit on every row (reviewed
// rows false, unreviewed true). An unlinked observation emits no bit at all.
async function read(world, rows, extra = {}) {
  const { linked = true, mutate, proofs, card = 'travelvisa', ...worldOptions } = extra;
  const input = world(rows, { asOf: DAY, minimumDate: worldOptions.minimumDate || '2026-09-25', identity, ...worldOptions, edit(candidate) {
    if (!worldOptions.minimumDate) candidate.data.plan.obligations.length = 0;
    if (linked) candidate.accountMap.savingsLinks = { version: 3, anchorRevision: 1, links: [{ categoryId: 'invented-category',
      goalRef: { kind: 'commitment', id: 'near' }, occurrenceDate: '2026-10-21', effectiveFrom: '2026-10-02', effectiveThrough: '2026-10-31' }] };
    if (mutate) mutate(candidate);
    for (const account of candidate.payload.accounts)
      account.last_fetch = account.plaid_last_successful_update = account.updated_at = account.balance_last_update = DAY + 'T17:00:00Z';
  } });
  if (proofs) input.provedPayerReceipts = proofs;
  const { data } = Live.fromObservation(input);
  const page = await loadStackPage({ data });
  assert.equal(page.status(), 'rendered');
  const view = page.context().recommendation.payPeriodViews.find(row => row.role === 'active');
  const line = view.stackSummary.credit.lines.find(row => row.id === card);
  assert.ok(line, 'the Credit stack lists the card');
  return line;
}

const { spawnSync } = require('node:child_process');
const path = require('node:path');
const Cards = require('../../public/forecast-card-period');
const fig = (amount, trust = 'estimated', reasons = []) => ({ amount, trust, reasons });
const unavailable = fig(null, 'unavailable', ['current-purchase-allocation-unavailable']);

// The exact head shape: fed A and B each with a complete estimated pair; fed C proved zero (its paid back as the page publishes it);
// two no-feed cards; a credit line.
function headFor(c) {
  const base = { paidBack: fig(0), target: fig(0), targetCovered: { value: false, trust: 'calculated', reasons: [] }, minimum: fig(10) };
  const lines = [
    { ...base, id: 'a', spent: fig(50), currentPurchaseRepayment: fig(0) },
    { ...base, id: 'b', spent: fig(30), currentPurchaseRepayment: fig(0) },
    { ...base, id: 'c', spent: c.spent, currentPurchaseRepayment: c.currentPurchaseRepayment },
    { ...base, id: 'd', noFeed: true, spent: fig(null, 'unavailable', ['account-transaction-evidence-unavailable']), currentPurchaseRepayment: unavailable },
    { ...base, id: 'e', noFeed: true, spent: fig(null, 'unavailable', ['account-transaction-evidence-unavailable']), currentPurchaseRepayment: unavailable },
    { ...base, id: 'heloc', spent: fig(null, 'unavailable', ['not-a-spend-card']), currentPurchaseRepayment: unavailable }];
  return Cards.creditHeadTotals(lines, []);
}
const unconfirmedDebit = ['bills', 20, '2026-10-04', 'cash', { ...unnamed, ...unreviewed }];
async function scenarios() {
  const world = loadWorld();
  const take = rows => read(world, rows, { twoCards: false });
  return {
    quiet: await take([]),
    quietUnconfirmed: await take([unconfirmedDebit]),
    quietNamedElsewhere: await take([['bills', 20, '2026-10-04', 'cash', { ...named, notes: 'card payment: MBNA', status: 'cleared' }]]),
    spendingUnconfirmed: await take([purchase, unconfirmedDebit]),
  };
}
const summary = s => Object.fromEntries(Object.entries(s).map(([k, v]) => [k, [v.spent.amount, v.spent.trust, v.currentPurchaseRepayment.amount, v.currentPurchaseRepayment.trust]]));
async function shapes() { return summary(await scenarios()); }

async function proveProvedZeroSpendRepaidZero() {
  const s = await scenarios();
  // (1) The served card, proved zero spending, with another debit that is unconfirmed: paid back is a known 0 at estimated, never surer.
  const zero = line => assert.deepEqual([line.spent.amount, line.spent.trust, line.currentPurchaseRepayment.amount, line.currentPurchaseRepayment.trust,
    [...line.currentPurchaseRepayment.reasons]], [0, 'calculated', 0, 'estimated', []]);
  zero(s.quiet); zero(s.quietUnconfirmed); zero(s.quietNamedElsewhere);
  // (2) The combined head in the exact live shape, with C exactly as the page published it, reads 0 paid back / the observed spend.
  const head = headFor(s.quietUnconfirmed);
  assert.deepEqual([head.currentSpent.amount, head.currentRepaid.amount], [80, 0], 'paid back / spent across the fed cards');
  assert.equal(head.currentRepaid.trust, 'estimated');
  // (3) Control: a card with REAL spending and an unconfirmed payment still publishes an unavailable paid back, so it still withholds the head.
  const spending = s.spendingUnconfirmed;
  assert.ok(spending.spent.amount > 0);
  assert.deepEqual([spending.currentPurchaseRepayment.amount, spending.currentPurchaseRepayment.trust], [null, 'unavailable']);
  const withheld = headFor(spending);
  assert.deepEqual([withheld.currentSpent.amount, withheld.currentRepaid.amount], [null, null], 'such a card still withholds the head, whole');
  // (4) Held, missing or unproved spending is untouched and still withholds the head.
  for (const spent of [fig(null, 'unavailable', ['account-transaction-evidence-unavailable']), fig(null, 'unavailable', ['balance-unavailable']),
    fig(0, 'unavailable', ['account-date-evidence-unavailable']), fig(0, 'calculated', ['held-for-confirmation'])]) {
    const out = headFor({ spent, currentPurchaseRepayment: unavailable });
    assert.deepEqual([out.currentSpent.amount, out.currentRepaid.amount], [null, null], JSON.stringify(spent) + ': the head stays withheld');
  }
  // (5) Mutants: the guard removed, and the cap removed, must each change a served figure.
  const baseline = JSON.stringify(await shapes());
  const mutants = {
    'proved-zero rule removed': ["cents(spent.amount) === 0 && spent.trust !== 'unavailable'", 'false'],
    'any known spend treated as proved zero': ["cents(spent.amount) === 0 && spent.trust !== 'unavailable'", "cents(spent.amount) !== null && spent.trust !== 'unavailable'"],
    // The spent reasons guard is defence in depth: a published spent of 0 never carries reasons (a held figure is withheld whole), so removing it is not observable on a served page.
    'trust not capped at estimated': ["weakest(spent.trust, 'estimated'), reasons: [] };", "spent.trust, reasons: [] };"],
  };
  for (const [name, [from, to]] of Object.entries(mutants)) {
    const ran = mutantRun(from, to);
    assert.equal(typeof ran, 'object', 'MUTANT ' + name + ' ran: ' + ran);
    const got = JSON.stringify(ran);
    assert.notEqual(got, baseline, 'MUTANT ' + name + ' is caught');
  }
}
function mutantRun(from, to) {
  const target = path.resolve(__dirname, '..', '..', 'public', 'forecast-card-period.js');
  const code = `
    const Module = require('node:module'), fs = require('node:fs');
    const target = ${JSON.stringify(target)}, from = ${JSON.stringify(from)}, to = ${JSON.stringify(to)};
    const original = Module._extensions['.js'], read = fs.readFileSync;
    const mutate = text => { const next = text.replace(from, () => to); if (next === text) throw new Error('mutant did not apply'); return next; };
    // The served page loads public files by reading them, so the same rewrite applies to that read.
    fs.readFileSync = function (file, ...rest) { const out = read.call(this, file, ...rest); return file === target && typeof out === 'string' ? mutate(out) : out; };
    Module._extensions['.js'] = function (m, file) {
      if (file === target) { return m._compile(mutate(read.call(fs, file, 'utf8')), file); }
      return original(m, file);
    };
    require(${JSON.stringify(__filename)}).shapes().then(v => process.stdout.write(JSON.stringify(v)));`;
  const res = spawnSync(process.execPath, ['-e', code], { encoding: 'utf8', cwd: path.resolve(__dirname, '..', '..') });
  return res.status === 0 ? JSON.parse(res.stdout) : 'CRASH: ' + res.stderr.split('\n').find(line => /Error/.test(line));
}
module.exports = { proveProvedZeroSpendRepaidZero, shapes };
if (require.main === module) proveProvedZeroSpendRepaidZero().then(() => console.log('PASS'), e => { console.error(e); process.exit(1); });
