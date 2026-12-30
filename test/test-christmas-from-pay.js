'use strict';
/* #2755 (owner, December 17 and 29, Amendment 3.5): a second tag on a Christmas purchase says that it was paid from pay.
 *  1. It counts once in its pay period, under its ordinary category. Savings pays nothing for it.
 *  2. It also stands in the goal's list with an asterisk and counts in the goal's Spent.
 *  3. A refund with the tag goes back to the pay period it lands in and lowers Spent, not Savings.
 *  4. With both tags on one row, the from-pay tag wins.
 *  5. Without the tag, and without the setting, nothing changes.
 *
 * Invented household: pay 1,000 on Oct 9 and 500 on Oct 13, Budget 200, groceries of 200 on Oct 10, so every further purchase lowers
 * Surplus in full: 1,500 - 200 = 1,300. Savings holds 800: the gifts goal of 600 is due first, a trip of 400 gets what is left, 200.
 * Pay period Oct 9 to 22, read on Oct 20 and on Oct 26, saved on Oct 23. By hand:
 *   Spent      = Savings-tagged + from pay - what came back       Remaining = 600 - Savings-tagged (what Savings still pays)
 *   trip       = what is in Savings - Remaining of the gifts      Surplus   = 1,300 - ordinary purchases, from pay included
 * `node test/test-christmas-from-pay.js` */
const assert = require('node:assert/strict');
const { observation, buy } = require('./test-one-doubtful-card-payment');
const { loadStackPage } = require('./lib/budget-page-harness'), { walk } = require('./lib/served-visibility');
const { nativeRefundGroup } = require('./ledger-simulator/savings-refund-posting');
const Live = require('../scripts/live-plan'), Packet = require('../scripts/assistant-packet'), O = require('../scripts/provider-observe');
const Auto = require('../scripts/period-history-auto-capture'), Capture = require('../scripts/period-history-refresh-capture'), F = require('../public/forecast');
const { memoryArchive } = require('./ledger-simulator/previous-day-period-close');
const History = require('../scripts/private-period-history'), Pg = require('../scripts/private-period-history-postgres');

const START = '2026-10-09', GIFTS = 7001, FROM_PAY = 7099, TRIP = 7002, PAID_BY_US = 7098, ANNUAL = 7003, NEW_ITEM = 7004, SHOPPING = 110, BILLS = 'chequing-a', CARD = 'travelvisa';
const row = (day, amount, tagIds, more) => [{ day, account: BILLS, amount, category: SHOPPING, payee: 'Invented toys', ...(tagIds.length ? { tagIds } : {}), ...more }];
const fromPay = (day, amount, more) => row(day, amount, [FROM_PAY], more), both = (day, amount, more) => row(day, amount, [GIFTS, FROM_PAY], more);
const bySavings = (day, amount, more) => row(day, amount, [GIFTS], { account: 'savings', ...more }), plain = (day, amount, more) => row(day, amount, [], more);

// [name, rows, Spent, Remaining, trip, Surplus running, Surplus finished and saved (absent: not read), the goal's list newest first, options]
const CASES = [
  ['nothing bought', [], 0, 600, 200, 1300, 1300, []],
  ['120 from pay', [fromPay(12, 120)], 120, 600, 200, 1180, 1180, ['$120*']],
  ['120 from pay, 50 back', [fromPay(12, 120), fromPay(15, -50)], 70, 600, 200, 1230, 1230, ['−$50*', '$120*']],
  ['90 by Savings and 120 from pay', [bySavings(12, 90), fromPay(13, 120)], 210, 510, 200, 1180, 1180, ['$120*', '$90']],
  ['both tags on one row', [both(12, 120)], 120, 600, 200, 1180, 1180, ['$120*']],
  ['both tags, 50 back with both', [both(12, 120), both(15, -50)], 70, 600, 200, 1230, 1230, ['−$50*', '$120*']],
  ['on the card', [fromPay(12, 120, { account: CARD })], 120, 600, 200, 1180, 1180, ['$120*']],
  ['still pending', [fromPay(19, 120, { pending: true })], 120, 600, 200, 1180, undefined, ['$120*']],
  ['a pending refund is not back yet', [fromPay(12, 120), fromPay(19, -50, { pending: true })], 120, 600, 200, 1180, undefined, ['$120*']],
  ['two equal purchases', [fromPay(12, 30), fromPay(12, 30)], 60, 600, 200, 1240, 1240, ['$30*', '$30*']],
  ['cents', [bySavings(12, 90.1), fromPay(13, 30.25)], 120.35, 509.9, 200, 1269.75, 1269.75, ['$30.25*', '$90.10']],
  // The same shop sold a gift that Savings paid. A return without a tag may be that gift's; the from-pay tag says that it is not.
  ['50 back at a shop where Savings paid too', [bySavings(12, 200), fromPay(12, 120), fromPay(15, -50)], 270, 400, 200, 1230, 1230, ['−$50*', '$200', '$120*'], { unordered: true }],
  // That gift was charged to Bills for Savings to pay back: it carries the goal's tag, so it is not in the Budget and Savings still holds 800.
  ['50 back beside a gift with the tag of the goal, all on Bills', [row(11, 200, [GIFTS]), fromPay(12, 120), fromPay(15, -50)], 270, 400, 400, 1230, 1230, ['−$50*', '$120*', '$200']],
  // A return without any tag is an ordinary return: the row with both tags gives Savings no claim on it.
  ['both tags, and 50 back without a tag', [both(12, 120, { category: 'Groceries' }), plain(15, -50, { category: 'Groceries' })], 120, 600, 200, 1230, 1230, ['$120*']],
  // A group of which the ledger lists no rows proves nothing: neither the money nor Spent.
  ['a group without its rows', [plain(12, 120), fromPay(15, -50, { raw: { is_group: true } })], null, 600, 200, 1180, 1180, []],
  ['a category without a Budget row', [fromPay(12, 120, { category: 'Gifts' }), fromPay(15, -50, { category: 'Gifts' })], 70, 600, 200, 1230, 1230, ['−$50*', '$120*']],
  ['bought and brought back on the card', [fromPay(12, 120, { account: CARD }), fromPay(15, -50, { account: CARD })], 70, 600, 200, 1230, 1230, ['−$50*', '$120*']],
  ['bought on the card, back on Bills', [fromPay(12, 120, { account: CARD }), fromPay(15, -50)], 70, 600, 200, 1230, 1230, ['−$50*', '$120*']],
  ['bought and brought back, grouped by the ledger', [fromPay(12, 120), fromPay(15, -50)], 70, 600, 200, 1230, 1230, ['−$50*', '$120*'], { group: true }],
  // The goal's tag on a group speaks for the rows in it (#2536), but not for one paid from pay: a later return without a tag is an ordinary one.
  ['two in a group with the tag of the goal, and 50 back without a tag', [fromPay(12, 120, { category: 'Groceries' }), fromPay(13, 20, { category: 'Groceries' }),
    plain(15, -50, { category: 'Groceries' })], 140, 600, 200, 1210, 1210, ['$20*', '$120*'], { groupTags: [GIFTS] }],
  // The goal's own category is linked as well: the from-pay tag still leaves the purchase in the Budget.
  ['filed under the category of the goal', [fromPay(12, 120, { category: 'Trip' })], 120, 600, 200, 1180, 1180, ['$120*'], { categoryLink: true }],
  ['an ordinary purchase beside it', [fromPay(12, 120), plain(13, 40)], 120, 600, 200, 1140, 1140, ['$120*']],
  // More came back than was bought: Spent is unknown, not below zero. The money is back in the pay period all the same.
  ['more back than bought', [plain(12, 120), fromPay(15, -50)], null, 600, 200, 1230, 1230, []],
];

const edit = ({ setting = true, categoryLink = false, group = false, groupTags = null, closed = false, finished = false, global = false, yearly = false, reserve = false, newItem = false, groupedGoals = false } = {}) => w => {
  w.accounts.find(a => a.id === 'savings').value -= 200; // the shared world starts at 1,000
  w.categories.push({ id: SHOPPING, name: 'Shopping' });
  w.commitments = [{ id: 'gifts', label: 'Invented gifts', date: finished ? '2026-10-19' : '2026-11-20', amount: 600, confidence: 'confirmed', sinkingFund: true },
    { id: 'trip', label: 'Invented trip', date: '2026-12-10', amount: 400, confidence: 'confirmed', sinkingFund: true }];
  w.tags = [{ id: GIFTS, name: 'Invented gifts' }, { id: FROM_PAY, name: 'Invented gifts - from pay' }, { id: TRIP, name: 'Invented trip' }];
  const link = (id, occurrenceDate) => ({ goalRef: { kind: 'commitment', id }, occurrenceDate, effectiveFrom: '2026-09-01', effectiveThrough: '2026-12-31' });
  w.links = [{ tagId: GIFTS, ...(setting ? { fromPayTagId: FROM_PAY } : {}), ...link('gifts', finished ? '2026-10-19' : '2026-11-20') }, { tagId: TRIP, ...link('trip', '2026-12-10') },
    ...(categoryLink ? [{ categoryId: 106, ...link('gifts', finished ? '2026-10-19' : '2026-11-20') }] : [])];
  if (global) w.tags.push({id:PAID_BY_US,name:'Invented paid by us'});
  if (yearly) {
    w.bills.push({id:'annual',label:'Invented annual premium',amount:120,frequency:'yearly',month:11,day:1,
      firstDue:'2026-11-01',payingAccount:'chequing-a',jointCash:false,confidence:'confirmed'});
    w.tags.push({id:ANNUAL,name:'Invented annual tag'});
    w.links.push({tagId:ANNUAL,...link('annual','2026-11-01'),goalRef:{kind:'yearly-bill',id:'annual'}});
  }
  if (reserve) {
    w.budget.push({id:'tax-cost',label:'Invented tax cost',class:'reserve',plannedAmount:120,planningDate:'2026-11-01',confidence:'confirmed'});
    w.tags.push({id:ANNUAL,name:'Invented reserve tag'});
    w.links.push({tagId:ANNUAL,...link('tax-cost','2026-11-01'),goalRef:{kind:'budget-reserve',id:'tax-cost'}});
  }
  if (newItem) {
    w.commitments.push({id:'gear',label:'Invented gear',date:'2026-10-30',amount:100,confidence:'confirmed',sinkingFund:true});
    w.tags.push({id:NEW_ITEM,name:'Invented gear tag'});
    w.links.push({tagId:NEW_ITEM,...link('gear','2026-10-30')});
  }
  if (groupedGoals) {
    w.groups = [{id:'invented-project',label:'Invented project'}];
    for (const goal of w.commitments) goal.group='invented-project';
  }
  if (closed) w.commitments[0].settledOn = '2026-10-14';
  if (group) w.transactions.push(nativeRefundGroup(w.transactions.filter(tx => tx.payee === 'Invented toys')));
  if (groupTags) w.transactions.push({ ...nativeRefundGroup(w.transactions.filter(tx => tx.tag_ids?.some(id => id === FROM_PAY || id === PAID_BY_US))), tag_ids: groupTags });
};
const input = (today, rows, options) => {
  const out = observation(today, [buy(10, 200), ...rows], { minimum: 0, edit: edit(options) });
  if (options?.global) out.accountMap.savingsLinks.paidByUsTagId = PAID_BY_US;
  return out;
};
const money = text => { const m = /([−-]?)\$([\d,]+(?:\.\d+)?)/.exec(text || ''); return m ? (m[1] ? -1 : 1) * Number(m[2].replaceAll(',', '')) : null; };

async function read(today, rows, options, records = []) {
  const { data } = Live.fromObservation(input(today, rows, options));
  data.periodHistory = records;
  const page = await loadStackPage({ data }), sheet = id => page.sandbox.StackSheet.html(page.context(), 'savings:commitment:' + id) || '';
  const slot = (html, name) => money(walk((new RegExp('<dt[^>]*>' + name + '</dt><dd[^>]*>([\\s\\S]*?)</dd>').exec(html) || [])[1] || '').text);
  const line = walk((page.blockHtml('cards').match(/<li[^>]*data-stack-sheet="savings:commitment:gifts"[\s\S]*?<\/li>/) || [])[0] || '').text;
  const said = Packet.buildPacket({ data, periods: null, env: {}, questionsMarkdown: '' }).forecast.savingsItems.items.find(item => item.id === 'commitment:gifts');
  const gifts = sheet('gifts'), views = page.context().recommendation.payPeriodViews, view = views.find(v => v.start === START);
  const savings = views.find(v => v.timelineRole === 'current').stackSummary.savings;
  return { data, views, page, html: gifts, split: { fromSavings: slot(gifts, 'From savings'), paidByUs: slot(gifts, 'Paid by us'), shown: /<dt[^>]*>From savings<\/dt>/.test(gifts), assistant: said.spent.breakdown }, figures: { row: money((/(\S+) spent of/.exec(line) || [])[1]), sheet: slot(gifts, 'Spent'), assistant: said.spent.amount,
    left: slot(gifts, 'Remaining'), assistantLeft: said.remaining.amount, funded: slot(gifts, 'Funded'), trip: slot(sheet('trip'), 'Funded'),
    unallocated: savings.totals.unallocated, surplus: view.stackSummary.surplus.amount,
    list: [...gifts.matchAll(/class="stack-sheet-txa stack-n">([^<]*)</g)].map(m => m[1]) } };
}
const saved = (rows, options) => {
  const close = input(23, rows, options);
  return Pg.project(History.captureClosing(close, { now: () => new Date(close.payload.fetchedAt) }));
};

// #2836 hand: pay 1,500 - ordinary Budget/spending 200 = 1,300.
// Savings-paid 90 stays out of Budget. Paid-by-us 120, less return 50, lowers Surplus by 70.
// An annual or new goal does not need a separate from-pay tag.
async function proveGlobal() {
  const bothTags = (day,amount,tag,extra={})=>row(day,amount,[tag,PAID_BY_US],extra);
  const tagged = (day,amount,tag,extra={})=>row(day,amount,[tag],extra);
  const sheetOf=async (today, rows, opts, id)=>{
    const {data}=Live.fromObservation(input(today,rows,opts));
    const page=await loadStackPage({data});
    const html=page.sandbox.StackSheet.html(page.context(),'savings:'+id)||'';
    const slot=name=>money(walk((new RegExp('<dt[^>]*>'+name+'</dt><dd[^>]*>([\\s\\S]*?)</dd>').exec(html)||[])[1]||'').text);
    const view=page.context().recommendation.payPeriodViews.find(v=>v.start===START);
    const packet=Packet.buildPacket({data,periods:null,env:{},questionsMarkdown:''}).forecast.savingsItems.items.find(r=>r.id===id);
    return {data,figures:[slot('Spent'),slot('From savings'),slot('Paid by us'),slot('Remaining'),view.stackSummary.surplus.amount],packet};
  };
  const mixed=[tagged(12,90,GIFTS,{account:'savings'}),bothTags(13,120,GIFTS),bothTags(15,-50,GIFTS)];
  const move=[row(12,100,[],{account:'savings',category:'Transfer',payee:'AB987 TFR-TO ACCT'}),row(12,-100,[],{category:'Transfer',payee:'AB987 TFR-FR ACCT'})];
  const annual=[bothTags(13,100,ANNUAL),...move];
  const together=[tagged(12,90,GIFTS,{account:'savings'}),bothTags(13,120,GIFTS),bothTags(13,60,TRIP)];
  const cases=[
    ['mixed goal and refund',mixed,{},'commitment:gifts',[160,90,70,510,1230]],
    ['another goal, same global tag',[bothTags(12,120,TRIP)],{},'commitment:trip',[120,0,120,200,1180]],
    ['yearly bill',[bothTags(12,100,ANNUAL)],{yearly:true},'yearly-bill:annual',[100,0,100,120,1200]],
    ['only item tag',[tagged(12,90,GIFTS,{account:'savings'})],{},'commitment:gifts',[90,null,null,510,1300]],
    ['global tag alone',[row(12,120,[PAID_BY_US])],{},'commitment:gifts',[0,null,null,600,1180]],
    ['card purchase',[bothTags(12,120,GIFTS,{account:CARD})],{},'commitment:gifts',[120,0,120,600,1180]],
    ['new item added later',[bothTags(12,60,NEW_ITEM)],{newItem:true},'commitment:gear',[60,0,60,100,1240]],
    ['legacy and global tags still distinct',[fromPay(12,40),bothTags(13,30,GIFTS)],{},'commitment:gifts',[70,0,70,600,1230]],
    ['two items one household: gift',together,{},'commitment:gifts',[210,90,120,510,1120]],
    ['two items one household: trip',together,{},'commitment:trip',[60,0,60,200,1120]],
    ['yearly bill with matching Savings move',annual,{yearly:true},'yearly-bill:annual',[100,0,100,120,1200]],
    ['yearly bill refund',[bothTags(12,100,ANNUAL),bothTags(15,-30,ANNUAL)],{yearly:true},'yearly-bill:annual',[70,0,70,120,1230]],
    ['yearly bill partly Savings and pay',[tagged(12,60,ANNUAL,{account:'savings'}),bothTags(13,100,ANNUAL)],{yearly:true},'yearly-bill:annual',[160,60,100,60,1200]],
    ['native reserve item',[bothTags(12,100,ANNUAL)],{reserve:true},'budget-reserve:tax-cost',[100,0,100,120,1200]],
    ['global and legacy marker same item',[row(12,120,[GIFTS,FROM_PAY,PAID_BY_US])],{},'commitment:gifts',[120,0,120,600,1180]],

    // The item's tag on a group makes no purchase of ours one that Savings paid: 1,300 less 120 and 20.
    ['paid by us, in a group with the tag of the item',[row(12,120,[PAID_BY_US]),row(13,20,[PAID_BY_US])],{groupTags:[GIFTS]},'commitment:gifts',[0,null,null,600,1160]],
    ['one of two paid by us, in a group with the tag of the item',[row(12,120,[PAID_BY_US]),row(13,20,[FROM_PAY])],{groupTags:[GIFTS]},'commitment:gifts',[20,0,20,600,1160]],
    ['two members in one group',[bothTags(12,50,GIFTS),bothTags(13,70,TRIP)],{groupedGoals:true},'group:invented-project',[120,0,120,800,1180]],

  ];
  for(const [name,rows,opts,id,want] of cases){
    for(const day of [20,26]){
      const got=await sheetOf(day,rows,{...opts,global:true},id);
      assert.deepEqual(got.figures,want,name+' on '+day);
      if(want[1]!==null&&/^(commitment|group):/.test(id)) assert.deepEqual(got.packet?.spent?.breakdown,{fromSavings:want[1],paidByUs:want[2]},name+' assistant');
    }
    const close=input(23,rows,{...opts,global:true}),now=()=>new Date(Date.parse(close.payload.fetchedAt)+60000);
    const stores=[memoryArchive(),memoryArchive()];
    await Capture.captureOnce({input:close,store:stores[0],now});
    await Auto.runOnce({canonical:close.data,period:{start:START,end:'2026-10-22'},windowStart:close.payload.fetchedAt,now,openStore:async()=>stores[1],
      buildInput:(data,payload)=>({...close,data,payload}),observe:async()=>({qualified:true,evidence:{payload:close.payload}})});
    for(const store of stores){
      const saved=store.rows.find(x=>x.content.kind==='closing'&&x.content.period.start===START)?.content;
      assert.equal(saved?.publication.closeStackSurplus.amount,want[4],name+' saver');
      assert.doesNotMatch(JSON.stringify(saved.publication),/fromPay|breakdown|paidByUsTagId/);
    }
  }
  // The move is itself recognised as internal money; even so, it cannot release that annual purchase.
  const moved=await sheetOf(20,annual,{yearly:true,global:true},'yearly-bill:annual');
  const txs=moved.data.liveOverlay.currentPeriodActuals.transactions;
  assert.ok(txs.filter(tx=>tx.amount===100||tx.amount===-100).some(tx=>tx.internalTransferIdentity===true),'a recognised own money move, not a generic refund');
  assert.equal(moved.figures[4],1200,'no Savings transfer releases paid-by-us spending');
  const two=await sheetOf(20,row(12,120,[GIFTS,TRIP,PAID_BY_US]),{global:true},'commitment:gifts');
  assert.equal(two.figures[0],null,'two item tags withheld');
  assert.equal(two.data.liveOverlay.currentPeriodActuals.savingsLinks.fromPay,undefined,'no guess');
  const secondConflict=await sheetOf(20,row(12,120,[GIFTS,TRIP,PAID_BY_US]),{global:true},'commitment:trip');
  assert.equal(secondConflict.figures[0],null,'neither of the two item tags is guessed');
  for(const invalid of [null,'',GIFTS,FROM_PAY]){
    const bad=input(20,[],{global:true}); bad.accountMap.savingsLinks.paidByUsTagId=invalid;
    assert.throws(()=>Live.fromObservation(bad),/savings-links-invalid/);
  }
  console.log('Paid-by-us everywhere: '+cases.length+' hand households on both savers');
}

async function prove() {
  await proveGlobal();
  for (const [name, rows, spent, left, trip, running, finished, list, options = {}] of CASES) {
    for (const [day, surplus] of [[20, running], [26, finished]]) {
      if (surplus === undefined) continue;
      const { figures } = await read(day, rows, options);
      if (options.unordered) { figures.list.sort(); list.sort(); }
      assert.deepEqual(figures, { row: spent, sheet: spent, assistant: spent, left, assistantLeft: left, funded: 600, trip, unallocated: 0, surplus, list },
        `${name}, read on Oct ${day}`);
    }
    if (finished !== undefined) assert.equal(saved(rows, options).content.publication.closeStackSurplus.amount, finished, name + ': saved');
  }

  // #2833: split the one displayed Spent, not Savings, the pour, or the archive.
  // 90 + 120 - 50 = 160, of which Savings supplied 90 and pay supplied 70.
  for (const [name, rows, spent, fromSavings, paidByUs, left, surplus] of [
    ['mixed and refund', [bySavings(12, 90), fromPay(13, 120), fromPay(15, -50)], 160, 90, 70, 510, 1230],
    ['only from pay', [fromPay(12, 120)], 120, 0, 120, 600, 1180],
    ['both tags on one row', [both(12, 120)], 120, 0, 120, 600, 1180],
    ['cents', [bySavings(12, 90.10), fromPay(13, 30.25)], 120.35, 90.10, 30.25, 509.90, 1269.75],
    ['negative net from pay offset by known Savings spend', [bySavings(12,90), plain(12,120), fromPay(15,-50)], 40, 90, -50, 510, 1230],
    ['refund greater than posted purchases, no Savings spend', [plain(12, 120), fromPay(15, -50)], null, 0, null, 600, 1230],
    ['part unknown', [plain(12, 120), fromPay(15, -50, { raw: { is_group: true } })], null, 0, null, 600, 1180],
  ]) for (const day of [20,26]) {
    const got = await read(day, rows);
    assert.deepEqual([got.figures.sheet, got.split.fromSavings, got.split.paidByUs, got.split.shown,
      got.split.assistant, got.figures.left, got.figures.surplus],
      [spent, fromSavings, paidByUs, true, { fromSavings, paidByUs }, left, surplus], name + ', Oct ' + day);
  }
  {
    const got = await read(20, [bySavings(12,90,{raw:{is_group:true}}), fromPay(13,120)]);
    assert.deepEqual([got.figures.sheet,got.split.fromSavings,got.split.paidByUs,got.split.shown,got.split.assistant],
      [null,null,120,true,{fromSavings:null,paidByUs:120}], 'unknown Savings part cannot hide independently proved pay part');
  }
  {
    const got = await read(20, [bySavings(12,90)]);
    assert.deepEqual([got.figures.sheet, got.split.shown, got.split.assistant, got.figures.left], [90, false, undefined, 510], 'only Savings unchanged');
  }

  {
    const rows = [bySavings(12, 90), fromPay(13, 120), fromPay(15,-50)];
    const close = saved(rows);
    for (const records of [[], [close]]) {
      const { page, split } = await read(26, rows, {}, records);
      assert.deepEqual([split.fromSavings, split.paidByUs], [90,70], 'current goal detail remains present with or without archived close');
      assert.equal(page.selectPeriod(START), START);
      // The pay-period archive never records goal detail. Neither a live lookback nor a saved close has that drawer;
      // do not rebuild one from today's goal or widen the archive format.
      assert.equal(page.sandbox.StackSheet.html(page.context(), 'savings:commitment:gifts') || '', '');
      assert.equal(page.context().recommendation.payPeriodViews.find(v=>v.start===START).capturedClose?.source, records.length ? 'period-history' : undefined);
      assert.doesNotMatch(JSON.stringify(close.content.publication), /fromPay|breakdown|commitment:gifts/);
    }
  }

  {
    const done = await read(20, [bySavings(12,90), fromPay(13,120), fromPay(15,-50)], {finished:true});
    assert.deepEqual([done.figures.sheet,done.split.fromSavings,done.split.paidByUs,done.split.assistant,done.figures.surplus],
      [160,90,70,{fromSavings:90,paidByUs:70},1230], 'dated finished goal split');
  }

  // The purchase stands in the Budget once, under its own category, without an asterisk; the sheet of the goal gets no word for it.
  {
    const { views, page, html } = await read(20, [fromPay(12, 120), fromPay(15, -50)]);
    const other = views.find(v => v.start === START).householdBudget.find(item => item.id === 'other-spending');
    assert.deepEqual([other.spent, ...other.recon.map(r => r.amount).sort((a, b) => a - b)], [70, -50, 120], 'the Budget counts both rows once');
    assert.doesNotMatch(page.sandbox.StackSheet.html(page.context(), 'budget:other-spending'), /\*/, 'the Budget row has no asterisk');
    assert.doesNotMatch(walk(html).text, /from pay|paid from|tag/i, 'an asterisk and nothing else');
  }

  // Bought in one pay period, back in the next: each period keeps its own. Oct 23 on: pay 1,500, groceries 300, 50 back: 1,250.
  {
    const rows = [fromPay(12, 120), [{ day: 24, account: CARD, amount: 300, category: 'Groceries', payee: 'Invented market' }], fromPay(25, -50)];
    const { figures, views } = await read(26, rows);
    assert.deepEqual([figures.sheet, figures.left, figures.surplus, views.find(v => v.timelineRole === 'current').stackSummary.surplus.amount],
      [70, 600, 1180, 1250], 'the refund goes to the pay period it lands in');
  }

  // The next pay period shows the same Spent, and so does a goal that the owner has closed with nothing but purchases from pay.
  {
    const { page, views } = await read(20, [bySavings(12, 90), fromPay(13, 120)]);
    page.selectPeriod(views.find(v => v.timelineRole === 'next').start);
    assert.match(walk(page.blockHtml('cards')).text.replace(/\s+/g, ' '), /\$210 spent of \$600/, 'the card of the next period');
    const closed = await read(26, [fromPay(12, 120)], { closed: true });
    assert.deepEqual([closed.figures.row, closed.figures.sheet, closed.figures.assistant, closed.figures.surplus], [120, 120, 120, 1180], 'a closed goal');
    assert.deepEqual([closed.split.fromSavings, closed.split.paidByUs, closed.split.assistant], [0, 120, {fromSavings:0, paidByUs:120}], 'owner-closed goal split');
  }

  // On a card the refund lowers what is owed there, grouped or not: groceries 200 + 120 - 50 = 270.
  for (const group of [false, true]) {
    const { page } = await read(20, [fromPay(12, 120, { account: CARD, category: 'Groceries' }), fromPay(15, -50, { account: CARD, category: 'Groceries' })], { group });
    assert.equal(page.context().recommendation.cardPurchaseCoverage.reservedCash, 270, 'held for the card' + (group ? ', grouped' : ''));
  }

  // The dated Spent that the server keeps for a reading with a gap holds both parts apart: what Savings paid proves the goal's opening,
  // and only the displayed figure adds the rest.
  {
    const { data, page } = await read(20, [bySavings(12, 90), fromPay(13, 120)]);
    const { key, members, spend } = F.savingsLinkTarget.taggedDisplay(data, page.context().recommendation).rows.find(entry => entry.key === 'commitment:gifts');
    assert.deepEqual([spend.amount, spend.recon.length, spend.fromPay.cents], [90, 1, 12000]);
    const overlay = { ...data.liveOverlay, retainedSavingsSpend: { ...data.liveOverlay.currentPeriodActuals.savingsLinks, rows: [{ key, members, asOf: '2026-10-20', spend }] } };
    const kept = F.savingsLinkTarget.displaySpend({ key, members, commitmentCost: { taggedSpend: { status: 'withheld', amount: null } } }, '2026-10-21', overlay);
    assert.deepEqual([kept.amount, kept.retainedAsOf, kept.recon.map(line => line.fromPay === true), kept.breakdown], [210, '2026-10-20', [false, true], {fromSavings:90, paidByUs:120}]);
  }

  // Both savers keep the same Surplus, and nothing of the goal: the timer's and the one of a refresh.
  {
    const close = input(23, [bySavings(12,90), fromPay(13, 120), fromPay(15, -50)]), now = () => new Date(Date.parse(close.payload.fetchedAt) + 60000);
    const stores = [memoryArchive(), memoryArchive()];
    await Capture.captureOnce({ input: close, store: stores[0], now });
    await Auto.runOnce({ canonical: close.data, period: { start: START, end: '2026-10-22' }, windowStart: close.payload.fetchedAt, now, openStore: async () => stores[1],
      buildInput: (data, payload) => ({ ...close, data, payload }), observe: async () => ({ qualified: true, evidence: { payload: close.payload } }) });
    for (const store of stores) {
      const content = store.rows.find(entry => entry.content.kind === 'closing' && entry.content.period.start === START).content;
      assert.equal(content.publication.closeStackSurplus.amount, 1230);
      assert.doesNotMatch(JSON.stringify(content.publication), /fromPay|breakdown|commitment:gifts/);
    }
  }

  // Without the setting the tag is a tag like any other: an ordinary purchase, and the goal does not know it.
  {
    const { figures, data } = await read(20, [fromPay(12, 120)], { setting: false });
    assert.deepEqual([figures.sheet, figures.list, figures.surplus], [0, [], 1180]);
    assert.equal(Object.hasOwn(data.liveOverlay.currentPeriodActuals.savingsLinks, 'fromPay'), false);
  }
  // With the setting and no such purchase, the served picture and the save are the same to the letter as without the setting.
  {
    const rows = [bySavings(12, 90), plain(13, 40), plain(15, -10)];
    const [a, b] = [{}, { setting: false }].map(options => ({ data: Live.fromObservation(input(20, rows, options)).data, close: saved(rows, options).content }));
    for (const { close } of [a, b]) delete close.provenance.accountMapFingerprint; // the stamp of the settings file itself
    assert.deepEqual(a, b, 'the setting alone changes nothing');
  }

  // The setting is one goal's: on a tag link of a planned goal, once, and never a tag that already names a goal.
  {
    const map = change => { const w = input(20, []).accountMap; change(w.savingsLinks.links); return w; };
    const observe = accountMap => { const w = input(20, []); return () => O.observe({ provider: 'lunchmoney', payload: w.payload, accountMap, data: w.data, identity: w.identity, fetchedAt: w.payload.fetchedAt }); };
    assert.doesNotThrow(observe(map(() => {})));
    for (const [why, change] of [
      ['a second goal with one', links => { links[1].fromPayTagId = 7098; }],
      ['the tag of the goal itself', links => { links[0].fromPayTagId = GIFTS; }],
      ['the tag of another goal', links => { links[0].fromPayTagId = String(TRIP); }],
      ['a category link', links => { delete links[0].tagId; links[0].categoryId = 106; }],
      ['a yearly bill', links => { links[0].goalRef = { kind: 'yearly-bill', id: 'gifts' }; }],
      ['no id', links => { links[0].fromPayTagId = ''; }],
    ]) assert.throws(observe(map(change)), /savings-links-invalid/, why);
  }
  console.log(`Christmas from pay: ${CASES.length} cases by hand on the row, the sheet, the assistant, Savings, Surplus and the save`);
}

// Compare exact old/new served and archived bytes for a fixed no-global-setting input, with no private files.
const legacyByteProbe = () => [[],[fromPay(12,120),fromPay(15,-50)],[bySavings(12,90),plain(13,40)]].map(rows=>{
  const {data}=Live.fromObservation(input(20,rows,{}));
  return [JSON.stringify(data),JSON.stringify(saved(rows,{}))];
});
module.exports = { prove, legacyByteProbe };
if (require.main === module) prove().catch(error => { console.error(error); process.exitCode = 1; });
