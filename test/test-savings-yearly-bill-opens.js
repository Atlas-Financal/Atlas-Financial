'use strict';
// A yearly bill that Savings pays (asked for by the owner, January 1, 2027; six months is the lead's choice): once its grace ends (or paid), the next one is on no Savings card until the first day of
// the month six months before it is due. Invented household: a cover of 300 every February 20, first in 2027, so the one of 2028 opens on
// August 1, 2027; and a boat of 900,000, due after both, that takes every other dollar. Every expected figure is worked by hand.
const test = require('node:test');
const assert = require('node:assert/strict');
const H = require('./acceptance/harness');
const F = require('../public/forecast');
const { loadStackPage } = require('./lib/budget-page-harness');

const COVER = { id: 'cover', label: 'Invented cover', frequency: 'yearly', month: 2, day: 20, firstDue: '2027-02-20', amount: 300,
  confidence: 'confirmed', jointCash: false };
const BOAT = 900000;

function read(day, { bill = {}, tag = null, card = false, boat = BOAT, stock = 1000, posted = null } = {}) {
  const payday = F.addDays('2026-10-09', 14 * Math.floor(F.diffDays('2026-10-09', day) / 14));
  const w = H.baseWorld(day);
  w.savingsPool = {};
  w.accounts.find(row => row.id === 'savings').value = stock;
  w.windowStart = F.addDays(payday, -60);
  // The label opens the 2027 pay figures, so that the cards run to the end of 2027.
  w.income[0].label = 'Payroll - Seaspan';
  w.commitments = [{ id: 'boat', label: 'Invented boat', date: '2028-06-01', amount: boat, confidence: 'confirmed', sinkingFund: true }];
  w.bills = [{ ...COVER, ...bill }];
  w.transactions = [H.lm({ date: payday, amount: -1400, category: 'Payroll', account: 'chequing-a', payee: 'Invented employer' })];
  if (tag || tag === 0) {
    w.tags = [{ id: 731, name: 'Invented tag' }];
    w.links = [{ goalRef: { kind: 'yearly-bill', id: 'cover' }, tagId: '731', occurrenceDate: '2027-02-20', effectiveFrom: w.windowStart, effectiveThrough: '2027-03-06' }];
    if (tag !== 0) w.transactions.push(H.lm({ date: posted || (typeof tag === 'number' ? '2027-02-22' : '2027-02-18'), amount: typeof tag === 'number' ? tag : 300, account: 'savings', payee: 'Invented insurer', tags: [731] }));
  }
  w.planPatch = plan => {
    plan.opening.priorAsOf = payday;
    if (card) plan.obligations = [...(plan.obligations || []), { id: 'inv-min', label: 'Invented card minimum', debtId: 'inv-card', amount: 1, frequency: 'monthly', day: 1, confidence: 'confirmed' }];
    plan.savingsEarmarks.pools[0].goalRefs.push({ kind: 'yearly-bill', id: 'cover' });
    plan.payrollPlanningAssumptions = { salaryRaiseFactor: 1, bonusRate: 0, authorizedThroughYear: 2027 };
  };
  H.resetCaptures();
  const { data, error } = H.dataOf(w);
  assert.ifError(error);
  const opts = { ...data.plan.defaults, debts: data.debts || [], ...data.liveOverlay };
  const advice = F.recommend(data.plan, day, opts);
  const view = start => advice.payPeriodViews.find(row => row.start === start);
  return { data, opts, advice, view, card: start => view(start).stackSummary.savings,
    now: role => advice.payPeriodViews.find(row => row.timelineRole === role).stackSummary.savings };
}
const cents = value => Math.round(value * 100);
const due = card => [...(card.details || []), ...(card.rowDetails || [])].find(row => row.key === 'yearly-bill:cover')?.dueOn;
// With the cover: 300 of 300, the boat the rest, 900,300 needed. Without it: the boat takes all.
function withCover(card, date, text) {
  const left = (cents(card.totals.balance) - 30000) / 100;
  assert.deepEqual(card.items.map(row => [row.id, row.saved, row.needed]), [['yearly-bill:cover', 300, 300], ['commitment:boat', left, BOAT]], text);
  assert.deepEqual([card.totals.saved, card.totals.needed, card.totals.unallocated], [card.totals.balance, BOAT + 300, 0], text);
  assert.equal(due(card), date, text + ': its date');
}
function withoutCover(card, text) {
  assert.deepEqual(card.items.map(row => [row.id, row.saved, row.needed]), [['commitment:boat', card.totals.balance, BOAT]], text);
  assert.deepEqual([card.totals.saved, card.totals.needed, card.totals.goal, card.totals.unallocated], [card.totals.balance, BOAT, BOAT, 0], text);
  assert.equal(due(card), undefined, text);
}

test('the later cards: this year\'s bill to its date, then nothing, then the next one from August 1', async () => {
  const r = read('2026-10-14');
  const starts = r.advice.payPeriodViews.filter(row => row.timelineRole === 'future').map(row => row.start);
  for (const start of ['2027-02-12', '2027-02-26', '2027-07-30', '2027-08-13']) assert.ok(starts.includes(start), start);
  for (const start of starts) {
    if (start <= '2027-02-20') withCover(r.card(start), '2027-02-20', start);
    else if (start < '2027-08-01') withoutCover(r.card(start), start);
    else withCover(r.card(start), '2028-02-20', start);
  }
  // This year's 300 leaves the projected Savings once on its date: 300 less than the Surplus alone would make it. The next one takes nothing on the way.
  const grows = (from, to) => cents(r.card(to).totals.balance) - cents(r.card(from).totals.balance) - cents(r.view(from).stackSummary.surplus.amount);
  assert.equal(grows('2027-02-12', '2027-02-26'), -30000);
  assert.equal(grows('2027-02-26', '2027-03-12'), 0);
  assert.equal(grows('2027-07-30', '2027-08-13'), 0);

  const page = await loadStackPage({ data: r.data });
  const text = start => { page.selectPeriod(start);
    return ((page.blockHtml('cards').match(/<details[^>]*data-stack-card="savings"[\s\S]*?<\/ul><\/details>/) || [''])[0]).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' '); };
  assert.match(text('2027-02-12'), /Invented cover Feb 20, 2027 \$300 of \$300 /);
  assert.ok(!text('2027-07-30').includes('Invented cover'));
  assert.match(text('2027-08-13'), /Invented cover Feb 20, 2028 \$300 of \$300 /);
  assert.equal(page.errors.length, 0);
});

test('a later card that starts on the opening day has it, one that starts the day before has not', () => {
  const r = read('2026-10-14');
  const keys = start => F.savingsLinkTarget.rosterAhead(r.data.plan, '2026-10-14', r.opts, r.advice.savingsFunding, start, new Map())
    .funding.backing.items.map(item => item.key).filter(key => key.startsWith('cover'));
  assert.deepEqual(keys('2027-07-31'), ['cover@2027-02-20']);
  assert.deepEqual(keys('2027-08-01'), ['cover@2027-02-20', 'cover@2028-02-20']);
});

test('the same on the real card, by the day asked', () => {
  for (const day of ['2027-02-19', '2027-02-20', '2027-02-21']) {
    const r = read(day);
    withCover(r.now('current'), '2027-02-20', day);
    if (day === '2027-02-21') withoutCover(r.now('next'), day + ' next');
    else withCover(r.now('next'), '2027-02-20', day + ' next');
  }
  for (const day of ['2027-03-07', '2027-07-31']) {
    const r = read(day);
    withoutCover(r.now('current'), day);
    // The next card goes by its own first day: on July 31 that is August 13.
    if (day === '2027-07-31') withCover(r.now('next'), '2028-02-20', day + ' next');
    else withoutCover(r.now('next'), day + ' next');
    assert.ok(!F.fundingSequence(r.data.plan, day, r.opts).some(row => row.id === 'cover'), day + ': no need anywhere else');
  }
  const r = read('2027-08-01');
  withCover(r.now('current'), '2028-02-20', 'the opening day');
  withCover(r.now('next'), '2028-02-20', 'the opening day, next');
});

test('the next and the later cards are the same whatever day they are asked on', () => {
  // The reading after the date keeps the unpaid bill only today; the projected cards use the old payment date.
  for (const day of ['2027-02-19', '2027-02-21', '2027-07-31', '2027-08-01']) {
    const r = read(day);
    const ahead = r.advice.payPeriodViews.filter(row => ['next', 'future'].includes(row.timelineRole)).map(row => row.start);
    assert.ok(ahead.includes('2027-08-13') && ahead.includes('2027-12-03'), day);
    for (const start of ahead) {
      const text = day + ' for ' + start;
      // The next card keeps this year's bill through its own period, as it did.
      if (start >= '2027-08-01') withCover(r.card(start), '2028-02-20', text);
      else if (day === '2027-02-19' && r.view(start).timelineRole === 'next') withCover(r.card(start), '2027-02-20', text);
      else withoutCover(r.card(start), text);
    }
  }
});

test('the first occurrence is told by the bill\'s own dates, also over February 29', () => {
  // Every March 1, first on or after March 2, 2027: the first one is March 1, 2028, 365 days later.
  const leap = { month: 3, day: 1, firstDue: '2027-03-02' };
  withCover(read('2027-03-03', { bill: leap }).now('current'), '2028-03-01', 'March 1, 2028 is the first');
  withCover(read('2027-03-03', { bill: { ...leap, firstDue: '2027-03-01' } }).now('current'), '2027-03-01', 'first is unpaid');
  withoutCover(read('2027-03-16', { bill: { ...leap, firstDue: '2027-03-01' } }).now('current'), 'March 1, 2028 is the second');
});

test('a bill that names the card it is paid with waits the same way', () => {
  const on = day => read(day, { card: true, bill: { jointCash: undefined, payingAccount: 'inv-card' } });
  assert.equal(due(on('2027-02-19').now('current')), '2027-02-20', 'this year\'s');
  assert.equal(due(on('2027-02-21').now('current')), '2027-02-20');
  for (const day of ['2027-03-07', '2027-07-31']) assert.equal(due(on(day).now('current')), undefined, day + ': next year\'s waits');
  assert.equal(due(on('2027-08-01').now('current')), '2028-02-20', 'open');
});
test('unpaid after its date, or bought with its tag: the payment is read as before, only the next goal is held back', () => {
  for (const tag of [false, true]) {
    const before = read('2027-02-20', { tag }), after = read('2027-02-21', { tag });
    const facts = r => {
      const { surplus, budget } = r.view('2027-02-12').stackSummary, totals = r.now('current').totals;
      const link = F.savingsLinkTarget.taggedEvidence(r.data.plan, r.data.liveOverlay.currentPeriodActuals.observationAsOf, r.data.liveOverlay.currentPeriodActuals);
      return { surplus: surplus.amount, budget, balance: totals.balance, evidence: link?.evidence.map(row => [row.occurrenceKey, row.date, row.state]) ?? null,
        bill: F.expandEvents(r.data.plan, '2027-02-20', '2027-02-20', {}).filter(row => row.id === 'cover').map(row => [row.date, row.amount]) };
    };
    assert.deepEqual(facts(after), facts(before), 'tag ' + tag);
    assert.deepEqual(facts(after).evidence, tag ? [['cover@2027-02-20', '2027-02-18', 'posted']] : null);
    assert.equal(facts(after).bill.length, 1);
    if (tag) withoutCover(after.now('current'), 'paid');
    else withCover(after.now('current'), '2027-02-20', 'unpaid');
  }
});

test('the first occurrence, a bill without a first date and a bill that is no savings item are as they were', () => {
  // First due ten months ahead: on the card at once. Without firstDue the next one follows at once.
  withCover(read('2027-02-21', { bill: { firstDue: '2028-02-20' } }).now('current'), '2028-02-20', 'first occurrence');
  withCover(read('2027-02-21', { bill: { firstDue: '2027-03-01' } }).now('current'), '2028-02-20', 'first occurrence after an uneven first date');
  withCover(read('2027-02-21', { bill: { firstDue: undefined } }).now('current'), '2027-02-20', 'no first date still keeps the recent occurrence through grace');
  withCover(read('2027-03-07', { bill: { firstDue: undefined } }).now('current'), '2028-02-20', 'no first date follows at once after grace');
  const fee = read('2027-02-21', { bill: { savingsGoal: false } });
  assert.deepEqual(F.fundingSequence(fee.data.plan, '2027-02-21', fee.opts).filter(row => row.id === 'cover').map(row => row.date), ['2028-02-20']);
});

test('a posted tie for this exact bill occurrence can release it; pending, unmatched or other occurrences cannot', () => {
  const r = read('2027-02-21'), bill = r.data.plan.bills.find(x => x.id === 'cover');
  const tied = { id: 'cover', date: '2027-02-20', postedOn: '2027-02-21', actual: 300, transactionId: 'invented', paidTie: true };
  const date = row => F.savingsLinkTarget.yearlyCardSelection(bill,r.data.plan,'2027-02-21',
    { ...r.opts, currentPeriodActuals: { ...r.opts.currentPeriodActuals, representedActuals: [row] } })?.date ?? null;
  assert.equal(date(tied),null);
  for (const row of [{...tied,pending:true},{...tied,paidTie:false},{...tied,date:'2026-02-20'},{...tied,id:'someone-else'},{...tied,transactionId:null}])
    assert.equal(date(row),'2027-02-20');
});

test('a settled part payment holds only the unpaid share', () => {
  const r=read('2027-02-23',{tag:100}), cover=r.now('current').items.find(row=>row.id==='yearly-bill:cover');
  assert.deepEqual([cover.saved,cover.needed],[200,200]);
});

test('the ledger’s matched posted invoice below the plan closes only its own yearly occurrence', () => {
  const Live = require('../scripts/live-plan'), day='2027-02-23', due='2027-02-20', posted='2027-02-22';
  const w=H.baseWorld(day), ID='7123499';
  w.savingsPool={};w.windowStart='2026-12-01';
  w.accounts.push({id:'travelvisa',providerId:9004,role:'revolving-credit',collection:'debts',label:'Invented card',value:485});
  w.debts=[{id:'travelvisa',label:'Invented card',structure:'Revolving',secured:false,balance:485,pending:0,rate:0.2,limit:3000}];
  w.commitments=[{id:'boat',label:'Invented boat',date:'2028-06-01',amount:500,confidence:'confirmed',sinkingFund:true}];
  w.bills=[{...COVER,payingAccount:'travelvisa',householdObligation:true}];
  w.identityRules.push({eventId:'cover',linkedFrom:'2026-01-01',lunchMoneyRecurringIds:[ID],atlasAccountId:'travelvisa',direction:'debit',
    requiredCurrency:'cad',requiredPostingEvidence:'posted',postingDateRule:'covers-early-or-due-on-or-before-posting',settlementFrom:'lunchmoney-matched-occurrences'});
  w.transactions=[H.lm({date:'2027-02-12',amount:-1400,category:'Payroll',account:'chequing-a',payee:'Invented employer'}),
    H.lm({id:760111,date:posted,amount:285,account:'travelvisa',providerAccountId:9004,payee:'Invented insurer',raw:{recurring_id:Number(ID)}})];
  w.planPatch=plan=>{plan.savingsEarmarks.pools[0].goalRefs.push({kind:'yearly-bill',id:'cover'});};
  H.productionOpening(w);
  const recurringItems={status:'read',read:{unexpectedPaginationEvidence:false,requestedWindow:{startDate:'2026-12-01',endDate:day},
    items:[{providerId:ID,status:'reviewed',unavailableFields:[],criteria:{startDate:due,endDate:null,granularity:'year',quantity:1,anchorDate:due,
      currency:'CAD',plaidAccountId:'9004',manualAccountId:null},matches:{expectedOccurrenceDates:[due],missingTransactionDates:[],foundTransactions:[{date:posted,transactionId:760111}]}}]}};
  const r=Live.fromObservation({data:H.canonicalOf(w,H.planOf(w)),payload:{...H.rawPayload(w),recurringItems},accountMap:H.accountMapOf(w),identity:H.identityOf(w)});
  assert.ifError(r.error);
  const packet=r.data.liveOverlay.currentPeriodActuals, ties=packet.representedActuals.filter(row=>row.id==='cover'&&row.date===due);
  assert.equal(ties.length,1,JSON.stringify(ties));assert.equal(ties[0].occurrenceLink,'provider-matched');assert.equal(ties[0].actual,285);
  const adv=F.recommend(r.data.plan,day,{...r.data.liveOverlay,debts:r.data.debts});
  assert.ok(!adv.payPeriodViews.find(row=>row.timelineRole==='current').stackSummary.savings.items.some(row=>row.id==='yearly-bill:cover'));
  const bill=r.data.plan.bills.find(row=>row.id==='cover'), onlyMatch={...packet,representedActuals:packet.representedActuals.map(row=>row.id==='cover'?{...row,paidTie:false}:row)};
  assert.equal(F.savingsLinkTarget.yearlyCardSelection(bill,r.data.plan,day,{currentPeriodActuals:onlyMatch}),null);
});

test('every grace day leaves weekly permission, payday schedule and next funding at the exact base figures', () => {
  // The exact base has one unavailable schedule on payday itself; the new Savings roster must not invent readiness.
  const reference=[[1455,1039.29],[1455,831.43],[1460,625.71],[1465,418.57],[1465,209.29],[1250,2500],
    [1345,2497.86],[1420,2434.29],[1425,2239.29],[1425,2035.71],[1430,1838.57],[1435,1640],[1435,1435],[1440,1234.29]];
  for(const [i,expected] of reference.entries()){
    const day=F.addDays('2027-02-21',i), r=read(day,{boat:500});
    const current=r.advice.payPeriodViews.find(row=>row.timelineRole==='current'), next=r.advice.payPeriodViews.find(row=>row.timelineRole==='next');
    assert.deepEqual([r.advice.weekly,r.advice.currentPeriodAction.weeklyCap,r.advice.currentPeriodAction.spendPermission],
      [expected[0],...expected],day);
    const status=i===5?'unavailable':'ready';
    assert.deepEqual([current.paydaySchedule.status,next.plannedCostFunding.status],[status,status],day);
    assert.deepEqual(F.fundingSequence(r.data.plan,day,r.opts).map(row=>row.id),['boat'],day);
    assert.deepEqual(current.stackSummary.savings.items.map(row=>[row.id,row.saved,row.needed]),
      [['yearly-bill:cover',300,300],['commitment:boat',500,500]],day);
  }
});

test('a yearly bill inside grace carries its served row and sheet goal, spent, funded and remaining', async () => {
  for (const paid of [0, 100, 285]) {
    const r = read('2027-02-23', { tag: paid, boat: 500 });
    const page = await loadStackPage({ data: r.data });
    assert.equal(page.status(), 'rendered');
    const cards = page.blockHtml('cards');
    const row = cards.match(/<li[^>]*data-stack-sheet="savings:yearly-bill:cover"[^>]*>[\s\S]*?<\/li>/)?.[0] || '';
    const sheet = page.sandbox.StackSheet.html(page.context(), 'savings:yearly-bill:cover') || '';
    const strip = text => text.replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
    const rowText = strip(row), sheetText = strip(sheet);
    assert.ok(rowText.includes('$' + paid + ' spent of $300'), paid + ': ' + rowText);
    assert.ok(sheetText.includes('Goal $300 Funded $300 Spent $' + paid), paid + ': ' + sheetText);
    assert.ok(sheetText.includes('Remaining $' + (300 - paid)), paid + ': ' + sheetText);
    assert.equal(page.errors.length, 0);
  }
});


test('before a yearly bill falls due, the later cards pay the date once, not the grace cutoff', () => {
  const r = read('2027-01-01', { bill: { day: 10, firstDue: '2027-02-10' } });
  const feb = r.card('2027-02-12'), jan = r.card('2027-01-29');
  assert.equal(feb.totals.balance, (cents(jan.totals.balance) + cents(r.view('2027-01-29').stackSummary.surplus.amount) - 30000) / 100);
  assert.ok(!feb.items.some(row => row.id === 'yearly-bill:cover'));
  assert.equal(r.card('2027-02-26').totals.balance,
    (cents(feb.totals.balance) + cents(r.view('2027-02-12').stackSummary.surplus.amount)) / 100);
});

test('actual late unpaid yearly bill holds today, and every next or later balance equals paid today', () => {
  for (const day of ['2027-02-23','2027-03-06']) {
    // The paid reference uses a posted payment already reflected in the observed 700, avoiding an unqualified same-day bank balance order.
    const late = read(day,{tag:0}), paid = read(day,{tag:300,stock:700,posted:F.addDays(day,-1)});
    assert.deepEqual(late.now('current').items.map(row=>[row.id,row.saved]), [['yearly-bill:cover',300],['commitment:boat',700]],day);
    const later = r => r.advice.payPeriodViews.filter(v=>['next','future'].includes(v.timelineRole)).map(v=>({start:v.start,balance:v.stackSummary.savings.totals.balance,items:v.stackSummary.savings.items.map(i=>[i.id,i.saved,i.needed])}));
    assert.ok(later(late)[0].start === (day === '2027-02-23' ? '2027-02-26' : '2027-03-12'),day);
    assert.equal(later(paid)[0].balance,700,day+' paid comparator bank balance');
    assert.equal(later(late)[0].balance,700,day+' project 300 paid once');
    // The bank still holds 1000: 700 is an assumption, and the card says so like every later card.
    const { trust, reasons } = late.advice.payPeriodViews.find(v=>v.timelineRole==='next').stackSummary.savings.totals;
    assert.deepEqual([trust,reasons],['estimated',['owner-rule:balance-poured-nearest-due-first','balance-projected']],day);
    const views=late.advice.payPeriodViews.filter(v=>['current','next'].includes(v.timelineRole));
    assert.equal(later(late)[1].balance,(70000+views.reduce((s,v)=>s+cents(v.stackSummary.surplus.amount),0))/100,day+' hand first later');
    assert.deepEqual(later(late),later(paid),day+' next and all later cards');
  }
});
