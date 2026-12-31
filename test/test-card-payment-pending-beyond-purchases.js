'use strict';
/* A card payment whose ledger note names the card has left Bills from the day the bank shows it (OD-089). What goes beyond the card's
 * purchases, or beyond its minimum where that is more, comes off Surplus at once, exactly as when it posts, and never twice while the
 * pending and the posted copy stand side by side (Amendments 3.3, 3.11). Until it posts it pays no minimum (OD-088), so one card keeps one
 * hold (Amendment 3.8). It counts only while its period is still running: a finished one is read and saved from what has posted.
 * Known and accepted: two real equal payments, one still pending, count as one until the second posts, and so does an
 * equal posted Bills payment that names no card; the ended period's fresh equation holds proved still-listed cash, and a vanished ambiguous card payment has a dash until the save; a payment dated in a finished period that posts after its save is not in that save.
 * Invented household: income 1,000, groceries 150, Bills 500, card minimum 25. Card purchases are groceries inside the 150. By hand:
 *   105 sent, 80 bought: 1,000 - 150 - (105 - 80) = 825. 80 sent, 80 bought: 1,000 - 150 = 850. Gone again: 850.
 *   60 posted and 45 pending: 105 in all, 825. 30 sent, nothing bought: 1,000 - 150 - 25 for the minimum - 5 beyond it = 820.
 *   a pay-down card, 60 sent: 1,000 - 150 - 25 - 35 = 790. Two cards, 105 for 80 and 70 for 50: 1,000 - 150 - 25 - 20 = 805.
 *   a note that names the minimum as well changes nothing: 105 for 80 is 825, 60 with nothing bought 1,000 - 150 - 25 - 35 = 790.
 * `node test/test-card-payment-pending-beyond-purchases.js` */
const assert = require('node:assert/strict'), path = require('node:path');
const { world, run } = require('./fixtures/card-coverage-aggregate-world');
const { H, at, rowsFor, identity, reading } = require('./lib/refresh-household/scenario');
const driver = require('./lib/refresh-household/driver')(path.join(__dirname, '..'), { identity });

const TRAVEL = { notes: 'card payment: Travel Visa' }, OTHER = { notes: 'card payment: MBNA' }, PENDING = { is_pending: true, status: 'pending' };
const MINIMUM = { notes: 'card payment: Travel Visa\nminimum: TD Travel Visa, 2026-09-17 statement' };
const DOWN = { payee: 'MBNA M/C', category_name: 'DEBT&PAYMENTS', ...OTHER };
const sent = (amount, note, extra) => ['bills', amount, null, 'cash', { ...note, ...extra }], bought = (amount, card = 'card') => [card, amount, null, 'purchase', {}];
// The three ways one payment is seen: pending, posted, and the linked pending and posted copy side by side.
const seen = (amount, note, id) => ({ pending: [sent(amount, note, PENDING)], posted: [sent(amount, note)],
  'both copies': [sent(amount, note, { ...PENDING, plaid_metadata: { transaction_id: id } }),
    sent(amount, note, { plaid_metadata: { transaction_id: id + '-posted', pending_transaction_id: id } })] });
const payDown = { card: 'mbna', payDownOnly: ['mbna', 'triangle'] };
const groups = [
  ['105 against 80 bought', 825, state => [bought(80), ...seen(105, TRAVEL, 'a')[state]]],
  ['exactly the 80 bought', 850, state => [bought(80), ...seen(80, TRAVEL, 'b')[state]]],
  ['60 posted before, 45 more', 825, state => [bought(80), sent(60, TRAVEL), ...seen(45, TRAVEL, 'c')[state]]],
  ['30 with nothing bought', 820, state => seen(30, TRAVEL, 'd')[state]],
  ['60 to a pay-down card', 790, state => seen(60, DOWN, 'e')[state], payDown],
  ['two cards at once', 805, state => [bought(80), bought(50, 'card2'), ...seen(105, TRAVEL, 'f')[state], ...seen(70, OTHER, 'g')[state]], { twoCards: true }],
  ['a note that says the amount only looks right', 825, state => [bought(80), ...seen(105, { notes: 'card payment: Travel Visa (by amount)' }, 'h')[state]]],
  ['a note that names the minimum too, 80 bought', 825, state => [bought(80), ...seen(105, MINIMUM, 'i')[state]]],
  ['a note that names the minimum too, nothing bought', 790, state => seen(60, MINIMUM, 'j')[state]],
];
function read(rows, opts = {}) {
  const observed = run(world(rows, { ...opts, edit(w) {
    // The bank balance already has what is posted, never what is pending.
    w.payload.accounts[0].balance = 500 - rows.filter(row => row[0] === 'bills' && !row[4].is_pending).reduce((sum, row) => sum + row[1], 0);
    w.data.meta.asOf = w.data.plan.opening.asOf = w.asOf;
  } }));
  const views = observed.advice.payPeriodViews, view = views.find(row => row.role === 'active'), next = views.find(row => row.start > view.end);
  return { surplus: view.stackSummary.surplus.amount, deducted: view.balanceAfterDeductions, close: view.predictedEndingBalance,
    next: next.stackSummary.surplus.amount, covered: view.stackSummary.credit.lines.filter(line => line.minimum?.amount > 0).map(line => line.minimumCovered.value) };
}

(async () => {
  for (const [name, hand, rows, opts] of groups) for (const state of ['pending', 'posted', 'both copies']) {
    const got = read(rows(state), opts), label = `${name}, ${state}`;
    assert.deepEqual([got.surplus, got.deducted, got.close], [hand, hand, hand], label + ': Surplus, balance after deductions, close');
    assert.equal(got.next, 850, label + ': nothing of it comes off the next period again');
    if (state === 'pending' && !name.includes('posted before')) assert.deepEqual(got.covered, [false], label + ': the minimum is not paid yet');
  }
  // Two copies without a link: an equal posted payment to the same card, that day or up to three days later, may be the copy and holds one
  // pending payment back. By hand, as of Sep 23: one payment of 105 for 80 is 825, of 80 is 850; two payments of 105 are 1,000 - 150 - (210 - 80) = 720.
  const on = (day, amount, extra) => ['bills', amount, '2026-09-' + day, 'cash', { ...TRAVEL, ...extra }], LATER = { asOf: '2026-09-23' };
  for (const [name, hand, ...rows] of [
    ['105 on one day', 825, on(19, 105, PENDING), on(19, 105)], ['105 a day apart', 825, on(19, 105, PENDING), on(20, 105)],
    ['80 a day apart', 850, on(19, 80, PENDING), on(20, 80)], ['105 three days apart', 825, on(19, 105, PENDING), on(22, 105)],
    ['105 four days apart: two payments', 720, on(19, 105, PENDING), on(23, 105)],
    ['posted first, then another pending: two payments', 720, on(19, 105), on(20, 105, PENDING)],
    ['two pending and one posted: one still counts', 720, on(19, 105, PENDING), on(19, 105, PENDING), on(20, 105)],
    ['another amount posted holds nothing back', 1000 - 150 - (105 + 60 - 80), on(19, 105, PENDING), on(20, 60)],
  ]) assert.equal(read([bought(80), ...rows], LATER).surplus, hand, 'no link: ' + name);
  // 25 beyond on the first card, and all 105 on the second, where nothing was bought (its minimum is inside it): 1,000 - 150 - 25 - 105 = 720.
  assert.equal(read([bought(80), on(19, 105, PENDING), ['bills', 105, '2026-09-20', 'cash', OTHER]], { ...LATER, twoCards: true }).surplus, 720,
    'no link: a posted payment to another card holds nothing back');
  // The posted copy has no note yet, so it pays no card and comes off whole: 1,000 - 150 - 105 = 745. With nothing bought the minimum is still
  // to pay: 1,000 - 150 - 25 - 105 = 720. The pending one beside it takes nothing more.
  const unnoted = ['bills', 105, '2026-09-20', 'cash', {}];
  for (const [name, hand, before] of [['80 bought', 745, [bought(80)]], ['nothing bought', 720, []]]) for (const beside of [[], [on(19, 105, PENDING)]]) {
    assert.equal(read([...before, ...beside, unnoted], LATER).surplus, hand, `no link, posted without a note, ${name}, pending copy beside it: ${beside.length}`);
  }
  assert.equal(read([bought(80)]).surplus, 850, 'the payment is gone again: back to 850');
  // Nothing names the card: a pending payment takes nothing beyond the purchases before it posts.
  assert.equal(read([bought(80), sent(105, {}, PENDING)]).surplus, 850, 'no note: as before');

  // Over the end of a period, through the real refresh and the real save, by both savers. By hand, Sep 18 to Oct 1: pay 3,100, bills 250,
  // minimums 82, groceries 820: 1,948. Next period 95. 40 sent on Oct 1 to a card that asks 12: 28 beyond it, 1,920; its 12 already paid:
  // all 40, 1,908. The last figure of each line is the one saved close; `by` is the first reading that has it.
  driver.setMap(H.accountMap);
  const PERIOD = { start: '2026-09-18', end: '2026-10-01' }, groceries = { acct: 'chequing-b', date: '2026-09-25', cents: 82000, from: at('2026-09-25', 8) };
  const payment = extra => ({ acct: 'chequing-a', date: '2026-10-01', cents: 4000, cat: 'Transfer', payee: 'TR123 TFR-TO C/C', notes: 'card payment: Triangle Mastercard', ...extra });
  const ends = at('2026-10-03', 8), waiting = extra => payment({ id: 9201, pending: true, plaid: 'P2', from: at('2026-10-01', 8), until: ends, ...extra });
  const posts = extra => payment({ id: 9202, plaid: 'S2', pplaid: 'P2', from: ends, ...extra });
  const unpaid = event => event.kind === 'cardpay' && event.econ.card === 'triangle' && event.econ.due < H.day('2026-10-01');
  // Gone from the list on Oct 3 without a posting that is surely its own: saved at the limit (scripts/period-open-rows.js).
  const { addDays } = require('../public/forecast'), LIMIT = require('../scripts/period-open-rows').LIMIT_DAYS, LET_GO = addDays('2026-10-03', LIMIT);
  const over = [
    // name, saver, the minimum's own payment left out, rows, the period on Oct 1, 2 and 3, the next one on Oct 3, saved, by
    ['minimum open, posts with its old date', 'refresh', unpaid, [waiting(), posts()], [1920, 1920, 1920], 95, 1920, '2026-10-03'],
    ['minimum open, both copies a day apart without a link', 'refresh', unpaid, [waiting({ date: '2026-09-30', from: at('2026-09-30', 8), until: ends }),
      payment({ id: 9202, plaid: 'S9', from: at('2026-10-01', 8) })], [1920, 1920, null], 95, 1920, LET_GO],
    ['minimum paid, posts in the next period', 'refresh', undefined, [waiting(), posts({ date: '2026-10-02' })], [1908, 1908, 1948], 95 - 40, 1948, '2026-10-03'],
    ['minimum paid, posts in the next period', 'timed', undefined, [waiting(), posts({ date: '2026-10-02' })], [1908, 1908, 1948], 95 - 40, 1948, '2026-10-03'],
    ['minimum paid, unnamed old posted debit alongside', 'refresh', undefined, [waiting(), posts({ date: '2026-10-02' }),
      payment({id:9320,date:'2026-09-26',cents:3000,notes:undefined,from:at('2026-09-26',8),payee:'TR999 TFR-TO C/C',cat:'Credit Card Payment'})],
      [1878,1878,1918],95-40,1918,'2026-10-03'],
    ['minimum paid, gone again', 'timed', undefined, [waiting()], [1908, 1908, null], 95, 1948, LET_GO],
  ];
  for (const [name, saver, drop, added, hands, next, close, by] of over) {
    const rows = rowsFor({ drop, rows: () => [groceries, ...added] }), shared = { rows: [], picture: null }, session = driver.session(shared);
    const closes = () => shared.rows.map(row => (typeof row.record === 'string' ? JSON.parse(row.record) : row.record).content).filter(content => content.kind === 'closing');
    session.saving = saver === 'refresh';
    for (const [date, hour, hand] of [['2026-09-29', 12, null], ['2026-10-01', 21, hands[0]], ['2026-10-02', 7.5, hands[1]], ['2026-10-03', 12, hands[2]],
      ...(by > '2026-10-03' ? Array.from({ length: LIMIT }, (_, n) => [addDays('2026-10-04', n), 12, hands[2]]) : [])]) {
      const snapshot = H.snapshot(rows, at(date, hour) - 600000), label = `${name}, ${saver} saver, ${date}`;
      const result = await session.refresh(H.canonical(), H.iso(at(date, hour)), snapshot, 'ok');
      if (date === '2026-09-29') continue;
      const page = reading(result.data, driver.advise(result.data));
      assert.equal(page.period(PERIOD.start).surplus, date >= by ? close : hand, label + ': the period it left in');
      if (date === '2026-10-02' && saver === 'refresh' && name === 'minimum open, posts with its old date') {
        // Fresh old equation is 3,100−250−820−110=1,920; the
        // independently published old minimum subtotal 82 is stale.
        const old = driver.advise(result.data).payPeriodViews.find(v=>v.start===PERIOD.start).stackSummary.surplus;
        assert.equal(old.terms.credit,110); assert.equal(old.deductions,undefined);
        const rendered=await require('./lib/budget-page-harness').loadStackPage({data:result.data,periods:{monthly:[]}});await rendered.selectPeriod(PERIOD.start);
        const html=rendered.blockHtml('waterfall');
        assert.match(html,/data-source="stackSummary\.surplus\.terms\.credit">\$110/);
        assert.doesNotMatch(html,/data-source="stackSummary\.surplus\.deductions\.credit">\$82/);
      }
      if(date==='2026-10-02' && name==='minimum paid, unnamed old posted debit alongside'){
        const old=driver.advise(result.data).payPeriodViews.find(v=>v.start===PERIOD.start).stackSummary;
        assert.equal(old.surplus.amount,1878);assert.equal(old.surplus.terms.credit,122);
        assert.equal(old.surplus.unassignedPayments,30);assert.equal(old.surplusCredit.amount,152);
        const rendered=await require('./lib/budget-page-harness').loadStackPage({data:result.data,periods:{monthly:[]}});await rendered.selectPeriod(PERIOD.start);
        assert.match(rendered.blockHtml('waterfall'),/data-source="stackSummary\.surplusCredit\.amount">\$152/);
      }
      if (date === '2026-10-02' && saver === 'refresh' && name === 'minimum paid, posts in the next period') {
        // A normalized exact reciprocal successor may still coexist with
        // its old authorization. No generic pending-card overlay for it.
        const packet=result.data.liveOverlay.currentPeriodActuals,F=driver.F;
        const hold=structuredClone(packet.transactions.find(row=>row.pending===true&&row.date==='2026-10-01'&&row.amount===40));
        const post={...hold,id:'invented-post',coverageRef:'invented-post-ref',date:'2026-10-02',pending:false,
          savingsPostingEvidence:'posted',pendingTreatment:'confirmed-settled',supersedesPendingId:hold.id,pendingPostedDuplicate:false};
        hold.supersededByPostedId=post.id;hold.pendingPostedDuplicate=false;
        delete hold.cardPaymentNoteDestination;delete post.cardPaymentNoteDestination;
        const others=packet.transactions.filter(tx=>tx.id!==hold.id);
        for(const [kind,rows] of [['posted-only',[...others,post]],['both',[...others,hold,post]],
          ['unlinked',[...others,{...hold,supersededByPostedId:undefined},{...post,supersedesPendingId:undefined}]]]){
          const p={...packet,transactions:rows};
          assert.equal(F.provedPostedPaymentSuccessor(hold,p),kind==='both');
          const advice=F.recommend(result.data.plan,F.budgetAsOf(result.data),{...F.budgetRecommendInputs(result.data),
            currentPeriodActuals:p,closedPeriods:null,periodHistory:null,periodHistoryStatus:null,finishedPendingPage:true});
          const old=advice.payPeriodViews.find(v=>v.start===PERIOD.start),current=advice.payPeriodViews.find(v=>v.role==='active');
          assert.equal(old.stackSummary.surplus.amount,1948);
          assert.equal(current.stackSummary.surplus.amount,55);
          assert.equal(old.stackSummary.finishedPendingSurplus?.amount,kind==='unlinked'?1908:undefined);
          assert.equal(old.stackSummary.finishedPendingSurplus?.pendingCardPayments,kind==='unlinked'?40:undefined);
        }
      }
      if (date === '2026-10-03') assert.equal(page.surplus, next, label + ': the next period');
      if (saver === 'timed') await session.timed(H.canonical(), H.iso(at(date, hour) + 60000), snapshot, PERIOD);
      assert.deepEqual(closes().map(content => content.publication.closeStackSurplus.amount), date >= by ? [close] : [], label + ': the saved close');
    }
  }
  driver.close();
  console.log(`PASS a noted card payment beyond the purchases comes off once, pending or posted (${groups.length * 3 + 11} readings, ${over.length} saved periods)`);
})().catch(error => { console.error(error); process.exit(1); });
