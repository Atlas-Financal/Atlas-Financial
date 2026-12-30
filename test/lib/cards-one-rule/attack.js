'use strict';
// 53 households worked out by hand by another model (claude-sonnet-5-6) from the owner decisions and CLAUDE.md, without the rule and without table.js (attack.json).
// It had seen the four recommended answers of RULE.md. `node attack.js` holds them against rule.js; `cases(h)` gives them to play.js as rows of the bench.
// SETTLED: those whose first reading a written decision overrules, with the figures that then hold. Nothing else was changed.
const SETTLED = {
  S30: [[740, 800, 800, 778, 778], 'decided December 30: interest on the line of credit counts when it is paid; the charge of 22 has not left the account'],
  S02: [[800, 760, 800, 760, 800], 'OD-055 and the ruling of December 28 on #2719: an unpaid minimum rolls over, planned or billed'],
  S19: [[720, 800, 840, 800, 800], '#2785: a return undoes what its purchase took off, on the day it posts; the purchase cost 40 in the end, not 80'],
  S23: [[800, 740, 740, 800, 800], 'Amendment 3.5: a purchase tagged for a goal comes off nowhere, so repaying the card for it is no extra'],
  S40: [[800, 680, 760, 720, 800], 'OD-044: two candidate cards count toward nothing; OD-072: the money still comes off; OD-055: both minimums roll'],
  S41: [[800, 613.1, 613.1, 800, 800], 'OD-044 and OD-072, as S40: no single card, so it comes off whole. Too low, never too high'],
};
const all = require('./attack.json').map(one => ({ ...one, first: one.hand, hand: SETTLED[one.id]?.[0] || one.hand }));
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
module.exports = { all, SETTLED, cases };
if (require.main === module) { const h = require('./household.js'), figures = require('./rule.js'); let first = 0, ok = 0;
  for (const [i, x] of cases(h).entries()) { const f = figures(x).map(v => Math.round(v * 100) / 100), same = want => JSON.stringify(want) === JSON.stringify(f);
    if (same(all[i].first)) first++; if (same(x.hand)) ok++; else console.log(x.name, 'hand', x.hand.join(' '), 'rule', f.join(' ')); }
  console.log(first + ' of ' + all.length + ' as first worked out, ' + ok + ' once the owner decisions of SETTLED are read'); process.exit(ok === all.length ? 0 : 1); }
