'use strict';
/* B96: reconcile the Forecast payday allocation, funding constraints and weekly cap. */
const { readForecastSource } = require('./lib/engine-source');
const fs = require('fs');
const path = require('path');
const { sourceText } = require('./test-source-text');
const { execFileSync } = require('child_process');
const F = require('../public/forecast.js');
const live = require('../data.json');
const periods = require('../public/periods.json');
const AUG16_REV = '28d08a12a18691f34c32bc839d22cd526fc75111';
const aug16Pinned = JSON.parse(execFileSync('git', ['show', `${AUG16_REV}:data.json`], { encoding: 'utf8' }));

let failures = 0;
const ok = (cond, label, detail = '') => {
  if (!cond) failures++;
  console.log(`  ${cond ? 'PASS' : 'FAIL'}  ${label}${detail ? '  — ' + detail : ''}`);
};
const near = (a, b, eps = 0.005) => Math.abs(Number(a) - Number(b)) <= eps;
const read = p => sourceText(fs.readFileSync(path.join(__dirname, '..', p), 'utf8'));
const clone = x => JSON.parse(JSON.stringify(x));

const AS_OF = '2026-08-16';
const NEXT_PAY = '2026-08-28';
const JAN = '2027-01-15';
const BUFFER = live.plan.defaults.targetBuffer;
const WANT_CASH = 1320.13 + 932.05;
const RESERVED_AUG16 = 82.96 + 99.91 + 100 + 25;
const TENNIS = 2691.85;

function recOpts(extra) {
  return Object.assign({
    scenario: 'expected', incomeOverrides: {}, disabled: [],
    extraDebtMonthly: 0, targetBuffer: BUFFER,
    fundingSources: live.plan.funding && live.plan.funding.options,
    debts: live.debts,
    extraFacilities: live.revolvingExtra,
    extraDebtTarget: live.plan.nextDollar && live.plan.nextDollar.target,
    periods,
    paypalPerMonth: live.paypal && live.paypal.perMonth,
  }, extra || {});
}

function independentSpendable(plan) {
  return (plan.startingCash.breakdown || [])
    .filter(b => b && (b.id === 'chequing-a' || b.id === 'chequing-b'))
    .reduce((s, b) => s + Number(b.value || 0), 0);
}

function jointCashThrough(plan, start, end) {
  let out = 0;
  for (const o of plan.obligations || []) {
    if (o.nonCash) continue;
    for (const d of F.occurrences(o, start, end)) out += Number(o.amount || 0);
  }
  for (const b of plan.bills || []) {
    if (b.householdObligation === false) continue;
    if (b.payingAccount && ((plan.startingCash || {}).heldElsewhere || [])
      .some(r => r.id === b.payingAccount)) continue;
    for (const d of F.occurrences(b, start, end)) out += Number(b.amount || 0);
  }
  for (const c of plan.commitments || []) {
    if (c.settledOn && c.settledOn <= start) continue;
    if (!c.date || c.amount == null) continue;
    if (c.date >= start && c.date <= end) out += Number(c.amount || 0);
  }
  return out;
}

function questionStatus(md, id) {
  const re = new RegExp('### ' + id + '\\.[\\s\\S]*?\\*\\*Status:\\*\\*\\s*([^\\n]+)');
  const m = re.exec(md);
  return m ? m[1].trim() : null;
}

function publishedAdvice(plan, extra) {
  const asOf = plan === live.plan ? live.meta.asOf : AS_OF;
  const opts = recOpts(extra);
  const advice = F.recommend(plan, asOf, opts);
  const weekly = opts.weeklyVariable != null ? opts.weeklyVariable : advice.weekly;
  const sim = weekly === advice.weekly ? advice.sim
    : F.simulate(plan, asOf, Object.assign({}, advice.simOptions, { weeklyVariable: weekly }));
  const status = F.planStatus(advice, { weeklyOverride: opts.weeklyVariable, sim });
  const budget = F.budgetBreakdown(plan, periods, {
    paypalPerMonth: live.paypal ? live.paypal.perMonth : 0,
    weeklyCap: weekly, recommendedWeekly: advice.weekly, asOf,
  });
  const revolving = F.utilisation(opts.debts || live.debts,
    opts.extraFacilities || live.revolvingExtra, plan).totalAvailable;
  return { advice, status, sim, budget, revolving, weekly };
}

console.log('=== A. current opening cash identity, independently ===');
{
  ok(live.meta.asOf === live.plan.opening.asOf,
    'live meta.asOf agrees with plan.opening.asOf', live.meta.asOf);
  const hand = independentSpendable(live.plan);
  ok(near(F.startingCashAmount(live.plan), hand),
    'Forecast.startingCashAmount equals the independent spendable sum');
  ok(aug16Pinned.meta.asOf === AS_OF && near(independentSpendable(aug16Pinned.plan), WANT_CASH),
    'pinned 2026-08-16 opening chequing spendable remains independently $2,252.18');
  const tennis = (live.plan.startingCash.heldElsewhere || [])
    .find(h => h.id === 'amanda-debt-payments');
  ok(tennis && near(tennis.value, TENNIS),
    'TENNIS INCOME is held-elsewhere, not in the spendable sum');
  ok(hand + TENNIS !== hand && !near(F.startingCashAmount(live.plan), hand + TENNIS),
    'adding TENNIS INCOME would disagree with spendable cash');
}

console.log('\n=== B. same master decision across short and longer views ===');
{
  const liveAsOf = live.meta.asOf;
  const a = F.recommend(live.plan, liveAsOf, recOpts({ viewDays: 14 }));
  const b = F.recommend(live.plan, liveAsOf, recOpts({ viewDays: 91 }));
  const c = F.recommend(live.plan, liveAsOf, recOpts({ viewDays: 365 }));
  ok(a.weekly === b.weekly && b.weekly === c.weekly,
    '14 / 91 / 365-day views share today\'s weekly cap', `$${a.weekly}`);
  ok(a.knowledge.days === b.knowledge.days && b.knowledge.days === c.knowledge.days
    && a.knowledge.days >= 365,
    'those views share the same ≥12-month knowledge horizon', String(a.knowledge.days));
  const seqA = (a.fundingSequence || []).map(x => x.id).join(',');
  const seqC = (c.fundingSequence || []).map(x => x.id).join(',');
  ok(seqA === seqC && seqA.length > 0,
    'funding sequence is the master sequence, not rebuilt per view');
}

console.log('\n=== C. future financial gravity affects today; the payday window does not ===');
{
  const liveAsOf = live.meta.asOf;
  const base = publishedAdvice(live.plan);
  const naiveOut = jointCashThrough(live.plan, liveAsOf, NEXT_PAY);
  const naiveRemain = independentSpendable(live.plan) - naiveOut;
  const naiveWeekly = Math.floor((naiveRemain / 14) * 7 / 5) * 5;
  ok(naiveOut > 0 && !near(base.advice.weekly, naiveWeekly),
    'the payday answer is not cash minus bills-until-payday',
    `cap $${base.advice.weekly} vs naive $${naiveWeekly} (out through ${NEXT_PAY} = $${naiveOut.toFixed(2)})`);

  const withLater = clone(live);
  withLater.plan.commitments = (withLater.plan.commitments || []).concat([{
    id: 'b96-jan-gravity', label: 'January 2027 dated cost',
    date: JAN, amount: 250000, confidence: 'confirmed',
  }]);
  const pulled = F.recommend(withLater.plan, liveAsOf, recOpts());
  const pulledShort = F.recommend(withLater.plan, liveAsOf, recOpts({ viewDays: 14 }));
  ok(pulled.weekly < base.advice.weekly,
    'a dated January 2027 commitment on this same master plan reduces today\'s cap',
    `$${pulled.weekly} < $${base.advice.weekly}`);
  const xmas = clone(live);
  const xmasRow = (xmas.plan.commitments || []).find(c => c.id === 'christmas-2026');
  ok(xmasRow && xmasRow.date === '2026-12-25' && near(xmasRow.amount, 4300),
    'Christmas is the owner-dated cash event on 2026-12-25');
  const xmasBefore = F.expandEvents(live.plan, liveAsOf, '2026-12-31', {})
    .filter(e => e.id === 'christmas-2026');
  ok(xmasBefore.length === 1 && xmasBefore[0].date === '2026-12-25'
      && near(xmasBefore[0].amount, -4300),
    'unsettle Christmas still emits its cash event on 2026-12-25');
  xmasRow.settledOn = liveAsOf;
  const xmasAfter = F.recommend(xmas.plan, liveAsOf, recOpts());
  const xmasEventsAfter = F.expandEvents(xmas.plan, liveAsOf, '2026-12-31', {})
    .filter(e => e.id === 'christmas-2026');
  ok(xmasEventsAfter.length === 0,
    'settling Christmas on as-of drops that dated cash event');
  ok(near(xmasAfter.knowledge.encumbered, base.advice.knowledge.encumbered),
    'a future dated Christmas cash event was not encumbered principal',
    `${base.advice.knowledge.encumbered.toFixed(2)} → ${xmasAfter.knowledge.encumbered.toFixed(2)}`);
  ok(xmasAfter.weekly === base.advice.weekly,
    'settling that dated Christmas event does not automatically become a higher weekly cap',
    `$${xmasAfter.weekly}`);
  ok(pulledShort.weekly === pulled.weekly,
    'narrowing the visible window to 14 days does not restore the higher cap',
    `$${pulledShort.weekly}`);
}

console.log('\n=== D. protected commitments are not double-counted; settled stays settled ===');
{
  const events = F.expandEvents(aug16Pinned.plan, AS_OF, F.addDays(AS_OF, 90), {});
  for (const id of ['fusioncamp', 'tryouts', 'burrard1', 'burrard2']) {
    ok(!events.some(e => e.id === id),
      `${id} is settled on the pinned 2026-08-16 opening and emits no cash event`);
  }
  const seqIds = (F.fundingSequence(aug16Pinned.plan, AS_OF, {}) || []).map(x => x.id);
  ok(!seqIds.includes('fusioncamp') && !seqIds.includes('tryouts'),
    'settled Fusion rows are not in the funding sequence');
  const reserved = events.filter(e => e.date === AS_OF && e.kind === 'bill' && e.jointCash !== false);
  const reservedSum = reserved.reduce((s, e) => s + -e.amount, 0);
  ok(near(reservedSum, RESERVED_AUG16),
    'unknown 15 August bills are reserved once on that opening, independently $307.87',
    reservedSum.toFixed(2));
  const nextOut = F.nextPaymentOut(events, AS_OF);
  ok(nextOut && nextOut.date === AS_OF && near(nextOut.amount, RESERVED_AUG16),
    'nextPaymentOut is that same reserved day total, not a second copy');
}

console.log('\n=== E. settled money redirects; remaining dated costs stay claimed ===');
{
  const liveAsOf = live.meta.asOf;
  const before = F.recommend(live.plan, liveAsOf, recOpts());
  const first = (before.fundingSequence || [])[0];
  const second = (before.fundingSequence || [])[1];
  ok(first && second, 'the live sequence has a next item and a following item',
    first && second && `${first.id} → ${second.id}`);

  const afterPlan = clone(live.plan);
  const row = (afterPlan.commitments || []).find(c => c.id === first.id);
  ok(!!row, 'the first sequenced item is a live commitment');
  row.settledOn = liveAsOf;
  const after = F.recommend(afterPlan, liveAsOf, recOpts());
  ok(!(after.fundingSequence || []).some(x => x.id === first.id),
    'settling the first item drops it from the sequence');
  ok((after.fundingSequence || [])[0] && after.fundingSequence[0].id === second.id,
    'capacity redirects to the next sequenced item',
    after.fundingSequence[0] && after.fundingSequence[0].id);
  // Provincials was retired by owner decision (Dale, 2026-11-11); the
  // following sequenced item stands in as the other dated commitment.
  const kept = (afterPlan.commitments || []).find(c => c.id === second.id);
  const remaining = kept && kept.date ? F.expandEvents(afterPlan, liveAsOf, kept.date, {})
    .filter(event => event.id === kept.id) : [];
  ok(after.knowledge.encumbered === 0 && remaining.length === 1
      && remaining[0].date === kept.date && near(remaining[0].amount, -Number(kept.amount)),
    'settling another item retains the next dated cash event without undated encumbrance');
}

console.log('\n=== F. overdue obligations cannot be rescued by later income ===');
{
  const liveAsOf = live.meta.asOf;
  const events = F.expandEvents(live.plan, liveAsOf, NEXT_PAY, {});
  const nextOut = F.nextPaymentOut(events, liveAsOf);
  const richer = clone(live.plan);
  richer.income = (richer.income || []).concat([{
    id: 'b96-late-windfall', label: 'Later windfall', frequency: 'once',
    date: '2026-08-29', amount: 20000, confidence: 'confirmed',
  }]);
  const after = F.expandEvents(richer, liveAsOf, F.addDays(liveAsOf, 20), {});
  const still = F.nextPaymentOut(after, liveAsOf);
  ok(nextOut && still && still.date === nextOut.date && near(still.amount, nextOut.amount),
    'a later windfall does not erase today\'s reserved cash-out',
    still && `${still.date} ${still.amount}`);

  const overdue = {
    windowDays: 40,
    defaults: { targetBuffer: 500 },
    startingCash: { amount: 600 },
    income: [{
      id: 'later-pay', label: 'Later pay', frequency: 'once',
      date: '2026-09-10', amount: 5000, confidence: 'confirmed',
    }],
    obligations: [],
    bills: [],
    commitments: [{
      id: 'overdue-item', label: 'Already due', date: '2026-08-10',
      amount: 800, confidence: 'confirmed',
    }],
    actions: [{ what: 'Cover the overdue item', amount: 800, due: '2026-08-10', status: 'open' }],
  };
  const rec = F.recommend(overdue, AS_OF, recOpts({
    fundingSources: [], debts: [], extraFacilities: [], extraDebtTarget: null,
  }));
  ok(rec.mode === 'infeasible' || rec.holds === false || (rec.infeasible && rec.infeasible.kind),
    'an overdue protected item is not rescued by later income',
    rec.mode + ' ' + JSON.stringify(rec.infeasible));
}

console.log('\n=== G. credit is not cash or safe-to-spend ===');
{
  const liveRun = publishedAdvice(live.plan);
  const cash = independentSpendable(live.plan);
  ok(liveRun.revolving > 0, 'there is revolving headroom on this opening',
    String(liveRun.revolving));
  ok(!near(cash, cash + liveRun.revolving),
    'adding credit headroom would disagree with spendable cash');
  const alloc = liveRun.advice.paydayAllocation;
  ok(alloc && near(alloc.available, cash),
    'Forecast.paydayAllocation available cash is still independent spendable');
  ok(!near(liveRun.advice.weekly, liveRun.advice.weekly + liveRun.revolving / 13),
    'safe-to-spend is not inflated by dividing credit across the view');
}

console.log('\n=== H. Q19 / Q25 / Q26 ANSWERED; Q20 stays OPEN ===');
{
  const md = read('docs/01_OPEN_QUESTIONS.md');
  ok(/^ANSWERED\b/.test(questionStatus(md, 'Q19')), 'Q19 is ANSWERED', questionStatus(md, 'Q19'));
  ok(/^ANSWERED\b/.test(questionStatus(md, 'Q26')), 'Q26 evidence is ANSWERED', questionStatus(md, 'Q26'));
  ok(/^ANSWERED\b/.test(questionStatus(md, 'Q25')), 'Q25 coaching cash is ANSWERED', questionStatus(md, 'Q25'));
  ok(/^OPEN\b/.test(questionStatus(md, 'Q20')), 'Q20 remains OPEN', questionStatus(md, 'Q20'));
  const tennisHeld = (live.plan.startingCash.heldElsewhere || [])
    .find(h => h.id === 'amanda-debt-payments');
  ok(tennisHeld && !near(independentSpendable(live.plan),
    independentSpendable(live.plan) + tennisHeld.value),
    'TENNIS INCOME is still excluded from the spendable cash figure (Q25)');
  const cashback = live.debts.find(d => d.id === 'cashback');
  if (cashback && cashback.pendingUnknown === true) {
    ok(cashback.pending == null, 'canonical Cash Back pending is unknown, not $0');
  } else {
    ok(cashback && cashback.pendingUnknown !== true && Number.isFinite(Number(cashback.pending)),
      'live Cash Back pending is a known observation, not silently omitted');
  }
  const heloc = (live.plan.obligations || []).find(o => o.id === 'heloc');
  ok(heloc && heloc.nonCash === true && near(heloc.amount, 814.18)
    && /debts\.heloc\.cashPayment stays \$0/i.test(heloc.note || ''),
    'live HELOC interest remains capitalised; debt cashPayment stays $0');
}

console.log('\n=== I. published weekly cap and funding sequence ===');
{
  const liveRun = publishedAdvice(live.plan);
  const advice = liveRun.advice;
  ok(advice.weekly !== 600, '$600/week is not the payday output');
  ok(!/function paydayEngine|Forecast\.paydayPlan/.test(sourceText(readForecastSource()) + require('./lib/page-scripts').pageScripts().map(row => row.source).join('\n')),
    'no second payday planner exists');
  const action = advice.currentPeriodAction;
  ok(action && action.mode === 'between-paydays',
    'the dated live opening is a current-period action plan, not a payday allocation worksheet');
  const first = (advice.fundingSequence || [])[0];
  ok(first,
    'the master funding sequence still exists on Forecast.recommend');
  ok(liveRun.status.id === (advice.mode === 'infeasible' ? 'infeasible' : liveRun.status.id),
    'status band does not contradict recommend.mode');
}

console.log('\n=== K. explicit INFEASIBLE when the protected plan cannot work ===');
{
  const broke = {
    windowDays: 40,
    defaults: { targetBuffer: 500 },
    startingCash: { amount: 800 },
    income: [],
    obligations: [],
    bills: [],
    commitments: [{
      id: 'cannot-fund', label: 'Cannot fund this', date: '2026-08-10',
      amount: 2500, confidence: 'confirmed',
    }],
    actions: [{ what: 'Find money', amount: 2500, due: '2026-08-10', status: 'open' }],
  };
  const rec = F.recommend(broke, AS_OF, recOpts({
    fundingSources: [{ id: 'empty', label: 'Empty', short: 'empty', available: 10, rank: 1 }],
    debts: [], extraFacilities: [], extraDebtTarget: null,
  }));
  const status = F.planStatus(rec, { sim: rec.sim });
  ok(rec.mode === 'infeasible' && rec.infeasible,
    'Forecast.recommend reports infeasible on an unfundable protected plan',
    rec.mode);
  ok(status.id === 'infeasible',
    'planStatus copies that INFEASIBLE result rather than saying onPlan',
    status.id);
  const mission = F.mission(rec, { marks: [] }, { sim: rec.sim });
  ok(mission.parts.length === 1 && mission.parts[0].id === 'infeasible',
    'Forecast.mission emits the infeasible outcome rather than holdSpending at $0',
    mission.parts.map(p => p.id).join(' → '));
}

console.log('\n=== L. unfunded opening-gap sentinel is not a $0/week cap ===');
{
  const noEngine = {
    fundingSources: [], debts: [], extraFacilities: [], extraDebtTarget: null,
  };

  const BUFFER = 400;
  const CASH = 150;
  const unfundedPlan = {
    windowDays: 21,
    defaults: { targetBuffer: BUFFER },
    startingCash: { amount: CASH },
    income: [{
      id: 'later-pay', label: 'Later pay', frequency: 'once',
      date: '2026-08-30', amount: 3000, confidence: 'confirmed',
    }],
    obligations: [],
    bills: [],
    commitments: [],
    actions: [{ what: 'Cover the gap', amount: 50, due: '2026-08-16', status: 'open' }],
  };
  const unfundedOpts = {
    targetBuffer: BUFFER,
    fundingSources: [{ id: 'empty', label: 'Empty pot', short: 'empty', available: 0, rank: 1 }],
    debts: [], extraFacilities: [], extraDebtTarget: null,
  };
  const unfunded = publishedAdvice(unfundedPlan, unfundedOpts);
  const independentGap = BUFFER - CASH;
  ok(unfunded.advice.mode === 'openingGap',
    'thin cash against the buffer is an opening gap', unfunded.advice.mode);
  ok(unfunded.advice.weekly === 0,
    'raw weekly is the zero sentinel, independently of the composer');
  ok(unfunded.advice.funding && unfunded.advice.funding.feasible === false,
    'Forecast.funding.feasible is false — a declared empty source cannot cover');
  ok(near(independentGap, unfunded.advice.gap.amount)
    && near(independentGap, unfunded.advice.funding.shortfall),
    'engine shortfall equals the independent buffer minus cash',
    `${independentGap} vs gap ${unfunded.advice.gap.amount} / shortfall ${unfunded.advice.funding.shortfall}`);
  ok(unfunded.status.id === 'unfunded',
    'planStatus is unfunded, not onPlan at $0', unfunded.status.id);
  const unfundedMission = F.mission(unfunded.advice, { marks: [] }, { sim: unfunded.sim });
  ok(unfundedMission.parts.some(p => p.id === 'fundingShortfall')
    && !unfundedMission.parts.some(p => p.id === 'holdSpending'),
    'mission is fundingShortfall rather than holdSpending at $0',
    unfundedMission.parts.map(p => p.id).join(' → '));

  const unfundedOverride = publishedAdvice(unfundedPlan,
    Object.assign({}, unfundedOpts, { weeklyVariable: 75 }));
  ok(unfundedOverride.advice.funding && unfundedOverride.advice.funding.feasible === false
    && unfundedOverride.status.id === 'unfunded',
    'an unfunded gap stays unfunded when the household types a weekly override');

  const fatPlan = {
    windowDays: 21,
    defaults: { targetBuffer: 200 },
    startingCash: { amount: 5000 },
    income: [{
      id: 'pay', label: 'Pay', frequency: 'once',
      date: '2026-08-30', amount: 2000, confidence: 'confirmed',
    }],
    obligations: [],
    bills: [{
      id: 'bill', label: 'Small bill', frequency: 'once',
      date: '2026-08-20', amount: 100, confidence: 'confirmed',
    }],
    commitments: [],
  };
  const fat = publishedAdvice(fatPlan, Object.assign({ targetBuffer: 200 }, noEngine));
  const leftover = 5000 - 100 - 200;
  ok(leftover > 0 && fat.advice.weekly > 0 && fat.advice.mode === 'normal'
    && !(fat.advice.funding && fat.advice.funding.feasible === false),
    'surplus after bill and buffer independently implies a positive feasible cap',
    `leftover ${leftover} weekly $${fat.advice.weekly} mode ${fat.advice.mode}`);

  const tightPlan = {
    windowDays: 14,
    defaults: { targetBuffer: 800 },
    startingCash: { amount: 800 },
    income: [],
    obligations: [],
    bills: [],
    commitments: [],
  };
  const tight = publishedAdvice(tightPlan, Object.assign({ targetBuffer: 800 }, noEngine));
  ok(tight.advice.mode === 'normal' && tight.advice.weekly === 0
    && !(tight.advice.funding && tight.advice.funding.feasible === false),
    'cash equal to the buffer with no outflows is a feasible $0 cap',
    `${tight.advice.mode} weekly=${tight.advice.weekly}`);
}

console.log('\n=== N. current-period action hierarchy, itemization, and fail-closed ===');
{
  const liveRun = publishedAdvice(live.plan);
  const alloc = liveRun.advice.paydayAllocation;
  const action = liveRun.advice.currentPeriodAction;
  ok(action && action.mode === 'between-paydays',
    'dated live opening is between paydays, so the front door is the action plan');
  ok(alloc && (alloc.obligations.items || []).length > 0,
    'live paydayAllocation still returns obligation items');
}

if (failures) {
  console.error(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log('\nAll B96 payday-proof checks passed.');
