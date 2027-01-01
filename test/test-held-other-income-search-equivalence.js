'use strict';
// Speed-only change, figure-neutral proof (speed order R1, 2026-11-12).
//
// Since #980 the forward walk asks heldOtherIncomeKeys for the expected Other
// Income it must not rely on, inside every expandEvents. One payday cent
// search (maxFeasiblePaydayRemoval) probes the walk hundreds of times, so the
// hold set was rebuilt per probe, and each rebuild walks every transaction in
// the live packet. The search now hands its probes one holder and the hold set
// is computed once per search for identical inputs.
//
// This suite proves the published result is unchanged, three ways, on invented
// data only (test/fixtures/held-other-income-search-world.js):
//   1. reference: the shipped source with the holder switched off (every call
//      computes afresh, the incumbent behaviour) gives deep-equal
//      Forecast.recommend output, or the same thrown error;
//   2. per probe: a checking copy recomputes the hold set on EVERY reuse and
//      compares it with the reused set, so each probe is compared, not only
//      the final answer; the corpus must reach reuse and must reuse a
//      non-empty hold set (an expectation really held To confirm);
//   3. teeth: a copy whose reuse returns an empty set changes the result on
//      a world whose held expectation is still ahead of as-of, so the
//      comparison in 1 can fail.
// It also pins the saving it exists for: the fresh computations per forecast.
// The weekly cap search (speed-up 3) hands its probes a holder too. The two
// kinds of search are counted separately, each with its own check and a
// degraded holder that fails that check alone, so a rebuild regression in
// one cannot hide behind the other's saving.
//
// Half the worlds carry the 2027 payroll regime, as the household plan does:
// Forecast.recommend then attaches `dalePayrollWalk` to the walk options and
// expandEvents resolves it into a new options object, with a new closure, on
// every call. The holder is matched on the options as the caller passed them
// for that reason; a copy that matches on the resolved options instead is
// shown to save nothing on those worlds (the first head of this change did
// exactly that, and its pin was green only because no world carried a walk).
// Nothing is printed except counts and case labels.
const { readForecastEngineSource, compileForecastEngineSource } = require('./lib/engine-source');
const assert = require('node:assert/strict');
const path = require('node:path');
const Module = require('node:module');
const World = require('./fixtures/held-other-income-search-world');

const ROOT = path.join(__dirname, '..');
const FILE = path.join(ROOT, 'public', 'forecast.js');
const SOURCE = readForecastEngineSource();

const HOLDER = 'const holder = reuse && reuse.plan === plan && Array.isArray(reuse.entries) ? reuse : null;';
const HIT = 'if (entry.start === start && heldOtherIncomeInputsMatch(entry.opts, given)) return new Set(entry.keys);';
const COMPUTE = 'const computed = computeHeldOtherIncomeKeys(plan, opts, start, events, txs);';
const GIVEN = 'const given = callerOpts || opts;';
// Inside resolveDalePayrollWalk, past its early return: reached only when the
// options really carry walk data to resolve.
const WALK = '    const through = walk.through;\n    const represented = new Set(walk.represented || []);';
// The payday search's own probe saving (LEAD 10 hotspot #2): its per-search
// probe memo and verified boundary guess. Switched off together, they give
// the full per-probe bisection this holder's saving was measured against.
const SEARCH_MEMO = '      let result = checked.get(cents);';
const SEARCH_GUESS = '    if (guess != null && guess >= loC && guess < hiC && fits(guess)) {';

function compile(source) {
  return compileForecastEngineSource(source, module, FILE);
}
const count = name => 'globalThis.__atlasHeldProof.' + name + ' += 1;';
function once(needle) {
  const at = SOURCE.indexOf(needle);
  assert.ok(at >= 0 && SOURCE.indexOf(needle, at + 1) < 0, 'patch anchor occurs exactly once: ' + needle);
}
for (const anchor of [HOLDER, HIT, COMPUTE, GIVEN, WALK, SEARCH_MEMO, SEARCH_GUESS]) once(anchor);
once('  function maxFeasiblePaydayRemoval(plan, asOf, masterOpts, loBound, hiBound, extraDisabled) {');
// Two kinds of search hand their probes a holder: the payday cent search and
// the weekly cap search (speed-up 3). Each is counted on its own, so a
// rebuild regression in one cannot hide behind the other's saving.
const PAYDAY_HOLDER = '    const heldOtherIncomeReuse = { plan, entries: [] };';
const WEEKLY_HOLDER = '    const weeklyHeldReuse = { plan, entries: [] };';
const STORE = 'if (holder && !computed.fromEvents) holder.entries.push(';
for (const anchor of [PAYDAY_HOLDER, WEEKLY_HOLDER, STORE]) once(anchor);
// Every copy counts fresh computations and walk resolutions the same way.
// Each search, and each hold-set computation made inside one (the caller
// handed a holder slot), is counted by the kind of search that made the
// holder. A weekly search walks from as-of and, on some worlds, from the pay
// period's start; its holder keys entries by start, so a weekly build is
// also counted against the distinct starts that search built for.
const P = 'globalThis.__atlasHeldProof';
const kindOf = holder => holder.replace('{ plan, entries: [] }', holder === PAYDAY_HOLDER
  ? "{ plan, entries: [], __kind: 'payday', __starts: new Set() }" : "{ plan, entries: [], __kind: 'weekly', __starts: new Set() }");
const COUNTED = SOURCE.replace(COMPUTE, count('fresh')
    + ` if (reuse && reuse.__kind === 'payday') { ${P}.paydayFresh += 1;`
    + ` if (!reuse.__starts.has(start)) { reuse.__starts.add(start); ${P}.paydayStarts += 1; } }`
    + ` if (reuse && reuse.__kind === 'weekly') { ${P}.weeklyFresh += 1;`
    + ` if (!reuse.__starts.has(start)) { reuse.__starts.add(start); ${P}.weeklyStarts += 1; } } ` + COMPUTE)
  .replace(PAYDAY_HOLDER, kindOf(PAYDAY_HOLDER) + ' ' + count('paydaySearches'))
  .replace(WEEKLY_HOLDER, kindOf(WEEKLY_HOLDER) + ' ' + count('weeklySearches'))
  .replace(WALK, '    ' + count('walkResolves') + '\n' + WALK);
const patched = (needle, replacement) => COUNTED.replace(needle, replacement);
// 1. Reference: no holder is ever honoured, so every call computes afresh.
const reference = compile(patched(HOLDER, 'const holder = null;'));
// Shipped behaviour, with the two counters only.
const shipped = compile(COUNTED);
// The first head's key: match on the resolved options, not the caller's.
const resolvedKey = compile(patched(GIVEN, 'const given = opts;'));
// 2. Checking: on every reuse, recompute and compare the two sets.
const checking = compile(patched(HIT,
  'if (entry.start === start && heldOtherIncomeInputsMatch(entry.opts, given)) {'
  + ' const again = computeHeldOtherIncomeKeys(plan, opts, start, events, txs);'
  + ' const a = [...entry.keys].sort(), b = [...again.keys].sort();'
  + ' ' + count('reuses')
  + ' if (a.length) ' + count('nonEmptyReuses')
  + ' if (again.fromEvents || a.length !== b.length || a.some((key, i) => key !== b[i])) ' + count('mismatches')
  + ' return new Set(entry.keys); }'));
// 3. Teeth: a reuse that forgets the hold set.
const forgetful = compile(patched(HIT,
  'if (entry.start === start && heldOtherIncomeInputsMatch(entry.opts, given)) return new Set();'));
// The holder's saving, on equal search work. The search's own probe saving
// (memo and guess) is switched off on both sides, so the full per-probe
// bisection runs with the holder off (perProbe) and on (holderBisect): only
// the holder differs, as when its four-in-five bar was set. The shipped path
// (memo and guess on) is checked separately against reference, which differs
// from shipped only by the holder too.
const fullBisection = text => text.replace(SEARCH_MEMO, '      let result;').replace(SEARCH_GUESS, '    if (false) {');
const perProbe = compile(fullBisection(patched(HOLDER, 'const holder = null;')));
const holderBisect = compile(fullBisection(COUNTED));
// Teeth for the split counts: a holder of one kind that stores only every
// other build. Each must fail its own search's check and leave the other's
// check passing.
const degradedOne = kind => compile(patched(STORE,
  `if (holder && !computed.fromEvents && !(holder.__kind === '${kind}' && ${P}.tick++ % 2 === 0)) holder.entries.push(`));
const paydayDegraded = degradedOne('payday'), weeklyDegraded = degradedOne('weekly');
assert.ok(new Set([reference, shipped, checking, forgetful, resolvedKey, perProbe, holderBisect, paydayDegraded, weeklyDegraded]).size === 9,
  'nine independent engine copies');

const reset = () => { globalThis.__atlasHeldProof = { fresh: 0, paydayFresh: 0, paydaySearches: 0, weeklyFresh: 0, weeklySearches: 0,
  weeklyStarts: 0, paydayStarts: 0, tick: 0, reuses: 0, nonEmptyReuses: 0, mismatches: 0, walkResolves: 0 }; };
// The shipped search, holder on (after) versus off (before) on the same
// searches: the payday searches of one allocation share their holder, and the hold
// set is built at most once per holder and walk start, inside a weekly search at most once per search and walk start,
// while without the holder this world builds it more often than that. A
// weekly search can end after one probe (when even zero spending breaches
// the plan), so the weekly saving is required across the corpus below
// rather than on every world.
const paydayWithin = (before, after) => before.paydaySearches === after.paydaySearches && after.paydaySearches > 0
  && before.paydayFresh > before.paydaySearches && after.paydayFresh <= after.paydayStarts;
const weeklyWithin = (before, after) => before.weeklySearches === after.weeklySearches && after.weeklySearches > 0
  && after.weeklyFresh <= after.weeklyStarts;
function outcome(F, data, asOf, extra) {
  reset();
  const input = structuredClone(data);
  const opts = Object.assign(World.recommendOptions(input), structuredClone(extra || {}));
  let result;
  try { result = { ok: F.recommend(input.plan, asOf, opts) }; }
  catch (err) { result = { error: String(err && err.message) }; }
  return { result, proof: globalThis.__atlasHeldProof };
}

const AS_OF = '2026-11-10';
// As-of sits in the pay period 2026-10-30 to 2026-11-12. An expectation dated
// after as-of is still in the forward walk, so holding it moves the search.
const REBATE = { date: '2026-11-12', amount: 200 };
// An expectation already past: it can be settled by a posted receipt.
const PAST_REBATE = { date: '2026-11-07', amount: 200 };
const CASES = [
  // An unrelated 50 in the rebate's pay period: the rebate is held To confirm.
  ['held, 268 purchases', { rebate: REBATE, receipts: [{ id: 'gift', date: '2026-11-08', amount: 50 }] }, {}, true],
  // The same world with cash to spare, so the cent search has room both ways.
  ['held, cash to spare', { transactions: 120, days: 30, cash: 14000, rebate: REBATE, receipts: [{ id: 'gift', date: '2026-11-08', amount: 50 }] }, {}, true],
  // An exact same-day receipt settles the rebate: nothing is held.
  ['settled by an exact receipt', { transactions: 120, days: 30, rebate: PAST_REBATE, receipts: [{ id: 'exact', date: '2026-11-07', amount: 200 }] }, {}, false],
  // No receipt in its period: the rebate is relied upon as planned.
  ['relied upon, no receipt', { transactions: 120, days: 30, rebate: REBATE }, {}, false],
  // An income override makes the exact receipt inexact, so the rebate is held.
  ['held through an income override', { transactions: 120, days: 30, rebate: PAST_REBATE, receipts: [{ id: 'exact', date: '2026-11-07', amount: 200 }] },
    { incomeOverrides: { rebate: 340 } }, true],
  // A caller-supplied disabled id travels with every probe.
  ['held, with a disabled dated cost', { transactions: 120, days: 30, rebate: REBATE, receipts: [{ id: 'gift', date: '2026-11-08', amount: 50 }] },
    { disabled: ['c3'] }, true],
  // Receipts across several pay periods and a longer history.
  ['held, 400 purchases over 60 days', { transactions: 400, days: 60, rebate: REBATE,
    receipts: [{ id: 'gift', date: '2026-11-08', amount: 50 }, { id: 'older', date: '2026-10-12', amount: 75 }] }, {}, true],
  // No transactions beyond payroll: the hold set is empty and must stay empty.
  ['no purchases', { transactions: 0, rebate: REBATE }, {}, false],
  // The same shapes with the 2027 payroll regime attached, as on the household plan.
  ['walk: held, 268 purchases', { walk: true, rebate: REBATE, receipts: [{ id: 'gift', date: '2026-11-08', amount: 50 }] }, {}, true],
  ['walk: held, cash to spare', { walk: true, transactions: 120, days: 30, cash: 14000, rebate: REBATE,
    receipts: [{ id: 'gift', date: '2026-11-08', amount: 50 }] }, {}, true],
  ['walk: settled by an exact receipt', { walk: true, transactions: 120, days: 30, rebate: PAST_REBATE,
    receipts: [{ id: 'exact', date: '2026-11-07', amount: 200 }] }, {}, false],
  ['walk: held through an income override', { walk: true, transactions: 120, days: 30, rebate: PAST_REBATE,
    receipts: [{ id: 'exact', date: '2026-11-07', amount: 200 }] }, { incomeOverrides: { rebate: 340 } }, true],
  // "Payroll stops": a zero override on the payroll stream changes what the walk resolves to.
  ['walk: held, payroll overridden to zero', { walk: true, transactions: 120, days: 30, rebate: REBATE,
    receipts: [{ id: 'gift', date: '2026-11-08', amount: 50 }] }, { incomeOverrides: { payroll: 0 } }, true],
  ['walk: held, with a disabled dated cost', { walk: true, transactions: 120, days: 30, rebate: REBATE,
    receipts: [{ id: 'gift', date: '2026-11-08', amount: 50 }] }, { disabled: ['c3'] }, true],
];

let failures = 0;
const ok = (cond, label, detail = '') => {
  if (!cond) failures++;
  console.log(`  ${cond ? 'PASS' : 'FAIL'}  ${label}${detail ? ' — ' + detail : ''}`);
};
const rebateRow = advice => ((advice && advice.payPeriodViews) || []).flatMap(view => view.income || [])
  .find(row => row && row.id === 'rebate') || null;

let reuses = 0, nonEmptyReuses = 0, heldCases = 0, forgetfulDiffers = 0;
let splitTeethRun = false;
const weeklyTotals = { searches: 0, starts: 0, without: 0, with: 0 };
let walkWorlds = 0, walkReuses = 0, walkNonEmptyReuses = 0, walkHeld = 0, walkForgetfulDiffers = 0;
for (const [label, world, extra, expectHeld] of CASES) {
  console.log('\n=== ' + label + ' ===');
  const data = World.build(Object.assign({ asOf: AS_OF }, world));
  const before = outcome(reference, data, AS_OF, extra);
  const after = outcome(shipped, data, AS_OF, extra);
  const checked = outcome(checking, data, AS_OF, extra);
  ok(!before.result.error, 'the forecast completes on this invented world', before.result.error || '');
  let same = true;
  try { assert.deepStrictEqual(after.result, before.result); } catch (_) { same = false; }
  ok(same, 'Forecast.recommend output is deep-equal with and without the holder');
  let sameChecked = true;
  try { assert.deepStrictEqual(checked.result, before.result); } catch (_) { sameChecked = false; }
  ok(sameChecked, 'the checking copy publishes the same result');
  ok(checked.proof.mismatches === 0, 'every reused hold set equals a fresh computation at that probe',
    `${checked.proof.reuses} reuses, ${checked.proof.mismatches} mismatches`);
  const row = before.result.ok && rebateRow(before.result.ok);
  ok(!!row && (row.toConfirm === true) === expectHeld,
    expectHeld ? 'the expected rebate is held To confirm on this world' : 'the expected rebate is not held on this world');
  ok(after.proof.fresh <= before.proof.fresh, 'the holder never adds a computation',
    `${before.proof.fresh} without, ${after.proof.fresh} with`);
  if (world.transactions !== 0) {
    ok(checked.proof.reuses > 0, 'the payday search reaches reuse on this world', String(checked.proof.reuses));
    // The saving this change exists for, on equal search work (the full
    // per-probe bisection on both sides): at least four in five rebuilds go.
    const everyProbe = outcome(perProbe, data, AS_OF, extra);
    const holderOn = outcome(holderBisect, data, AS_OF, extra);
    ok(holderOn.proof.fresh * 5 <= everyProbe.proof.fresh,
      'full bisection: at least four in five hold-set rebuilds are gone with the holder',
      `${everyProbe.proof.fresh} -> ${holderOn.proof.fresh}`);
    // The shipped searches (memo and guess on), holder on versus off, each
    // kind on its own (paydayWithin, weeklyWithin above).
    ok(paydayWithin(before.proof, after.proof),
      'payday search: at most one hold-set rebuild per search with the holder',
      `${after.proof.paydaySearches} searches: ${before.proof.paydayFresh} rebuilds without the holder, ${after.proof.paydayFresh} with`);
    ok(weeklyWithin(before.proof, after.proof),
      'weekly search: at most one hold-set rebuild per search and walk start with the holder',
      `${after.proof.weeklySearches} searches, ${after.proof.weeklyStarts} starts: `
      + `${before.proof.weeklyFresh} rebuilds without the holder, ${after.proof.weeklyFresh} with`);
    weeklyTotals.searches += after.proof.weeklySearches; weeklyTotals.starts += after.proof.weeklyStarts;
    weeklyTotals.without += before.proof.weeklyFresh; weeklyTotals.with += after.proof.weeklyFresh;
    if (!splitTeethRun) {
      // Teeth, once: a degraded holder of one kind fails that kind's check
      // and leaves the other kind's check passing.
      splitTeethRun = true;
      const p = outcome(paydayDegraded, data, AS_OF, extra).proof, w = outcome(weeklyDegraded, data, AS_OF, extra).proof;
      ok(!paydayWithin(before.proof, p) && weeklyWithin(before.proof, p),
        'teeth: a payday holder that stores every other build fails the payday check alone',
        `${p.paydayFresh} payday rebuilds over ${p.paydaySearches} searches`);
      ok(paydayWithin(before.proof, w) && !weeklyWithin(before.proof, w),
        'teeth: a weekly holder that stores every other build fails the weekly check alone',
        `${w.weeklyFresh} weekly rebuilds over ${w.weeklyStarts} starts`);
    }
  }
  reuses += checked.proof.reuses;
  nonEmptyReuses += checked.proof.nonEmptyReuses;
  let differs = false;
  if (expectHeld) {
    heldCases++;
    const mutant = outcome(forgetful, data, AS_OF, extra);
    try { assert.deepStrictEqual(mutant.result, before.result); } catch (_) { differs = true; }
    if (differs) forgetfulDiffers++;
  }
  ok((before.proof.walkResolves > 0) === !!world.walk && after.proof.walkResolves === before.proof.walkResolves,
    world.walk ? 'the walk options really carry dalePayrollWalk on this world' : 'no walk is attached on this world',
    String(before.proof.walkResolves));
  if (world.walk) {
    walkWorlds++;
    walkReuses += checked.proof.reuses;
    walkNonEmptyReuses += checked.proof.nonEmptyReuses;
    if (expectHeld) walkHeld++;
    if (differs) walkForgetfulDiffers++;
    // The key matters here: matched on the resolved options, nothing is saved.
    const stale = outcome(resolvedKey, data, AS_OF, extra);
    let sameStale = true;
    try { assert.deepStrictEqual(stale.result, before.result); } catch (_) { sameStale = false; }
    ok(sameStale && stale.proof.fresh * 5 > before.proof.fresh,
      'matching on the resolved options would save nothing on a walk world (same result, no saving)',
      `${before.proof.fresh} -> ${stale.proof.fresh}`);
  }
}

console.log('\n=== the corpus reaches what it claims ===');
ok(reuses > 0, 'reuse happened', String(reuses));
ok(nonEmptyReuses > 0, 'a non-empty hold set was reused (an expectation held To confirm inside the search)', String(nonEmptyReuses));
ok(heldCases > 0 && forgetfulDiffers > 0,
  'teeth: a reuse that forgets the hold set changes the published result on a held world',
  `${forgetfulDiffers} of ${heldCases} held worlds`);

ok(weeklyTotals.searches > 0 && weeklyTotals.with <= weeklyTotals.starts && weeklyTotals.without > 2 * weeklyTotals.starts,
  'weekly search across the corpus: the holder saves rebuilds the full per-probe search makes',
  `${weeklyTotals.searches} searches, ${weeklyTotals.starts} starts: ${weeklyTotals.without} rebuilds without the holder, ${weeklyTotals.with} with`);

console.log('\n=== the worlds that carry the 2027 payroll walk reach it too ===');
ok(walkWorlds >= 4 && walkReuses > 0, 'reuse happened on walk-carrying worlds', `${walkReuses} reuses on ${walkWorlds} worlds`);
ok(walkNonEmptyReuses > 0, 'a non-empty hold set was reused on a walk-carrying world', String(walkNonEmptyReuses));
ok(walkHeld > 0 && walkForgetfulDiffers > 0,
  'teeth on a walk-carrying world: a reuse that forgets the hold set changes the published result',
  `${walkForgetfulDiffers} of ${walkHeld} held walk worlds`);

console.log('\n=== a call without a holder is untouched ===');
{
  // Forecast.simulate is not a payday search: no holder exists, so the walk
  // computes the hold set itself and equals the reference.
  const data = World.build({ asOf: AS_OF, rebate: REBATE, receipts: [{ id: 'gift', date: '2026-11-08', amount: 50 }] });
  const walk = F => { reset(); const d = structuredClone(data);
    return [F.simulate(d.plan, AS_OF, { horizonDays: 28, weeklyVariable: 0,
      currentPeriodActuals: d.liveOverlay.currentPeriodActuals }), globalThis.__atlasHeldProof.fresh]; };
  const [a, freshA] = walk(reference), [b, freshB] = walk(shipped);
  let same = true;
  try { assert.deepStrictEqual(b, a); } catch (_) { same = false; }
  ok(same && freshA === freshB && freshA > 0, 'Forecast.simulate computes the hold set exactly as before',
    `${freshA} and ${freshB} computations`);
}

delete globalThis.__atlasHeldProof;
console.log(failures ? `\n${failures} FAILED` : '\nALL CHECKS PASSED');
process.exit(failures ? 1 : 0);
