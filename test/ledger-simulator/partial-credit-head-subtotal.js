'use strict';
// Credit stack, partial combined line (owner, Dale, 2026-12-11, #821 7636553906; Dot's FINISH #2307 7636657465): when the head's repaid /
// spent pair is withheld because some listed cards lack a figure, Forecast publishes a display-only subtotal over the cards that have a
// fresh, complete pair (one roster, both sides) and the Credit head prints that pair with the visible note "Subtotal for {the cards}".
// A subtotal is never a total: no all-paid cue, no bar, the canonical head figures stay withheld, and a held, retained, incomplete,
// disputed-destination or unresolved-return case prints the existing dash and no note. Invented data only (cards by letter in unit shapes).
const assert = require('node:assert/strict');
const Live = require('../../scripts/live-plan');
const { loadStackPage } = require('../lib/budget-page-harness');
const identity = { rules: [], billPaymentPayees: [] };
const registry = require.resolve('../../docs/connectivity/transaction-identity.json');
const worldPath = require.resolve('../fixtures/card-coverage-aggregate-world');
const backfill = require.resolve('../fixtures/card-backfill-data');
const DAY = '2026-10-06';
function loadWorld() {
  const modules = [registry, backfill, worldPath];
  const prior = modules.map(id => require.cache[id]);
  require.cache[registry] = { id: registry, loaded: true, exports: identity };
  try { return require(worldPath).world; }
  finally { modules.forEach((id, i) => { if (prior[i]) require.cache[id] = prior[i]; else delete require.cache[id]; }); }
}
async function serve(rows, extra = {}) {
  const world = loadWorld();
  const input = world(rows, { asOf: DAY, minimumDate: '2026-09-25', identity, ...extra, edit(candidate) {
    candidate.data.plan.obligations.length = 0;
    for (const account of candidate.payload.accounts)
      account.last_fetch = account.plaid_last_successful_update = account.updated_at = account.balance_last_update = DAY + 'T17:00:00Z';
    if (extra.mutate) extra.mutate(candidate);
  } });
  const { data } = Live.fromObservation(input);
  const page = await loadStackPage({ data });
  assert.equal(page.status(), 'rendered');
  const view = page.context().recommendation.payPeriodViews.find(row => row.role === 'active');
  return { page, view, totals: view.stackSummary.credit.totals, lines: view.stackSummary.credit.lines, html: page.blockHtml('credit') };
}

const { spawnSync } = require('node:child_process');
const path = require('node:path');
const Cards = require('../../public/forecast-card-period');
const fig = (amount, trust = 'calculated', reasons = []) => ({ amount, trust, reasons });
const unnamed = { payee: 'AB123 TFR-TO C/C', original_name: 'AB123 TFR-TO C/C', category_name: 'Transfer', status: 'cleared' };
const purchase = ['card', 40, '2026-10-03', 'purchase'];
const unavailable = fig(null, 'unavailable', ['current-purchase-allocation-unavailable']);
// Unit shapes: fed A and B with complete pairs; C varies.
function lineOf(id, spent, repaid, extra = {}) {
  return { id, paidBack: fig(0), target: fig(0), targetCovered: { value: false, trust: 'calculated', reasons: [] }, minimum: fig(10),
    spent, currentPurchaseRepayment: repaid, ...extra };
}
const A = lineOf('a', fig(50), fig(12));
const B = lineOf('b', fig(30), fig(0));
const subOf = (lines, reversal = false) => Cards.creditHeadTotals(lines, reversal ? [{ amount: -5, reason: 'payment-direction-unresolved' }] : []);
const shown = html => ({
  note: (/data-stack-credit-subtotal>([^<]*)</.exec(html) || [])[1] || null,
  pair: (/data-stack-credit-total[^>]*>([\s\S]*?)<\/span><span class="stack-credit-subtotal"|data-stack-credit-total[^>]*>([\s\S]*?)<\/span><\/span><span class="stack-credit-go"/.exec(html) || []).slice(1).find(Boolean) || null,
  green: /is-good/.test(html), bar: (/<span class="stack-credit-bar"[^>]*><i style="width:([\d.]+)%/.exec(html) || [])[1] || null });
const text = html => (html || '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();

// A card-local hold beside an unaffected, fresh peer (the production display-scope input, as in card-held-budget-spent.js): the held card is
// excluded and the peer's own published pair survives. A shared hold (an unpaired Bills debit) invalidates every pair: dash, no note.
const Forecast = require('../../public/forecast');
const heldPending = { is_pending: true, status: 'pending' };
const nativeGroup = (account, key, value) => [
  [account, value, null, 'purchase', { ...heldPending, plaid_metadata: { transaction_id: 'invented-' + key + '-authorization' } }],
  ...[1, 2].map(i => [account, value + i, null, 'purchase', { plaid_metadata: { transaction_id: 'invented-' + key + '-posted-' + i,
    pending_transaction_id: 'invented-' + key + '-authorization' } }]),
];
async function serveHeld(rows, { shared = false } = {}) {
  const world = loadWorld();
  const input = world(rows, { asOf: '2026-09-20', twoCards: true, identity, edit(f) {
    f.data.plan.budget.categories.push({ id: 'restaurants', label: 'Restaurants', class: 'discretionary', plannedPayday: 75, plannedWeekly: 35, confidence: 'confirmed', from: ['Restaurants'] });
    f.data.debts.push({ ...f.data.debts[0], id: 'triangle', label: 'Independent invented card', balance: 220, rate: 0, limit: 1000 });
    f.accountMap.mappings.push({ providerAccountId: '3007', canonical: { collection: 'debts', id: 'triangle' }, atlasRole: 'revolving-credit' });
    f.payload.accounts.push({ ...f.payload.accounts[3], id: 3007, name: 'Independent invented card', balance: 220 });
    f.payload.transactions.push({ id: 7770001, account_id: 3007, date: '2026-09-19', amount: 8, payee: 'Invented transit', category_name: 'Groceries', currency: 'cad', is_pending: false, status: 'reviewed' });
    f.payload.tags = []; f.payload.categories = []; f.payload.pendingCoverage.truncated = false;
    f.payload.accounts[0].balance = 623;
    f.payload.accounts[3].balance = 400 + rows.filter(r => r[0] === 'card' && !r[4]?.is_pending).reduce((a, r) => a + r[1], 0);
    f.payload.accounts[4].balance = 160 + rows.filter(r => r[0] === 'card2' && !r[4]?.is_pending).reduce((a, r) => a + r[1], 0);
    for (const i of [3, 4]) f.payload.accounts[i].balance_last_update = '2026-09-17T17:00:00Z';
    f.payload.accounts.forEach(a => { a.last_fetch = f.asOf + 'T17:00:00Z'; });
    f.payload.transactions.push({ id: 7770003, account_id: 3002, date: f.asOf, amount: 12, payee: 'Invented diner', category_name: 'Restaurants', currency: 'cad', is_pending: false, status: 'reviewed' });
  } });
  const { data } = Live.fromObservation(input);
  data.liveOverlay.scopedCardRefresh = true;
  const page = await loadStackPage({ data, periods: { monthly: [] } });
  assert.equal(page.status(), 'rendered');
  const view = page.context().recommendation.payPeriodViews.find(row => row.role === 'active');
  const totals = view.stackSummary.credit.totals;
  return { sub: totals.currentSubtotal, spent: totals.currentSpent.amount, repaid: totals.currentRepaid.amount,
    heldIds: view.stackSummary.credit.lines.filter(l => l.cardActivityHold === true).map(l => l.id), ...shown(page.blockHtml('credit')), text: text(shown(page.blockHtml('credit')).pair) };
}

async function shapes() {
  const partial = await serve([purchase], {});
  const zero = await serve([], {});
  const two = await serve([purchase], { twoCards: true });
  const disputed = await serve([purchase, ['bills', 20, '2026-10-04', 'cash', unnamed]], {});
  const out = {};
  for (const [name, r] of Object.entries({ partial, zero, two, disputed }))
    out[name] = { sub: r.totals.currentSubtotal, spent: r.totals.currentSpent.amount, repaid: r.totals.currentRepaid.amount, ...shown(r.html), text: text(shown(r.html).pair) };
  out.local = await serveHeld([...nativeGroup('card', 'one', 40), ['card2', 21, null, 'purchase']]);
  out.shared = await serveHeld([['card', 60, null, 'purchase'], ['weekly', -20, null, 'cash']]);
  out.unit = {
    partial: subOf([A, B, lineOf('c', fig(null, 'unavailable', ['x']), unavailable)]).currentSubtotal,
    complete: subOf([A, B]).currentSubtotal,
    held: subOf([A, lineOf('c', fig(5), fig(0), { cardActivityHold: true }), lineOf('d', fig(null, 'unavailable', ['x']), unavailable)]).currentSubtotal,
    retained: subOf([A, lineOf('c', fig(7), fig(0), { activityObservedAt: '2026-10-05' }), lineOf('d', fig(null, 'unavailable', ['x']), unavailable)]).currentSubtotal,
    reversal: subOf([A, lineOf('c', fig(null, 'unavailable', ['x']), unavailable)], true).currentSubtotal,
    empty: subOf([lineOf('c', fig(null, 'unavailable', ['x']), unavailable)]).currentSubtotal,
    onlyHeloc: subOf([lineOf('heloc', fig(null, 'unavailable', ['not-a-spend-card']), unavailable)]).currentSubtotal,
    incompletePair: subOf([A, lineOf('c', fig(40), unavailable)]).currentSubtotal,
    mixedTrust: subOf([A, lineOf('c', fig(10, 'estimated'), fig(0, 'estimated')), lineOf('d', fig(null, 'unavailable', ['x']), unavailable)]).currentSubtotal };
  return out;
}

async function provePartialCreditHeadSubtotal() {
  // A quiet peer's subtotal cannot conceal another card's proved charges.
  // Missing past activity and unsupported future minimums are not zero.
  const demo = require('../fixtures/figures-inputs/stack-card-summary.json');
  assert.ok(demo.invented);
  const served = await loadStackPage({ data: demo.data, periods: demo.periods });
  const periods = served.context().recommendation.payPeriodViews;
  const current = periods.findIndex(v => v.role === 'active');
  const visible = block => served.blockHtml(block).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
  const credit = visible('credit');
  assert.match(credit, /Some repayments are unknown/);
  assert.match(credit, /Cash Back .*?\/ \$114/);
  assert.doesNotMatch(served.blockHtml('credit').split('</button>')[0], /Cash Back|Travel|Partial/);
  const lines = periods[current].stackSummary.credit.lines;
  const emerald = lines.find(row => row.id === 'tdcc'), loan = lines.find(row => row.id === 'heloc');
  assert.equal(emerald.spent.amount, 0);
  assert.ok(emerald.minimum.reasons.includes('no-minimum-due-in-period'));
  const quiet = served.blockHtml('credit').match(/data-stack-sheet="card:tdcc">([\s\S]*?)<\/button>/)[1];
  assert.equal(text(quiet), 'Emerald $1,100');
  assert.match(quiet, /<span class="stack-credit-fig stack-n"><\/span>/, 'the balance stays visible beside an empty figure');
  assert.ok(loan.paidBack.reasons.includes('paid-unavailable-counted-as-zero'));
  assert.match(credit, /HELOC —/, 'a placeholder zero still reads as unknown');
  assert.doesNotMatch(credit, /\$0 \/ \$0/);
  served.selectPeriod(periods[current - 1].start);
  assert.match(visible('waterfall'), /Budget —/);
  assert.match(visible('cards'), /Budget spent \/ budget —/);
  served.selectPeriod(periods[current + 1].start);
  assert.match(visible('waterfall'), /Credit \$0/);
  assert.doesNotMatch(visible('credit'), /HELOC \$0/);
  const s = await shapes();
  // (1) Partial: the head figures stay withheld whole, and the head prints the subtotal pair with the visible note, plain ink, no bar, no all-paid cue.
  assert.deepEqual([s.partial.spent, s.partial.repaid], [null, null], 'the canonical head figures stay withheld');
  assert.deepEqual(JSON.parse(JSON.stringify(s.partial.sub)), { ids: ['travelvisa'], spent: { amount: 40, trust: 'calculated' }, repaid: { amount: 0, trust: 'estimated' } });
  assert.equal(s.partial.note, 'Subtotal for Invented travelvisa', 'the note names the included card by its on-screen label');
  assert.equal(s.partial.text, '$0 / $40 Subtotal');
  assert.equal(s.partial.green, false, 'no all-paid cue on a subtotal');
  assert.equal(s.partial.bar, '0', 'no bar fill on a subtotal');
  // Two cards on the roster, in order.
  assert.equal(s.two.note, 'Subtotal for Invented travelvisa, Invented mbna');
  assert.equal(s.two.text, '$0 / $40 Subtotal');
  // A verified quiet card cannot make the whole list look paid.
  assert.equal(s.zero.text, '— / —');
  assert.equal(s.zero.note, 'Some repayments are unknown');
  assert.equal(s.zero.green, false);
  // (3) Disputed destination: an unnamed Bills debit leaves the card's repaid unavailable, so no pair is eligible: the dash and no note.
  assert.equal(s.disputed.sub, null);
  assert.equal(s.disputed.note, null);
  assert.equal(s.disputed.text, '— / —');
  // (3b) A card-local hold beside an unaffected fresh peer: the peer-only subtotal survives (never the held card), the canonical head stays withheld.
  assert.equal(JSON.stringify(s.local.heldIds), '["travelvisa"]');
  assert.deepEqual(JSON.parse(JSON.stringify(s.local.sub)), { ids: ['triangle'], spent: { amount: 8, trust: 'calculated' }, repaid: { amount: 0, trust: 'estimated' } });
  assert.deepEqual([s.local.spent, s.local.repaid], [null, null]);
  assert.equal(s.local.note, 'Subtotal for Independent invented card');
  assert.equal(s.local.green, false);
  // A shared hold invalidates every pair: the dash and no note.
  assert.equal(s.shared.sub, null);
  assert.equal(s.shared.note, null);
  assert.equal(s.shared.text, '— / —');
  // (4) Forecast-side controls over one roster.
  assert.deepEqual(JSON.parse(JSON.stringify(s.unit.partial)), { ids: ['a', 'b'], spent: { amount: 80, trust: 'calculated' }, repaid: { amount: 12, trust: 'calculated' } });
  assert.equal(s.unit.complete, null, 'a complete head carries no subtotal');
  assert.equal(subOf([A, B]).currentSpent.amount, 80, 'the complete head is unchanged');
  assert.deepEqual(s.unit.held && s.unit.held.ids, ['a'], 'a held card never joins, even with a complete pair');
  assert.equal(s.unit.retained && s.unit.retained.ids.join(), 'a', 'a retained line never joins a fresh roster');
  assert.equal(s.unit.reversal, null, 'an unresolved return withholds the subtotal');
  assert.equal(s.unit.empty, null);
  assert.equal(s.unit.onlyHeloc, null);
  assert.deepEqual(s.unit.incompletePair && s.unit.incompletePair.ids, ['a'], 'an incomplete pair is excluded from the roster');
  assert.equal(s.unit.mixedTrust.spent.trust, 'estimated', 'trust is the weakest over the included cards only');
  // (5) Mutants against the subtotal rule: each must change a served figure or a control.
  const baseline = JSON.stringify(s);
  const mutants = {
    'held card joins': ["&& line.cardActivityHold !== true && !line.activityObservedAt", "&& !line.activityObservedAt"],
    'retained line joins': ["&& line.cardActivityHold !== true && !line.activityObservedAt", "&& line.cardActivityHold !== true"],
    'published on a complete head': ["out.currentSubtotal = (missing.length || partialOnly) && subtotalCards.length", "out.currentSubtotal = subtotalCards.length"],
    'published under an unresolved return': ["subtotalCards.length && !reversalHeld", "subtotalCards.length"],
    'local hold erases the peer subtotal': ['public/forecast-page-publication.js', "sharedHold ? null : CardPeriodMovement.creditHeadTotals(scopedLines, credit.unconfirmedPayments).currentSubtotal", "null"],
    'repaid summed from the wrong side': ["amount: subtotalCards.reduce((sum, line) => sum + cents(repaidOf(line).amount), 0) / 100", "amount: subtotalCards.reduce((sum, line) => sum + cents(line.spent.amount), 0) / 100"],
  };
  for (const [name, spec] of Object.entries(mutants)) {
    const [file, from, to] = spec.length === 3 ? spec : ['public/forecast-card-period.js', ...spec];
    const ran = mutantRun(from, to, file);
    assert.equal(typeof ran, 'object', 'MUTANT ' + name + ' ran: ' + ran);
    assert.notEqual(JSON.stringify(ran), baseline, 'MUTANT ' + name + ' is caught');
  }
}
function mutantRun(from, to, file = 'public/forecast-card-period.js') {
  const target = path.resolve(__dirname, '..', '..', file);
  const code = `
    const Module = require('node:module'), fs = require('node:fs');
    const target = ${JSON.stringify(target)}, from = ${JSON.stringify(from)}, to = ${JSON.stringify(to)};
    const original = Module._extensions['.js'], read = fs.readFileSync;
    const mutate = text => { const next = text.replace(from, () => to); if (next === text) throw new Error('mutant did not apply'); return next; };
    fs.readFileSync = function (file, ...rest) { const out = read.call(this, file, ...rest); return file === target && typeof out === 'string' ? mutate(out) : out; };
    Module._extensions['.js'] = function (m, file) {
      if (file === target) { return m._compile(mutate(read.call(fs, file, 'utf8')), file); }
      return original(m, file);
    };
    require(${JSON.stringify(__filename)}).shapes().then(v => process.stdout.write(JSON.stringify(v)));`;
  const res = spawnSync(process.execPath, ['-e', code], { encoding: 'utf8', cwd: path.resolve(__dirname, '..', '..') });
  return res.status === 0 ? JSON.parse(res.stdout) : 'CRASH: ' + res.stderr.split('\n').find(line => /Error/.test(line));
}
module.exports = { loadWorld, serve, shapes, provePartialCreditHeadSubtotal };
if (require.main === module) provePartialCreditHeadSubtotal().then(() => console.log('PASS'), e => { console.error(e); process.exit(1); });
