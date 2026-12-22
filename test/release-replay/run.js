'use strict';

// The one release test: an invented household lives six pay periods (Oct 23 2026 to Jan 15 2027). Every day the real Atlas
// refreshes from the invented ledger, the real Budget page is drawn, and what it prints is checked against journal.js.
//
//   node test/release-replay/run.js              every day, in parts that run side by side
//   node test/release-replay/run.js 2026-11-20   one process, stopping after that day
//
// One line per failure: days | scenario | what | expected | shown. A failure that stays the same for several days is one line.
const J = require('./journal');
const RESTART_DAY = '2027-01-10';
const World = require('./world');
const Atlas = require('./atlas');
const { readPage, facts } = require('./page');

const { fork } = require('node:child_process');
// Two parts at once on a desk PC; three on a CI machine, which has the room.
const PARTS = process.env.CI
  ? { a: ['2026-10-23', '2026-11-19'], b: ['2026-11-20', '2026-12-17'], c: ['2026-12-18', J.LAST_DAY] }
  : { a: ['2026-10-23', '2026-12-03'], b: ['2026-12-04', J.LAST_DAY] };
const part = PARTS[process.argv[2]?.replace('--part=', '')];
const first = part ? part[0] : J.PERIODS[0].start, last = part ? part[1] : process.argv[2] || J.LAST_DAY;
// Atlas offers a period to its archive on every refresh. The replay does so on a period's first three days and on every day
// the ledger changes something in a closed period; the days between change nothing there, and cost three seconds each.
const ARCHIVE_ALSO = new Set(['2026-12-20', '2026-12-21', '2026-12-28', RESTART_DAY]);
const archives = day => ARCHIVE_ALSO.has(day) || J.PERIODS.some(p => day >= p.start && day <= J.addDays(p.start, 2)) || day === J.LAST_DAY;
const usd = c => (c === null || c === undefined ? 'blank' : typeof c === 'string' ? c : (c < 0 ? '-' : '') + '$' + (Math.abs(c) / 100).toLocaleString('en-US', { minimumFractionDigits: 2 }));
const sum = (rows, f = x => x) => rows.reduce((t, x) => t + f(x), 0);
const FAILED_READ = '2027-01-06', RESTART = RESTART_DAY;
const ID = Object.fromEntries(Object.entries(World.ACCOUNT).filter(([, a]) => a.id).map(([name, a]) => [name, a.id]));
const ROW = { Groceries: 'groceries', Restaurants: 'restaurants', Fuel: 'fuel', Household: 'household', Pets: 'pets' };
const rowOf = cat => ROW[cat] || 'other-spending';

// ------------------------------------------------------------------ failures
const found = []; // { from, to, period, id, what, expected, shown }
let today = null, checks = 0;
const covered = new Set();
function fail(id, what, expected, shown, period, why = '', gap = null) {
  // The same failure on the next day is the same line: same values, or the same gap between them.
  const same = found.find(f => f.to === J.addDays(today, -1) && f.id === id && f.what === what && (gap !== null ? f.gap === gap : f.expected === expected && f.shown === shown));
  if (same) same.to = today;
  else found.push({ from: today, to: today, period, id, what, expected, shown, why, gap });
}
function check(id, what, ok, expected, shown, period, why, gap) {
  checks++; id.split(',').forEach(x => covered.add(x));
  if (!ok) fail(id, what, String(expected), String(shown), period, why, gap);
  return ok;
}
// Cards print whole dollars, or cents where cents matter. Either way it must be the journal's amount.
const near = (shown, cents) => shown === cents || (shown !== null && shown !== undefined && shown % 100 === 0 && Math.abs(shown - cents) <= 50);
const money = (id, what, shown, cents, period, { exact = false, why } = {}) =>
  check(id, what, exact ? shown === cents : near(shown, cents), usd(cents), usd(shown), period, why,
    shown === null || shown === undefined ? null : exact ? shown - cents : Math.round((shown - cents) / 100));

// ------------------------------------------------------------------ what a difference is made of
// Names the journal lines whose amounts add up to a difference, so a failure says what was counted wrongly.
function explain(diff, lines) {
  const pool = lines.filter(l => l.amount > 0).slice(-12).reverse();
  let best = null;
  for (let mask = 1; mask < 1 << pool.length; mask++) {
    const pick = pool.filter((_, i) => mask >> i & 1), off = Math.abs(sum(pick, l => l.amount) - Math.abs(diff));
    if (pick.length <= 3 && off <= 50 && (!best || pick.length < best.pick.length || (pick.length === best.pick.length && off < best.off))) best = { pick, off };
  }
  if (best) return 'equals ' + best.pick.map(l => `${l.bill || l.what}${l.to ? ' to ' + l.to : ''} ${l.d.slice(5)} ${usd(l.amount)}`).join(' + ');
  return '';
}

// ------------------------------------------------------------------ the open period, every day
const PAY_ID = { 3: 'PAY-03', 6: 'PAY-06' };
function billId(name, bill, day) {
  if (name === 'gym') return 'BILL-01';
  if (name === 'gas' && bill.due === '2026-12-10') return 'BILL-04';
  if (name === 'hydro' && bill.due === '2026-11-19') return 'BILL-03';
  return 'BILL-02';
}
function openPeriod(p, day, asOf) {
  const e = J.expected(asOf), n = e.period.n;
  const seen = J.LINES.filter(l => l.d >= e.period.start && l.d <= asOf);
  check('PAY-01', 'open pay period', p.key === e.period.start, e.period.start, p.key, n);

  // Each line of the waterfall against the journal.
  const l = p.lines, pay = PAY_ID[n] || 'PAY-01';
  const lines = [[pay, 'main pay', l.dale, e.income.main, 1], ['PAY-04', 'second pay', l.amanda, e.income.second, 1], ['SUR-01', 'other income', l.other, e.income.other, 1],
    ['BILL-02', 'Bills line', l.bills, e.bills.total, -1], ['PAY-01,BILL-01', 'Mortgage line', l.mortgage, e.mortgage, -1], ['BUD-04', 'Budget line', l.budget, e.budget.line, -1],
    ['CARD-06,CARD-07', 'Credit held back', l.credit, e.credit.total, -1], ['CARD-04', 'unnamed card payments', sum(p.unnamed, u => u.amount), e.credit.unnamed, -1]];
  let moved = 0;
  for (const [id, what, shown, want, sign] of lines) {
    if (!money(id, what, shown, want, n, { exact: true, why: what === 'Budget line' && shown !== null ? explain(shown - want, seen) : '' }) && shown !== null) moved += sign * (shown - want);
  }
  money('SUR-01' + (day === World.DAY_BEHIND.day ? ',REL-02' : ''), 'Surplus after deductions', l.surplus, e.surplus, n,
    { exact: true, why: l.surplus !== null && l.surplus - e.surplus === moved ? 'follows from the lines above' : '' });

  // The page adds up on its own terms, and each line equals its own card.
  const terms = [l.dale, l.amanda, l.other, l.total, l.bills, l.budget, l.mortgage, l.credit, l.surplus];
  if (terms.every(v => v !== null && v !== undefined)) {
    check('SUR-01', 'income lines add up to Total income', l.dale + l.amanda + l.other === l.total, usd(l.dale + l.amanda + l.other), usd(l.total), n);
    const adds = l.total - l.bills - l.budget - l.mortgage - l.credit - sum(p.unnamed, u => u.amount);
    check('SUR-01', 'printed lines add up to Surplus', adds === l.surplus, usd(adds), usd(l.surplus), n);
  } else check('SUR-01', 'every line prints', false, 'no blanks', Object.keys(l).filter(k => l[k] === null).join(', ') + ' blank', n);
  check('SUR-01', 'Bills line = Bills card', near(p.heads.bills?.b, l.bills), usd(l.bills), usd(p.heads.bills?.b), n);
  check('SUR-01', 'Budget line = Budget card', near(Math.max(p.heads.budget?.a, p.heads.budget?.b), l.budget), usd(l.budget), p.heads.budget?.text, n);
  check('SUR-01', 'Credit line = Credit card', p.creditPair?.text === p.creditHead.text, p.creditHead.text, p.creditPair?.text, n);
  check('SUR-01', 'open period on the strip = Surplus', near(p.chips[p.key], l.surplus), usd(l.surplus), usd(p.chips[p.key]), n);

  // Bills, one by one: paid or not, and how much.
  for (const [name, b] of Object.entries(e.bills.rows)) {
    const row = p.bills[`${name}@${b.due}`], id = billId(name, b), settled = b.left === 0, what = `bill ${name} due ${b.due.slice(5)}`;
    const want = settled ? `Paid ${usd(b.paid)}` : b.paid ? `Paid ${usd(b.paid)}, ${usd(b.left)} left` : `${usd(b.amount)} still to pay`;
    const ok = !!row && row.paid === settled && (b.paid && !settled ? row.text.includes(String(Math.round(b.paid / 100))) && row.text.includes(String(Math.round(b.left / 100))) : near(row.amount, b.amount));
    check(id, what, ok, want, row ? row.text.replace('Invented ', '') : 'no row', n);
  }
  money('BILL-02', 'Bills card, paid so far', p.heads.bills?.a, e.bills.paid, n, { why: explain((p.heads.bills?.a || 0) - e.bills.paid, seen.filter(x => x.what === 'bill')) });

  // Budget, category by category: every purchase once, in one row, in one period.
  const spentBy = {}, targets = {};
  for (const [cat, c] of Object.entries(e.budget.spentBy)) spentBy[rowOf(cat)] = (spentBy[rowOf(cat)] || 0) + c;
  for (const [cat, c] of Object.entries(e.budget.targets)) targets[rowOf(cat)] = c;
  for (const row of [...Object.values(ROW), 'other-spending']) {
    const want = spentBy[row] || 0, got = p.budget[row];
    if (row === 'other-spending' && !got && !want) continue;
    const id = row === 'other-spending' ? 'BUD-08,BUD-02' : 'BUD-01,CARD-01';
    money(id, `spent on ${row}`, got?.a, want, n, { why: explain((got?.a || 0) - want, seen) });
    if (targets[row]) money('BUD-04', `target for ${row}`, got?.b, targets[row], n);
  }
  // The card's total, against its own rows: what is wrong inside a row is already reported above.
  const rowsSpent = Object.values(p.budget).map(x => x.a);
  check('BUD-01,CARD-01', 'Budget card total = its rows', rowsSpent.every(v => v !== null) && Math.abs(sum(rowsSpent) - (p.heads.budget?.a ?? NaN)) <= 300, usd(sum(rowsSpent)), usd(p.heads.budget?.a), n);

  // Cash and what each card owes.
  money('SUR-02', 'Bills account balance', p.account?.balance, J.balance('bills', asOf), n);
  const inBills = J.LINES.filter(x => J.balance && ((x.from === 'bills' && J.seenFrom(x) >= e.period.start && J.seenFrom(x) <= asOf) || (x.to === 'bills' && J.seenTo(x) >= e.period.start && J.seenTo(x) <= asOf)));
  check('BILL-03,PAY-01', 'Bills account list: one row per movement', p.account?.rows.length === inBills.length, inBills.length + ' rows', (p.account?.rows.length ?? 'no') + ' rows', n);
  for (const card of J.OWED) {
    const byHand = World.ACCOUNT[card].byHand, on = byHand ? World.typedOn(card, asOf) : asOf, shown = p.cards[ID[card]];
    money(byHand ? 'CARD-08' : 'SUR-02', `${card} balance owed`, shown?.balance, J.balance(card, on), n);
    const paid = J.LINES.filter(x => x.what === 'cardpay' && x.to === card && x.d >= e.period.start && x.d <= asOf && (!x.named || x.named <= asOf));
    const back = J.LINES.filter(x => x.what === 'reversed' && x.from === card && x.d >= e.period.start && x.d <= asOf);
    const id = back.length ? 'BILL-07' : paid.some(x => x.from === 'savings') ? 'CARD-05' : paid.length > 1 ? 'CARD-03,CARD-02' : 'CARD-02';
    money(id, `${card} paid back`, shown?.a, sum(paid, x => x.amount) - sum(back, x => x.amount), n, { why: explain((shown?.a || 0) - sum(paid, x => x.amount) + sum(back, x => x.amount), seen.filter(x => x.what === 'cardpay')) });
  }

  // Savings goals.
  const s = J.savings(asOf);
  money('SAV-02', 'Savings balance', p.heads.savings?.a, s.stock, n);
  for (const [goal, g] of Object.entries(s.goals)) {
    const row = p.savings[goal], due = J.GOALS.find(x => x.id === goal).due;
    if (!row && J.addDays(due, 14) < asOf) continue; // a finished goal may leave the card two weeks after its date
    // A goal not yet funded in full prints what is set aside for it; a funded one prints what it has spent.
    const full = g.funded >= g.goal;
    const ok = !!row && row.funded === full && (full ? near(row.spent, g.spent) && near(row.goal, g.goal) : near(row.a, g.funded) && near(row.goal ?? row.b, g.goal));
    check('SAV-01,SAV-02', `goal ${goal}`, ok, full ? `funded, ${usd(g.spent)} spent of ${usd(g.goal)}` : `${usd(g.funded)} of ${usd(g.goal)}`, row ? row.text.replace('Invented ', '') : 'no row', n);
  }
  const owedBySavings = asOf >= '2026-11-23' && asOf < '2026-11-27'; // trip bought, not yet repaid: the page may set that money aside
  if (!owedBySavings) money('SAV-02', 'Savings unallocated', p.unallocated ?? 0, s.unallocated, n);
}

// The cash Atlas itself holds per account, including the two the page does not print.
function cash(data, day, asOf) {
  const n = J.periodOf(asOf)?.n || 6;
  const held = Object.fromEntries((data.plan?.startingCash?.breakdown || []).map(b => [b.id, b.value === null ? null : Math.round(b.value * 100)]));
  for (const a of data.plan?.savingsPoolObservation?.accounts || []) held[a.accountId] = a.value === null ? null : Math.round(a.value * 100);
  for (const account of ['bills', 'spend', 'savings']) {
    const on = World.DAY_BEHIND.account === account && World.DAY_BEHIND.day === asOf ? J.addDays(asOf, -1) : asOf;
    const id = day === FAILED_READ ? 'REL-03' : World.DAY_BEHIND.day === day ? 'REL-02' : 'SUR-02,PAY-01';
    money(id, `cash in ${account}`, held[ID[account]] ?? null, J.balance(account, on), n, { exact: true });
  }
}

// ------------------------------------------------------------------ closed periods
const frozen = new Map(), lateBill = new Set(['phone@2026-12-03', 'internet@2026-12-17']);
function closedPeriod(p, period, day) {
  const n = period.n, e = J.expected(period.end, period);
  const first = !frozen.has(n);
  money('PAY-01', `period ${n} actual surplus`, p.lines.surplus, J.closedSurplus(period, day), n);
  if (first) {
    money('HIST-03', `closed period ${n}, Total income`, p.lines.total, e.income.total, n, { exact: true });
    money('HIST-03', `closed period ${n}, Bills line`, p.lines.bills, e.bills.total, n, { exact: true });
    money('HIST-03', `closed period ${n}, Bills card total`, p.heads.bills?.b, e.bills.total, n);
    money('HIST-03', `closed period ${n}, Budget spent`, p.heads.budget?.a, e.budget.spent, n);
    money('BUD-06', `closed period ${n}, Budget target`, p.heads.budget?.b, e.budget.target, n);
    for (const card of ['travel', 'cashback']) {
      const paid = sum(J.LINES.filter(x => x.what === 'cardpay' && x.to === card && x.d >= period.start && x.d <= period.end && (!x.named || x.named <= period.end)), x => x.amount);
      money('HIST-03,CARD-02', `closed period ${n}, ${card} paid back`, p.cards[ID[card]]?.a, paid, n);
    }
  }
  if (n === 4 && day >= '2026-12-20') // the Dec 16 purchase that reached the ledger on Dec 20 belongs here, once
    money('HIST-02', 'closed period 4, spent, with the late Dec 16 purchase', p.heads.budget?.a, J.expected(day, period).budget.spent, n);
  const now = facts(p), before = frozen.get(n);
  if (before) {
    // Three things may correct a close: a bill of its own paid after it, the note that names its card payment, a late row.
    const allowed = name => (n === 2 && day === '2026-11-21' && name === 'card credit')
      || (n === 4 && day === '2026-12-20' && (name.startsWith('budget row groceries') || name === 'card budget'))
      || [...lateBill].some(b => name === 'bills row ' + b);
    const changed = [...new Set([...Object.keys(before), ...Object.keys(now)])].filter(k => before[k] !== now[k] && !allowed(k));
    const why = changed.slice(0, 4).map(k => `${k}: ${before[k] ?? 'absent'} -> ${now[k] ?? 'absent'}`).join('; ');
    check(day === '2027-01-05' ? 'HIST-01,BUD-06' : 'HIST-01', `closed period ${n} stays as it was`, !changed.length, 'no change', `${changed.length} figures changed`, n, why);
  }
  frozen.set(n, now);
}
function neverSaved(p, page) {
  for (const [key, amount] of Object.entries(p.chips)) {
    if (key < J.BEFORE.start) check('HIST-03', `unsaved period ${key} on the strip`, amount === null, 'dash', usd(amount), J.periodOf(today)?.n || 6);
    if (key === J.BEFORE.start) money('PAY-01', 'surplus of the period before the journal', amount, J.closedSurplus(J.BEFORE, today), J.periodOf(today)?.n || 6);
  }
}
const WORDS = /[^.]{0,30}\b(estimated|calculated|to confirm)\b[^.]{0,20}/i;
const wording = (p, n) => check('SUR-01', 'no "estimated", "calculated" or "to confirm"', !WORDS.test(p.words), 'none', (WORDS.exec(p.words) || [''])[0], n);

// ------------------------------------------------------------------ once a period, one unreadable item
const goalAmount = id => c => { c.plan.commitments.find(g => g.id === id).amount = null; return c; };
const billAmount = id => c => { c.plan.bills.find(b => b.id === id).amount = null; return c; };
const own = { card: id => [`cards row ${id}`, 'card credit', 'line credit', 'line surplus'], bill: id => [`bills row ${id}@`, 'card bills', 'line bills', 'line surplus'],
  goal: id => [`savings row ${id}`, 'card savings', 'savings unallocated'] };
const SPOILED = {
  '2026-10-30': { what: "the Cash Back card's balance is unreadable", feed: { accounts: l => { l.plaid.find(a => a.id === World.ACCOUNT.cashback.pid).balance = 'unreadable'; } }, own: own.card('cashback') },
  '2026-11-13': { what: "the camera goal's amount is unreadable", plan: goalAmount('camera'), own: own.goal('camera') },
  '2026-11-25': { what: "the water bill's amount is unreadable", plan: billAmount('water'), own: own.bill('water') },
  '2026-12-17': { what: 'one Triangle row has an unreadable amount', feed: { transactions: rows => rows.map(r => (r.manual_account_id === World.ACCOUNT.triangle.pid && r.date === '2026-12-14' ? { ...r, amount: 'unreadable', to_base: null } : r)) }, own: own.card('triangle') },
  '2026-12-22': { what: "the tires goal's amount is unreadable", plan: goalAmount('tires'), own: own.goal('tires') },
  '2027-01-08': { what: "the gas bill's amount is unreadable", plan: billAmount('gas'), own: own.bill('gas') },
};
async function spoiled(feed, day, p, n) {
  const bad = SPOILED[day];
  // A separate copy of Atlas with a good reading from the day before, so there is always a last good picture to fall back on.
  const side = Atlas.server(feed.base, Atlas.archive()), before = J.addDays(day, -1);
  feed.day(before);
  await side.read(before, { history: false });
  feed.day(day); feed.spoil(bad.feed || null);
  const canonical = World.canonical(day);
  const r = await side.read(day, { history: false, canonical: bad.plan ? bad.plan(canonical) : canonical });
  feed.spoil(null);
  if (!check('REL-01', bad.what + ': the page still opens', !!r.data, 'a page', r.error ? 'refused: ' + (r.error.code || r.error.message) : 'nothing', n)) return;
  const page = await Atlas.loadStackPage({ data: r.data });
  if (!check('REL-01', bad.what + ': the page still draws', page.status() === 'rendered', 'rendered', page.status(), n)) return;
  const seen = r.data.liveOverlay?.observedAsOf;
  check('REL-01', bad.what + ": today's reading is still used", seen === day, day, 'the reading of ' + seen, n);
  if (seen !== day) return;
  const good = facts(p), now = facts(readPage(page));
  const lost = Object.keys(good).filter(k => !bad.own.some(o => k.startsWith(o)) && good[k] !== null && now[k] !== good[k]);
  check('REL-01', bad.what + ': everything else stays', !lost.length, 'all other figures as they were', `${lost.length} of ${Object.keys(good).length} other figures lost or changed`, n,
    lost.slice(0, 5).map(k => `${k}: ${good[k]} -> ${now[k] ?? 'blank'}`).join('; '));
}

// ------------------------------------------------------------------ the six periods
async function replay() {
  const slips = J.selfCheck();
  if (slips.length) throw new Error('the journal does not agree with itself: ' + slips.join('; '));
  const feed = await World.provider(), store = Atlas.archive();
  let server = Atlas.server(feed.base, store), days = 0, saved = 0;
  // A later part first lives the earlier paydays, unchecked, so its archive holds the same closed periods.
  for (const period of J.PERIODS.filter(p => p.start < first)) for (let i = 0; i < 3; i++) {
    const day = J.addDays(period.start, i);
    feed.day(day);
    const r = await server.read(day);
    if (!r.data) continue;
    const page = await Atlas.loadStackPage({ data: r.data });
    for (const closed of J.PERIODS.filter(p => p.end < day)) if (page.selectPeriod(closed.start) === closed.start) frozen.set(closed.n, facts(readPage(page)));
  }
  for (let day = first; day <= last; day = J.addDays(day, 1)) {
    today = day; days++;
    const n = J.periodOf(day)?.n || 6;
    feed.day(day); feed.fail(day === FAILED_READ);
    if (day === RESTART) { saved = store.rows.length; server = Atlas.server(feed.base, store); }
    const r = await server.read(day, { archive: archives(day) });
    feed.fail(false);
    // On the failed read the last good picture, with its own date, is the right answer.
    let asOf = day === FAILED_READ ? J.addDays(day, -1) : day;
    if (!check(day === FAILED_READ ? 'REL-03' : 'SUR-01', 'Atlas answers', !!r.data, 'a page', r.error ? r.error.code || r.error.message : 'nothing', n)) continue;
    const page = await Atlas.loadStackPage({ data: r.data });
    if (!check(day === FAILED_READ ? 'REL-03' : 'SUR-01', 'the page draws', page.status() === 'rendered', 'rendered', page.status(), n)) continue;
    const p = readPage(page);
    // A page stuck on an earlier reading is one failure. The rest of the day is then checked against the day it does show.
    const reading = r.data.liveOverlay?.observedAsOf;
    if (!check('REL-01', "today's ledger is on the page", reading === asOf, "today's reading", 'still the reading of ' + reading, n, 'Atlas gave: ' + r.data.liveOverlay?.retainedRefresh?.attempt?.reason)) {
      if (J.periodOf(day)) money('SUR-01', 'Surplus while the page is stuck', p.lines.surplus, J.expected(day).surplus, n, { exact: true });
      asOf = reading;
    }
    cash(r.data, day, asOf);
    if (J.periodOf(day)) openPeriod(p, day, asOf);
    wording(p, n);
    neverSaved(p);
    if (day === RESTART) check('DATA-02', 'saved history after a server restart', store.rows.length >= saved && !!r.archiveRead?.includes('"read"'), 'read back', String(r.archiveRead), n);
    for (const period of J.PERIODS.filter(x => x.end < day)) {
      if (!check('HIST-03', `closed period ${period.n} can be opened`, page.selectPeriod(period.start) === period.start, 'opens', 'does not', period.n)) continue;
      const c = readPage(page);
      closedPeriod(c, period, day);
      wording(c, period.n);
    }
    if (SPOILED[day]) await spoiled(feed, day, p, n);
  }
  await feed.close();

  check('SUR-01', 'every address Atlas asked for exists in the invented feed', !feed.unknown.length, 'none missing', feed.unknown.join(', '), 6);
  return { days, checks, found, covered: [...covered] };
}

function report({ days, checks, found, covered }, seconds) {
  for (const period of J.PERIODS) {
    const own = found.filter(f => f.period === period.n);
    if (!part && period.start > last) continue;
    Atlas.say(`\nPERIOD ${period.n}  ${period.start} to ${period.end}  ${own.length ? 'FAIL  ' + own.length + ' failures' : 'PASS'}`);
    for (const f of own) Atlas.say(`  ${f.from}${f.to === f.from ? '' : ' to ' + f.to.slice(5)} | ${f.id} | ${f.what} | expected ${f.expected} | shown ${f.shown}${f.why ? ' | ' + f.why : ''}`);
  }
  Atlas.say(`\n${found.length ? 'FAIL' : 'PASS'}: ${days} days, ${checks} checks, ${found.length} failures, ${seconds} s`);
  Atlas.say('Scenarios checked: ' + [...new Set(covered)].sort().join(' '));
  if (found.length) process.exitCode = 1;
}
// Every part at once, each its own process; the same failure on both sides of the join is one line.
function parts() {
  const one = name => new Promise((resolve, reject) => {
    let result = null;
    const child = fork(__filename, ['--part=' + name], { silent: true }), noise = [];
    child.stdout.pipe(process.stdout);
    child.stderr.on('data', text => noise.push(text));
    child.on('message', value => { result = value; });
    child.on('exit', code => (result ? resolve(result) : reject(new Error('part ' + name + ' ended with code ' + code + ' and no result\n' + noise.join('')))));
  });
  return Promise.all(Object.keys(PARTS).map(one)).then(all => all.reduce((a, b) => {
    for (const f of b.found) {
      const same = a.found.find(x => x.to === J.addDays(f.from, -1) && x.id === f.id && x.what === f.what && (f.gap !== null ? x.gap === f.gap : x.expected === f.expected && x.shown === f.shown));
      if (same) same.to = f.to; else a.found.push(f);
    }
    return { days: a.days + b.days, checks: a.checks + b.checks, found: a.found, covered: [...a.covered, ...b.covered] };
  }));
}
async function main() {
  const began = process.hrtime.bigint();
  if (part) { const result = await replay(); await new Promise(sent => process.send(result, sent)); return; }
  report(process.argv[2] ? await replay() : await parts(), Math.round(Number(process.hrtime.bigint() - began) / 1e9));
}
main().then(() => process.exit(process.exitCode || 0), error => { Atlas.say('CRASH' + (today ? ' on ' + today : '') + ': ' + (error.stack || error)); process.exit(2); });
