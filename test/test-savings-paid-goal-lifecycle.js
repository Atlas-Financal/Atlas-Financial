'use strict';
// Invented $60 cost and $119 stock: payment relief is never a stock movement.
const test = require('node:test'), assert = require('node:assert/strict');
const F = require('../public/forecast');
const C = require('../scripts/planned-obligation-settlement-contract');
const fx = require('./fixtures/savings-daily-allocation-contract');
const { policy } = require('./fixtures/chronological-savings-data');
function input(day = '2026-10-07') {
  const x = policy(fx.advance(fx.fixture(), day));
  x.plan.savingsEarmarks.pools[0].goalRefs = [{kind:'commitment',id:'near'}];
  return x;
}
function evidence(cents = 6000, date = '2026-10-07') {
  return {commitments:[{goalId:'commitment:near',links:[{operationId:'invented-payment',
    effectiveDate:date,asOf:date,assignedCents:cents,reversals:[]}]}]};
}
function surfaces(day, eff) {
  const x=input(day), opts={...x.opts,settlementEvidence:eff};
  return {x,seq:F.fundingSequence(x.plan,day,opts),
    inventory:F.savingsInventory(x.plan,day,opts),
    funding:F.savingsDailyFunding(x.plan,[],day,opts)};
}
test('full payment is Paid through completion-period end and absent at next opening',()=>{
  for(const day of ['2026-10-07','2026-10-15']) {
    const p=surfaces(day,evidence());
    assert.equal(p.seq.find(r=>r.id==='near').paymentStatus,'paid');
    assert.equal(p.funding.backing.items.find(r=>r.id==='near').paymentStatus,'paid');
    assert.equal(p.inventory.pools[0].plannedGoals[0].paymentStatus,'paid');
    assert.equal(p.seq.find(r=>r.id==='near').need,0);
  }
  const p=surfaces('2026-10-16',evidence());
  assert.ok(!p.seq.some(r=>r.id==='near'));
  assert.ok(!p.funding.backing.items.some(r=>r.id==='near'));
  assert.ok(!p.inventory.pools[0].plannedGoals.some(g=>g.key==='commitment:near'));
});
for (const grouped of [false, true]) {
  test('Stack Savings leaves out a settlement-paid ' + (grouped ? 'group member' : 'standalone goal'), () => {
    const x = input();
    const [near, far] = x.plan.commitments;
    if (!grouped) delete near.group;
    near.confidence = 'estimated';
    far.date = '2026-11-10';
    const advice = F.recommend(x.plan, x.asOf, { ...x.opts, settlementEvidence: evidence(), debts: [] });
    assert.equal(advice.savingsFunding.backing.items.find(i => i.id === 'near').paymentStatus, 'paid');

    // The 60 payment settles near. It does not reduce the reported 95 + 24.
    // Home takes 24 first; far takes the remaining 95 of its 170. The paid
    // estimate supplies neither the group's position nor any goal's trust.
    const home = ['yearly-bill:home-cost', 24, 24, 'calculated'];
    const club = ['group:club', 95, 170, 'calculated'];
    for (const role of ['current', 'next']) {
      const { items, totals } = advice.payPeriodViews.find(v => v.timelineRole === role).stackSummary.savings;
      assert.ok(!totals.reasons.includes('rows-items-mismatch'));
      // In the next period home is due and stays on the list with its 24 until two weeks after its date (OD-062, #1802).
      assert.deepEqual(items.map(i => [i.id, i.saved, i.needed, i.trust]), [home, club], role);
      assert.deepEqual([totals.balance, totals.saved, totals.needed, totals.unallocated, totals.trust],
        [119, 119, 194, 0, 'calculated'], role);
    }
  });
}
test('partial, over-assigned and reversal-tainted payments never retire',()=>{
  for(const cents of [2500,6100]) {
    const p=surfaces('2026-10-30',evidence(cents));
    assert.equal(p.seq.find(r=>r.id==='near').need,cents===2500?35:null);
    assert.ok(p.funding.backing.items.concat(p.funding.unresolved).some(r=>r.id==='near'));
  }
  const e=evidence();e.commitments[0].links[0].reversals=[{cents:500,date:'2026-10-08'}];
  const p=surfaces('2026-10-30',e);
  assert.equal(p.seq.find(r=>r.id==='near').need,null);
  assert.notEqual(p.seq.find(r=>r.id==='near').paymentStatus,'paid');
});
test('effective date pins completion; future links and missing calendar never retire',()=>{
  assert.equal(surfaces('2026-10-15',evidence(6000,'2026-10-15')).seq.find(r=>r.id==='near').paymentStatus,'paid');
  assert.ok(!surfaces('2026-10-16',evidence(6000,'2026-10-15')).seq.some(r=>r.id==='near'));
  const e=evidence(6000,'2026-10-16');
  assert.equal(surfaces('2026-10-15',e).seq.find(r=>r.id==='near').need,60);
  assert.equal(surfaces('2026-10-16',e).seq.find(r=>r.id==='near').paymentStatus,'paid');
  assert.ok(!surfaces('2026-10-30',e).seq.some(r=>r.id==='near'));
  const x=input('2026-10-30');x.plan.income=[];
  assert.ok(F.fundingSequence(x.plan,x.asOf,{settlementEvidence:e}).some(r=>r.id==='near'));
});
test('Saved is not Paid; no extra stock draw, source mutation or manual-settlement reinterpretation',()=>{
  const e=evidence(), before=JSON.stringify(e), p=surfaces('2026-10-07',e);
  assert.equal(p.funding.stock.amount,119);
  assert.equal(p.funding.backing.items.find(r=>r.id==='near').saved,0);
  const saved=surfaces('2026-10-07',{commitments:[]});
  assert.equal(saved.funding.backing.items.find(r=>r.id==='near').saved,60);
  assert.notEqual(saved.seq.find(r=>r.id==='near').paymentStatus,'paid');
  assert.equal(p.x.plan.commitments[0].settledOn,undefined);
  assert.equal(F.commitmentSettledBy(p.x.plan.commitments[0],'2026-10-30'),false);
  p.x.plan.commitments[0].settledOn='2026-10-08';
  assert.equal(F.commitmentSettledBy(p.x.plan.commitments[0],'2026-10-07'),false);
  assert.equal(F.commitmentSettledBy(p.x.plan.commitments[0],'2026-10-08'),true);
  assert.equal(JSON.stringify(e),before);
});
test('operation replay retains withdrawn history while removing effective relief',()=>{
  const householdId='household-'+'a'.repeat(32),actorId='session-'+'c'.repeat(64);
  let body=C.adopt({householdId});
  const debit={accountId:'invented-account',currency:'cad',direction:'debit',date:'2026-10-07',cents:6000,posted:true};
  const commands=[{version:1,kind:'link',goalId:'commitment:near',txRef:'tx-'+'1'.repeat(32),
    evidence:debit,evidenceDigest:C.digest(debit),assignedCents:6000,asOf:'2026-10-07'},
    {version:1,kind:'retract',targetOperationId:'operation-'+'1'.repeat(32)}];
  commands.forEach((command,i)=>{
    const now=Date.parse('2026-10-07T12:00:00Z')+i*10;
    const prepared=C.prepare(body,{householdId,actorId,operationId:'operation-'+String(i+1).repeat(32),command,now});
    const result=C.confirmCandidate(body,{householdId,actorId,preview:prepared.preview,confirmationDigest:prepared.confirmationDigest,now:now+1});
    assert.equal(result.status,'candidate');body=result.document;
    if(i===0) assert.ok(!surfaces('2026-10-16',C.effectiveEvidence(JSON.parse(body))).seq.some(r=>r.id==='near'));
  });
  const state=JSON.parse(body);assert.equal(state.operations.length,2);
  assert.equal(surfaces('2026-10-16',C.effectiveEvidence(state)).seq.find(r=>r.id==='near').need,60);
});
test('selected future publications omit actual Paid goals even when no native expense remains',()=>{
  const x=input(),opts={...x.opts,settlementEvidence:evidence(),debts:[],weeklyVariable:0};
  const before=JSON.stringify(x), advice=F.recommend(x.plan,x.asOf,opts);
  assert.equal(advice.fundingSequence.find(r=>r.id==='near').paymentStatus,'paid');
  let checked=0;
  for(const view of advice.savingsFunding.periodViews.filter(v=>v.role==='past')) {
    for(const row of view.packet?.rows || []) assert.equal(row.paymentStatus,undefined);
  }
  for(const view of advice.savingsFunding.periodViews.filter(v=>['next','future'].includes(v.role))) {
    if(view.start<='2026-10-07')continue;
    assert.ok(!view.packet.plannedRequirements.items.some(i=>i.id==='near'));
    assert.ok(!view.packet.forecastClosing.items.some(i=>i.id==='near'));
    checked++;
  }
  assert.ok(checked>0);assert.equal(JSON.stringify(x),before);
});
test('split payments complete on the last effective date; groups keep their unpaid sibling',()=>{
  const e=evidence(2500,'2026-10-07');
  e.commitments[0].links.push({...e.commitments[0].links[0],operationId:'second-payment',assignedCents:3500,effectiveDate:'2026-10-16'});
  assert.equal(surfaces('2026-10-15',e).seq.find(r=>r.id==='near').need,35);
  assert.equal(surfaces('2026-10-16',e).seq.find(r=>r.id==='near').paidOn,'2026-10-16');
  const x=input('2026-10-30');x.plan.savingsEarmarks.pools[0].goalRefs=[{kind:'group',id:'club'}];
  const p=F.savingsInventory(x.plan,x.asOf,{settlementEvidence:e});
  assert.equal(p.pools[0].plannedGoals[0].target,170);
  assert.deepEqual(p.pools[0].plannedGoals[0].members,['goal:far']);
  assert.notEqual(p.pools[0].plannedGoals[0].paymentStatus,'paid');
});
test('zero cost and colliding native identity never establish payment retirement',()=>{
  for(const collision of ['duplicate','bill','zero']) {
    const x=input('2026-10-30');
    if(collision==='duplicate')x.plan.commitments.push({...x.plan.commitments[0]});
    if(collision==='bill')x.plan.bills.push({id:'near',amount:60,frequency:'once',date:'2026-10-21'});
    if(collision==='zero')x.plan.commitments[0].amount=0;
    const opts={settlementEvidence:evidence(collision==='zero'?0:6000)};
    if(collision==='zero') {
      assert.equal(F.scheduledAmountState(x.plan,x.asOf,'2026-11-30',opts).status,'unavailable');
      assert.equal(F.recommend(x.plan,x.asOf,{...x.opts,...opts,debts:[]}).savingsFunding.backing.status,'unavailable');
    } else assert.ok(F.fundingSequence(x.plan,x.asOf,opts).some(r=>r.id==='near'));
  }
});

// Scheduler join regression: a paid $60 goal emits no future expense, while
// the independent $170 goal retains $95 of the $119 stock after the $24 bill.
function scheduleInput(eff = evidence(6000,'2026-10-05')) {
  const x=input();
  const opts={...x.opts,settlementEvidence:eff,debts:[],weeklyVariable:0,horizonDays:91,viewDays:91};
  const advice=F.recommend(x.plan,x.asOf,opts);
  const sim=F.simulate(x.plan,x.asOf,opts),seq=F.fundingSequence(x.plan,x.asOf,opts);
  return {x,opts,advice,sim,seq,run:(walk=sim,rows=seq)=>F.planSpendPaydayFunding(x.plan,x.asOf,walk,rows,[])};
}
test('scheduler: fully Paid goal keeps the current funding schedule and unrelated goal figures ready',()=>{
  const p=scheduleInput(),s=p.advice.planSpendPaydayFunding;
  assert.equal(s.status,'ready');
  assert.equal(p.advice.savingsFunding.schedule.status,'ready');
  assert.equal(p.seq.find(r=>r.id==='near').paymentStatus,'paid');
  assert.equal(p.sim.events.filter(e=>e.id==='near').length,0,'no fabricated zero cash event');
  const paid=s.costs.find(c=>c.id==='near'),far=s.costs.find(c=>c.id==='far');
  assert.equal(paid.baseRequirement,0);
  assert.equal(paid.stillToFund,0);
  assert.equal(far.baseRequirement,170);
  assert.equal(far.protectedNow,95);
  assert.equal(far.actualSaved,null,'backing is not evidence of an actual transfer');
  assert.equal(far.stillToFund,75,'170 - 95 = 75, independent of the paid goal');
});
test('scheduler: a partial positive obligation still needs exactly one matching cash event',()=>{
  const p=scheduleInput(evidence(2500,'2026-10-05'));
  assert.equal(p.run().status,'ready');
  assert.equal(p.seq.find(r=>r.id==='near').need,35);
  const matches=p.sim.events.filter(e=>e.id==='near');assert.equal(matches.length,1);
  assert.equal(matches[0].amount,-35);
  for(const events of [p.sim.events.filter(e=>e.id!=='near'),[...p.sim.events,matches[0]],
    p.sim.events.map(e=>e.id==='near'?{...e,amount:-34}:e)]) {
    const s=p.run({...p.sim,events});
    assert.equal(s.status,'unavailable');assert.equal(s.reason,'Funding plan unavailable.');assert.doesNotMatch(s.reason,/Forecast|cash event/);
  }
});
test('scheduler: zero alone or an ambiguous/mismatched event cannot claim the Paid exception',()=>{
  const p=scheduleInput();
  for(const rows of [p.seq.map(r=>r.id==='near'?{...r,paymentStatus:undefined}:r),
    p.seq.map(r=>r.id==='near'?{...r,linkedPaid:59}:r)]) assert.equal(p.run(p.sim,rows).status,'unavailable');
  const unexpected={id:'near',date:'2026-10-21',kind:'commitment',amount:-1};
  assert.equal(p.run({...p.sim,events:[...p.sim.events,unexpected]}).status,'unavailable');
});
test('scheduler: reversal, over-assignment and ambiguous native identity still withhold',()=>{
  for(const mode of ['reverse','over','duplicate']) {
    const eff=evidence(mode==='over'?6100:6000,'2026-10-05');
    if(mode==='reverse')eff.commitments[0].links[0].reversals=[{cents:500,date:'2026-10-06'}];
    const x=input();if(mode==='duplicate')x.plan.commitments.push({...x.plan.commitments[0]});
    const a=F.recommend(x.plan,x.asOf,{...x.opts,settlementEvidence:eff,debts:[],weeklyVariable:0});
    assert.equal(a.planSpendPaydayFunding.status,'unavailable',mode);
  }
});

// Dale (#821 7566240924): a goal with a month and no day finishes at the END of that month. Its 15th is only the planning day.
// Invented figures: the 60 goal "near" is given the month "by Oct 2026" instead of an exact date.
test('a month-only goal stays open and funded through the month, finishes on the 1st; an exact-dated goal is unchanged', () => {
  const read = (day, monthOnly) => {
    const x = input(day);
    delete x.plan.commitments.find(row => row.id === 'near').group;
    if (monthOnly) { const near = x.plan.commitments.find(row => row.id === 'near'); near.when = 'by Oct 2026'; delete near.date; }
    const funding = F.savingsDailyFunding(x.plan, [], day, x.opts);
    const item = funding.backing.items.find(row => row.id === 'near');
    const advice = F.recommend(x.plan, x.asOf, { ...x.opts, debts: [] });
    const card = advice.payPeriodViews.find(v => v.timelineRole === 'current').stackSummary.savings.items.find(row => row.id === 'commitment:near');
    const next = advice.payPeriodViews.find(v => v.timelineRole === 'next').stackSummary?.savings?.items.find(row => row.id === 'commitment:near');
    return { date: item.date, finished: item.finished === true, needed: item.needed, saved: item.saved, card: card ? [card.saved, card.needed] : null,
      next: next ? [next.saved, next.needed] : null };
  };
  for (const day of ['2026-10-15', '2026-10-16', '2026-10-31']) {
    const month = read(day, true);
    assert.equal(month.date, '2026-10-15', 'its 15th stays the planning day');
    assert.deepEqual([month.finished, month.needed, month.saved], [false, 60, 60], 'open and funded on ' + day);
    assert.deepEqual(month.card, [60, 60], 'and on the card on ' + day);
    assert.deepEqual(month.next, [60, 60], 'and still on the next card, across the pay opening (the 16th and the 31st open a new period)');
  }
  const first = read('2026-11-01', true);
  assert.deepEqual([first.finished, first.needed, first.saved], [true, 0, 0], 'finished on the 1st of the next month');
  assert.deepEqual(first.card, [null, null], 'and a figure-less record on the card (OD-062), as an exact-dated finished goal is');
  assert.deepEqual(first.next, [null, null], 'and on the next card');
  // Control: the exact-dated goal still finishes the day after its own date.
  assert.equal(read('2026-10-21', false).finished, false);
  assert.equal(read('2026-10-22', false).finished, true);
});

// Dot (#2307 7566070356): finishing a goal by date makes nothing newly actionable. The earmark inventory keeps its instruction
// gate withheld (no funding proposal, contribution or transfer is eligible) before, on and after the goal's date and its month end.
test('a date-finished or month-only goal never makes funding instructions eligible', () => {
  for (const monthOnly of [false, true]) {
    for (const day of ['2026-10-14', '2026-10-22', '2026-10-31', '2026-11-01']) {
      const x = input(day);
      if (monthOnly) { const near = x.plan.commitments.find(row => row.id === 'near'); near.when = 'by Oct 2026'; delete near.date; }
      const inventory = F.savingsInventory(x.plan, day, x.opts);
      assert.equal(inventory.incrementalInstructions, 'withheld', (monthOnly ? 'month-only ' : 'dated ') + day);
      const funding = F.savingsDailyFunding(x.plan, [], day, x.opts);
      assert.ok(!funding.contributions?.length && !funding.transfers?.length, 'no contribution or transfer is proposed on ' + day);
    }
  }
});
