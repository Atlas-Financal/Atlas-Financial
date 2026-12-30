'use strict';
// Figures others worked out by hand before (the bench in #2656, the attacks on #2719, #2588, #2525, #2592), carried over to the household of table.js.
// They are compared with the rule only; none of them has been played against Atlas in this household.
const h = require('./household.js'), figures = require('./rule.js'), { D, P, C, NOTE_D } = h.cards;
const B = 'chequing-a', W = 'chequing-b', S = 'savings', J = d => '2027-01-' + d, day = d => d.length === 2 ? '2026-12-' + d : d;
const row = (acct, d, amount, payee, cat, more) => ({ acct, date: day(d), amount, payee, cat, ...more }), buy = (c, d, n, m) => row(c, d, n, 'Invented Market', 'Groceries', m), note = c => c === D ? NOTE_D : 'card payment: ' + c;
const pay = (from, c, n, d) => [row(from, d, n, 'TV123 TFR-TO C/C', 'Transfer', { notes: note(c) }), row(c, d, -n, 'PAYMENT - THANK YOU', 'Transfer')], interest = (c, d, n) => row(c, d, n, 'INTEREST CHARGES', null), g = { group: 1 };
const m = (...minimums) => ({ plan: [200, 0], minimums }), none = m();
const L = [
 ['bench 40', [buy(D, '21', 80), ...pay(B, D, 80, '26')], [800, 720, 720, 800, 800], m([D, 30, 80])], ['bench 41', [buy(D, '21', 120), ...pay(B, D, 80, '26')], [800, 680, 680, 800, 800], m([D, 30, 80])],
 ['bench 42', [buy(D, '21', 30), ...pay(B, D, 80, '26')], [800, 720, 720, 800, 800], m([D, 30, 80])], ['bench 43', [buy(D, '21', 80), ...pay(B, D, 40, '26'), ...pay(B, D, 40, '27')], [800, 720, 720, 800, 800], m([D, 30, 80])],
 ['bench 44', [buy(D, '21', 80), ...pay(B, C, 80, '26')], [800, 640, 640, 800, 800], m([C, 30, 80])], ['bench 45, ruling B', [buy(D, '21', 30)], [800, 720, 770, 750, 800], m([D, 30, 80])],
 ['bench 49', [row(D, '10', 80, 'x', 'Groceries', g), row(D, '12', -80, 'x', 'Groceries', g), ...pay(B, D, 60, '22')], [800, 740, 740, 800, 800], m([D, 30, 60])], ['bench 50', [buy(C, '10', 80), ...pay(B, D, 60, '22')], [720, 740, 740, 800, 800], m([D, 30, 60])],
 ['bench 53', pay(B, P, 100, '22'), [800, 700, 700, 800, 800], m([P, 30, 60])], ['bench 54', [row(P, '20', 100, 'x', 'Groceries', g), row(P, '21', -100, 'x', 'Groceries', g), ...pay(B, P, 60, '22')], [800, 740, 740, 800, 800], m([P, 30, 60])],
 ['bench 55', [buy(D, '20', 60), ...pay(S, D, 100, '22')], [800, 740, 740, 800, 800], none], ['bench 57', [buy(D, '20', 60), ...pay(B, D, 100, '27')], [800, 700, 700, 800, 800], none],
 ['bench 58', [buy(D, '20', 60), ...pay(W, D, 60, '22')], [800, 740, 740, 800, 800], none], ['bench 59', [buy(D, '20', 60), ...pay(W, D, 30, '22'), ...pay(B, D, 100, '27')], [800, 670, 670, 800, 800], none],
 ['bench 60', [buy(D, '20', 60), ...pay(W, D, 60, '22'), ...pay(B, D, 40, '27')], [800, 700, 700, 800, 800], none], ['bench 63', [buy(D, '21', 60), ...pay(W, D, 60, '23'), buy(D, '25', 25), ...pay(B, D, 100, '27')], [800, 640, 640, 800, 800], none],
 ['bench 64', [buy(D, '21', 60), buy(C, '21', 50), ...pay(W, D, 60, '23'), ...pay(B, C, 100, '27')], [800, 640, 640, 800, 800], none], ['bench 65', [buy(D, '10', 60), ...pay(W, D, 60, '22'), ...pay(B, D, 100, '27')], [740, 700, 700, 800, 800], none],
 ['bench 66', [buy(D, '20', 43.27), ...pay(W, D, 20, '22'), ...pay(B, D, 47.27, '27')], [800, 732.73, 732.73, 800, 800], m([D, 30, 52.27])], ['bench 73', [buy(D, '20', 60), ...pay(W, D, 60, '22'), ...pay(B, D, 100, '27')], [800, 640, 640, 800, 800], m([D, 30, 25])],
 ['B6 interest, Weekly pays the minimum', [interest(P, '14', 14), ...pay(W, P, 40, '28')], [786, 774, 774, 800, 800], m([P, 30, 40])], ['B5 raised by the interest', [interest(P, '14', 14), ...pay(B, P, 54, '28')], [786, 760, 760, 800, 800], m([P, 30, 40])],
 ['2588 25 of 40 early', pay(B, D, 25, '31'), [800, 775, 775, 785, 800], m([D, 5, 40]), 'jan'], ['2588 100 early', pay(B, D, 100, '31'), [800, 700, 700, 800, 800], m([D, 5, 40]), 'jan'], ['2588 25 early, 40 in January', [...pay(B, D, 25, '31'), ...pay(B, D, 40, J('02'))], [800, 775, 775, 760, 760], m([D, 5, 40]), 'jan'],
 ['2719 Savings pays the rolled one', pay(S, D, 40, J('04')), [800, 760, 800, 800, 800], m([D, 30, 40])], ['2719 Weekly pays the rolled one', pay(W, D, 40, J('04')), [800, 760, 800, 760, 760], m([D, 30, 40])],
 ['2719 60 bought, the 40 paid Jan 4', [buy(D, '19', 60), ...pay(B, D, 40, J('04'))], [800, 740, 740, 800, 800], m([D, 30, 40])], ['2719 statement: 20 paid now, 20 on Jan 4', [...pay(B, D, 20, '30'), ...pay(B, D, 20, J('04'))], [800, 760, 780, 780, 780], m([D, 30, 40, true])],
 ['2719 two cards, one paid Jan 4', pay(B, D, 40, J('04')), [800, 740, 800, 740, 760], m([D, 30, 40], [C, 30, 20])], ['2719 80 paid Jan 8 for two of 40 and 30', pay(B, D, 80, J('08')), [800, 760, 800, 720, 720], m([D, 30, 40], [D, 12, 30]), 'jan'],
 ['2708 groceries 100, gift 80, 100 then 80 paid, 40 due', [buy(D, '20', 100), row(D, '21', 80, 'x', 'Hobby', { tag: 1 }), ...pay(B, D, 100, '27'), ...pay(B, D, 80, '29')], [800, 700, 700, 800, 800], m([D, 30, 40])],
 ['2525 case 30 before, 93 now, 37 for an older statement', [buy(D, '10', 30), buy(D, '20', 93), { ...pay(B, D, 37, '26')[0], notes: NOTE_D + '\nminimum: Card, 2026-11-08 statement' }], [770, 700, 700, 800, 800], m([D, 30, 40])]];
let ok = 0; for (const [name, rows, hand, options, jan] of L) { const x = { rows, options: { ...options }, cardOf: n => n.includes(NOTE_D) ? D : n.includes(P) ? P : n.includes(C) ? C : null, jan }; const f = figures(x, { jan }).map(v => Math.round(v * 100) / 100);
  if (JSON.stringify(f) === JSON.stringify(hand)) ok++; else console.log(name, 'hand', hand.join(' '), 'rule', f.join(' ')); }
console.log(ok, 'of', L.length); process.exit(0);
