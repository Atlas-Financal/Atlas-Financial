'use strict';
/* Stack Savings: the savings balance poured into the goals, nearest due first
 * (owner rule, Dale 2026-11-20: "Savings is stupid simple. It takes the grand
 * total of what I have in my savings account and it funds each savings item
 * in order. That's all there is to it.").
 *
 * The current and every upcoming pay period publish stackSummary.savings; a
 * finished one publishes null (no card). The periods after the next one pour
 * the balance projected to their first day (amendment 3.31; its arithmetic is
 * proved by hand in test-savings-later-periods.js).
 *   totals.balance      savingsFunding.stock.reportedStock.amount: both savings
 *                       pool accounts summed (the grand total);
 *   items[] (one per savingsFunding.rows row, in pour order)
 *     saved             the row's members' pour, min(needed, what is left);
 *     needed            the row's members' needed, summed;
 *     trust             the weakest of the balance's trust (current ->
 *                       calculated; dated or carried -> estimated) and the
 *                       members' need trust;
 *   totals.saved / needed  the rows summed; unallocated = what is left.
 * A withheld balance withholds every figure (null, never 0) and keeps every
 * goal's name: the card shows dashes, it is never hidden.
 *
 *   1. hand-derived invented worlds (figures input savings-live-ready: goals
 *      near 60 due 10-21, home 24 due 10-25, far 170 due 10-28; rows club =
 *      near + far, home): balance covers all; covers some; one goal partly
 *      saved and later ones 0; zero; a dated balance is estimated; a missing
 *      balance withholds every figure and keeps the names; the next period
 *      repeats the pour; a finished period publishes no card;
 *   2. the pure pour on invented packets: equal due dates keep plan order; an
 *      unknown need stops the pour; rows that do not cover the items withhold;
 *      a negative balance withholds; a goal poured after an estimated need is
 *      estimated; a goal confirmed paid is left off; an unresolved goal stops
 *      the pour at the end;
 *   3. every period of the invented corpus: the pour invariants;
 *   4. every existing field is byte-equal without the new key;
 *   5. mutants are caught;
 *   6. the figures snapshot captures every figure and tag;
 *   8. an item leaves the card from the pay period that contains its date;
 *   9. a bill marked savingsGoal: false is not on the savings list;
 *   7. the card pours the reported total as is (owner ruling, Dale
 *      2026-11-21), including where the Savings allocator holds its own
 *      Saved (a later Savings payment, an unpaid card charge for a goal, one
 *      transfer in both balances).
 *
 * Invented data only. `node test/test-stack-savings-summary.js` */
const H = require('./acceptance/harness.js');
const Snap = require('../scripts/figures-snapshot.js');

let failures = 0, checks = 0;
const ok = (cond, label, detail = '') => {
  checks++;
  if (!cond) failures++;
  console.log(`  ${cond ? 'PASS' : 'FAIL'}  ${label}${detail !== '' ? ' — ' + detail : ''}`);
};

const {
  readForecastPageProbe,
  readForecastSavingsSource,
  compileForecastPageProbe,
  replaceForecastPageProbeSource: replaceOnce,
} = require('./lib/engine-source');
// The shared cutoff lives in the Savings module (#1820), so its mutants go there.
const SOURCE = { ...readForecastPageProbe(), savings: readForecastSavingsSource() };
const compile = (sources, name) => compileForecastPageProbe(sources, module, name);
// Each copy exposes its own stackSavings, so the pure pour can be called on an invented packet.
// Today defaults to the card's start (a current card read on its first day) unless a case passes one.
const EXPOSE = ['  function stackSavings(',
  '  globalThis.__stackSavings = (view, result, asOf = view.start, plan, opts) => stackSavings(view, result, asOf, plan, opts);\n  function stackSavings('];
function copy(text, name) {
  const F = compile(replaceOnce(text, ...EXPOSE, 'expose ' + name), name);
  const pour = globalThis.__stackSavings;
  delete globalThis.__stackSavings;
  return { F, pour };
}
const mutant = (from, to, label) => copy(replaceOnce(SOURCE, from, to, label), label.replace(/\W+/g, '-'));
const ORDER = '        return da < db ? -1 : da > db ? 1 : a.rank - b.rank;';
// WIP-27 switch: the candidate adds `!finishedWithTaggedSpend(item)` to the clause; every mutant below keeps it, so each still changes only its own rule.
const OFF_CARD = '    const offCard = new Set(!bounded ? [] : ahead ? gone : allItems.filter(item => dated(item) && !finishedWithTaggedSpend(item)\n'
  + "      && (lateAnnual(item) ? item.finishDate || item.date : savingsOccurrenceCutoff(item.key, item.finishDate || item.date, savingsCommitmentId(plan, item.id))) < shownOn).map(item => item.key));";
const CUTOFF = "    return isCommitment && occurrenceKey === 'christmas-2026@2026-12-25' ? '2027-01-10' : addDays(date, 14);";
const shipped = copy(SOURCE, 'shipped');
const copies = {
  shipped,
  without: { F: compile(replaceOnce(replaceOnce(SOURCE, '        { income, bills, surplus, savings,', '        { income, bills, surplus,', 'pass off'),
    '    publishSavingsAhead(result, plan, asOf, opts);\n', '', 'later periods off'), 'without') },
  farthestFirst: mutant(ORDER, '        return da < db ? 1 : da > db ? -1 : a.rank - b.rank;', 'farthest first'),
  tiesReversed: mutant(ORDER, '        return da < db ? -1 : da > db ? 1 : b.rank - a.rank;', 'ties reversed'),
  noCap: mutant('    const saved = Math.min(unpaid, left);', '    const saved = unpaid;', 'no cap'),
  skipUnknown: mutant("      if (!known) { if (left !== null) reasons.push('pour-stopped-at-unknown-need'); left = null; poured.set(item && item.key, null); continue; }",
    '      if (!known) { poured.set(item && item.key, null); continue; }', 'skip unknown'),
  staleCalculated: mutant("    const fresh = { current: 'calculated', dated: 'estimated', carried: 'estimated' };",
    "    const fresh = { current: 'calculated', dated: 'calculated', carried: 'calculated' };", 'stale calculated'),
  noUnallocated: mutant('        unallocated: (!atBalance || ahead && balance.cents !== null) && complete && left !== null ? left / 100 : null,', '        unallocated: null,', 'no unallocated'),
  oneAccount: mutant('    const stock = funding && funding.stock && funding.stock.reportedStock;',
    "    const first = funding && funding.stock && funding.stock.reportedStock;\n"
    + "    const stock = first && { ...first, amount: first.amount - 24 };", 'one account'),
  currentOnly: mutant("    if (role !== 'current' && role !== 'next' && !ahead) return null;", "    if (role !== 'current' && !ahead) return null;", 'current only'),
  ownTrustOnly: mutant("      running = stackWeakerTrust(running, hold > 0 ? 'estimated' : item.trust);", "      running = stackWeakerTrust(balance.trust, hold > 0 ? 'estimated' : item.trust);", 'own trust only'),
  paidKept: mutant("      .filter(row => row && typeof row.key === 'string' && row.paymentStatus !== 'paid')",
    "      .filter(row => row && typeof row.key === 'string')", 'paid kept'),
  noUnresolved: mutant("      ...(funding && Array.isArray(funding.unresolved) ? funding.unresolved : [])].map(afterCardPaid);", '].map(afterCardPaid);', 'no unresolved'),
  neverLeaves: mutant(OFF_CARD, "    const offCard = new Set();", 'never leaves'),
  // The defect #1802 repairs: leaving from the pay period that contains the date.
  leavesInItsPeriod: mutant(OFF_CARD,
    "    const offCard = new Set(!bounded ? [] : allItems.filter(item => dated(item) && !finishedWithTaggedSpend(item) && item.date <= periodEnd).map(item => item.key));", 'leaves in its period'),
  leavesOnDate: mutant(OFF_CARD,
    "    const offCard = new Set(!bounded ? [] : allItems.filter(item => dated(item) && !finishedWithTaggedSpend(item) && item.date < shownOn).map(item => item.key));", 'leaves on date'),
  leavesLate: mutant(CUTOFF, "    return isCommitment && occurrenceKey === 'christmas-2026@2026-12-25' ? '2027-01-10' : addDays(date, 15);", 'leaves late'),
  // The card keeping a cutoff of its own instead of the tally's (lead ruling on #1805: one cutoff for both).
  ownCutoff: mutant(OFF_CARD,
    "    const offCard = new Set(!bounded ? [] : allItems.filter(item => dated(item) && !finishedWithTaggedSpend(item) && savingsOccurrenceCutoff(null, item.date, false) < shownOn).map(item => item.key));", 'own cutoff'),
  // The next card reads its own start, not today.
  nextReadsToday: mutant("    const shownOn = role === 'current' ? financialDate(asOf) : typeof view.start === 'string' ? view.start : null;",
    "    const shownOn = financialDate(asOf);", 'next reads today'),
  // A row gone from the pour still counted in the card's totals.
  afterDateCounted: mutant('    const pourOut = out.filter(item => !afterDate.has(item.id));', '    const pourOut = out;', 'after date counted'),
  // The repaired defect (ATLAS REVIEWER 7056773000): an item that has left hands its money onward.
  handsOnward: mutant("    const items = allItems.filter(item => !gone.has(item?.key) || !ahead && reserveCents(item.key) !== 0);",
    "    const items = allItems.filter(item => !offCard.has(item?.key) && (!gone.has(item?.key) || !ahead && reserveCents(item.key) !== 0));", 'hands onward'),
  // The next card pours today's balance, so a current-period item must not count as gone there.
  // #2415 call 2: a passed date alone drops an item whose funding requirement is still unresolved (the pre-fix rule).
  dateOnlyDrop: mutant("    const heldAcrossBoundary = item => item?.source === 'dated-reserve-planning' && !nativeClaimKnownZero(item)\n"
    + "      || item?.finished !== true && requirementUnresolved(item);",
    "    const heldAcrossBoundary = item => item?.source === 'dated-reserve-planning' && !nativeClaimKnownZero(item);", 'date only drop'),
  goneByOwnStart: mutant("    const pourStart = current && typeof current.start === 'string' ? current.start : null;",
    "    const pourStart = typeof view.start === 'string' ? view.start : null;", 'gone by own start'),
  hiddenWhenWithheld: mutant('    return savingsLinkTarget.bindStackCardReserves({\n      items: out,', '    if (balance.cents === null) return null;\n    return savingsLinkTarget.bindStackCardReserves({\n      items: out,', 'hidden when withheld'),
};
const pour = shipped.pour;

const INPUTS = Snap.loadInventedInputs();
const input = id => INPUTS.find(x => x.id === id);
function run(F, inp, opts = {}) {
  const data = structuredClone(inp.doc.data);
  if (opts.observe) opts.observe(data.plan.savingsPoolObservation);
  return F.recommend(data.plan, F.addDays(data.meta.asOf, opts.shift || 0),
    Snap.pageOptions(data, inp.doc.periods == null ? null : structuredClone(inp.doc.periods)));
}
const byRole = (r, role) => r.payPeriodViews.filter(v => v.timelineRole === role);
const sav = v => v && v.stackSummary && v.stackSummary.savings;
const setBalance = (a, b, date) => o => {
  o.accounts[0].value = a; o.accounts[1].value = b;
  if (date) o.accounts.forEach(row => { row.evidenceDate = date; });
};
const world = (copyOf, observe) => sav(byRole(run(copyOf.F, input('savings-live-ready'), { observe }), 'current')[0]);
const pick = s => s && { items: s.items.map(x => [x.id, x.saved, x.needed, x.trust]),
  totals: [s.totals.balance, s.totals.saved, s.totals.needed, s.totals.unallocated, s.totals.trust] };
const same = (s, want) => JSON.stringify(pick(s)) === JSON.stringify(want);
const COVERS_SOME = { items: [['group:club', 95, 230, 'calculated'], ['yearly-bill:home-cost', 24, 24, 'calculated']], totals: [119, 119, 254, 0, 'calculated'] };

console.log('1. Hand-derived invented worlds');
{
  // As published: 95 + 24 = 119 across both accounts. near 60 (59 left), home 24 (35 left), far 35 of 170
  // -> club (near + far) 95 of 230, home 24 of 24, nothing left.
  const base = world(shipped);
  ok(same(base, COVERS_SOME), 'covers some: 119 poured near 60, home 24, far 35 -> club 95 / 230, home 24 / 24, nothing left', JSON.stringify(pick(base)));
  ok(base.items[0].id === 'group:club', 'rows are listed in pour order (club holds the nearest goal)');
  const all = world(shipped, setBalance(300, 0));
  ok(same(all, { items: [['group:club', 230, 230, 'calculated'], ['yearly-bill:home-cost', 24, 24, 'calculated']], totals: [300, 254, 254, 46, 'calculated'] }),
    'covers all: 300 fills every goal and leaves 46 unallocated', JSON.stringify(pick(all)));
  const some = world(shipped, setBalance(70, 0));
  ok(same(some, { items: [['group:club', 60, 230, 'calculated'], ['yearly-bill:home-cost', 10, 24, 'calculated']], totals: [70, 70, 254, 0, 'calculated'] }),
    'one goal partly saved, later ones 0: 70 -> near 60, home 10 of 24, far 0', JSON.stringify(pick(some)));
  const zero = world(shipped, setBalance(0, 0));
  ok(same(zero, { items: [['group:club', 0, 230, 'calculated'], ['yearly-bill:home-cost', 0, 24, 'calculated']], totals: [0, 0, 254, 0, 'calculated'] }),
    'a zero balance saves 0 in every goal (a published 0, not withheld)', JSON.stringify(pick(zero)));
  const dated = world(shipped, setBalance(95, 24, '2026-10-01'));
  ok(same(dated, { items: [['group:club', 95, 230, 'estimated'], ['yearly-bill:home-cost', 24, 24, 'estimated']], totals: [119, 119, 254, 0, 'estimated'] })
    && dated.totals.reasons.includes('balance-dated'), 'a balance dated before today is estimated, every figure with it', JSON.stringify(pick(dated)));
  const oneDated = world(shipped, o => { o.accounts[1].evidenceDate = '2026-10-01'; });
  ok(oneDated.totals.trust === 'estimated' && oneDated.items.every(x => x.trust === 'estimated'),
    'one of the two balances dated: the weaker tag wins (estimated)', JSON.stringify(pick(oneDated)));
  const missing = world(shipped, o => { o.accounts.pop(); });
  ok(missing.items.length === 2 && missing.items.every(x => x.label && x.saved === null && x.needed === null && x.trust === 'unavailable')
    && missing.totals.balance === null && missing.totals.saved === null && missing.totals.unallocated === null && missing.totals.trust === 'unavailable'
    && missing.totals.reasons.includes('balance-unavailable'),
    'regression: a withheld balance on the current period keeps every goal name, every figure a dash (never hidden)', JSON.stringify(missing));
  const r = run(shipped.F, input('savings-live-ready'));
  // OD-062 (#1802): an item stays on the card until two weeks after its date. The next period here runs Oct 16-29
  // and holds every goal's date (near 10-21, home 10-25, far 10-28): every goal stays on its card, nearest first.
  // Hand: 119 covers near 60, home 24 and 35 of far 170; club = near + far = 95 of 230, home 24 of 24.
  const next = sav(byRole(r, 'next')[0]);
  ok(byRole(r, 'next')[0].start === '2026-10-16' && byRole(r, 'next')[0].end === '2026-10-29'
    && same(next, { items: [['group:club', 95, 230, 'calculated'], ['yearly-bill:home-cost', 24, 24, 'calculated']], totals: [119, 119, 254, 0, 'calculated'] }),
    'next period: every goal due in it stays on the card (club 95 of 230, home 24 of 24, nothing unallocated)',
    JSON.stringify(next));
  const past = byRole(r, 'past'), later = byRole(r, 'future');
  ok(past.length > 0 && past.every(v => v.stackSummary && v.stackSummary.savings === null), `no finished period publishes a card (${past.length} periods)`);
  ok(later.length > 0 && later.every(v => v.stackSummary.savings?.totals && Array.isArray(v.stackSummary.savings.items)), `every later period publishes one (${later.length} periods)`);
  for (const role of ['current', 'next']) {
    ok(!/future-period|past-period/.test(JSON.stringify(sav(byRole(r, role)[0]))), `the ${role} view carries no later- or past-period code`);
  }
  const none = sav(byRole(run(shipped.F, input('card-paid-clear')), 'current')[0]);
  ok(none && none.items.length === 0 && none.totals.saved === null && none.totals.reasons.includes('no-savings-items'),
    'a household with no savings goals publishes no figure, with a reason', JSON.stringify(none && none.totals));
}

console.log('2. The pure pour on invented packets');
const packet = over => Object.assign({
  stock: { reportedStock: { status: 'ready', amount: 50, freshness: 'current' } },
  backing: { items: [
    { key: 'a@2026-12-01', date: '2026-12-01', needed: 40, trust: 'calculated' },
    { key: 'b@2026-12-01', date: '2026-12-01', needed: 40, trust: 'estimated' },
    { key: 'c@2026-11-25', date: '2026-11-25', needed: 5, trust: 'calculated' }] },
  rows: [{ key: 'row:a', label: 'A', members: ['a@2026-12-01'] }, { key: 'row:b', label: 'B', members: ['b@2026-12-01'] },
    { key: 'row:c', label: 'C', members: ['c@2026-11-25'] }],
}, over);
// The invented packets carry the reported stock's account ids and balance dates (both accounts, dated today), as
// Forecast's reported stock does; with no transactions no item payment is taken off.
const withAccounts = funding => {
  const stock = funding.stock && funding.stock.reportedStock;
  if (stock && !stock.accountIds) Object.assign(stock, { accountIds: ['savings', 'savings-dont-touch'],
    balanceDates: [{ accountId: 'savings', date: '2026-11-20' }, { accountId: 'savings-dont-touch', date: '2026-11-20' }] });
  return funding;
};
// A current period that ends before every invented item's date, so no item leaves the card here (section 8 covers that).
const call = (copyOf, over) => copyOf.pour({ timelineRole: 'current', start: '2026-11-06', end: '2026-11-19' }, { savingsFunding: withAccounts(packet(over)) });
const TIE = { items: [['row:c', 5, 5, 'calculated'], ['row:a', 40, 40, 'calculated'], ['row:b', 5, 40, 'estimated']], totals: [50, 50, 85, 0, 'estimated'] };
const UNKNOWN = { backing: { items: [
  { key: 'a@2026-12-01', date: '2026-12-01', needed: null, trust: 'unknown' },
  { key: 'b@2026-12-01', date: '2026-12-01', needed: 40, trust: 'estimated' },
  { key: 'c@2026-11-25', date: '2026-11-25', needed: 5, trust: 'calculated' }] } };
{
  ok(typeof pour === 'function', 'the pour is reachable on an exposed copy');
  // 50: c (nearest, 11-25) takes 5; a and b tie on 12-01: a first (plan order) takes 40, b the last 5.
  const tie = call(shipped, {});
  ok(same(tie, TIE), 'equal due dates keep the plan\'s order; a goal\'s estimated need makes it, and the head, estimated', JSON.stringify(pick(tie)));
  const unknown = call(shipped, UNKNOWN);
  ok(same(unknown, { items: [['row:c', 5, 5, 'calculated'], ['row:a', null, null, 'unavailable'], ['row:b', null, null, 'unavailable']], totals: [50, null, null, null, 'unavailable'] })
    && unknown.totals.reasons.includes('pour-stopped-at-unknown-need'),
    'an unknown need stops the pour: it and every later goal are withheld, never skipped', JSON.stringify(pick(unknown)));
  const orphan = call(shipped, { rows: [{ key: 'row:a', label: 'A', members: ['a@2026-12-01'] }, { key: 'row:c', label: 'C', members: ['c@2026-11-25'] }] });
  ok(orphan.items.length === 2 && orphan.items.every(x => x.saved === null) && orphan.totals.balance === null && orphan.totals.reasons.includes('rows-items-mismatch'),
    'a goal in no row withholds every figure (the rows would not add up to the pour)', JSON.stringify(pick(orphan)));
  const negative = call(shipped, { stock: { reportedStock: { status: 'ready', amount: -10, freshness: 'current' } } });
  ok(negative.items.every(x => x.saved === null) && negative.totals.reasons.includes('balance-negative'), 'a negative balance withholds every figure');
  const carried = call(shipped, { stock: { reportedStock: { status: 'ready', amount: 50, freshness: 'carried' } } });
  ok(carried.totals.trust === 'estimated' && carried.items.every(x => x.trust === 'estimated'), 'a balance carried from the last good refresh is estimated');
  const odd = call(shipped, { stock: { reportedStock: { status: 'ready', amount: 50, freshness: 'fresh' } } });
  ok(odd.totals.balance === null && odd.totals.trust === 'unavailable', 'an unknown freshness word withholds the balance (never defaults to calculated)');
  const grouped = call(shipped, { rows: [{ key: 'row:ab', label: 'AB', members: ['a@2026-12-01', 'b@2026-12-01'] }, { key: 'row:c', label: 'C', members: ['c@2026-11-25'] }] });
  ok(same(grouped, { items: [['row:c', 5, 5, 'calculated'], ['row:ab', 45, 80, 'estimated']], totals: [50, 50, 85, 0, 'estimated'] }),
    'a grouped row is the sum of its members\' pour', JSON.stringify(pick(grouped)));
  // Codex P1 (hand-derived): 1,000 poured into an estimated 600 trip (due first) then a confirmed 600 gift. The gift's
  // 400 is what the trip's estimate leaves, so it is estimated too, never calculated.
  const DEPENDS = { stock: { reportedStock: { status: 'ready', amount: 1000, freshness: 'current' } },
    backing: { items: [{ key: 'trip@2026-12-01', date: '2026-12-01', needed: 600, trust: 'estimated' },
      { key: 'gift@2026-12-20', date: '2026-12-20', needed: 600, trust: 'calculated' }] },
    rows: [{ key: 'row:trip', label: 'Trip', members: ['trip@2026-12-01'] }, { key: 'row:gift', label: 'Gift', members: ['gift@2026-12-20'] }] };
  const depends = call(shipped, DEPENDS);
  ok(same(depends, { items: [['row:trip', 600, 600, 'estimated'], ['row:gift', 400, 600, 'estimated']], totals: [1000, 1000, 1200, 0, 'estimated'] }),
    'a goal poured after an estimated need is estimated (its saved depends on that estimate)', JSON.stringify(pick(depends)));
  const firstEst = call(shipped, { ...DEPENDS, backing: { items: [{ key: 'trip@2026-12-01', date: '2026-12-01', needed: 600, trust: 'calculated' },
    { key: 'gift@2026-12-20', date: '2026-12-20', needed: 600, trust: 'estimated' }] } });
  ok(firstEst.items[0].trust === 'calculated' && firstEst.items[1].trust === 'estimated',
    'an estimated need later in the pour does not soften the goals poured before it');
  // Codex P2 (hand-derived): an owner-confirmed paid trip is a display row with no backing item; the 600 gift takes
  // 600 of 1,000 and 400 is left. The paid row is left off; the card is not blanked.
  const PAID = { stock: { reportedStock: { status: 'ready', amount: 1000, freshness: 'current' } },
    backing: { items: [{ key: 'gift@2026-12-20', date: '2026-12-20', needed: 600, trust: 'calculated' }] },
    rows: [{ key: 'commitment:trip', label: 'Trip', members: ['trip@2026-12-01'], paymentStatus: 'paid', needed: 0 },
      { key: 'commitment:gift', label: 'Gift', members: ['gift@2026-12-20'] }] };
  const paid = call(shipped, PAID);
  ok(same(paid, { items: [['commitment:gift', 600, 600, 'calculated']], totals: [1000, 600, 600, 400, 'calculated'] })
    && !paid.totals.reasons.includes('rows-items-mismatch'), 'a goal confirmed paid is left off, and the rest still pours', JSON.stringify(pick(paid)));
  // An unresolved goal (savingsFunding.unresolved: no need or date) sits in the rows; it comes last and stops the
  // pour there: the dated goals keep their figures, it and the head and unallocated are withheld.
  const UNRESOLVED = { stock: { reportedStock: { status: 'ready', amount: 1000, freshness: 'current' } },
    backing: { items: [{ key: 'gift@2026-12-20', date: '2026-12-20', needed: 600, trust: 'calculated' }] },
    unresolved: [{ key: 'roof', needed: null, trust: 'unknown' }],
    rows: [{ key: 'commitment:gift', label: 'Gift', members: ['gift@2026-12-20'] }, { key: 'commitment:roof', label: 'Roof', members: ['roof'] }] };
  const unres = call(shipped, UNRESOLVED);
  ok(same(unres, { items: [['commitment:gift', 600, 600, 'calculated'], ['commitment:roof', null, null, 'unavailable']], totals: [1000, null, null, null, 'unavailable'] })
    && unres.totals.reasons.includes('pour-stopped-at-unknown-need') && !unres.totals.reasons.includes('rows-items-mismatch'),
    'an unresolved goal stops the pour at the end; the goals before it keep their figures', JSON.stringify(pick(unres)));
  ok(call(copies.ownTrustOnly, DEPENDS).items[1].trust === 'calculated', 'mutant caught: a saved tagged by its own need only');
  ok(call(copies.paidKept, PAID).totals.reasons.includes('rows-items-mismatch'), 'mutant caught: a paid display row blanks the card');
  ok(call(copies.noUnresolved, UNRESOLVED).totals.reasons.includes('rows-items-mismatch'), 'mutant caught: an unresolved goal blanks the card');
  ok(pour({ timelineRole: 'past' }, { savingsFunding: packet({}) }) === null && pour({ timelineRole: 'future' }, { savingsFunding: packet({}) }) === null,
    'a past period publishes null, and a later one has no card without its projection');
  const empty = pour({ timelineRole: 'current' }, {});
  ok(empty && empty.items.length === 0 && empty.totals.trust === 'unavailable', 'no savings packet at all: no figure, no goal');
}

console.log('3. Every period of the corpus');
const corpus = [];
for (const inp of INPUTS) for (const shift of [0, 3, 7, 14]) corpus.push(F => run(F, inp, { shift }));
{
  const w = H.baseWorld();
  w.commitments = [{ id: 'trip', label: 'Invented trip', date: '2026-11-20', amount: 600, confidence: 'confirmed', sinkingFund: true }];
  w.savingsPool = { value: 1000 };
  w.transactions = [H.lm({ date: '2026-10-09', amount: -1400, category: 'Payroll', account: 'chequing-a', payee: 'Invented employer' })];
  const { data, packet: actuals, error } = H.dataOf(w);
  if (error) throw error;
  corpus.push(F => F.recommend(structuredClone(data.plan), w.asOf, { debts: structuredClone(data.debts), currentPeriodActuals: structuredClone(actuals) }));
}
const REASONS = new Set(['owner-rule:balance-poured-nearest-due-first', 'balance-current', 'balance-dated', 'balance-carried', 'balance-unavailable',
  'balance-negative', 'rows-items-mismatch',
  'pour-stopped-at-unknown-need', 'no-savings-items', 'items-two-weeks-after-date-left', 'period-bounds-unknown',
  'balance-projected', 'balance-projection-unavailable']);
const TRUST = new Set(['calculated', 'estimated', 'unavailable']);
const cents = v => Math.round(v * 100);
function audit(F) {
  const r = { periods: 0, cards: 0, later: 0, poured: 0, roleFail: 0, nameFail: 0, capFail: 0, orderFail: 0, sumFail: 0, balanceFail: 0, trustFail: 0, reasonFail: 0 };
  for (const args of corpus) {
    const res = args(F);
    const funding = res.savingsFunding;
    for (const v of res.payPeriodViews || []) {
      r.periods++;
      const s = v.stackSummary && v.stackSummary.savings;
      // A later period pours a projected balance: never tagged calculated, never below zero, every cent placed or left over.
      if (v.timelineRole === 'future') {
        r.later++;
        if (!s) { r.roleFail++; continue; }
        if (s.items.some(x => x.saved !== null && (x.needed === null || x.saved < 0 || x.saved > x.needed))) r.capFail++;
        if (s.items.some(x => x.trust !== (x.saved === null ? 'unavailable' : 'estimated'))) r.trustFail++;
        if (s.totals.balance !== null && s.totals.balance < 0 || s.totals.saved !== null && s.totals.unallocated !== null
          && cents(s.totals.saved) + cents(s.totals.unallocated) !== cents(s.totals.balance)) r.sumFail++;
        if (!s.totals.reasons.every(c => REASONS.has(c))) r.reasonFail++;
        continue;
      }
      if (!['current', 'next'].includes(v.timelineRole)) { if (s !== null) r.roleFail++; continue; }
      if (!s) { r.roleFail++; continue; }
      r.cards++;
      // An item stays on the card until two weeks after its date (OD-062, #1802): the current card reads today, the
      // next card its own start. It keeps its share of the balance until it is dated before the current period;
      // after that it shows its tally only, with no saved or needed figure (independent of the page's filters).
      const curStart = res.payPeriodViews.find(p => p.timelineRole === 'current').start;
      const shownOn = v.timelineRole === 'current' ? res.defaultView.asOf : v.start;
      const dayAfter = (date, days) => new Date(Date.parse(date + 'T00:00:00Z') + days * 864e5).toISOString().slice(0, 10);
      const every = [...(funding && funding.backing ? funding.backing.items : []), ...((funding && funding.unresolved) || [])];
      // A goal finished by its own date (#2395, Dot's FINISH #2307 7563892628) holds no claim or share from the day after its
      // date, and leaves the card at the next opening.
      const gone = new Set(every.filter(i => i.finished === true || typeof i.date === 'string' && i.date < curStart).map(i => i.key));
      const spent = new Set(every.filter(i => typeof i.date === 'string' && dayAfter(i.date, 14) < shownOn).map(i => i.key));
      const rows = (funding && Array.isArray(funding.rows) ? funding.rows.filter(row => row.paymentStatus !== 'paid') : [])
        .map(row => ({ ...row, members: row.members.filter(m => !spent.has(m)) })).filter(row => row.members.length > 0)
        .map(row => ({ ...row, pouring: row.members.filter(m => !gone.has(m)) }));
      if (s.items.length !== rows.length || s.items.some(x => !rows.some(row => row.key === x.id && x.label === row.label))) r.nameFail++;
      const pourItems = s.items.filter(x => rows.find(row => row.key === x.id)?.pouring.length > 0);
      for (const x of s.items) if (!pourItems.includes(x) && (x.saved !== null || x.needed !== null)) r.capFail++;
      for (const x of s.items) {
        if ((x.saved === null) !== (x.needed === null) || x.saved !== null && (x.saved < 0 || x.saved > x.needed)) r.capFail++;
        if (!TRUST.has(x.trust) || (x.saved === null) !== (x.trust === 'unavailable')) r.trustFail++;
      }
      const t = s.totals;
      if (t.saved !== null) {
        r.poured++;
        if (cents(t.saved) !== pourItems.reduce((c, x) => c + cents(x.saved), 0) || cents(t.needed) !== pourItems.reduce((c, x) => c + cents(x.needed), 0)
            || cents(t.saved) + cents(t.unallocated) > cents(t.balance)) r.sumFail++;
        // The balance is the reported stock, both accounts summed, as published.
        const stock = funding.stock.reportedStock;
        if (t.balance !== stock.amount) r.balanceFail++;
        if (stock.freshness !== 'current' && t.trust !== 'estimated') r.trustFail++;
        // Nearest due first (independent of the page's order): a goal holds money only once every goal due
        // strictly earlier is full.
        const items = every.filter(i => !gone.has(i.key));
        const pours = new Map(items.map(i => [i.key, 0])), trusts = new Map();
        let left = cents(t.balance), trust = stock.freshness === 'current' ? 'calculated' : 'estimated';
        for (const i of [...items].sort((p, q) => (p.date < q.date ? -1 : p.date > q.date ? 1 : items.indexOf(p) - items.indexOf(q)))) {
          const take = Math.min(cents(i.needed), left); left -= take; pours.set(i.key, take);
          if (i.trust === 'estimated') trust = 'estimated';
          trusts.set(i.key, trust);
        }
        // What the hidden items hold is not handed onward: shown + held + unallocated = balance.
        const held = items.filter(i => spent.has(i.key)).reduce((c, i) => c + pours.get(i.key), 0);
        if (cents(t.saved) + held + cents(t.unallocated) !== cents(t.balance) || left !== cents(t.unallocated)) r.sumFail++;
        for (const x of pourItems) {
          const row = rows.find(rw => rw.key === x.id);
          if (!row) { r.nameFail++; continue; }
          if (row.pouring.reduce((c, m) => c + pours.get(m), 0) !== cents(x.saved)) r.orderFail++;
          // Never more certain than the balance and every need poured up to this goal's members.
          if (row.pouring.some(m => trusts.get(m) === 'estimated') && x.trust !== 'estimated') r.trustFail++;
        }
      } else if (t.needed !== null || t.unallocated !== null || t.trust !== 'unavailable') r.sumFail++;
      if (!t.reasons.every(c => REASONS.has(c))) r.reasonFail++;
    }
  }
  return r;
}
const a = audit(shipped.F);
ok(a.periods > 100 && a.cards > 20 && a.poured >= 5 && a.later > 20 && a.roleFail === 0,
  `the card is published on the current and every upcoming period (${a.cards} cards, ${a.later} later ones, ${a.poured} poured, ${a.periods} periods)`, JSON.stringify(a));
ok(a.nameFail === 0, 'every card names every savingsFunding goal row, published or withheld', String(a.nameFail));
ok(a.capFail === 0, 'each goal\'s saved is between 0 and its needed, both published or both withheld', String(a.capFail));
ok(a.orderFail === 0, 'each goal\'s saved is an independent nearest-due-first pour of the balance', String(a.orderFail));
ok(a.sumFail === 0, 'the head is the rows summed, and saved + unallocated is the balance exactly', String(a.sumFail));
ok(a.balanceFail === 0, 'the balance is the reported stock of both savings accounts, as published', String(a.balanceFail));
ok(a.trustFail === 0 && a.reasonFail === 0, 'tags never exceed the balance; reasons are from the closed set', JSON.stringify([a.trustFail, a.reasonFail]));

console.log('4. Every existing field is byte-equal');
{
  const strip = res => { for (const v of res.payPeriodViews || []) if (v.stackSummary) delete v.stackSummary.savings; return JSON.stringify(res); };
  let n = 0;
  for (const args of corpus) if (strip(args(shipped.F)) === JSON.stringify(args(copies.without.F))) n++;
  ok(n === corpus.length, `the advice without stackSummary.savings is byte-equal on all ${corpus.length} cases`, `${n} of ${corpus.length}`);
}

console.log('5. Mutants are caught');
{
  ok(!same(world(copies.farthestFirst), COVERS_SOME), 'pouring farthest due first is caught (the covers-some world)', JSON.stringify(pick(world(copies.farthestFirst))));
  ok(!same(call(copies.tiesReversed, {}), TIE), 'equal due dates in reverse plan order are caught (the tie packet)');
  ok(world(copies.noCap).totals.saved !== 119, 'a goal saved past what is left (no cap) is caught', JSON.stringify(pick(world(copies.noCap))));
  ok(call(copies.skipUnknown, UNKNOWN).items.some(x => x.id === 'row:b' && x.saved !== null), 'skipping an unknown need instead of stopping is caught');
  ok(world(copies.staleCalculated, setBalance(95, 24, '2026-10-01')).totals.trust !== 'estimated', 'a dated balance tagged calculated is caught (the dated world)');
  ok(world(copies.noUnallocated, setBalance(300, 0)).totals.unallocated !== 46, 'a dropped unallocated is caught (the covers-all world)');
  ok(world(copies.oneAccount).totals.balance !== 119, 'one account in place of the grand total is caught');
  ok(sav(byRole(run(copies.currentOnly.F, input('savings-live-ready')), 'next')[0]) === null, 'a next period without the card is caught');
  ok(world(copies.hiddenWhenWithheld, o => { o.accounts.pop(); }) === null, 'a card hidden when the balance is withheld is caught');
  for (const [name, c] of [['farthest first', copies.farthestFirst], ['no cap', copies.noCap], ['no unallocated', copies.noUnallocated],
    ['one account', copies.oneAccount], ['current only', copies.currentOnly]]) {
    const m = audit(c.F);
    ok(m.roleFail + m.capFail + m.orderFail + m.sumFail + m.balanceFail + m.trustFail > 0, `the corpus audit also catches: ${name}`, JSON.stringify(m));
  }
}

console.log('6. The figures snapshot captures every figure and tag');
{
  const inp = input('savings-live-ready');
  const snap = Snap.buildFiguresSnapshot(structuredClone(inp.doc.data), inp.doc.periods == null ? null : structuredClone(inp.doc.periods));
  const view = byRole(run(shipped.F, inp), 'current')[0];
  const s = sav(view);
  let missing = 0;
  for (const g of s.items) for (const field of ['saved', 'needed', 'trust']) {
    const key = 'period.' + view.start + '.stackSavingsGoal.' + g.id + '.' + field;
    if (!Object.hasOwn(snap, key) || JSON.stringify(snap[key]) !== JSON.stringify(g[field])) missing++;
  }
  for (const [field, key] of [['balance', 'stackSavingsBalance'], ['saved', 'stackSavingsSaved'], ['needed', 'stackSavingsNeeded'],
    ['unallocated', 'stackSavingsUnallocated'], ['trust', 'stackSavingsTrust']]) {
    const k = 'period.' + view.start + '.' + key;
    if (!Object.hasOwn(snap, k) || JSON.stringify(snap[k]) !== JSON.stringify(s.totals[field])) missing++;
  }
  ok(s.items.length > 1 && missing === 0, 'the balance, the head, unallocated and each goal\'s saved, needed and trust are captured as published', String(missing));
  ok(snap['period.' + view.start + '.stackSavingsGoal.group:club.saved'] === 95, 'club saved 95 is in the snapshot');
  // #1802: the next period (Oct 16-29) holds every goal's date, and every goal stays on its card, so it has goal rows
  // and no balance-only head.
  ok(snap['period.2026-10-16.stackSavingsGoal.group:club.saved'] === 95 && snap['period.2026-10-16.stackSavingsUnallocated'] === 0
    && !Object.hasOwn(snap, 'period.2026-10-16.stackSavingsBalanceHeadTrust'),
    'the next period captures its goals and the exhausted remainder, with no balance-only head');
}

console.log('7. The card pours the reported total as is (owner ruling, Dale 2026-11-21)');
{
  // Owner ruling (Dale, 2026-11-21, relayed by the lead on #1493): "For savings, all you need is the total amount in
  // my savings account. That's it. ... Savings amount. Funds. Every savings item in order." The card pours the
  // reported total of both savings accounts as reported, nearest due first, and adds none of the Savings
  // allocator's holds; the allocator's own figures keep them. Hand-derived on the invented world of
  // test-savings-dated-balance-item-liability: a 600 trip due Nov 20 (its purchases carry its tag, OD-062) and a 600 gift
  // due Dec 10, as of Oct 14.
  const TRIP_LINK = { tagId: 201, goalRef: { kind: 'commitment', id: 'trip' }, occurrenceDate: '2026-11-20',
    effectiveFrom: '2026-09-01', effectiveThrough: '2026-12-31' };
  const linked = (savings, balanceDate, purchases, { card = false } = {}) => {
    const w = H.baseWorld();
    const acct = w.accounts.find(a => a.id === 'savings');
    acct.value = savings;
    if (balanceDate) acct.balanceDate = balanceDate;
    w.commitments = [
      { id: 'trip', label: 'Invented trip', date: '2026-11-20', amount: 600, confidence: 'confirmed', sinkingFund: true },
      { id: 'gift', label: 'Invented gift', date: '2026-12-10', amount: 600, confidence: 'confirmed', sinkingFund: true },
    ];
    w.savingsPool = {};
    const { tagId, ...byCategory } = TRIP_LINK;
    w.links = [TRIP_LINK, { ...byCategory, categoryId: 106 }];
    w.tags = [{ id: 201, name: 'Invented trip' }];
    w.transactions = [H.lm({ date: '2026-10-09', amount: -1400, category: 'Payroll', account: 'chequing-a', payee: 'Invented employer' }),
      ...purchases.map(p => H.lm({ category: 'Trip', payee: 'Invented airline', tagIds: [201], ...p }))];
    if (card) {
      w.accounts.push({ id: 'travelvisa', providerId: 9004, role: 'revolving-credit', collection: 'debts', label: 'Invented card', value: 0 });
      w.debts = [{ id: 'travelvisa', label: 'Invented card', structure: 'Revolving', secured: false, balance: 0,
        pending: 0, rate: 0, limit: 2000, statementCloseDay: 17 }];
      w.planPatch = plan => { plan.cardPurchaseCoverage = { rule: 'aggregate-per-card-per-pay-period',
        opening: { asOf: '2026-10-09', confirmed: true, currency: 'cad', fundingAccountId: 'chequing-a', purchases: [] } }; };
    }
    return w;
  };
  const engine = (copyOf, w) => {
    const { data, error } = H.dataOf(w);
    if (error) throw error;
    const o = data.liveOverlay;
    const advice = copyOf.F.recommend(data.plan, w.asOf, { debts: data.debts, currentPeriodActuals: o.currentPeriodActuals,
      operatingPlan: o.operatingPlan, observedCash: o.observedCash });
    return { s: sav(byRole(advice, 'current')[0]), sf: advice.savingsFunding };
  };
  const goals = s => s.items.map(x => [x.id, x.saved, x.needed]);
  // OD-028 (Dale, Dec 9): "yes" to stopping a proved-spent Savings withdrawal from funding another goal.
  // https://github.com/Atlas-Financal/Atlas-Financial/issues/821#issuecomment-7537868354
  // This exception applies only to the proved later withdrawal; the dated bank reading is unchanged.
  // The trip needs 100 (600 less its 500 purchase), so the next goal gets 400 and nothing is unallocated.
  const dated = engine(shipped, linked(1000, '2026-10-10', [{ date: '2026-10-12', amount: 500, account: 'savings' }]));
  ok(JSON.stringify(goals(dated.s)) === JSON.stringify([['commitment:trip', 100, 100], ['commitment:gift', 400, 600]])
    && dated.s.totals.balance === 1000 && dated.s.totals.unallocated === 0 && dated.s.items.every(x => x.trust === 'estimated'),
    'a later purchase from Savings: dated reported balance stays intact; the pour cannot use cash already withdrawn',
    JSON.stringify(pick(dated.s)));
  // (a) An unpaid card charge of 500 in the trip's category, without its tag: the allocator withholds its own Saved. The card
  // pours the reported total as is. The 500 is not the trip's (OD-062, #2527), so the trip needs 600 and the gift gets 400.
  const unpaid = engine(shipped, linked(1000, '2026-10-10', [{ date: '2026-10-11', amount: 500, account: 'travelvisa', providerAccountId: 9004, tagIds: [] }], { card: true }));
  ok(unpaid.sf.goalAllocation.status === 'unavailable'
    && JSON.stringify(goals(unpaid.s)) === JSON.stringify([['commitment:trip', 600, 600], ['commitment:gift', 400, 600]])
    && unpaid.s.totals.balance === 1000 && unpaid.s.totals.unallocated === 0,
    '(a) an unpaid card charge for a goal: the allocator withholds, the card pours the reported total as is', JSON.stringify(pick(unpaid.s)));
  // (b) One transfer between the two savings accounts held in both reported balances (the repository's fixture:
  // pool A 100 dated 10-06, pool B 100 dated 10-08, a posted 100 transfer between them on 10-07). Hand value: the
  // honest grand total is 100 or 200 and the ledger cannot prove which, so there is no balance to pour. TL ruling
  // 2026-12-19 09:35 PT (R40/SAVB): the same transfer in both Savings balances withholds the whole Stack card:
  // balance, every goal's saved and needed, and Unallocated are null (never 200 poured twice, never 0); the goal
  // names stay on the card and every figure is unavailable.
  {
    const x = require('./fixtures/savings-transfer-cutoffs')('double-count');
    const advice = shipped.F.recommend(x.plan, x.asOf, { ...x.opts, debts: x.debts || [] });
    const s = sav(byRole(advice, 'current')[0]);
    ok(advice.savingsFunding.goalAllocation.status === 'unavailable' && s.totals.balance === null
      && JSON.stringify(goals(s)) === JSON.stringify([['group:club', null, null], ['yearly-bill:home-cost', null, null]]) && s.totals.unallocated === null
      && s.items.every(x => x.trust === 'unavailable'),
    '(b) one transfer in both balances: the same transfer in both Savings balances withholds the whole card (balance, goals, Unallocated null; names kept)', JSON.stringify(pick(s)));
  }
  // Control: no purchase, the same 1,000 as is: trip 600, gift 400, nothing left.
  const none = engine(shipped, linked(1000, '2026-10-10', []));
  ok(JSON.stringify(goals(none.s)) === JSON.stringify([['commitment:trip', 600, 600], ['commitment:gift', 400, 600]]) && none.s.totals.unallocated === 0,
    'control: no purchase: trip 600 / 600, gift 400 / 600', JSON.stringify(pick(none.s)));
}

console.log('8. An item stays on the card until two weeks after its date, then leaves (OD-062, #1802); its money keeps the lead ruling (ATLAS REVIEWER 7056773000)');
{
  // Invented packet: balance 50; c 5 due 11-25, a 40 and b 40 due 12-01 (b estimated). Hand-derived per case. A current
  // card reads today; a next card reads its own start and pours today's balance, so it needs the current period beside it.
  // Its money: in the pour while dated in or after the current period; dated before it, gone from the pour (the balance
  // reflects the spend) and shown with its tally only (saved and needed null).
  const at = (copyOf, start, end, asOf, over = {}) => copyOf.pour({ timelineRole: 'current', start, end }, { savingsFunding: withAccounts(packet(over)) }, asOf);
  const atNext = (copyOf, cur, start, end, asOf, over = {}) => copyOf.pour({ timelineRole: 'next', start, end },
    { savingsFunding: withAccounts(packet(over)), payPeriodViews: cur ? [{ timelineRole: 'current', start: cur[0], end: cur[1] }] : [] }, asOf);
  const LEFT = 'items-two-weeks-after-date-left';
  // The period holding c's date: c stays on the card with its share (the #1802 defect hid it).
  const inPeriod = at(shipped, '2026-11-12', '2026-11-25', '2026-11-20');
  ok(same(inPeriod, TIE) && !inPeriod.totals.reasons.includes(LEFT),
    'in the period holding its date the item stays on the card with its share: c 5, a 40, b 5 of 50', JSON.stringify(pick(inPeriod)));
  const onEnd = at(shipped, '2026-11-12', '2026-11-25', '2026-11-25');
  ok(same(onEnd, TIE), 'on its date (the period\'s last day) it is still on the card', JSON.stringify(pick(onEnd)));
  // The next period, first day: c (11-25) is dated before it, so it is gone from the pour, still on the card, tally only.
  const AFTER = { items: [['row:c', null, null, 'unavailable'], ['row:a', 40, 40, 'calculated'], ['row:b', 10, 40, 'estimated']],
    totals: [50, 50, 80, 0, 'estimated'] };
  const after = at(shipped, '2026-11-26', '2026-12-09', '2026-11-26');
  ok(same(after, AFTER) && !after.totals.reasons.includes(LEFT),
    'the next period: c stays on the card with no saved or needed figure, outside the totals (a 40, b 10 of 50)', JSON.stringify(pick(after)));
  const lastDay = at(shipped, '2026-11-26', '2026-12-09', '2026-12-09');
  ok(same(lastDay, AFTER), 'two weeks after its date (12-09) it is still on the card', JSON.stringify(pick(lastDay)));
  const gone = at(shipped, '2026-11-26', '2026-12-09', '2026-12-10');
  ok(same(gone, { items: [['row:a', 40, 40, 'calculated'], ['row:b', 10, 40, 'estimated']], totals: [50, 50, 80, 0, 'estimated'] })
    && gone.totals.reasons.includes(LEFT), 'the day after (12-10) it leaves the card; the pour is unchanged', JSON.stringify(pick(gone)));
  // A next card reads its own start: c (window to 12-09) is on the next card that starts 11-26 and holds its 5 there,
  // because that card pours today's balance; it is not on the next card that starts 12-10, even read on 11-30.
  const next = atNext(shipped, ['2026-11-12', '2026-11-25'], '2026-11-26', '2026-12-09', '2026-11-20');
  ok(same(next, TIE), 'next card: c is on it and still holds its 5 (c 5, a 40, b 5)', JSON.stringify(pick(next)));
  const nextGone = atNext(shipped, ['2026-11-26', '2026-12-09'], '2026-12-10', '2026-12-23', '2026-11-30');
  ok(same(nextGone, { items: [['row:a', 40, 40, 'calculated'], ['row:b', 10, 40, 'estimated']], totals: [50, 50, 80, 0, 'estimated'] })
    && nextGone.totals.reasons.includes(LEFT), 'a next card that starts after c\'s two weeks does not show c', JSON.stringify(pick(nextGone)));
  // A grouped row keeps every member still on the card; its figures come from the members still in the pour.
  const GROUPED = { backing: { items: [
    { key: 'a@2026-12-01', date: '2026-12-01', needed: 40, trust: 'calculated' },
    { key: 'c@2026-11-25', date: '2026-11-25', needed: 5, trust: 'calculated' }] },
    rows: [{ key: 'row:ac', label: 'AC', members: ['a@2026-12-01', 'c@2026-11-25'] }] };
  const grouped = at(shipped, '2026-11-26', '2026-12-09', '2026-11-30', GROUPED);
  ok(same(grouped, { items: [['row:ac', 40, 40, 'calculated']], totals: [50, 40, 40, 10, 'calculated'] }),
    'a grouped row with one member gone from the pour reads only the other (a 40 of 40; 10 left)', JSON.stringify(pick(grouped)));
  // Rows whose items are all dated before the current period stay first, in date order, tally only.
  const MIXED = { backing: { items: [
    { key: 'c@2026-11-25', date: '2026-11-25', needed: 5, trust: 'calculated' },
    { key: 'a@2026-12-01', date: '2026-12-01', needed: 40, trust: 'calculated' },
    { key: 'd@2026-12-20', date: '2026-12-20', needed: 30, trust: 'calculated' }] },
    rows: [{ key: 'row:d', label: 'D', members: ['d@2026-12-20'] }, { key: 'row:a', label: 'A', members: ['a@2026-12-01'] },
      { key: 'row:c', label: 'C', members: ['c@2026-11-25'] }] };
  const mixed = at(shipped, '2026-12-02', '2026-12-15', '2026-12-02', MIXED);
  ok(same(mixed, { items: [['row:c', null, null, 'unavailable'], ['row:a', null, null, 'unavailable'], ['row:d', 30, 30, 'calculated']],
    totals: [50, 30, 30, 20, 'calculated'] }), 'items dated before the period stay first, in date order; d 30 of 30, 20 left', JSON.stringify(pick(mixed)));
  // Only tally rows on the card: the head is the reported balance, all of it unallocated.
  const ONLY = { backing: { items: [{ key: 'c@2026-11-25', date: '2026-11-25', needed: 5, trust: 'calculated' }] },
    rows: [{ key: 'row:c', label: 'C', members: ['c@2026-11-25'] }] };
  const only = at(shipped, '2026-11-26', '2026-12-09', '2026-11-30', ONLY);
  ok(same(only, { items: [['row:c', null, null, 'unavailable']], totals: [50, 0, 0, 50, 'calculated'] })
    && only.totals.balanceHeadTrust === 'calculated' && !only.totals.reasons.includes('no-savings-items'),
    'only a tally row on the card: the head is the balance, 50 unallocated', JSON.stringify(only.totals));
  const onlyGone = at(shipped, '2026-11-26', '2026-12-09', '2026-12-10', ONLY);
  ok(onlyGone.items.length === 0 && onlyGone.totals.reasons.includes('no-savings-items') && !Object.hasOwn(onlyGone.totals, 'balanceHeadTrust'),
    'once that row leaves, the roster is genuinely empty: no balance head');
  // A pay period longer than two weeks (invented): c (11-05) is off the card on 11-28 but, dated inside the current
  // period, still holds its 5; leaving the list does not hand its money onward (b stays 5, not 10).
  const LONG = { backing: { items: [
    { key: 'a@2026-12-01', date: '2026-12-01', needed: 40, trust: 'calculated' },
    { key: 'b@2026-12-01', date: '2026-12-01', needed: 40, trust: 'estimated' },
    { key: 'c@2026-11-05', date: '2026-11-05', needed: 5, trust: 'calculated' }] },
    rows: [{ key: 'row:a', label: 'A', members: ['a@2026-12-01'] }, { key: 'row:b', label: 'B', members: ['b@2026-12-01'] },
      { key: 'row:c', label: 'C', members: ['c@2026-11-05'] }] };
  const long = at(shipped, '2026-11-01', '2026-11-30', '2026-11-28', LONG);
  ok(same(long, { items: [['row:a', 40, 40, 'calculated'], ['row:b', 5, 40, 'estimated']], totals: [50, 45, 80, 0, 'estimated'] })
    && long.totals.reasons.includes(LEFT), 'an item off the card but still in the pour keeps its 5 (b 5 of 40, not 10)', JSON.stringify(pick(long)));
  // Bounds: no today, no period end, or a next card with no current period beside it withholds the figures.
  const noToday = at(shipped, '2026-11-12', '2026-11-25', null);
  ok(noToday.items.every(x => x.saved === null) && noToday.totals.reasons.includes('period-bounds-unknown'), 'a current card with no today withholds the figures');
  const noCurrent = atNext(shipped, null, '2026-11-26', '2026-12-09');
  ok(noCurrent.items.every(x => x.saved === null) && noCurrent.totals.reasons.includes('period-bounds-unknown'),
    'a next card with no current period beside it withholds the figures');
  const noEnd = shipped.pour({ timelineRole: 'current', start: '2026-11-19' }, { savingsFunding: withAccounts(packet({})) });
  ok(noEnd.items.every(x => x.saved === null) && noEnd.totals.reasons.includes('period-bounds-unknown'), 'a period with no end withholds the figures');
  // An item with no date never leaves (it stops the pour where it is).
  const UNDATED = { backing: { items: [{ key: 'c@2026-11-25', date: '2026-11-25', needed: 5, trust: 'calculated' }] },
    unresolved: [{ key: 'roof', needed: null, trust: 'unknown' }],
    rows: [{ key: 'row:c', label: 'C', members: ['c@2026-11-25'] }, { key: 'row:roof', label: 'Roof', members: ['roof'] }] };
  const undated = at(shipped, '2026-12-10', '2026-12-23', '2026-12-20', UNDATED);
  ok(undated.items.length === 1 && undated.items[0].id === 'row:roof' && undated.items[0].saved === null, 'an undated goal stays on the card');
  // The reviewer's case on the committed invented input: in the next period every goal stays on the card, and the
  // later trip does not read fully funded (hand: balance 119 covers near 60, home 24 and 35 of far 170; the trip gets 0).
  const chained = r => sav(byRole(r, 'next')[0]);
  const ch = chained(run(shipped.F, input('savings-chained-closes')));
  ok(same(ch, { items: [['group:club', 95, 230, 'calculated'], ['yearly-bill:home-cost', 24, 24, 'calculated'], ['commitment:trip', 0, 37, 'calculated']],
    totals: [119, 119, 291, 0, 'calculated'] }),
    'savings-chained-closes, next period: the trip reads 0 of 37, not 37 of 37', JSON.stringify(pick(ch)));
  // Mutants.
  ok(!same(at(copies.neverLeaves, '2026-11-26', '2026-12-09', '2026-12-10'), pick(gone)), 'mutant caught: an item never leaving the card');
  ok(!same(at(copies.leavesInItsPeriod, '2026-11-12', '2026-11-25', '2026-11-20'), pick(inPeriod)),
    'mutant caught (#1802): an item leaving from the pay period that contains its date');
  ok(!same(at(copies.leavesOnDate, '2026-11-26', '2026-12-09', '2026-11-26'), pick(after)), 'mutant caught: an item leaving the day after its date');
  ok(!same(at(copies.leavesLate, '2026-11-26', '2026-12-09', '2026-12-10'), pick(gone)), 'mutant caught: an item staying a day past its two weeks');
  ok(!same(atNext(copies.nextReadsToday, ['2026-11-26', '2026-12-09'], '2026-12-10', '2026-12-23', '2026-11-30'), pick(nextGone)),
    'mutant caught: a next card reading today instead of its own start');
  ok(!same(at(copies.afterDateCounted, '2026-11-26', '2026-12-09', '2026-11-26'), pick(after)), 'mutant caught: a tally-only row withholding the card totals');
  ok(!same(at(copies.handsOnward, '2026-11-01', '2026-11-30', '2026-11-28', LONG), pick(long)), 'mutant caught: an item that left hands its money onward (b 10)');
  ok(!same(atNext(copies.goneByOwnStart, ['2026-11-12', '2026-11-25'], '2026-11-26', '2026-12-09', '2026-11-20'), pick(next)),
    'mutant caught: the next card dropping a current-period item from the pour');
  // One cutoff (lead ruling on #1805): through the date plus 14 days inclusive, leaving the day after, with no
  // rounding to a card's start or end. c dated 11-20 has its cutoff 12-04, mid-way through the 11-26 to 12-09 card.
  const MID = { backing: { items: [{ key: 'c@2026-11-20', date: '2026-11-20', needed: 5, trust: 'calculated' },
    { key: 'a@2026-12-20', date: '2026-12-20', needed: 40, trust: 'calculated' }] },
    rows: [{ key: 'row:c', label: 'C', members: ['c@2026-11-20'] }, { key: 'row:a', label: 'A', members: ['a@2026-12-20'] }] };
  const midOn = at(shipped, '2026-11-26', '2026-12-09', '2026-12-04', MID);
  const midAfter = at(shipped, '2026-11-26', '2026-12-09', '2026-12-05', MID);
  ok(same(midOn, { items: [['row:c', null, null, 'unavailable'], ['row:a', 40, 40, 'calculated']], totals: [50, 40, 40, 10, 'calculated'] })
    && same(midAfter, { items: [['row:a', 40, 40, 'calculated']], totals: [50, 40, 40, 10, 'calculated'] }) && midAfter.totals.reasons.includes(LEFT),
    'a cutoff mid-period: on the card through 12-04, gone on 12-05, on the same card', JSON.stringify([pick(midOn), pick(midAfter)]));
  ok(!same(at(copies.leavesLate, '2026-11-26', '2026-12-09', '2026-12-05', MID), pick(midAfter)), 'mutant caught: a cutoff one day late keeps c on 12-05');
  // Christmas 2026 (OD-061/062): the card reads the tally's own window through 2027-01-10, for the commitment only.
  const XMAS = { backing: { items: [
    { key: 'christmas-2026@2026-12-25', id: 'christmas-2026', date: '2026-12-25', needed: 5, trust: 'calculated' },
    { key: 'a@2027-02-01', id: 'a', date: '2027-02-01', needed: 40, trust: 'calculated' }] },
    rows: [{ key: 'commitment:christmas-2026', label: 'Christmas', members: ['christmas-2026@2026-12-25'] },
      { key: 'row:a', label: 'A', members: ['a@2027-02-01'] }] };
  const XPLAN = { commitments: [{ id: 'christmas-2026', date: '2026-12-25' }, { id: 'a', date: '2027-02-01' }] };
  const xmas = (copyOf, asOf, plan) => copyOf.pour({ timelineRole: 'current', start: '2027-01-07', end: '2027-01-20' },
    { savingsFunding: withAccounts(packet(XMAS)) }, asOf, plan).items.map(x => x.id).includes('commitment:christmas-2026');
  ok(xmas(shipped, '2027-01-10', XPLAN) && !xmas(shipped, '2027-01-11', XPLAN),
    'Christmas 2026: on the card through 2027-01-10 (its tally window), gone on 01-11');
  ok(!xmas(shipped, '2027-01-09', null), 'the window is the commitment\'s only: without the plan commitment it reads date plus 14 (gone 01-09)');
  ok(!xmas(copies.ownCutoff, '2027-01-10', XPLAN), 'mutant caught: a card cutoff of its own drops Christmas on 01-10 while its tally still counts');
  ok(audit(copies.leavesInItsPeriod.F).nameFail > 0, 'the corpus audit also catches (#1802): leaving from the pay period that contains the date');
  // #2415 call 2: an item whose funding requirement is still unresolved keeps stopping the pour on the other side of payday (a passed date
  // does not prove it finished or zero). r is a dated reserve with a known claim (an earlier independent share), u is unresolved (dated
  // before the next period, no known need), a is a later goal. The next period starts 11-26, after u's date 11-25.
  const UNRES = { backing: { items: [
    { key: 'r@2026-11-20', date: '2026-11-20', needed: 5, trust: 'calculated', source: 'dated-reserve-planning' },
    { key: 'a@2026-12-01', date: '2026-12-01', needed: 40, trust: 'calculated' }] },
    unresolved: [{ key: 'u@2026-11-25', date: '2026-11-25', needed: null, trust: 'unknown' }],
    rows: [{ key: 'row:r', label: 'R', members: ['r@2026-11-20'] }, { key: 'row:u', label: 'U', members: ['u@2026-11-25'] },
      { key: 'row:a', label: 'A', members: ['a@2026-12-01'] }] };
  const dayBefore = at(shipped, '2026-11-12', '2026-11-25', '2026-11-25', UNRES);
  const onPayday = at(shipped, '2026-11-26', '2026-12-09', '2026-11-26', UNRES);
  const HELD = { items: [['row:r', 5, 5, 'calculated'], ['row:u', null, null, 'unavailable'], ['row:a', null, null, 'unavailable']],
    totals: [50, null, null, null, 'unavailable'] };
  ok(same(dayBefore, HELD), 'the day before payday: the earlier share is kept, the unresolved goal and every later goal are withheld, no unallocated figure', JSON.stringify(pick(dayBefore)));
  ok(same(onPayday, HELD) && onPayday.totals.balance === 50 && onPayday.totals.unallocated === null,
    'on payday it is held exactly as the day before: the earlier share and the proved Balance are kept, the later goal and Unallocated stay withheld', JSON.stringify(pick(onPayday)));
  ok(!same(at(copies.dateOnlyDrop, '2026-11-26', '2026-12-09', '2026-11-26', UNRES), HELD),
    'mutant caught: dropping the unresolved goal by its passed date alone funds the later goal on payday');
  // Controls: a proved-finished goal (known zero claim) and a known-zero claim still retire by date; only the unresolved requirement is held.
  const FINISHED = { backing: { items: [
    { key: 'f@2026-11-25', date: '2026-11-25', needed: 0, trust: 'calculated', finished: true },
    { key: 'a@2026-12-01', date: '2026-12-01', needed: 40, trust: 'calculated' }] },
    rows: [{ key: 'row:f', label: 'F', members: ['f@2026-11-25'] }, { key: 'row:a', label: 'A', members: ['a@2026-12-01'] }] };
  const finishedOnPayday = at(shipped, '2026-11-26', '2026-12-09', '2026-11-26', FINISHED);
  ok(same(finishedOnPayday, { items: [['row:f', null, null, 'unavailable'], ['row:a', 40, 40, 'calculated']], totals: [50, 40, 40, 10, 'calculated'] }),
    'a proved-finished goal still retires by its date: the later goal is funded and 10 is unallocated', JSON.stringify(pick(finishedOnPayday)));
  // An unresolved goal with a known need but an unranked trust is the same unresolved requirement.
  const UNRANKED = { backing: { items: [{ key: 'a@2026-12-01', date: '2026-12-01', needed: 40, trust: 'calculated' }] },
    unresolved: [{ key: 'u@2026-11-25', date: '2026-11-25', needed: 30, trust: 'unknown' }],
    rows: [{ key: 'row:u', label: 'U', members: ['u@2026-11-25'] }, { key: 'row:a', label: 'A', members: ['a@2026-12-01'] }] };
  const unranked = at(shipped, '2026-11-26', '2026-12-09', '2026-11-26', UNRANKED);
  ok(same(unranked, { items: [['row:u', null, null, 'unavailable'], ['row:a', null, null, 'unavailable']], totals: [50, null, null, null, 'unavailable'] }),
    'a goal with a known need but an unconfirmed trust is also held past payday', JSON.stringify(pick(unranked)));
}

console.log('9. The Travel Visa annual fee is not a savings item (owner fact, Dale 2026-11-21)');
{
  // A yearly card-paid bill marked savingsGoal: false stays a bill but is not on the savings list. Invented world (the
  // acceptance harness): a 600 trip due Nov 20 as a savings goal, an invented card, and an invented 30 yearly fee on
  // that card due Nov 27, once unflagged and once flagged.
  const feeWorld = flagged => {
    const w = H.baseWorld();
    w.commitments = [{ id: 'trip', label: 'Invented trip', date: '2026-11-20', amount: 600, confidence: 'confirmed', sinkingFund: true }];
    w.savingsPool = {};
    w.accounts.push({ id: 'travelvisa', providerId: 9004, role: 'revolving-credit', collection: 'debts', label: 'Invented card', value: 0 });
    w.debts = [{ id: 'travelvisa', label: 'Invented card', structure: 'Revolving', secured: false, balance: 0,
      pending: 0, rate: 0, limit: 2000, statementCloseDay: 17 }];
    w.transactions = [H.lm({ date: '2026-10-09', amount: -1400, category: 'Payroll', account: 'chequing-a', payee: 'Invented employer' })];
    w.planPatch = plan => {
      plan.bills = [...(plan.bills || []), { id: 'invented-annual-fee', label: 'Invented annual card fee', frequency: 'yearly',
        month: 11, day: 27, firstDue: '2026-11-27', amount: 30, confidence: 'estimated', budgetCategory: null, jointCash: false,
        payingAccount: 'travelvisa', ...(flagged ? { savingsGoal: false } : {}) }];
    };
    const { data, error } = H.dataOf(w);
    if (error) throw error;
    const o = data.liveOverlay;
    const advice = shipped.F.recommend(data.plan, w.asOf, { debts: data.debts, currentPeriodActuals: o.currentPeriodActuals,
      operatingPlan: o.operatingPlan, observedCash: o.observedCash });
    return { data, advice };
  };
  const on = feeWorld(false), off = feeWorld(true);
  const onList = r => (r.advice.savingsFunding.rows || []).map(row => row.key);
  ok(onList(on).includes('yearly-bill:invented-annual-fee') && !onList(off).includes('yearly-bill:invented-annual-fee')
    && onList(off).includes('commitment:trip'),
    'a yearly card-paid fee is on the savings list, and leaves it (only it) when marked savingsGoal: false', JSON.stringify([onList(on), onList(off)]));
  ok(off.data.plan.bills.some(b => b.id === 'invented-annual-fee'), 'the flagged fee is still a bill in the plan');
  ok(off.advice.payPeriodViews.every(v => !(v.stackSummary && v.stackSummary.savings) || v.stackSummary.savings.items.every(x => !/invented-annual-fee/.test(x.id))),
    'the flagged fee is on no Savings card');
  // Mutant: ignoring the flag keeps the fee on the savings list.
  let savings = replaceOnce(readForecastSavingsSource(),
    '!disabled.has(row.id) && !notSavingsGoal.has(row.id)', '!disabled.has(row.id)', 'ignore savingsGoal in the funding sequence');
  savings = replaceOnce(savings,
    'disabled.has(bill.id) || notSavingsGoal.has(bill.id) ||', 'disabled.has(bill.id) ||', 'ignore savingsGoal for yearly bills');
  const ignored = copy({ ...SOURCE, savings }, 'ignore-savings-goal');
  {
    const { data } = feeWorld(true);
    const o = data.liveOverlay;
    const adv = ignored.F.recommend(data.plan, '2026-10-14', { debts: data.debts, currentPeriodActuals: o.currentPeriodActuals,
      operatingPlan: o.operatingPlan, observedCash: o.observedCash });
    ok((adv.savingsFunding.rows || []).some(row => row.key === 'yearly-bill:invented-annual-fee'), 'mutant caught: the savingsGoal flag ignored');
  }
}

console.log(failures ? `\n${failures} of ${checks} FAILED` : `\nAll ${checks} stack savings checks passed`);
process.exit(failures ? 1 : 0);
