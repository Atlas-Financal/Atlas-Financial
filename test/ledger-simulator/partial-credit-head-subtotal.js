'use strict';
// Credit stack, partial combined line (owner, Dale, 2026-12-11, #821 7636553906; Dot's FINISH #2307 7636657465): when the head's repaid /
// spent pair is withheld because some listed cards lack a figure, Forecast publishes a display-only subtotal over the cards that have a
// fresh, complete pair (one roster, both sides) and the Credit head prints that pair with the visible note "Subtotal for: {the cards}".
// A subtotal is never a total: no all-paid cue, the canonical head figures stay withheld, and a held, retained, incomplete,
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
// The Credit heading is the sum of the printed rows (owner decision D46, rowTotals), plus the unassigned card payments once on the paid side;
// "headSum" reads the head and the rows straight off the page so every shape can be checked against that rule.
const dollars = value => (/^\$[\d,]+(\.\d+)?$/.test(value.trim()) ? Number(value.trim().replace(/[$,]/g, '')) : null);
const sumsOf = html => {
  const rows = [...html.matchAll(/<li><button class="stack-credit-line"[\s\S]*?<\/li>/g)].map(([row]) => ({
    paid: dollars((/stack-credit-x"[^>]*>([^<]*)</.exec(row) || [])[1] || ''),
    total: dollars(((/stack-credit-of"[^>]*> \/ ([^<]*)</.exec(row) || [])[1] || '')) }));
  const unassigned = [...(html.split('<summary>Unknown card</summary>')[1] || '').matchAll(/Card payment[^$]*\$([\d,.]+)/g)].reduce((sum, m) => sum + Number(m[1].replace(/,/g, '')), 0);
  const head = /data-stack-credit-total[^>]*><span class="stack-credit-x">([^<]*)<\/span><i> \/ ([^<]*)<\/i>/.exec(html) || [];
  return { rows: rows.length, head: [dollars(head[1] || ''), dollars(head[2] || '')],
    sum: [Math.round((rows.reduce((a, r) => a + r.paid, 0) + unassigned) * 100) / 100, rows.reduce((a, r) => a + r.total, 0)] };
};
const shown = html => ({
  headSum: sumsOf(html),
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
  const s = await shapes();
  // (1) Partial: the head figures stay withheld whole, and the head prints the subtotal pair with the visible note, plain ink, no all-paid cue.
  assert.deepEqual([s.partial.spent, s.partial.repaid], [null, null], 'the canonical head figures stay withheld');
  assert.deepEqual(JSON.parse(JSON.stringify(s.partial.sub)), { ids: ['travelvisa'], spent: { amount: 40, trust: 'calculated' }, repaid: { amount: 0, trust: 'estimated' } });
  // The "Subtotal for" note belongs to the older heading and is not printed when rowTotals exists (owner D46: the heading is the sum of the rows).
  assert.equal(s.partial.note, null, 'the older Subtotal note is not printed beside a heading that is the sum of the rows');
  // By hand: the rows print travelvisa $0 / $40 and five others $0 / $0, so the heading is $0 / $40.
  assert.deepEqual(s.partial.headSum.head, s.partial.headSum.sum, 'the heading equals the sum of the printed rows');
  assert.equal(s.partial.text, '$0 / $40');
  assert.equal(s.partial.green, false, 'no all-paid cue on a subtotal');
  // The bar is the ratio of the heading, the sum of the rows (OD-052, D46): 0 of 40 here, 20 of 40 in (3).
  assert.deepEqual([s.partial.bar, s.disputed.bar], ['0.0', '50.0'], 'the bar follows the heading');
  // Two cards on the roster, in order.
  assert.equal(s.two.note, null);
  assert.equal(s.two.text, '$0 / $40');
  assert.deepEqual(s.two.headSum.head, s.two.headSum.sum, 'two cards: the heading equals the sum of the printed rows');
  // (2) Zero control: a card with a proved-zero pair prints $0 / $0 with the note and is never green.
  assert.equal(s.zero.text, '$0 / $0');
  assert.equal(s.zero.note, null);
  assert.deepEqual(s.zero.headSum.head, s.zero.headSum.sum, 'zero: the heading equals the sum of the printed rows');
  assert.equal(s.zero.green, false);
  // (3) Unknown destination: an unnamed Bills debit of 20 counts once in the heading and on no card (amendment 3.1, part 3; 3.3 item 2), so the
  // card keeps its own pair, 0 repaid of 40 bought, and the heading reads 0 + 20 = $20 of $40. No note names a card for it.
  assert.deepEqual(JSON.parse(JSON.stringify(s.disputed.sub)), { ids: ['travelvisa'], spent: { amount: 40, trust: 'calculated' }, repaid: { amount: 0, trust: 'estimated' } });
  assert.equal(s.disputed.note, null);
  assert.equal(s.disputed.text, '$20 / $40');
  assert.deepEqual(s.disputed.headSum.head, s.disputed.headSum.sum, 'the heading is the rows 0 + the 20 unassigned payment once / 40');
  // (3b) A card-local hold beside an unaffected fresh peer: the peer-only subtotal survives (never the held card), the canonical head stays withheld.
  assert.equal(JSON.stringify(s.local.heldIds), '["travelvisa"]');
  assert.deepEqual(JSON.parse(JSON.stringify(s.local.sub)), { ids: ['triangle'], spent: { amount: 8, trust: 'calculated' }, repaid: { amount: 0, trust: 'estimated' } });
  assert.deepEqual([s.local.spent, s.local.repaid], [null, null]);
  assert.equal(s.local.note, null);
  assert.equal(s.local.text, '$0 / $8', 'the rows: held card $0 / $0, independent card $0 / $8');
  assert.deepEqual(s.local.headSum.head, s.local.headSum.sum, 'local hold: the heading equals the sum of the printed rows');
  assert.equal(s.local.green, false);
  // A shared hold invalidates every pair: the dash and no note.
  assert.equal(s.shared.sub, null);
  assert.equal(s.shared.note, null);
  // Every printed row still carries its own figure ($0 / $8 in total), and the heading is their sum, never a dash (R31, owner D46).
  assert.equal(s.shared.text, '$0 / $8');
  assert.deepEqual(s.shared.headSum.head, s.shared.headSum.sum, 'shared hold: the heading equals the sum of the printed rows');
  // (4) Forecast-side controls over one roster.
  assert.deepEqual(JSON.parse(JSON.stringify(s.unit.partial)), { ids: ['a', 'b'], spent: { amount: 80, trust: 'calculated' }, repaid: { amount: 12, trust: 'calculated' } });
  assert.equal(s.unit.complete, null, 'a complete head carries no subtotal');
  assert.equal(subOf([A, B]).currentSpent.amount, 80, 'the complete head is unchanged');
  assert.deepEqual(s.unit.held && s.unit.held.ids, ['a'], 'a held card never joins, even with a complete pair');
  assert.equal(s.unit.retained && s.unit.retained.ids.join(), 'a', 'a retained line never joins a fresh roster');
  // 'an unresolved return withholds the subtotal' is in test/test-credit-subtotal-unclear-return-known-red.js (known red, D832).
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
    'a row left out of the heading sum': ["rows.reduce((sum, row) => sum + Math.round(row[k] * 100), k === 'paid' ? unnamedCents : 0)", "rows.slice(1).reduce((sum, row) => sum + Math.round(row[k] * 100), k === 'paid' ? unnamedCents : 0)"],
    'repaid summed from the wrong side': ["repaid: { amount: subtotalCards.reduce((sum, line) => sum + cents(subtotalPayment(line).amount), 0) / 100", "repaid: { amount: subtotalCards.reduce((sum, line) => sum + cents(line.spent.amount), 0) / 100"],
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
module.exports = { serve, shapes, provePartialCreditHeadSubtotal };
if (require.main === module) provePartialCreditHeadSubtotal().then(() => console.log('PASS'), e => { console.error(e); process.exit(1); });
