'use strict';

// Proves the checks themselves, without Atlas: node test/release-replay/run.js --proof
//
// The known-good copy is a page written straight from the journal, in the shape page.js reads back. It must pass every check
// on every day. Then each deliberate break spoils one thing in that copy, and the check meant for it must fail.
module.exports = function proof({ J, World, ID, ROW, rowOf, usd, facts, brief, readBills, say, found, again, openPeriod, closedPeriod, noBetter, on, setEvening }) {
  const pair = (a, b) => ({ text: `${usd(a)} / ${usd(b)}`, a, b });
  const total = rows => rows.reduce((t, x) => t + x, 0);

  // The Bills list as HTML in each of its two forms, so the known-good copy goes through the reader too.
  const dollars = c => '$' + Math.round(c / 100), exact = c => '$' + (c / 100).toLocaleString('en-US', { minimumFractionDigits: 2 });
  const openBills = e => Object.entries(e.bills.rows).map(([name, b]) => `<li class="sc-row sc-bill" data-stack-sheet="bill:${name}@${b.due}"><span class="sc-n">${name}</span>`
    + (b.paid && b.left ? `<small class="sc-when">Paid ${dollars(b.paid)} · Left ${dollars(b.left)}</small>` : `<small class="sc-when">${b.left ? 'Due' : 'Paid'} Nov 3</small>`)
    + `<span class="sc-a">${dollars(b.amount)}</span>${b.left ? '' : '<span class="sc-check" role="img" aria-label="Paid">\u2713</span>'}</li>`);
  const savedBills = e => Object.entries(e.bills.rows).map(([name, b]) => `<li><details class="bill-detail"><summary class="operating-line" data-period-bill="${name}" data-bill-status="${b.left ? 'planned' : 'PAID'}" data-bill-date="${b.due}">`
    + `<span>${name} · Nov 3</span><span>\u2212${exact(b.amount)}</span></summary><dl><div><dt>Planned</dt><dd>${exact(b.amount)}</dd></div><div><dt>Actual</dt><dd>${b.paid ? exact(b.paid) : 'Unavailable'}</dd></div>`
    + `<div><dt>Remaining</dt><dd>${exact(b.left)}</dd></div></dl></details></li>`);

  function page(e, asOf, surplus, billsAs = openBills) {
    const p = { key: e.period.start, lines: { dale: e.income.main, amanda: e.income.second, other: e.income.other, total: e.income.total, bills: e.bills.total,
      mortgage: e.mortgage, budget: e.budget.line, credit: e.credit.total, surplus }, unnamed: [], bills: {}, budget: {}, savings: {}, cards: {}, chips: {}, words: '' };
    if (e.credit.unnamed) p.unnamed.push({ text: 'Unidentified', amount: e.credit.unnamed });
    p.bills = readBills(billsAs(e).join(''));
    for (const row of [...Object.values(ROW), 'other-spending']) p.budget[row] = { ...pair(0, 0), text: '' };
    for (const [cat, c] of Object.entries(e.budget.spentBy)) p.budget[rowOf(cat)].a += c;
    for (const [cat, c] of Object.entries(e.budget.targets)) p.budget[rowOf(cat)].b = c;
    for (const row of Object.values(p.budget)) row.text = `${row.a} ${row.b}`;
    for (const card of J.OWED) {
      const c = e.credit.charged[card], at = World.ACCOUNT[card].byHand ? World.typedOn(card, asOf) : asOf;
      p.cards[ID[card]] = { balance: J.balance(card, at), ...pair(c.paidBack, Math.max(c.spent, e.credit.minimums[card].due)), spent: c.spent };
    }
    const s = J.savings(asOf);
    p.heads = { bills: pair(e.bills.paid, e.bills.total), budget: pair(e.budget.spent, e.budget.target), savings: pair(s.stock, 0) };
    p.creditHead = pair(total(Object.values(p.cards).map(c => c.a)) + e.credit.unnamed, total(Object.values(p.cards).map(c => c.b)));
    p.creditPair = p.creditHead;
    for (const [goal, g] of Object.entries(s.goals)) p.savings[goal] = { text: `${g.funded} ${g.spent} ${g.goal}`, spent: g.spent, goal: g.goal, a: g.funded, b: g.goal, funded: g.funded >= g.goal };
    p.unallocated = s.unallocated;
    p.chips[e.period.start] = surplus;
    for (const c of J.PERIODS.filter(x => x.end < asOf)) p.chips[c.start] = J.closedSurplus(c, asOf);
    return p;
  }
  const open = day => {
    const e = J.expected(day), p = page(e, day, e.surplus), within = d => d >= e.period.start && d <= day;
    const rows = J.LINES.filter(x => !(x.goneFrom && x.goneFrom <= day)).flatMap(x => [...(x.from === 'bills' && within(J.seenFrom(x)) ? [{ into: false, amount: x.amount }] : []),
      ...(x.to === 'bills' && within(J.seenTo(x)) ? [{ into: true, amount: x.amount }] : [])]);
    return { ...p, account: { balance: J.balance('bills', day), rows } };
  };
  const shut = (period, day, billsAs = savedBills) => {
    const p = page(J.closed(period, day), period.end, J.closedSurplus(period, day), billsAs);
    if (period.n === J.LATE.period && day >= J.LATE.from) p.words = 'Original close Budget spent ' + usd(J.LATE.was);
    return p;
  };
  const fourth = J.PERIODS[3], second = J.PERIODS[1], third = J.PERIODS[2], sixth = J.PERIODS[5];

  // ---------------------------------------------------------------- the known-good copy
  again();
  for (let day = J.PERIODS[0].start; day <= J.LAST_DAY; day = J.addDays(day, 1)) {
    on(day);
    const p = open(day);
    openPeriod(p, day, day);
    for (const period of J.PERIODS.filter(x => x.end < day)) closedPeriod(shut(period, day), period, day);
    noBetter('a good page', facts(p), facts(p), 1);
    if (J.PERIODS.some(x => x.end === day)) setEvening(brief(p));
  }
  for (const f of found.slice(0, 20)) say(`  GOOD COPY FAILS  ${f.day} | ${f.what} | expected ${f.expected} | shown ${f.shown} | ${f.why}`);
  const goodCopy = found.length;
  let ok = goodCopy === 0;
  // Period 4's internet is due on the last day and posts on payday: its close may also show it Paid, with the paid total to match.
  const lateDay = J.addDays(J.PERIODS[3].end, 1), asPaid = total => {
    again(); on(lateDay); setEvening(brief(open(J.PERIODS[3].end)));
    const p = shut(J.PERIODS[3], lateDay);
    p.bills['internet@2026-12-17'] = { saved: true, text: 'internet', amount: 7500, paid: true, part: { paid: 7500, left: 0 } };
    p.heads.bills = pair(total, 20425);
    closedPeriod(p, J.PERIODS[3], lateDay);
    return found.map(f => f.what);
  };
  const matching = asPaid(20425), notMatching = asPaid(12925).includes('closed period 4, Bills card, paid');
  if (matching.length || !notMatching) ok = false;
  say(`  ${matching.length || !notMatching ? 'WRONG ' : 'right '}  a late internet bill shown as Paid passes with 204.25 paid, and fails with 129.25 paid`);
  // Both forms of a closed period, with every bill there and then with each paid bill taken out in turn.
  const asItStood = n => found.some(f => f.what === `closed period ${n}, every bill as it stood at the close`);
  const strangerIn = n => found.some(f => f.what === `closed period ${n}, no row that is not one of its bills`);
  for (const [form, billsAs] of [['saved', savedBills], ['open', openBills]]) {
    let whole = 0, taken = 0, missed = 0;
    for (const period of J.PERIODS.filter(x => x.end < J.LAST_DAY)) {
      const day = J.addDays(period.end, 1), e = J.closed(period, day), run = html => { again(); on(day); closedPeriod({ ...shut(period, day), bills: readBills(html.join('')) }, period, day); };
      run(billsAs(e)); if (asItStood(period.n) || strangerIn(period.n)) missed++; else whole++;
      Object.values(e.bills.rows).forEach((b, i) => { if (b.left) return; run(billsAs(e).filter((_, j) => j !== i)); taken++; if (!asItStood(period.n)) missed++; });
      run([...billsAs(e), '<li class="sc-row">Details unavailable</li>']); if (!strangerIn(period.n)) missed++;
    }
    if (missed) ok = false;
    say(`  ${missed ? 'WRONG ' : 'right '}  a closed period in the ${form} form: ${whole} pass with all their bills, ${taken} fail with one paid bill taken out, and a row the reader does not know fails`);
  }
  say(`Known-good copy: ${goodCopy ? goodCopy + ' failures' : 'passes every check on every day'}`);

  // ---------------------------------------------------------------- the deliberate breaks
  const openBreak = (name, day, what, spoil) => ({ name, what, run() { on(day); const p = open(day); spoil(p); openPeriod(p, day, day); } });
  const shutBreak = (name, period, day, what, spoil) => ({ name, what, run() { on(day); const p = shut(period, day); spoil(p); closedPeriod(p, period, day); } });
  const setPart = (row, paid, left) => { row.part = { paid, left }; };
  const breaks = [
    openBreak('a line of credit payment becomes neutral', '2026-12-02', 'Surplus after deductions', p => { p.lines.credit -= 7000; p.lines.surplus += 7000; p.chips[p.key] += 7000; }),
    openBreak('an early minimum is held again when due', '2026-11-06', 'Credit held back', p => { p.lines.credit += 5500; }),
    openBreak('the bare 71.20 is taken for the gas bill', '2026-11-10', 'bill gas due 11-10', p => { Object.assign(p.bills['gas@2026-11-10'], { paid: true, amount: 7120 }); }),
    openBreak('a payment that repays earlier purchases comes off again', '2026-11-30', 'Surplus after deductions', p => { p.lines.credit += 870; p.lines.surplus -= 870; p.chips[p.key] -= 870; }),
    openBreak('a part-paid bill has its two amounts swapped', '2026-12-03', 'bill phone due 12-03', p => setPart(p.bills['phone@2026-12-03'], 3800, 5000)),
    openBreak('last period\'s bill is held again', '2026-12-05', 'no bill listed that is not due in this period', p => { p.bills['phone@2026-12-03'] = { text: 'phone', amount: 3800, paid: false, part: {} }; }),
    openBreak('a movement has the wrong amount', '2026-11-20', 'Bills account list: every movement once, in or out', p => { p.account.rows[0].amount += 100; }),
    openBreak('a movement goes the wrong way', '2026-11-20', 'Bills account list: every movement once, in or out', p => { p.account.rows[1].into = !p.account.rows[1].into; }),
    openBreak('a movement is replaced by a second copy of another', '2026-11-20', 'Bills account list: every movement once, in or out', p => { p.account.rows[1] = p.account.rows[0]; }),
    openBreak('the Budget heading has the wrong spent', '2026-11-08', 'Budget heading, spent', p => { p.heads.budget.a -= 2000; }),
    openBreak('the Budget heading has the wrong target', '2026-11-08', 'Budget heading, target', p => { p.heads.budget.b -= 2000; }),
    openBreak('the Credit heading is blank', '2026-11-08', 'Credit heading, paid side = its rows and unnamed money', p => { p.creditHead = { text: '', a: null, b: null }; }),
    openBreak('the Credit heading leaves out unnamed money', '2026-11-10', 'Credit heading, paid side = its rows and unnamed money', p => { p.creditHead = pair(0, p.creditHead.b); }),
    openBreak('goal purchases not yet repaid are called free', '2026-11-23', 'Savings unallocated', p => { p.unallocated += 32635; }),
    openBreak('a closed period is missing from the strip', '2026-12-05', 'closed period 2 on the strip', p => { delete p.chips[second.start]; }),
    openBreak('a closed period on the strip is not its sweep', '2026-12-05', 'closed period 2 on the strip', p => { p.chips[second.start] = 53696; }),
    shutBreak('a card is named after the close', second, '2026-11-21', 'closed period 2, travel paid back', p => { p.cards[ID.travel].a = 10000; }),
    shutBreak('unnamed money disappears from a close', second, '2026-11-21', 'closed period 2, unnamed card payments', p => { p.unnamed = []; }),
    shutBreak('a late phone piece settles a closed bill', third, '2026-12-04', 'closed period 3, every bill as it stood at the close', p => { Object.assign(p.bills['phone@2026-12-03'], { paid: true, part: { paid: null, left: null } }); }),
    shutBreak('a late internet bill is marked paid with nothing paid', fourth, '2026-12-18', 'closed period 4, every bill as it stood at the close', p => { p.bills['internet@2026-12-17'].paid = true; }),
    openBreak('a late bill counts again in the next period', '2026-12-19', ['Bills line', 'no bill listed that is not due in this period'], p => {
      p.bills['internet@2026-12-17'] = { text: 'internet', amount: 7500, paid: true, part: { paid: null, left: null } };
      p.lines.bills += 7500; p.heads.bills = pair(p.heads.bills.a + 7500, p.heads.bills.b + 7500); p.lines.surplus -= 7500; p.chips[p.key] -= 7500; }),
    // The unspent 850.00 - 474.40 = 375.60 is let go when the period ends, and not a day before.
    shutBreak('a close still holds the unspent Budget', sixth, '2027-01-15', ['closed period 6, Budget line', 'period 6 actual surplus'], p => { p.lines.budget = 85000; p.lines.surplus -= 37560; }),
    shutBreak('a close misses a purchase', sixth, '2027-01-15', ['closed period 6, Budget line', 'period 6 actual surplus'], p => { p.lines.budget -= 3600; p.lines.surplus += 3600; }),
    shutBreak('a swept close still holds the unspent Budget', third, '2026-12-04', 'closed period 3, Budget line', p => { p.lines.budget = 80000; }),
    openBreak('an open period lets go of its unspent Budget', '2027-01-14', ['Budget line', 'Surplus after deductions'], p => { p.lines.budget -= 37560; p.lines.surplus += 37560; p.chips[p.key] += 37560; }),
    shutBreak('zero income is blank', sixth, '2027-01-15', 'closed period 6, second pay', p => { p.lines.amanda = null; }),
    shutBreak('the closing Savings balance is today\'s', third, '2026-12-04', 'closed period 3, closing Savings balance', p => { p.heads.savings.a = 354000; }),
    shutBreak('both Credit headings of a close are blank', third, '2026-12-04', 'closed period 3, Credit heading, paid side = its rows and unnamed money', p => { p.creditHead = p.creditPair = { text: '', a: null, b: null }; }),
    shutBreak('the Credit line of a close is not its Credit card', third, '2026-12-04', 'closed period 3, Credit line = Credit card', p => { p.creditPair = pair(0, p.creditHead.b); }),
    shutBreak('the late purchase never reaches the close', fourth, '2026-12-20', 'closed period 4, Budget line', p => { p.lines.budget = J.LATE.was; }),
    shutBreak('the original close is lost', fourth, '2026-12-20', 'closed period 4, the original Budget is still in the details', p => { p.words = ''; }),
    shutBreak('the mortgage is listed as a bill of a close', fourth, '2026-12-18', 'closed period 4, no row that is not one of its bills', p => { p.bills['mortgage-payment@2026-12-04'] = { saved: true, text: 'mortgage', amount: 110000, paid: true, part: { paid: 110000, left: 0 } }; }),
    shutBreak('a saved bill is one cent off', fourth, '2026-12-18', 'closed period 4, every bill as it stood at the close', p => { p.bills['gym@2026-12-04'].part.paid += 1; }),
    { name: 'the first closed page is not the evening before', what: 'closed period 3, first closed page = the evening before', run() {
      setEvening(brief(open('2026-12-03'))); on('2026-12-04'); const p = shut(third, '2026-12-04'); p.cards[ID.travel].text = 'other'; closedPeriod(p, third, '2026-12-04'); } },
    { name: 'a close changes on a later day', what: 'closed period 3 stays as it was', run() {
      on('2026-12-05'); closedPeriod(shut(third, '2026-12-05'), third, '2026-12-05'); on('2026-12-06');
      const p = shut(third, '2026-12-06'); p.budget.groceries.text = 'other'; closedPeriod(p, third, '2026-12-06'); } },
    { name: 'a missing item makes Surplus look better', what: 'an unreadable item: Surplus is blank or no higher', run() {
      on('2026-11-25'); const good = facts(open('2026-11-25')); noBetter('an unreadable item', good, { ...good, 'line surplus': good['line surplus'] + 100 }, 3); } },
  ];
  for (const b of breaks) {
    again(); b.run();
    const caught = [b.what].flat().every(what => found.some(f => f.what === what));
    if (!caught) ok = false;
    say(`  ${caught ? 'caught' : 'MISSED'}  ${b.name} | ${[b.what].flat().join(' + ')}`);
  }
  say(`${ok ? 'PROOF PASSES' : 'PROOF FAILS'}: ${breaks.length} deliberate breaks`);
  return ok;
};
