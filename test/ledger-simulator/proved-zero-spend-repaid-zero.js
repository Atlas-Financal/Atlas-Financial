'use strict';
// Credit stack, owner rule (Dale, 2026-12-10, #821 7573481997; Dot's FINISH #2307 7578389330): the combined paid back / spent line sums
// the fed cards whose spending is observed, the same roster on both sides. A current, fed, non-held card whose own spending is
// INDEPENDENTLY proved zero (calculated or verified, no reasons) has nothing this period a payment could have repaid, so only the combined
// line reads its contribution as 0 (at most estimated). The card's own paid-back figure stays as published (unavailable), its Minimum row is
// unchanged, and nothing else reads the zero. Held, missing, estimated, reason-bearing or retained spending, an unidentified reversal, a
// named card hold and an empty roster still withhold the head. Invented data only.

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

// The exact head shape: fed A and B (A has a nonzero repayment, so the aggregate cannot be hardcoded); fed C proved zero, with its paid back as
// the page publishes it (unavailable); two no-feed cards; a credit line.
function headFor(c, { reversal = false, roster = ['a', 'b', 'c', 'd', 'e', 'heloc'] } = {}) {
  const base = { paidBack: fig(0), target: fig(0), targetCovered: { value: false, trust: 'calculated', reasons: [] }, minimum: fig(10) };
  const all = {
    a: { ...base, id: 'a', spent: fig(50, 'calculated'), currentPurchaseRepayment: fig(12, 'calculated') },
    b: { ...base, id: 'b', spent: fig(30, 'calculated'), currentPurchaseRepayment: fig(0, 'calculated') },
    c: { ...base, id: 'c', ...c },
    d: { ...base, id: 'd', noFeed: true, spent: fig(null, 'unavailable', ['account-transaction-evidence-unavailable']), currentPurchaseRepayment: unavailable },
    e: { ...base, id: 'e', noFeed: true, spent: fig(null, 'unavailable', ['account-transaction-evidence-unavailable']), currentPurchaseRepayment: unavailable },
    heloc: { ...base, id: 'heloc', spent: fig(null, 'unavailable', ['not-a-spend-card']), currentPurchaseRepayment: unavailable } };
  return Cards.creditHeadTotals(roster.map(id => all[id]), reversal ? [{ amount: -5, reason: 'payment-direction-unresolved' }] : []);
}
const unconfirmedDebit = ['bills', 20, '2026-10-04', 'cash', { ...unnamed, ...unreviewed }];
async function scenarios() {
  const world = loadWorld();
  const take = rows => read(world, rows, { twoCards: false });
  return {
    quiet: await take([]),
    quietUnconfirmed: await take([unconfirmedDebit]),
    spendingUnconfirmed: await take([purchase, unconfirmedDebit]),
  };
}
const published = line => [line.spent.amount, line.spent.trust, line.currentPurchaseRepayment.amount, line.currentPurchaseRepayment.trust];
const headOf = out => [out.currentSpent.amount, out.currentRepaid.amount, out.currentRepaid.trust];
async function shapes() {
  const s = await scenarios();
  return { lines: Object.fromEntries(Object.entries(s).map(([k, v]) => [k, published(v)])),
    zero: headOf(headFor(s.quietUnconfirmed)), spending: headOf(headFor(s.spendingUnconfirmed)),
    provedZero: headOf(headFor({ spent: fig(0, 'calculated'), currentPurchaseRepayment: unavailable })),
    // The page lines no longer reach an unavailable repayment beside an unnamed debit (3.1-3), so the positive-spend withhold is served by its synthetic shape.
    positiveSpend: headOf(headFor({ spent: fig(40, 'calculated'), currentPurchaseRepayment: unavailable })),
    estimatedZero: headOf(headFor({ spent: fig(0, 'estimated'), currentPurchaseRepayment: unavailable })),
    held: headOf(headFor({ spent: fig(0, 'calculated'), currentPurchaseRepayment: unavailable, cardActivityHold: true })) };
}

async function proveProvedZeroSpendRepaidZero() {
  const s = await scenarios();
  // (1) The card's OWN paid back stays as published: with another debit unconfirmed it is unavailable (the old per-card expectation), its row is
  // unchanged (Minimum, no pair), and no new zero reaches a row, sheet or any other consumer.
  // 3.1-3 and CORE1-r3 ruling (i): the unnamed 20 debit sits on no card, so the card reads spent 0 and its known zero repaid
  // (estimated, no reasons); the old 'unavailable' for an unresolved debit is superseded (same reading as card-no-payment-known-zero-repaid.js).
  assert.deepEqual([s.quietUnconfirmed.spent.amount, s.quietUnconfirmed.spent.trust, s.quietUnconfirmed.currentPurchaseRepayment.amount,
    s.quietUnconfirmed.currentPurchaseRepayment.trust, [...s.quietUnconfirmed.currentPurchaseRepayment.reasons]], [0, 'calculated', 0, 'estimated', []],
    'the card paid back figure: a known zero beside a payment that names no card');
  assert.deepEqual([s.quiet.currentPurchaseRepayment.amount, s.quiet.currentPurchaseRepayment.trust], [0, 'estimated'], 'the existing quiet-card zero is untouched');
  // (2) The combined head in the exact live shape, with C exactly as the page published it: paid back 12 (the eligible positive-spend card's own
  // repayment) over spent 80, at most estimated. Red on main: both sides withheld.
  const head = headFor(s.quietUnconfirmed);
  assert.deepEqual([head.currentSpent.amount, head.currentRepaid.amount], [80, 12], 'paid back / spent across the fed cards');
  // The proved-zero rule itself (a card whose spend is proved zero and whose own repayment is unavailable) is kept on its synthetic shape.
  const provedZero = headFor({ spent: fig(0, 'calculated'), currentPurchaseRepayment: unavailable });
  assert.deepEqual([provedZero.currentSpent.amount, provedZero.currentRepaid.amount, provedZero.currentRepaid.trust], [80, 12, 'estimated'], 'proved zero spend with an unavailable repayment still reads 0 in the head');
  assert.equal(head.currentRepaid.trust, 'estimated');
  assert.equal(head.currentSpent.trust === 'unavailable', false);
  // (3) Controls that still withhold the head, whole on both sides.
  const withheld = (label, out) => assert.deepEqual([out.currentSpent.amount, out.currentRepaid.amount], [null, null], label + ': the head stays withheld');
  // With the unnamed debit on no card, the page line itself now reads spent 40 and repaid 0 (estimated): no withhold; the synthetic incomplete pair below keeps the control.
  assert.deepEqual(published(s.spendingUnconfirmed), [40, 'calculated', 0, 'estimated'], 'a card with real spending beside an unnamed debit reads its known zero');
  assert.deepEqual([headFor(s.spendingUnconfirmed).currentSpent.amount, headFor(s.spendingUnconfirmed).currentRepaid.amount], [120, 12], 'and the head counts it');
  withheld('missing spending', headFor({ spent: fig(null, 'unavailable', ['account-transaction-evidence-unavailable']), currentPurchaseRepayment: unavailable }));
  withheld('estimated zero spending', headFor({ spent: fig(0, 'estimated'), currentPurchaseRepayment: unavailable }));
  withheld('zero spending with a reason', headFor({ spent: fig(0, 'calculated', ['account-date-evidence-unavailable']), currentPurchaseRepayment: unavailable }));
  withheld('a named card hold', headFor({ spent: fig(0, 'calculated'), currentPurchaseRepayment: unavailable, cardActivityHold: true }));
  withheld('a retained line (held)', headFor({ spent: fig(0, 'calculated'), currentPurchaseRepayment: fig(null, 'unavailable', ['card-activity-hold']), cardActivityHold: true }));
  withheld('a generic held amount, not the plain allocation gap', headFor({ spent: fig(0, 'calculated'), currentPurchaseRepayment: fig(null, 'unavailable', ['payment-direction-unresolved']) }));
  // 3.3 item 2 a card credit of unknown purpose is ignored until identified: an unidentified reversal no longer withholds
  // the heading's display totals (forecast-card-period.js creditHeadTotals comment, CORE1-r4); the head reads exactly what it reads without it.
  const reversed = headFor({ spent: fig(0, 'calculated'), currentPurchaseRepayment: unavailable }, { reversal: true });
  assert.deepEqual([reversed.currentSpent.amount, reversed.currentRepaid.amount, reversed.currentRepaid.trust], [80, 12, 'estimated'], 'an independent unidentified reversal is ignored by the head');
  // An incomplete positive-spend pair: a card that spent but whose paid back is unavailable.
  withheld('an incomplete positive-spend pair', headFor({ spent: fig(40), currentPurchaseRepayment: unavailable }));
  withheld('a calculated positive-spend pair with an unavailable repayment', headFor({ spent: fig(40, 'calculated'), currentPurchaseRepayment: unavailable }));
  // An empty eligible roster stays unpublished: only no-feed cards and the credit line.
  const empty = headFor({ spent: fig(0, 'calculated'), currentPurchaseRepayment: unavailable }, { roster: ['d', 'e', 'heloc'] });
  assert.deepEqual([empty.currentSpent.amount, empty.currentRepaid.amount], [null, null], 'nobody eligible: unpublished');
  // (4) Mutants against the combined-head rule, each must change a served figure or a control.
  const baseline = JSON.stringify(await shapes());
  const mutants = {
    'proved-zero rule removed': ["const provedZeroSpend = line => cents(line.spent?.amount) === 0", "const provedZeroSpend = line => false && cents(line.spent?.amount) === 0"],
    'any known spend treated as zero': ["const provedZeroSpend = line => cents(line.spent?.amount) === 0", "const provedZeroSpend = line => cents(line.spent?.amount) !== null"],
    'estimated spend accepted': ["['calculated', 'verified'].includes(line.spent.trust)", "['calculated', 'verified', 'estimated'].includes(line.spent.trust)"],
    'trust not capped at estimated': ["trust: weakest(line.spent.trust, 'estimated') }", "trust: line.spent.trust }"],
    'zero replaces a real repayment': ["const repaidOf = line => cents(line.currentPurchaseRepayment?.amount) !== null", "const repaidOf = line => false"],
  };
  for (const [name, [from, to]] of Object.entries(mutants)) {
    const ran = mutantRun(from, to);
    assert.equal(typeof ran, 'object', 'MUTANT ' + name + ' ran: ' + ran);
    assert.notEqual(JSON.stringify(ran), baseline, 'MUTANT ' + name + ' is caught');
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
