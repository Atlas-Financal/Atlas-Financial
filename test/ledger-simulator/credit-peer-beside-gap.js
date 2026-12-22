'use strict';

// Credit stack boundaries beside a gap (tests only; Dot's FINISH #2307 7635685876, item 1). Invented data: two fed cards, a 40
// purchase and a named 20 payment (with its card-side receipt) on the first, a 15 purchase on the second, and one unnamed,
// unreviewed 12 debit out of Bills whose destination nobody has resolved. The expectations are hand arithmetic on those rows.
//
// Already pinned elsewhere, linked rather than repeated:
//   card-unexpected-row-one-card.js        a card held To confirm by its own unexpected row leaves every other card's line unchanged;
//   card-no-payment-known-zero-repaid.js   the single-card rules for an unresolved destination (the quiet-card zero needs every Bills debit
//                                          accounted for; a note for another card accounts for it; reviewed is not repayment proof);
//   proved-zero-spend-repaid-zero.js       the combined head's withhold variants and the proved-zero rule, on synthetic lines.
// New here: the peer's own line and the combined head read from real served lines, the peer alone against the peer beside the gap.
const assert = require('node:assert/strict');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const Live = require('../../scripts/live-plan');
const Cards = require('../../public/forecast-card-period');
const { loadStackPage } = require('../lib/budget-page-harness');
const identity = { rules: [], billPaymentPayees: [] };
const registry = require.resolve('../../docs/connectivity/transaction-identity.json');
const worldPath = require.resolve('../fixtures/card-coverage-aggregate-world');
const backfill = require.resolve('../fixtures/card-backfill-data');
const DAY = '2026-10-06';
const purchase = ['card', 40, '2026-10-03', 'purchase'];
const peerPurchase = ['card2', 15, '2026-10-04', 'purchase'];
const named = { payee: 'AB123 TFR-TO C/C', original_name: 'AB123 TFR-TO C/C', category_name: 'Transfer', notes: 'card payment: Travel Visa' };
const unnamed = { payee: 'AB123 TFR-TO C/C', original_name: 'AB123 TFR-TO C/C', category_name: 'Transfer' };
const receipt = { payee: 'PAYMENT - THANK YOU', original_name: 'PAYMENT - THANK YOU', category_name: 'Transfer' };
const payment = [['bills', 20, '2026-10-04', 'cash', named], ['card', -20, '2026-10-04', 'credit', receipt]];
const gapDebit = ['bills', 12, '2026-10-05', 'cash', { ...unnamed, status: 'cleared' }];
// A debit whose own note names the second card but is still pending: an in-flight named payment, the one gap that really withholds that card's repayment.
const flightDebit = ['bills', 12, '2026-10-05', 'cash', { ...named, notes: 'card payment: MBNA', is_pending: true, status: 'pending' }];

function loadWorld() {
  const modules = [registry, backfill, worldPath];
  const prior = modules.map(id => require.cache[id]);
  require.cache[registry] = { id: registry, loaded: true, exports: identity };
  try { return require(worldPath).world; }
  finally {
    modules.forEach((id, i) => { if (prior[i]) require.cache[id] = prior[i]; else delete require.cache[id]; });
  }
}
async function read(world, rows, extra = {}) {
  const input = world(rows, { asOf: DAY, minimumDate: '2026-09-25', identity, twoCards: true, ...extra, edit(candidate) {
    candidate.data.plan.obligations.length = 0;
    candidate.accountMap.savingsLinks = { version: 3, anchorRevision: 1, links: [{ categoryId: 'invented-category',
      goalRef: { kind: 'commitment', id: 'near' }, occurrenceDate: '2026-10-21', effectiveFrom: '2026-10-02', effectiveThrough: '2026-10-31' }] };
    for (const account of candidate.payload.accounts)
      account.last_fetch = account.plaid_last_successful_update = account.updated_at = account.balance_last_update = DAY + 'T17:00:00Z';
  } });
  const { data } = Live.fromObservation(input);
  const page = await loadStackPage({ data });
  assert.equal(page.status(), 'rendered');
  const view = page.context().recommendation.payPeriodViews.find(row => row.role === 'active');
  const lines = view.stackSummary.credit.lines;
  const first = lines.find(row => row.id === 'travelvisa'), second = lines.find(row => row.id === 'mbna');
  assert.ok(first && second, 'the Credit stack lists both cards');
  // The combined head, computed by the real head function over exactly these two fed cards (the aggregate world's other cards carry no
  // evidence, so its own page head is withheld for reasons that have nothing to do with this pair).
  const head = Cards.creditHeadTotals([first, second], []);
  return { first, second, head };
}
const fig = line => [line.spent.amount, line.spent.trust, line.currentPurchaseRepayment.amount, line.currentPurchaseRepayment.trust,
  [...line.currentPurchaseRepayment.reasons]];
const headOf = head => [head.currentSpent.amount, head.currentRepaid.amount, head.currentRepaid.trust];

async function shapes() {
  const world = loadWorld();
  const take = (rows, extra) => read(world, rows, extra).then(out => ({ first: fig(out.first), second: fig(out.second), head: headOf(out.head) }));
  return {
    alone: await take([purchase, ...payment, peerPurchase]),
    beside: await take([purchase, ...payment, peerPurchase, gapDebit]),
    inFlight: await take([purchase, ...payment, peerPurchase, flightDebit]),
    sharedDebit: await take([purchase, gapDebit]),
    sharedWindow: await take([purchase, ...payment], { windowStart: '2026-10-05' }),
  };
}

async function proveCreditPeerBesideGap() {
  const s = await shapes();
  // (1) The peer alone: the first card spent 40 and repaid 20 (a named payment with its receipt: calculated); the second spent 15 and, with
  // every Bills debit accounted for, reads the quiet-card known zero (estimated). The combined head is 55 spent, 20 repaid, at most estimated.
  assert.deepEqual(s.alone.first, [40, 'calculated', 20, 'calculated', []]);
  assert.deepEqual(s.alone.second, [15, 'calculated', 0, 'estimated', []]);
  assert.deepEqual(s.alone.head, [55, 20, 'estimated']);
  // (2) Beside the gap: an unresolved Bills destination. The independently proved card reads exactly what it read alone; the other card's
  // repayment is withheld (never the quiet zero, never the 12, never 12 added to the proved 20); and because a fed card now lacks its
  // pair, the combined head is withheld whole on both sides, never a subset of the pairs that remain.
  assert.deepEqual(s.beside.first, s.alone.first, 'the independently proved peer is unchanged beside the gap');
  // 3.1-3 an unidentified payment counts once overall and on no card and 3.3 item 2 (counted once
  // against Surplus): the unnamed 12 debit is on neither card, so the other card reads its known zero (estimated) and no pair is missing: the head is
  // exactly what it was alone. (The 2026-12-10 rule that withheld the pair for an unresolved destination is superseded.)
  assert.deepEqual(s.beside.second, [15, 'calculated', 0, 'estimated', []],
    'an unresolved destination creates no repayment on any card: the other card keeps its known zero');
  assert.deepEqual(s.beside.head, [55, 20, 'estimated'], 'the paired head is unchanged by a payment that names no card');
  // (2b) The gap that really withholds a card: a pending debit whose note names the second card. The proved peer reads exactly what it read alone;
  // the second card's repayment is withheld (never the quiet zero, never the 12, never 12 added to the proved 20); and because a fed card now lacks
  // its pair, the combined head is withheld whole on both sides, never a subset of the pairs that remain.
  assert.deepEqual(s.inFlight.first, s.alone.first, 'the independently proved peer is unchanged beside an in-flight named payment');
  assert.deepEqual(s.inFlight.second, [15, 'calculated', null, 'unavailable', ['current-purchase-allocation-unavailable']],
    'an in-flight named payment creates neither a repayment nor a zero');
  assert.deepEqual(s.inFlight.head, [null, null, 'unavailable'], 'the paired head stays withheld when a fed pair is missing');
  assert.notDeepEqual(s.inFlight.head, [40, 20, 'estimated'], 'the head is not recomputed over the readable subset');
  assert.notDeepEqual(s.beside.head, [40, 20, 'estimated'], 'the head is not recomputed over the readable subset');
  // (3) The unresolved debit names no card (3.1-3), so with no proved payment each card reads its known zero (estimated), never a repayment; with an
  // incomplete read window, neither card publishes its spending or its repayment. Each is a withheld figure, never a zero.
  assert.deepEqual([s.sharedDebit.first.slice(2), s.sharedDebit.second.slice(2)],
    [[0, 'estimated', []], [0, 'estimated', []]]);
  assert.deepEqual(s.sharedDebit.head, [40, 0, 'estimated']);
  for (const line of [s.sharedWindow.first, s.sharedWindow.second])
    assert.deepEqual(line, [null, 'unavailable', null, 'unavailable', ['current-purchase-allocation-unavailable']]);
  assert.deepEqual(s.sharedWindow.head, [null, null, 'unavailable']);
  // (4) Mutants against the runtime, each must change a served figure above.
  const baseline = JSON.stringify(s);
  const mutants = {
    'a missing pair counts as a zero in the head': [": provedZeroSpend(line) ? { amount: 0, trust: weakest(line.spent.trust, 'estimated') } : null;",
      ": provedZeroSpend(line) ? { amount: 0, trust: weakest(line.spent.trust, 'estimated') } : { amount: 0, trust: 'estimated' };"],
    // The old mutant here removed the three guards for an unnamed unresolved debit (an unconfirmed payment anywhere, an ignored payment-like row, an
    // unreviewed Bills debit). Under CORE1-r3 ruling (i) and 3.1-3 that debit doubts no card (doubtCards: only cards its own evidence singles out), so those
    // guards no longer change any figure in these shapes; I probed four other guards of that branch and none changes the in-flight shape either. The mutant
    // kept in its place caps nothing: the known zero is no longer held at estimated, which every figure above (0, 'estimated') would show.
    'the known zero is no longer capped at estimated': ["const zeroTrust = weakest(spent.trust, card.payerPaid.trust);", "const zeroTrust = 'calculated';"],
    'an incomplete read window no longer withholds the pair': ["&& packet.coverageStart <= start && packet.coverageThrough >= through;",
      "&& true && packet.coverageThrough >= through;"],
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
    fs.readFileSync = function (file, ...rest) { const out = read.call(this, file, ...rest); return file === target && typeof out === 'string' ? mutate(out) : out; };
    Module._extensions['.js'] = function (m, file) {
      if (file === target) { return m._compile(mutate(read.call(fs, file, 'utf8')), file); }
      return original(m, file);
    };
    require(${JSON.stringify(__filename)}).shapes().then(v => process.stdout.write(JSON.stringify(v)));`;
  const res = spawnSync(process.execPath, ['-e', code], { encoding: 'utf8', cwd: path.resolve(__dirname, '..', '..') });
  return res.status === 0 ? JSON.parse(res.stdout) : 'CRASH: ' + res.stderr.split('\n').find(line => /Error/.test(line));
}
module.exports = { proveCreditPeerBesideGap, shapes };
if (require.main === module) proveCreditPeerBesideGap().then(() => console.log('PASS credit peer beside gap'), e => { console.error(e); process.exit(1); });
