'use strict';
// The Savings card on every pay period after the next one (owner, amendment 3.31): what Savings holds on that period's first day if
// every period until then ends as its own Surplus says. Every amount and name is invented; every expected figure is worked by hand.
//
// The invented household, read on Oct 14, 2026. Pay is 1,400 every two weeks and the budget is 400, so a period with no bill leaves
// 1,000. One-off bills set each period's Surplus:
//   A  Oct 9 to Oct 22 (current)   B  Oct 23 to Nov 5 (next)   C  Nov 6 to Nov 19   D  Nov 20 to Dec 3
//   E  Dec 4 to Dec 17             F  Dec 18 to Dec 31
const test = require('node:test');
const assert = require('node:assert/strict');
const H = require('./acceptance/harness');
const F = require('../public/forecast');
const { loadStackPage } = require('./lib/budget-page-harness');

const DAY = '2026-10-14';
const START = { A: '2026-10-09', B: '2026-10-23', C: '2026-11-06', D: '2026-11-20', E: '2026-12-04', F: '2026-12-18' };
const goal = (id, date, amount, more = {}) => ({ id, label: 'Invented ' + id, date, amount, confidence: 'confirmed', sinkingFund: true, ...more });
const BOAT = goal('boat', '2027-07-01', 9000);

function world({ bills = {}, goals = [BOAT], savings = 1000, bonus = null, patch = null } = {}) {
  const w = H.baseWorld(DAY);
  w.savingsPool = {};
  w.accounts.find(a => a.id === 'savings').value = savings;
  w.commitments = goals;
  w.bills = Object.entries(bills).map(([period, amount]) => ({ id: 'bill-' + period.toLowerCase(), label: 'Invented bill ' + period,
    frequency: 'once', date: F.addDays(START[period], 11), amount, confidence: amount === null ? 'unknown' : 'confirmed', class: 'essential' }));
  if (bonus) w.income.push({ label: 'Invented extra pay', frequency: 'once', confidence: 'estimated', ...bonus });
  w.transactions = [H.lm({ date: START.A, amount: -1400, category: 'Payroll', account: 'chequing-a', payee: 'Invented employer' })];
  if (patch) patch(w);
  return w;
}
function read(w) {
  H.resetCaptures();
  const { data, error } = H.dataOf(w);
  assert.ifError(error);
  const advice = F.recommend(data.plan, DAY, { ...data.plan.defaults, debts: data.debts || [], ...data.liveOverlay });
  const at = key => advice.payPeriodViews.find(view => view.start === START[key]);
  return { data, advice, at, card: key => at(key).stackSummary.savings, surplus: key => at(key).stackSummary.surplus.amount };
}
const rows = card => card.items.map(item => [item.id.split(':')[1], item.saved, item.needed]);
const surpluses = r => ['A', 'B', 'C', 'D', 'E'].map(r.surplus);
const balances = r => ['C', 'D', 'E', 'F'].map(key => r.card(key).totals.balance);

test('a shortage, then two Surpluses: the shortage is paid first', () => {
  // period  Surplus  shortage after  saved next payday  Savings on the next period's first day
  //   A      -300         300               0              1,000  (B)
  //   B       100         200               0              1,000  (C)
  //   C       500           0             300              1,300  (D)   500 less the 200 still short
  //   D     1,000           0           1,000              2,300  (E)
  //   E     1,000           0           1,000              3,300  (F)
  const r = read(world({ bills: { A: 1300, B: 900, C: 500 } }));
  assert.deepEqual(surpluses(r), [-300, 100, 500, 1000, 1000]);
  assert.deepEqual(balances(r), [1000, 1300, 2300, 3300]);
  assert.deepEqual(rows(r.card('D')), [['boat', 1300, 9000]]);
  const totals = r.card('D').totals;
  assert.deepEqual([totals.saved, totals.needed, totals.goal, totals.stillToFund, totals.unallocated], [1300, 9000, 9000, 7700, 0]);
  assert.equal(totals.trust, 'estimated', 'a projection is never tagged stronger than estimated');
  assert.ok(r.card('D').items.every(item => item.trust === 'estimated'));
});

test('a Surplus right away is saved whole, and Savings never falls for a short period', () => {
  // A 1,000 and B 1,000 are saved by C: 1,000 + 1,000 + 1,000 = 3,000. C is 200 short: D still holds 3,000.
  // D leaves 1,000, pays the 200, saves 800: E holds 3,800.
  const r = read(world({ bills: { C: 1200 } }));
  assert.deepEqual(surpluses(r), [1000, 1000, -200, 1000, 1000]);
  assert.deepEqual(balances(r), [3000, 3000, 3800, 4800]);
});

test('the bonus goes to Savings whole on its date, and never pays the shortage', () => {
  // The bonus of 700 comes on Nov 10, in C.
  //   A -600   shortage 600
  //   B -200   shortage 800                                               C starts at 1,000
  //   C  500 as shown; without the bonus -200: shortage 1,000; bonus 700  D starts at 1,700
  //   D 1,000  pays the 1,000                                             E starts at 1,700
  //   E 1,000  saved                                                      F starts at 2,700
  const bills = { A: 1600, B: 1200, C: 1200 };
  const r = read(world({ bills, bonus: { id: 'payrollBonus', date: '2026-11-10', amount: 700 } }));
  assert.deepEqual(surpluses(r), [-600, -200, 500, 1000, 1000], 'the shown Surplus keeps the bonus');
  assert.deepEqual(balances(r), [1000, 1700, 1700, 2700]);

  // The owner's own row in place of the modelled bonus is the bonus too, whatever it is called.
  const own = { id: 'own-figure', date: '2026-11-10', amount: 700, supersedesOccurrence: { id: 'payrollBonus', date: '2027-02-25' } };
  assert.deepEqual(balances(read(world({ bills, bonus: own }))), [1000, 1700, 1700, 2700]);

  // Any other extra pay is ordinary income, even one called a bonus: C's 500 pays the shortage down to 300, D saves 700.
  const other = read(world({ bills, bonus: { id: 'extra-pay', label: 'Invented bonus', date: '2026-11-10', amount: 700 } }));
  assert.deepEqual(surpluses(other), surpluses(r));
  assert.deepEqual(balances(other), [1000, 1000, 1700, 2700]);
});

test('a bonus its own period does not count is saved nowhere', () => {
  // The bonus of 700 is planned for Oct 16. On Oct 14 money came in that nobody has tied to it, so A holds the bonus to confirm.
  //   500 came in: A 1,000 + 500 = 1,500, without the 700. C 1,000 + 1,500 + 1,000 = 3,500, then 1,000 each period.
  //   700 came in, perhaps the bonus itself: A counts neither, 1,000. C 1,000 + 1,000 + 1,000 = 3,000.
  const own = { id: 'own-figure', incomeClass: 'other', date: '2026-10-16', amount: 700, supersedesOccurrence: { id: 'payrollBonus', date: '2027-02-25' } };
  const deposit = (amount, date) => w => w.transactions.push(H.lm({ date, amount: -amount, category: 'Payroll', account: 'chequing-a', payee: 'Invented stranger' }));
  for (const [amount, first, later] of [[500, 1500, [3500, 4500, 5500, 6500]], [700, 1000, [3000, 4000, 5000, 6000]]]) {
    const r = read(world({ bonus: own, patch: deposit(amount, '2026-10-14') }));
    const held = r.at('A').income.find(row => row.id === 'own-figure');
    assert.deepEqual([held.toConfirm, held.amount], [true, 700]);
    assert.deepEqual(surpluses(r), [first, 1000, 1000, 1000, 1000]);
    assert.deepEqual(balances(r), later, amount + ' came in');
  }
  // Counted by its period, it is saved once: 1,000 + 1,700 + 1,000 = 3,700.
  assert.deepEqual(balances(read(world({ bonus: own }))), [3700, 4700, 5700, 6700]);
  // No known amount: nothing is known from there on.
  assert.deepEqual(balances(read(world({ bonus: { ...own, amount: null } }))), [null, null, null, null]);
});

test('the arrival of the bonus, and its move to Savings, change no later card', () => {
  const own = { id: 'own-figure', incomeClass: 'other', date: '2026-10-13', amount: 700, supersedesOccurrence: { id: 'payrollBonus', date: '2027-02-25' } };
  const ref = { payee: 'AB123 TFR-TO 1111111', originalName: 'AB123 TFR-TO 1111111' }, back = { payee: 'AB123 TFR-FR 2222222', originalName: 'AB123 TFR-FR 2222222' };
  const arrives = (...more) => w => { w.transactions.push(H.lm({ date: '2026-10-13', amount: -700, category: 'Payroll', account: 'chequing-a', payee: 'Invented stranger' }), ...more); };
  const move = (amount, date = '2026-10-14') => [H.lm({ date, amount, category: 'Transfer', account: 'chequing-a', ...ref }),
    H.lm({ date, amount: -amount, category: 'Transfer', account: 'savings', ...back })];
  const shown = more => { const r = read(world({ bonus: own, ...more })); return [surpluses(r)[0], ...balances(r)]; };
  // Savings 1,000, A 1,000 and the bonus 700, B 1,000: C starts at 3,700, wherever the 700 is. A move between own accounts leaves the
  // Surplus as it was, so the 700 is then in the balance and in the Surplus, and counts once.
  const planned = [1700, 3700, 4700, 5700, 6700];
  assert.deepEqual(shown({ bonus: { ...own, date: '2026-10-16' } }), planned, 'on its way');
  assert.deepEqual(shown({ patch: arrives() }), planned, 'in Bills');
  assert.deepEqual(shown({ savings: 1300, patch: arrives(...move(300)) }), planned, '300 of it in Savings, 400 in Bills');
  assert.deepEqual(shown({ savings: 1700, patch: arrives(...move(700)) }), planned, 'in Savings');
  // 300 more than the bonus is part of A's own Surplus, moved early: Bills has that much less to give. 2,000 + 700 + 1,000 = 3,700.
  assert.deepEqual(shown({ savings: 2000, patch: arrives(...move(1000)) }), planned, 'moved with 300 more');
  // A move up to three days after payday (Oct 9) is the finished period's Surplus: 1,300 + 1,700 + 1,000 = 4,000.
  const more = [1700, 4000, 5000, 6000, 7000];
  assert.deepEqual(shown({ savings: 1300, patch: arrives(...move(300, '2026-10-09')) }), more, 'the finished period, on payday');
  assert.deepEqual(shown({ savings: 1300, patch: arrives(...move(300, '2026-10-12')) }), more, 'the finished period, on the third day after');
  // The same without any bonus: 300 of A's 1,000 moved early leave 3,000; 300 of the finished period make it 3,300.
  const early = (amount, date) => w => { w.transactions.push(...move(amount, date)); };
  assert.deepEqual(shown({ bonus: null, savings: 1300, patch: early(300, '2026-10-14') }), [1000, 3000, 4000, 5000, 6000], 'no bonus, moved early');
  assert.deepEqual(shown({ bonus: null, savings: 1300, patch: early(300, '2026-10-09') }), [1000, 3300, 4300, 5300, 6300], 'no bonus, on payday');
  // Only the Bills side is in the ledger: the 700 comes off A as money nobody has named, 1,000. Savings 1,700: 1,700 + 1,000 + 1,000 = 3,700.
  assert.deepEqual(shown({ savings: 1700, patch: arrives(move(700)[0]) }), [1000, 3700, 4700, 5700, 6700], 'one side of the move');
  // A period that is short without it: A 1,000 - 1,600 = -600, B -200, C -200. The bonus pays none of that, before or after it came:
  // C and D start at 1,700, D's 1,000 pays the shortage, F starts at 2,700.
  const bills = { A: 1600, B: 1200, C: 1200 }, short = [100, 1700, 1700, 1700, 2700];
  assert.deepEqual(shown({ bills, bonus: { ...own, date: '2026-10-16' } }), short, 'short, on its way');
  assert.deepEqual(shown({ bills, patch: arrives() }), short, 'short, in Bills');
  assert.deepEqual(shown({ bills, savings: 1700, patch: arrives(...move(700)) }), short, 'short, in Savings');
});

test('without any goal the card stands on later periods with the balance, all of it unallocated', async () => {
  // 1,000 today, 1,000 from each period. The current and the next period have no card then, as before.
  const r = read(world({ goals: [] }));
  for (const [key, amount] of [['C', 3000], ['D', 4000], ['E', 5000], ['F', 6000]]) {
    const { items, totals } = r.card(key);
    assert.deepEqual([items.length, totals.balance, totals.unallocated, totals.balanceHeadTrust], [0, amount, amount, 'estimated'], key);
  }
  const page = await loadStackPage({ data: r.data });
  const text = key => { page.selectPeriod(START[key]);
    return ((page.blockHtml('cards').match(/<details[^>]*data-stack-card="savings"[\s\S]*?<\/ul><\/details>/) || [''])[0])
      .replace(/<svg[\s\S]*?<\/svg>/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim(); };
  assert.match(text('C'), /^Savings .*\$3,000.* Unallocated .*\$3,000$/);
  assert.deepEqual([text('A'), text('B')], ['', '']);
  assert.equal(page.errors.length, 0);
  // A Surplus on the way that is not known: the card stands, with a dash. A balance the bank does not say: no card, as on the next period.
  const open = read(world({ goals: [], bills: { C: null } })).card('D').totals;
  assert.deepEqual([open.balance, open.unallocated, open.balanceHeadTrust], [null, null, 'unavailable']);
  const unread = read(world({ goals: [], patch: w => { w.accounts.find(a => a.id === 'savings').unobserved = true;
    w.planPatch = plan => { plan.savingsPoolObservation.accounts[0].value = null; }; } }));
  assert.equal(unread.card('D').totals.balanceHeadTrust, undefined);
});

test('a goal that falls due on the way is paid with what it had, and leaves the card', () => {
  // A and B leave 100 each: C starts at 1,200, kite 600 of 600 and lamp 600 of 900.
  // Kite (Nov 10) takes 600 and lamp (Nov 12) the 600 it had. Savings is empty and 300 of its 900 is missing.
  // C leaves 1,000 and makes up the 300 first: D starts at 700.
  const goals = [goal('lamp', '2026-11-12', 900), goal('kite', '2026-11-10', 600), BOAT];
  const r = read(world({ bills: { A: 900, B: 900 }, goals }));
  assert.deepEqual(surpluses(r), [100, 100, 1000, 1000, 1000]);
  assert.deepEqual(rows(r.card('C')), [['kite', 600, 600], ['lamp', 600, 900], ['boat', 0, 9000]]);
  assert.deepEqual(rows(r.card('D')), [['boat', 700, 9000]]);
  assert.deepEqual(balances(r), [1200, 700, 1700, 2700]);
  assert.equal(r.card('D').totals.goal, 9000);

  // Due on the last day of C it is paid before D. Due on D's first day it is still on D's card.
  assert.deepEqual(rows(read(world({ goals: [goal('kite', '2026-11-19', 600), BOAT] })).card('D')), [['boat', 3400, 9000]]);
  assert.deepEqual(rows(read(world({ goals: [goal('kite', '2026-11-20', 600), BOAT] })).card('D')), [['kite', 600, 600], ['boat', 3400, 9000]]);

  // A bonus on the goal's own day is there for it. Savings 100, A and B leave nothing, bonus 400 on Nov 10:
  // kite takes 500 of its 600 and Savings is empty. C's 1,400 less the bonus leaves 1,000, less the 100 missing: D starts at 900.
  const sameDay = read(world({ savings: 100, bills: { A: 1000, B: 1000 }, goals: [goal('kite', '2026-11-10', 600), BOAT],
    bonus: { id: 'payrollBonus', date: '2026-11-10', amount: 400 } }));
  assert.deepEqual(surpluses(sameDay), [0, 0, 1400, 1000, 1000]);
  assert.deepEqual(balances(sameDay), [100, 900, 1900, 2900]);
});

test('what a goal costs beyond Savings is made up by the next Surpluses before Savings grows', () => {
  // Savings 400, A and B leave nothing. Kite costs 3,000 on Nov 10: it takes the 400, and 2,600 is missing.
  //   C leaves   800: 1,800 still missing   D starts at 0
  //   D leaves 1,000:   800 still missing   E starts at 0
  //   E leaves 1,000: pays the 800          F starts at 200
  const kite = goal('kite', '2026-11-10', 3000);
  const r = read(world({ savings: 400, bills: { A: 1000, B: 1000, C: 200 }, goals: [kite, BOAT] }));
  assert.deepEqual(surpluses(r), [0, 0, 800, 1000, 1000]);
  assert.deepEqual(balances(r), [400, 0, 0, 200]);
  assert.deepEqual(rows(r.card('C')), [['kite', 400, 3000], ['boat', 0, 9000]]);
  assert.deepEqual(rows(r.card('F')), [['boat', 200, 9000]]);

  // One shortage with a short period: kite at 1,000 is 600 short, C itself 200 short, 800 together. D pays it and saves 200.
  const both = read(world({ savings: 400, bills: { A: 1000, B: 1000, C: 1200 }, goals: [goal('kite', '2026-11-10', 1000), BOAT] }));
  assert.deepEqual(surpluses(both), [0, 0, -200, 1000, 1000]);
  assert.deepEqual(balances(both), [400, 0, 200, 1200]);

  // Exactly enough: nothing is missing. 400 - 400 + 800 = 800. One dollar less in Savings is one dollar to make up: 800 - 1 = 799.
  const exact = { bills: { A: 1000, B: 1000, C: 200 }, goals: [goal('kite', '2026-11-10', 400), BOAT] };
  assert.deepEqual(balances(read(world({ savings: 400, ...exact }))), [400, 800, 1800, 2800]);
  assert.deepEqual(balances(read(world({ savings: 399, ...exact }))), [399, 799, 1799, 2799]);

  // A bonus after the goal goes to Savings whole, as beside a short period. It comes on Nov 24, in D: 700 of D's 1,700.
  // C pays 800 of the 2,600 missing; D's own 1,000 leaves 800 missing, and Savings holds the 700; E pays the 800 and saves 200.
  const bonus = { id: 'payrollBonus', date: '2026-11-24', amount: 700 };
  assert.deepEqual(balances(read(world({ savings: 400, bills: { A: 1000, B: 1000, C: 200 }, goals: [kite, BOAT], bonus }))), [400, 0, 700, 900]);
});

test('when every goal has been paid the card still stands, with the balance', () => {
  // C starts at 3,000; kite takes 600; C leaves 1,000: 3,400.
  const card = read(world({ goals: [goal('kite', '2026-11-10', 600)] })).card('D');
  assert.deepEqual(card.items, []);
  assert.deepEqual([card.totals.balance, card.totals.unallocated, card.totals.balanceHeadTrust], [3400, 3400, 'estimated']);
});

test('a goal with a start day is on the card only from that day', () => {
  // The sled opens on Dec 1 and is due Dec 10: not on D (from Nov 20), first on E (from Dec 4), paid before F.
  // Balances: C 1,000 + 2,000 = 3,000; D 4,000; E 5,000; F 5,000 - 400 + 1,000 = 5,600.
  const r = read(world({ goals: [BOAT, goal('sled', '2026-12-10', 400, { savingsFrom: '2026-12-01' })] }));
  for (const key of ['A', 'B', 'C', 'D']) assert.deepEqual(rows(r.card(key)).map(row => row[0]), ['boat'], key);
  assert.deepEqual(rows(r.card('E')), [['sled', 400, 400], ['boat', 4600, 9000]]);
  assert.equal(r.card('E').totals.goal, 9400);
  assert.deepEqual(rows(r.card('F')), [['boat', 5600, 9000]]);
  assert.deepEqual(balances(r), [3000, 4000, 5000, 5600]);

  // Two start days: each period reads the goals open by its own first day.
  const two = read(world({ goals: [BOAT, goal('sled', '2027-02-01', 400, { savingsFrom: '2026-11-20' }),
    goal('drum', '2027-01-15', 300, { savingsFrom: '2026-12-18' })] }));
  assert.deepEqual(['C', 'D', 'E', 'F'].map(key => rows(two.card(key)).map(row => row[0])),
    [['boat'], ['sled', 'boat'], ['sled', 'boat'], ['drum', 'sled', 'boat']]);
});

test('a yearly bill saved for is paid once, and then the plan\'s own next one stands on the card', () => {
  // 300 on Nov 12. C starts at 3,000, D at 3,000 - 300 + 1,000 = 3,700.
  const r = read(world({ patch: w => {
    w.bills.push({ id: 'cover', label: 'Invented cover', frequency: 'yearly', month: 11, day: 12, amount: 300, confidence: 'confirmed', jointCash: false });
    w.planPatch = plan => plan.savingsEarmarks.pools[0].goalRefs.push({ kind: 'yearly-bill', id: 'cover' });
  } }));
  assert.deepEqual(surpluses(r), [1000, 1000, 1000, 1000, 1000], 'it is not in any Surplus');
  assert.deepEqual(rows(r.card('C')), [['cover', 300, 300], ['boat', 2700, 9000]]);
  assert.deepEqual(rows(r.card('D')), [['boat', 3700, 9000], ['cover', 0, 300]]);
  assert.deepEqual(balances(r), [3000, 3700, 4700, 5700]);
});

test('an unknown balance is a dash on every later card, and the card stands', () => {
  const r = read(world({ patch: w => { w.accounts.find(a => a.id === 'savings').unobserved = true;
    w.planPatch = plan => { plan.savingsPoolObservation.accounts[0].value = null; }; } }));
  assert.equal(r.card('A').totals.balance, null);
  for (const key of ['C', 'D', 'E', 'F']) {
    assert.deepEqual(rows(r.card(key)), [['boat', null, null]], key);
    for (const figure of ['balance', 'saved', 'needed', 'unallocated', 'stillToFund']) assert.equal(r.card(key).totals[figure], null, key + ' ' + figure);
  }
});

test('an unknown Surplus in the middle is a dash from there on, never a zero', () => {
  // C's bill has no known amount. C itself starts at 3,000; D, E and F are not known.
  const r = read(world({ bills: { C: null } }));
  assert.equal(r.surplus('C'), null);
  assert.deepEqual(balances(r), [3000, null, null, null]);
  assert.deepEqual(rows(r.card('E')), [['boat', null, null]]);

  // The same for a goal on the way whose amount is not known: what it takes is not known either.
  const dim = read(world({ goals: [goal('kite', '2026-11-10', null, { amountMin: 100, amountMax: 200 }), BOAT] }));
  assert.deepEqual(balances(dim), [3000, null, null, null]);
});

test('the walk itself: a bonus already received is in today\'s balance and is not saved twice', () => {
  const walk = F.savingsLinkTarget.projectAhead;
  // Surplus 500 holds a 300 bonus received on the 10th: only 200 is added. 1,000 + 200 = 1,200.
  const period = { surplus: 50000, after: '2026-10-23', bonuses: [{ date: '2026-10-10', saved: 0, counted: 30000 }] };
  const input = { funds: 100000, goals: [], periods: [period], until: '2026-10-23', today: DAY };
  assert.deepEqual(walk(input), { left: 120000 });
  assert.equal(walk({ ...input, periods: [{ ...period, bonuses: [{ date: '2026-10-10', saved: null, counted: 30000 }] }] }), null);
  assert.equal(walk({ ...input, periods: null }), null);
});

test('a withdrawal that may or may not be in today\'s balance: no balance later on, unless an earlier reading proves it', () => {
  // The bank says 1,000 on the day 400 leaves Savings. A and B leave nothing. Kite, due Nov 2, takes its 500 before C.
  //   the 1,000 already has the withdrawal   1,000 - 500 = 500 on C's first day
  //   the 400 is still to leave              1,000 - 400 - 500 = 100
  const at = (earlier, goals = [goal('kite', '2026-11-02', 500), BOAT]) => {
    const w = world({ bills: { A: 1000, B: 1000 }, goals });
    w.windowStart = '2026-09-01';
    w.transactions.push(H.lm({ date: DAY, amount: 400, account: 'savings', payee: 'Invented withdrawal' }));
    H.resetCaptures();
    const { data, error } = H.dataOf(w);
    assert.ifError(error);
    if (earlier != null) data.plan.savingsPoolObservation.accounts.find(a => a.accountId === 'savings').earlier =
      [{ value: earlier, date: '2026-10-13', since: '2026-10-13', rows: [] }];
    const advice = F.recommend(data.plan, DAY, { ...data.plan.defaults, debts: data.debts || [], ...data.liveOverlay });
    const view = key => advice.payPeriodViews.find(row => row.start === START[key]);
    assert.deepEqual(['A', 'B'].map(key => view(key).stackSummary.surplus.amount), [0, 0]);
    return { card: key => view(key).stackSummary.savings, next: view('B').stackSummary.savingsAtBalance };
  };
  const open = at(null);
  assert.ok(open.next, 'the order of that day is not known');
  assert.deepEqual(rows(open.card('C')), [['boat', null, 9000]]);
  for (const key of ['C', 'D']) for (const figure of ['balance', 'saved', 'unallocated', 'stillToFund'])
    assert.equal(open.card(key).totals[figure], null, key + ' ' + figure);
  // 1,400 the day before less 400 is 1,000: it is in the balance. 1,000 the day before: it is still to leave.
  for (const [earlier, left] of [[1400, 500], [1000, 100]]) {
    const proved = at(earlier);
    assert.deepEqual(rows(proved.card('C')), [['boat', left, 9000]]);
    assert.deepEqual([proved.card('C').totals.balance, proved.card('D').totals.balance], [left, left + 1000]);
  }
  // With nothing else to save for, 500 or 100 is no Unallocated either.
  const spare = at(null, [goal('kite', '2026-11-02', 500)]).card('C').totals;
  assert.deepEqual([spare.balance, spare.unallocated], [null, null]);
  // Both readings give lamp its 50 (Nov 20), so its share stands; what is left, 450 or 50, does not.
  const lamp = at(null, [goal('kite', '2026-11-02', 500), goal('lamp', '2026-11-20', 50)]).card('C');
  assert.deepEqual(rows(lamp), [['lamp', 50, 50]]);
  assert.deepEqual([lamp.totals.balance, lamp.totals.unallocated], [null, null]);
  // Kite at 1,200 takes everything either way: nothing is left, and that is known. What is then missing, 200 or 600, is not, so neither is D.
  const all = at(null, [goal('kite', '2026-11-02', 1200), BOAT]);
  assert.deepEqual(rows(all.card('C')), [['boat', 0, 9000]]);
  assert.deepEqual([all.card('C').totals.balance, all.card('D').totals.balance], [0, null]);
});

test('the current, next and finished periods are as they were', () => {
  // Today's 1,000, nearest goal first, on both; no projection reaches them.
  const goals = [goal('kite', '2026-10-28', 600), BOAT];
  const r = read(world({ goals }));
  for (const key of ['A', 'B']) {
    assert.deepEqual(rows(r.card(key)), [['kite', 600, 600], ['boat', 400, 9000]], key);
    assert.deepEqual(r.card(key).totals, { balance: 1000, saved: 1000, needed: 9600, fundedGross: 1000, goal: 9600, spent: 0,
      stillToFund: 8600, unallocated: 0, trust: 'calculated', reasons: ['owner-rule:balance-poured-nearest-due-first', 'balance-current'] }, key);
  }
  const finished = r.advice.payPeriodViews.filter(view => view.timelineRole === 'past');
  assert.ok(finished.length > 0);
  assert.ok(finished.every(view => (view.stackSummary?.savings ?? null) === null));
});

test('the page prints it as it prints the next period\'s card', async () => {
  const r = read(world({ bills: { A: 1300, B: 900, C: 500 }, goals: [goal('kite', '2026-11-25', 600), BOAT] }));
  const page = await loadStackPage({ data: r.data });
  assert.equal(page.status(), 'rendered');
  const cardOf = key => {
    page.selectPeriod(START[key] || key);
    const html = page.blockHtml('cards');
    return (html.match(/<details[^>]*data-stack-card="savings"[\s\S]*?<\/ul><\/details>/) || [''])[0];
  };
  const text = html => html.replace(/<svg[\s\S]*?<\/svg>/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  // D: 1,300, kite 600 of 600, boat 700 of 9,000.
  assert.match(text(cardOf('D')), /^Savings \$1,300 \/ \$9,600 Invented kite \$600 of \$600 Invented boat \$700 of \$9,000$/);
  assert.match(text(cardOf('B')), /^Savings \$1,000 \/ \$9,600 Invented kite \$600 of \$600 Invented boat \$400 of \$9,000$/);
  assert.ok(!cardOf('D').includes('data-stack-sheet='), 'a later goal row opens nothing, as on the next period');
  assert.ok(!cardOf('B').includes('data-stack-sheet='));
  const later = page.periodKeys().filter(key => key >= START.C);
  assert.ok(later.length >= 4);
  assert.ok(later.every(key => cardOf(key).includes('Invented boat')), 'no later period the page offers is without the card');
  assert.equal(page.errors.length, 0);
});
