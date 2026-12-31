'use strict';
// 53 households worked out by hand by another model (claude-sonnet-5-6) from the owner decisions and CLAUDE.md, without the rule and without table.js (attack.json).
// It had seen the four recommended answers of RULE.md. `node attack.js` holds them against rule.js; `cases(h)` gives them to play.js as rows of the bench.
// SETTLED: those whose first reading a written decision overrules, with the figures that then hold. Nothing else was changed.
const SETTLED = {
  S05: [[800, 710, 710, 800, 800], 'Q1 as on main: 30 Weekly beyond the list/minimum takes nothing off'],
  S31: [[700, 800, 800, 700, 700], 'Q1 as on main: 40 Weekly excess after the minimum already funded takes nothing off'],
  S30: [[740, 800, 800, 778, 778], 'decided December 30: interest on the line of credit counts when it is paid; the charge of 22 has not left the account'],
  S02: [[800, 760, 800, 760, 800], 'OD-055 and the ruling of December 28 on #2719: an unpaid minimum rolls over, planned or billed'],
  S19: [[720, 800, 840, 800, 800], '#2785: a return undoes what its purchase took off, on the day it posts; the purchase cost 40 in the end, not 80'],
  S23: [[800, 740, 740, 800, 800], 'Amendment 3.5: a purchase tagged for a goal comes off nowhere, so repaying the card for it is no extra'],
  S40: [[800, 680, 760, 720, 800], 'OD-044: two candidate cards count toward nothing; OD-072: the money still comes off; OD-055: both minimums roll'],
  S41: [[800, 613.1, 613.1, 800, 800], 'OD-044 and OD-072, as S40: no single card, so it comes off whole. Too low, never too high'],
};
// The second set (attack-2.json), by another run of the same model, that saw neither the rule, the table, the first set nor a recommended answer.
// First hit rate, before any correction: 41 of 52. S22 corrected the arithmetic.
const SETTLED_2 = {
  S04: [[770, 800, 800, 770, 770], 'Q1 as on main: 30 Weekly after the explicit Bills minimum is excess'],
  S05: [[800, 770, 770, 800, 800], 'Q1 as on main: 20 Weekly after the earlier minimum is excess; hand only, main may withhold a close'],
  S30: [[750, 700, 700, 800, 800], 'Q1 as on main: 50 Weekly after the minimum was already met in December is excess'],
  S31: [[800, 770, 770, 800, 800], 'Q1 as on main: 30 Weekly excess after Bills/Savings allocation'],
  S41: [[800, 764.5, 764.5, 800, 800], 'Q1 as on main: 35.50 Weekly beyond the bill and net purchase list is excess'],
  S46: [[800, 640, 640, 800, 800], 'Q1 as on main: 25 Weekly on the wrong card is excess'],
  S49: [[765, 765, 765, 800, 800], 'Q1 as on main: 10 Weekly after earlier minimum payments is excess'],
  S52: [[774.25, 800, 800, 760.57, 760.57], 'Q1 as on main: 19.65 Weekly excess after the interest/purchase list is exhausted'],
  S08: [[775, 795, 795, 765, 770], 'question 4, no: the rest of a planned minimum that was partly paid does not roll'],
  S16: [[760, 730, 730, 690, 690], 'Q1 as on main: 5 Weekly beyond the aggregate list is excess; plan still aggregates purchases and payments'],
  S20: [[700, 800, 840, 770, 770], '#2785: a return undoes what its purchase took off, on the day it posts'],
  S25: [[800, 800, 800, 800, 800], 'Amendment 3.5: a purchase for a goal comes off nowhere'],
  S27: [[760, 800, 800, 760, 760], 'as S16: the interest and the payment of one period'],
  S29: [[750, 800, 800, 600, 600], 'decided December 30: interest on the line of credit counts when it is paid'],
  S36: [[800, 710, 770, 740, 770], 'OD-044, two candidates count toward nothing; OD-072; OD-055'],
  S37: [[800, 740, 770, 764.75, 794.75], 'OD-044 names a card only for a debit from Bills'],
  S42: [[770, 720, 720, 800, 800], 'Q1 as on main: January Weekly excess excluded; Q2 explicit other-period statement minimum comes off in December and cannot repay December purchase; lead accepted exact two-period total'],
  S45: [[800, 740, 740, 800, 800], 'Sentence 5: Savings does not reduce the Budget list for Bills; same 60 counted once. Q1 as on main: later 45 Weekly excess excluded'],
};
const all = [...require('./attack.json').map(one => ({ ...one, first: one.hand, hand: SETTLED[one.id]?.[0] || one.hand })),
  ...require('./attack-2.json').map(one => ({ ...one, id: '2-' + one.id, first: one.hand, hand: SETTLED_2[one.id]?.[0] || one.hand }))];
const FROM = { Bills: 'chequing-a', Weekly: 'chequing-b', Savings: 'savings' };
function cases(h) {
  const { P, D, C, LOC, NOTE_D } = h.cards, CARD = { A: D, B: C, P, L: LOC }, name = { A: NOTE_D.slice(14), B: C, P: 'Triangle Mastercard', L: 'HELOC' };
  return all.map(one => {
    const rows = [], groups = new Map();
    one.events.forEach(e => { if (e.type === 'return' && !groups.has(e.ofPurchase)) groups.set(e.ofPurchase, groups.size + 1); });
    one.events.forEach((e, i) => {
      const acct = CARD[e.card], base = { acct, date: e.date, amount: e.amount };
      if (e.type === 'purchase') rows.push({ ...base, payee: e.goal ? 'Invented Toy Shop' : 'Invented Market', cat: e.goal ? 'Hobby' : 'Groceries', ...(e.goal ? { tag: h.TRIP } : {}), ...(groups.has(i) ? { group: groups.get(i) } : {}) });
      else if (e.type === 'bill') rows.push({ ...base, payee: e.card === 'P' ? 'Invented Power' : 'Invented Streaming', cat: 'Phone' });
      else if (e.type === 'interest') rows.push({ ...base, payee: 'INTEREST CHARGES', cat: null });
      else if (e.type === 'return') { const of = one.events[e.ofPurchase]; rows.push({ ...base, amount: -e.amount, payee: of.goal ? 'Invented Toy Shop' : 'Invented Market', cat: of.goal ? 'Hobby' : 'Groceries', ...(of.goal ? { tag: h.TRIP } : {}), group: groups.get(e.ofPurchase) }); }
      else { const plain = e.note !== 'none' && ['B', 'P'].includes(e.card), cat = plain ? 'Credit Card Payment' : 'Transfer', seen = e.firstSeen ? { from: e.firstSeen } : {};
        rows.push({ acct: FROM[e.from], date: e.date, amount: e.amount, payee: e.card === 'L' && e.note !== 'none' ? 'HL125 TFR-TO INVENTED-LOC' : plain ? e.card === 'P' ? 'CAN TIRE MC' : 'Invented card payment' : 'TV123 TFR-TO C/C', cat, ...seen,
          ...(e.note === 'none' ? {} : { notes: 'card payment: ' + name[e.card] + (e.note === 'card' ? '' : '\nminimum: ' + name[e.card] + ', ' + e.note + ' statement') }) });
        if (e.shown) rows.push({ acct, date: e.shown, amount: -e.amount, payee: e.card === 'L' ? 'HL125 TFR-FR INVENTED-LOC' : 'PAYMENT - THANK YOU', cat, ...seen }); }
    });
    const bills = (one.bills || []).map(b => ({ id: b.card === 'P' ? 'power' : 'stream', label: b.card === 'P' ? 'Invented Power' : 'Invented Streaming', payee: b.card === 'P' ? 'Invented Power' : 'Invented Streaming', amount: b.amount, day: b.day, frequency: 'monthly', confidence: 'confirmed', payingAccount: CARD[b.card] }));
    return { issue: 'attack', name: one.id + '. ' + one.name, rows, hand: one.hand, options: { plan: one.plan, minimums: (one.minimums || []).map(([c, d, n]) => [CARD[c], d, n]), bills }, cardOf: n => n.includes(NOTE_D) ? D : /Triangle/.test(n) ? P : /HELOC/.test(n) ? 'heloc' : n.includes(C) ? C : null, line: one.events.some(e => e.card === 'L') || (one.minimums || []).some(m => m[0] === 'L') };
  });
}
module.exports = { all, SETTLED, SETTLED_2, cases };
if (require.main === module) { const h = require('./household.js'), figures = require('./rule.js'); let first = 0, ok = 0;
  for (const [i, x] of cases(h).entries()) { const f = figures(x).map(v => Math.round(v * 100) / 100), same = want => JSON.stringify(want) === JSON.stringify(f);
    if (same(all[i].first)) first++; if (same(x.hand)) ok++; else console.log(x.name, 'hand', x.hand.join(' '), 'rule', f.join(' ')); }
  console.log(first + ' of ' + all.length + ' (the sets together) as first worked out, ' + ok + ' once the decisions of SETTLED are read'); process.exit(ok === all.length ? 0 : 1); }
