'use strict';

// The one release test: an invented household lives six pay periods (Oct 23 2026 to Jan 15 2027). Every day the real Atlas
// refreshes from the invented ledger, the real Budget page is drawn, and what it prints is checked against journal.js.
//
//   node test/release-replay/run.js [BUILD] [--out=FILE] [--until=DAY] [--parts=1|2|3] [--at-once=N]
//
//   BUILD      the folder of the Atlas build to test, with its node_modules; this repository when left out
//   --out      where the result file goes; two of them are compared with result.js
//   --parts    the same days split over that many processes: 2 on a desk PC, 3 on a CI machine, unless said here
//   --at-once  how many of those run at the same time (all of them, unless said here)
//
// One line per failure: days | scenario | what | expected | shown. A failure that stays the same for several days is one line.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { fork, execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const option = {}, folders = [];
for (const arg of process.argv.slice(2)) {
  const m = /^--(out|until|parts|at-once|part)=(.+)$/.exec(arg);
  if (m) option[m[1]] = m[2]; else if (!arg.startsWith('--')) folders.push(arg); else throw new Error('unknown option ' + arg);
}
if (folders.length > 1) throw new Error('one build folder at a time');
if (folders[0]) process.env.ATLAS_REPLAY_ROOT = path.resolve(folders[0]);
const J = require('./journal');
const RESTART_DAY = '2027-01-10';
const World = require('./world');
if (!fs.existsSync(path.join(World.ROOT, 'scripts', 'server-live-refresh.js'))) throw new Error('no Atlas build in ' + World.ROOT);
const Atlas = require('./atlas');
const { readPage, facts, sheets } = require('./page');
const Result = require('./result');

// Each part starts on a payday.
const SPLIT = { 1: [1], 2: [1, 4], 3: [1, 3, 5] }[option.parts || (process.env.CI ? 3 : 2)];
if (!SPLIT) throw new Error('--parts is 1, 2 or 3');
const stop = option.until || J.LAST_DAY;
if (!/^\d{4}-\d\d-\d\d$/.test(stop) || stop < J.PERIODS[0].start || stop > J.LAST_DAY) throw new Error('--until is a day from ' + J.PERIODS[0].start + ' to ' + J.LAST_DAY);
const PARTS = SPLIT.map((n, i) => [J.PERIODS[n - 1].start, SPLIT[i + 1] ? J.addDays(J.PERIODS[SPLIT[i + 1] - 1].start, -1) : J.LAST_DAY])
  .filter(([from]) => from <= stop).map(([from, to]) => [from, to < stop ? to : stop]);
const part = option.part ? PARTS[Number(option.part) - 1] : null;
const [first, last] = part || [J.PERIODS[0].start, stop];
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
const found = []; // one per day: { day, period, id, what, expected, shown, why, gap }
let today = null, checks = 0;
const covered = new Set(), checked = new Set();
function check(id, what, ok, expected, shown, period, why, gap) {
  checks++; id.split(',').forEach(x => covered.add(x));
  const f = { day: today, period, id, what, expected: String(expected), shown: String(shown), why: why || '', gap: gap ?? null };
  if (checked.has(Result.keyOf(f))) throw new Error('two checks with one name: ' + Result.keyOf(f));
  checked.add(Result.keyOf(f));
  if (!ok) found.push(f);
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
// A card's own "spent": the sheet's figure, or the card row's second amount where the sheet prints none. A sheet that names
// only a minimum prints no spent at all, which is right for a card nothing was charged to.
function cardSpent(id, what, shown, want, n) {
  const got = !shown ? null : shown.spent === undefined ? (want ? null : 0) : shown.spent === null && !want ? shown.b : shown.spent;
  money(id, what, got, want, n);
}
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
    // Until a line of credit payment has its note, the page may call it paid or not. Surplus and the balance are still checked.
    if (!paid.some(x => x.noted > asOf)) money(id, `${card} paid back`, shown?.a, sum(paid, x => x.amount) - sum(back, x => x.amount), n, { why: explain((shown?.a || 0) - sum(paid, x => x.amount) + sum(back, x => x.amount), seen.filter(x => x.what === 'cardpay')) });
    cardSpent(byHand ? 'CARD-08' : 'CARD-01', `${card} spent`, shown, e.credit.charged[card].spent, n);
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
  // Every figure the journal has, every day the period stays closed, whether or not Atlas ever printed it. What a late row or
  // a late note adds is in the journal's own total from the day it arrives.
  const n = period.n, e = J.expected(day, period), at = `closed period ${n}, `, late = n === 4 && day >= '2026-12-20';
  const h = (id, what, shown, cents, exact) => money(id, at + what, shown, cents, n, { exact });
  const l = p.lines;
  money('PAY-01', `period ${n} actual surplus`, l.surplus, J.closedSurplus(period, day), n);
  h('HIST-03', 'main pay', l.dale, e.income.main, true);
  if (e.income.second) h('HIST-03', 'second pay', l.amanda, e.income.second, true);
  if (e.income.other) h('HIST-03', 'other income', l.other, e.income.other, true);
  h('HIST-03', 'Total income', l.total, e.income.total, true);
  h('HIST-03', 'Bills line', l.bills, e.bills.total, true);
  h('HIST-03', 'Mortgage line', l.mortgage, e.mortgage, true);
  h(late ? 'HIST-02' : 'HIST-03', 'Budget line', l.budget, e.budget.line, true);
  h('HIST-03,CARD-06', 'Credit line', l.credit, e.credit.total, true);
  h('HIST-03', 'Bills card total', p.heads.bills?.b, e.bills.total);
  h('HIST-03', 'Bills card, paid', p.heads.bills?.a, e.bills.paid);
  h(late ? 'HIST-02' : 'HIST-03', 'Budget spent' + (late ? ', with the late Dec 16 purchase' : ''), p.heads.budget?.a, e.budget.spent);
  h('BUD-06', 'Budget target', p.heads.budget?.b, e.budget.target);
  const unpaid = Object.entries(e.bills.rows).filter(([name, b]) => { const row = p.bills[`${name}@${b.due}`]; return !row || !row.paid || !near(row.amount, b.amount); });
  check('HIST-03', at + 'every bill listed as paid, at what it cost', !unpaid.length, unpaid.map(([name, b]) => `${name} ${usd(b.amount)}`).join(', '),
    unpaid.map(([name, b]) => p.bills[`${name}@${b.due}`]?.text.replace('Invented ', '') || name + ' absent').join(', '), n);
  const spentBy = Object.fromEntries([...Object.values(ROW), 'other-spending'].map(row => [row, 0]));
  for (const [cat, c] of Object.entries(e.budget.spentBy)) spentBy[rowOf(cat)] += c;
  const wrong = Object.entries(spentBy).filter(([row, c]) => !near(p.budget[row]?.a, c) && !(c === 0 && !p.budget[row]));
  check('HIST-03,BUD-08', at + 'spent by category', !wrong.length, wrong.map(([row, c]) => `${row} ${usd(c)}`).join(', '), wrong.map(([row]) => `${row} ${usd(p.budget[row]?.a)}`).join(', '), n);
  for (const card of J.OWED) {
    const c = e.credit.charged[card], shown = p.cards[ID[card]];
    h('HIST-03,CARD-02', `${card} paid back`, shown?.a, c.paidBack);
    cardSpent('HIST-03,CARD-01', at + `${card} spent`, shown, c.spent, n);
  }
  check('HIST-03,SAV-02', at + 'Savings balance is shown', (p.heads.savings?.a ?? null) !== null, usd(J.savings(period.end).stock) + ' at the close', p.heads.savings?.text || 'blank', n);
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
const wording = (p, n, where) => check('SUR-01', where + ': no "estimated", "calculated" or "to confirm"', !WORDS.test(p.words), 'none', (WORDS.exec(p.words) || [''])[0], n);

// Once a period, every row that opens a detail sheet is opened. The words there follow the same rule as the page.
const SHEETS_ON = new Set(['2026-11-05', '2026-11-19', '2026-12-03', '2026-12-17', '2026-12-28', '2027-01-14']);
function openSheets(page, n, where) {
  const all = sheets(page);
  check('SUR-01', where + ': rows with a detail sheet', all.length > 0, 'some', all.length, n);
  for (const sheet of all) {
    check('SUR-01', `${where}: detail sheet ${sheet.key} opens`, sheet.opens === true, 'opens', sheet.error || 'nothing', n);
    check('SUR-01', `${where}: detail sheet ${sheet.key}, no "estimated", "calculated" or "to confirm"`, !WORDS.test(sheet.words), 'none', (WORDS.exec(sheet.words) || [''])[0].trim(), n);
  }
}

// CARD-15. The same household on the same day, with its card record starting in August: a repayment then is older than
// Atlas reads back. That changes no figure, so the page must be the page the household already has.
async function olderThanRead(feed, day, p, n) {
  const side = Atlas.server(feed.base, Atlas.archive());
  feed.old(true);
  const r = await side.read(day, { history: false, canonical: World.canonical(day, { coverageFrom: World.OLD.from }) });
  const reach = [...feed.asked].sort().at(-1); // the main read is the shorter one; the other only learns bill amounts
  feed.old(false);
  const name = 'a card repayment older than the ledger read';
  check('CARD-15', name + ': it really is older', reach > World.OLD.paid, 'read starts after ' + World.OLD.paid, reach, n);
  if (!check('CARD-15', name + ': the page still opens', !!r.data, 'a page', r.error ? r.error.code || r.error.message : 'nothing', n)) return;
  const page = await Atlas.loadStackPage({ data: r.data });
  if (!check('CARD-15', name + ': the page still draws', page.status() === 'rendered', 'rendered', page.status(), n)) return;
  const reading = r.data.liveOverlay?.observedAsOf;
  check('CARD-15', name + ": today's reading is used", reading === day, day, 'the reading of ' + reading, n);
  const good = facts(p), now = facts(readPage(page));
  const lost = Object.keys(good).filter(k => good[k] !== null && now[k] !== good[k]);
  check('CARD-15', name + ': nothing goes blank or changes', !lost.length, 'every figure as it was', `${lost.length} of ${Object.keys(good).length} figures lost or changed`, n,
    lost.slice(0, 5).map(k => `${k}: ${good[k]} -> ${now[k] ?? 'blank'}`).join('; '));
}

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
    wording(p, n, 'open page');
    if (SHEETS_ON.has(day)) openSheets(page, n, 'open page');
    neverSaved(p);
    if (day === RESTART) check('DATA-02', 'saved history after a server restart', store.rows.length >= saved && !!r.archiveRead?.includes('"read"'), 'read back', String(r.archiveRead), n);
    for (const period of J.PERIODS.filter(x => x.end < day)) {
      if (!check('HIST-03', `closed period ${period.n} can be opened`, page.selectPeriod(period.start) === period.start, 'opens', 'does not', period.n)) continue;
      const c = readPage(page);
      closedPeriod(c, period, day);
      wording(c, period.n, 'closed page');
      if (day === J.addDays(period.end, 1)) openSheets(page, period.n, 'closed page');
    }
    if (SPOILED[day]) await spoiled(feed, day, p, n);
    if (day === World.OLD.day) await olderThanRead(feed, day, p, n);
  }
  await feed.close();

  if (last === stop) check('SUR-01', 'every address Atlas asked for exists in the invented feed', !feed.unknown.length, 'none missing', feed.unknown.join(', '), 6);
  return { days, checks, found, covered: [...covered], checked: [...checked] };
}

const git = (...args) => { try { return execFileSync('git', ['-C', World.ROOT, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return 'unknown'; } };
function report({ days, checks, found, covered, checked }, seconds) {
  const daily = Result.causes(found), all = Result.lines(daily), causes = Result.causeSummary(daily);
  for (const period of J.PERIODS.filter(p => p.start <= stop)) {
    const own = all.filter(f => f.period === period.n);
    Atlas.say(`\nPERIOD ${period.n}  ${period.start} to ${period.end}  ${own.length ? 'FAIL  ' + own.length + ' failures' : 'PASS'}`);
    for (const f of own) Atlas.say('  ' + Result.lineText(f));
  }
  Atlas.say('\nBY CAUSE');
  for (const c of causes) Atlas.say(`  ${String(c.failures).padStart(3)} failures on ${String(c.days).padStart(2)} days | ${c.cause} | ${c.scenarios.join(' ')}`);
  const changes = git('status', '--porcelain');
  const result = { schema: 'atlas-release-replay/v1', root: World.ROOT, commit: git('rev-parse', 'HEAD') + (changes && changes !== 'unknown' ? ' with local changes' : ''),
    journal: createHash('sha256').update(fs.readFileSync(path.join(__dirname, 'journal.js'), 'utf8').replaceAll('\r\n', '\n')).digest('hex'), first: J.PERIODS[0].start, last: stop,
    extraPaymentLowersSurplus: J.EXTRA_PAYMENT_LOWERS_SURPLUS, days, checks, seconds, scenarios: [...new Set(covered)].sort(), causes, failures: all, daily, checked };
  const file = path.resolve(option.out || path.join(os.tmpdir(), 'release-replay-result.json'));
  fs.writeFileSync(file, JSON.stringify(result, null, 1) + '\n');
  Atlas.say(`\n${all.length ? 'FAIL' : 'PASS'}: ${days} days, ${checks} checks, ${all.length} failures, ${causes.length} causes, ${seconds} s`);
  Atlas.say('Scenarios checked: ' + result.scenarios.join(' '));
  Atlas.say('Build tested: ' + World.ROOT + '  ' + result.commit);
  Atlas.say('Result file: ' + file);
  if (all.length) process.exitCode = 1;
}
// Each part is its own process. The parts hold single days, so joining them is only putting them one after the other.
async function parts() {
  const one = number => new Promise((resolve, reject) => {
    let result = null;
    const child = fork(__filename, ['--part=' + number, '--parts=' + SPLIT.length, '--until=' + stop], { silent: true }), noise = [];
    child.stdout.pipe(process.stdout);
    child.stderr.on('data', text => noise.push(text));
    child.on('message', value => { result = value; });
    child.on('exit', code => (result ? resolve(result) : reject(new Error('part ' + number + ' ended with code ' + code + ' and no result\n' + noise.join('')))));
  });
  const done = [], waiting = PARTS.map((_, i) => i);
  const lane = async () => { while (waiting.length) { const i = waiting.shift(); done[i] = await one(i + 1); } };
  await Promise.all(Array.from({ length: Math.min(Number(option['at-once']) || PARTS.length, PARTS.length) }, lane));
  return done.reduce((a, b) => ({ days: a.days + b.days, checks: a.checks + b.checks, found: [...a.found, ...b.found], covered: [...a.covered, ...b.covered], checked: [...a.checked, ...b.checked] }));
}
async function main() {
  const began = process.hrtime.bigint();
  if (part) { const result = await replay(); await new Promise(sent => process.send(result, sent)); return; }
  report(PARTS.length === 1 ? await replay() : await parts(), Math.round(Number(process.hrtime.bigint() - began) / 1e9));
}
main().then(() => process.exit(process.exitCode || 0), error => { Atlas.say('CRASH' + (today ? ' on ' + today : '') + ': ' + (error.stack || error)); process.exit(2); });
