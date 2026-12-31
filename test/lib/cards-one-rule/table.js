'use strict';
// The table of the one card rule (README.md). Pay 1,000, groceries 200 bought with cash and planned: with nothing else every figure is 800.
// Figures by hand: [before, running, finished and saved, next running, next finished]. Written before anything was played,
// but for 'payer e': 640 at first, 700 after Atlas showed 700 and the sum was gone over again (RULE.md, sentence 5). Mark 'Q' = an open question decides it;
// the figures are those of the recommended answer (the other one stands beside it where it differs).
module.exports = h => { const { P, D, C, LOC, NOTE_D } = h.cards, B = 'chequing-a', W = 'chequing-b', S = 'savings', trip = { tag: h.TRIP };
const day = d => d.length === 2 ? '2026-12-' + d : d, J = d => '2027-01-' + d, row = (acct, d, amount, payee, cat, more) => ({ acct, date: day(d), amount, payee, cat, ...more });
const buy = (card, d, n, more) => row(card, d, n, 'Invented Market', 'Groceries', more), gift = (card, d, n) => row(card, d, n, 'Invented Toy Shop', 'Hobby', trip);
const note = card => card === D ? NOTE_D : 'card payment: ' + (card === P ? 'Triangle Mastercard' : card === LOC ? 'HELOC' : card);
const pay = (from, card, n, d, { shown = d, text = '', debit = {} } = {}) => { const loan = card === LOC, cat = card !== D && !loan ? 'Credit Card Payment' : 'Transfer', plain = cat !== 'Transfer';
  return [row(from, d, n, loan ? 'HL125 TFR-TO INVENTED-LOC' : plain ? card === P ? 'CAN TIRE MC' : 'Invented card payment' : 'TV123 TFR-TO C/C', cat, { notes: note(card) + text, ...debit }), ...(shown ? [row(card, shown, -n, loan ? 'HL125 TFR-FR INVENTED-LOC' : 'PAYMENT - THANK YOU', cat, debit)] : [])]; };
const interest = (card, d, n) => row(card, d, n, 'INTEREST CHARGES', null);
const min = (card, amount = 40, d = 30) => ({ plan: [200, 0], minimums: [[card, d, amount]] }), free = { plan: [200, 0] };
const bill = (card, d, amount) => ({ id: card === P ? 'power' : 'stream', label: card === P ? 'Invented Power' : 'Invented Streaming', payee: card === P ? 'Invented Power' : 'Invented Streaming', amount, day: d, frequency: 'monthly', confidence: 'confirmed', payingAccount: card });
const billed = (card, d, amount) => row(card, d, amount, card === P ? 'Invented Power' : 'Invented Streaming', 'Phone');
const g = { group: 1 }, back = (from, to, d1, d2, n, m) => [row(from, d1, n, 'Invented Diner', 'Groceries', g), row(to, d2, -m, 'Invented Diner', 'Groceries', g)];
const T = [];const t = (issue, name, rows, hand, options = free, mark = '') => T.push({ issue, name, rows, hand, options, mark });
// 2719
t(2719, 'a. 40 due Dec 30, never paid', [], [800, 760, 800, 760, 800], min(D));
t(2719, 'b. the same, paid Jan 4', pay(B, D, 40, J('04')), [800, 760, 800, 760, 760], min(D));
t(2719, 'c. 17 bought on the card, never paid', [buy(D, '19', 17)], [800, 760, 783, 777, 800], min(D));
t(2719, 'd. 17 bought, paid Jan 4', [buy(D, '19', 17), ...pay(B, D, 40, J('04'))], [800, 760, 783, 777, 777], min(D));
t(2719, 'e. 60 bought, never paid', [buy(D, '19', 60)], [800, 740, 740, 800, 800], min(D));
t(2719, 'f. a card being paid down, never paid', [], [800, 760, 800, 760, 800], min(P));
// 2588
t(2588, 'a. 40 due Jan 5, paid Dec 31', [...pay(B, D, 40, '07'), ...pay(B, D, 40, '31')], [760, 760, 760, 800, 800], min(D, 40, 5));
t(2588, 'b. the same, 10 more on Jan 2', [...pay(B, D, 40, '07'), ...pay(B, D, 40, '31'), ...pay(B, D, 10, J('02'))], [760, 760, 760, 790, 790], min(D, 40, 5));
t(2588, 'c. a card being paid down', [...pay(B, P, 40, '07'), ...pay(B, P, 40, '31')], [760, 760, 760, 800, 800], min(P, 40, 5));
t(2588, 'd. as a., first seen Jan 5, December saved without it', [...pay(B, D, 40, '07'), ...pay(B, D, 40, '31', { debit: { from: J('05') } })], [760, 800, 800, 760, 760], min(D, 40, 5));
// the line of credit: the same rule as a card that is being paid down
t(2588, 'e. the line of credit: 40 due Jan 5, paid Dec 31', [...pay(B, LOC, 40, '07'), ...pay(B, LOC, 40, '31')], [760, 760, 760, 800, 800], min(LOC, 40, 5));
t(2588, 'f. the same, 100 paid', [...pay(B, LOC, 40, '07'), ...pay(B, LOC, 100, '31')], [760, 700, 700, 800, 800], min(LOC, 40, 5));
t(2588, 'g. nothing due, 100 paid', pay(B, LOC, 100, '28'), [800, 700, 700, 800, 800]);
t(2719, 'g. the line of credit, 40 due Dec 30, never paid', [], [800, 760, 800, 760, 800], min(LOC));
t(2719, 'h. the same, paid Jan 4', pay(B, LOC, 40, J('04')), [800, 760, 800, 760, 760], min(LOC));
t(2719, 'i. the same, paid Dec 28', pay(B, LOC, 40, '28'), [800, 760, 760, 800, 800], min(LOC));
// 2738, 2605
t(2738, 'a. a bill of 18 on the card, only the 40 paid', [billed(D, '19', 18), ...pay(B, D, 40, '28')], [800, 760, 760, 800, 800], { ...min(D), bills: [bill(D, 19, 18)] });
t(2605, 'a. last period\'s bill of 100 charged now, 160 paid, 60 due', [billed(P, '19', 100), ...pay(B, P, 160, '28')], [700, 740, 740, 800, 800], { ...min(P, 60), bills: [bill(P, 17, 100)] });
t(2605, 'b. the same, paid as 60 and 100', [billed(P, '19', 100), ...pay(B, P, 60, '24'), ...pay(B, P, 100, '28')], [700, 740, 740, 800, 800], { ...min(P, 60), bills: [bill(P, 17, 100)] });
t(2605, 'c. the same, 120 due and paid', [billed(P, '19', 100), ...pay(B, P, 120, '28')], [700, 780, 780, 800, 800], { ...min(P, 120), bills: [bill(P, 17, 100)] });
t(2605, 'd. the same on an everyday card, 160 paid, 60 due', [billed(D, '19', 100), ...pay(B, D, 160, '28')], [700, 740, 740, 800, 800], { ...min(D, 60), bills: [bill(D, 17, 100)] });
t(2605, 'e. a bill of 50 of this period, nothing paid, 60 due', [billed(P, '19', 50)], [800, 740, 750, 790, 800], { ...min(P, 60), bills: [bill(P, 19, 50)] });
t(2605, 'f. 40 bought on it, nothing paid, 60 due', [buy(P, '19', 40)], [800, 740, 760, 780, 800], min(P, 60));
t(2605, 'g. 100 bought on it, the 60 paid', [buy(P, '19', 100), ...pay(B, P, 60, '28')], [800, 700, 700, 800, 800], min(P, 60));
// 2708
t(2708, 'a. groceries 120 and a gift 50, 170 paid, 30 due', [buy(D, '19', 120), gift(D, '20', 50), ...pay(B, D, 170, '28')], [800, 680, 680, 800, 800], min(D, 30));
t(2708, 'b. the same, paid as 120 and 50', [buy(D, '19', 120), gift(D, '20', 50), ...pay(B, D, 120, '27'), ...pay(B, D, 50, '29')], [800, 680, 680, 800, 800], min(D, 30));
t(2708, 'c. the same, 200 paid', [buy(D, '19', 120), gift(D, '20', 50), ...pay(B, D, 200, '28')], [800, 650, 650, 800, 800], min(D, 30));
t(2708, 'd. a gift of 80 alone, 80 paid, 30 due', [gift(D, '20', 80), ...pay(B, D, 80, '28')], [800, 770, 770, 800, 800], min(D, 30));
t(2708, 'e. groceries 100, a gift 80, 180 paid, 120 due', [buy(D, '19', 100), gift(D, '20', 80), ...pay(B, D, 180, '28')], [800, 680, 680, 800, 800], min(D, 120));
// 2525
t(2525, 'a. 80 bought last period, the 60 paid', [buy(D, '10', 80), ...pay(B, D, 60, '28')], [720, 800, 800, 800, 800], min(D, 60));
t(2525, 'b. the same, 100 paid', [buy(D, '10', 80), ...pay(B, D, 100, '28')], [720, 780, 780, 800, 800], min(D, 60));
t(2525, 'c. 100 bought last period, 20 of 40 paid on Dec 11, 20 now', [buy(D, '09', 100), ...pay(B, D, 20, '11'), ...pay(B, D, 20, '28')], [700, 800, 800, 800, 800], min(D));
t(2525, 'd. 93 bought, 37 paid for November\'s statement, 40 due', [buy(D, '19', 93), ...pay(B, D, 37, '28', { text: '\nminimum: ' + NOTE_D.slice(14) + ', 2026-11-08 statement' })], [800, 670, 670, 800, 800], min(D));
t(2525, 'e. 80 bought last period, the note names the 60 of December\'s statement', [buy(D, '10', 80), ...pay(B, D, 60, '28', { text: '\nminimum: ' + NOTE_D.slice(14) + ', 2026-12-08 statement' })], [720, 800, 800, 800, 800], min(D, 60), 'Q'); // question 2 answered yes; no: 740
t(2525, 'f. a card being paid down: interest 14 last period, the 40 paid now', [interest(P, '14', 14), ...pay(B, P, 40, '28')], [786, 774, 774, 800, 800], min(P));
t(2525, 'g. the same on an everyday card', [interest(D, '14', 14), ...pay(B, D, 40, '28')], [786, 774, 774, 800, 800], min(D));
t(2525, 'h. interest 14 now, 54 paid, 40 due, paid down', [interest(P, '20', 14), ...pay(B, P, 54, '28')], [800, 746, 746, 800, 800], min(P));
t(2525, 'i. 80 bought last period on a card being paid down, the 60 paid', [buy(P, '10', 80), ...pay(B, P, 60, '28')], [720, 800, 800, 800, 800], min(P, 60), 'Q');
// 2737
t(2737, 'a. 100 bought last period, 100 sent Dec 24, on the card Dec 29', [buy(D, '10', 100), ...pay(B, D, 100, '24', { shown: '29' })], [700, 800, 800, 800, 800], min(D));
t(2737, 'b. the same, on the card Jan 4', [buy(D, '10', 100), ...pay(B, D, 100, '28', { shown: J('04') })], [700, 800, 800, 800, 800], min(D));
t(2737, 'c. the same, never on the card', [buy(D, '10', 100), ...pay(B, D, 100, '24', { shown: null })], [700, 800, 800, 800, 800], min(D));
t(2737, 'd. nothing bought, 40 sent Dec 24, on the card Dec 29', pay(B, D, 40, '24', { shown: '29' }), [800, 760, 760, 800, 800], min(D));
// 2554, 2556
t(2554, 'a. 60 with its note and receipt, 60 more that name no card, 60 due', [...pay(B, D, 60, '22'), row(B, '22', 60, 'TV999 TFR-TO C/C', 'Transfer')], [800, 680, 680, 800, 800], min(D, 60));
t(2556, 'a. the 40 paid, the note has a name nobody knows, with receipt', [row(B, '22', 40, 'TV123 TFR-TO C/C', 'Transfer', { notes: 'card payment: Rewards' }), row(D, '22', -40, 'PAYMENT - THANK YOU', 'Transfer')], [800, 760, 760, 800, 800], min(D));
// 2496
t(2496, 'a. 100 bought, the 40 paid', [buy(D, '19', 100), ...pay(B, D, 40, '28')], [800, 700, 700, 800, 800], min(D));
t('row', 'a. 80 bought, 100 paid, on the card the same day', [buy(D, '19', 80), ...pay(B, D, 100, '22')], [800, 700, 700, 800, 800], { ...free, card: D });
t('row', 'b. the same, on the card a day later', [buy(D, '19', 80), ...pay(B, D, 100, '22', { shown: '23' })], [800, 700, 700, 800, 800], { ...free, card: D });
// "80 of 80" where the list says 100 (ATTACK.md, 3): the Credit row is 100 / 80 in all four.
t('row', 'c. 100 sent the day before the 80 is bought, on the card that day', [...pay(B, D, 100, '22', { shown: '23' }), buy(D, '23', 80)], [800, 700, 700, 800, 800], { ...free, card: D });
t('row', 'd. 20 bought last period, 80 the day after 100 is sent', [buy(D, '10', 20), ...pay(B, D, 100, '22', { shown: '23' }), buy(D, '23', 80)], [780, 720, 720, 800, 800], { ...free, card: D });
// Weekly and Savings pay
t('payer', 'a. 60 bought, Weekly pays 60, then Bills 100', [buy(D, '19', 60), ...pay(W, D, 60, '24'), ...pay(B, D, 100, '28')], [800, 640, 640, 800, 800]);
t('payer', 'b. 60 bought, Bills pays 100, then Weekly 60', [buy(D, '19', 60), ...pay(B, D, 100, '24'), ...pay(W, D, 60, '28')], [800, 700, 700, 800, 800], free, 'Q'); // Q1 as on main: Weekly60 excess excluded; previous proposed yes was640
t('payer', 'c. nothing bought, Weekly pays the 40 due', pay(W, D, 40, '28'), [800, 760, 760, 800, 800], min(D));
t('payer', 'd. nothing bought, Savings pays the 40 due', pay(S, D, 40, '28'), [800, 800, 800, 800, 800], min(D));
t('payer', 'e. 60 bought, Savings pays 60, then Bills 100', [buy(D, '19', 60), ...pay(S, D, 60, '24'), ...pay(B, D, 100, '28')], [800, 700, 700, 800, 800]);
// 2785
t(2785, 'a. 100 bought, 40 back on another card, 100 paid', [...back(D, C, '19', '21', 100, 40), ...pay(B, D, 100, '28')], [800, 700, 700, 800, 800], min(D));
t(2785, 'b. the same, Weekly pays', [...back(D, C, '19', '21', 100, 40), ...pay(W, D, 100, '28')], [800, 700, 700, 800, 800]);
t(2785, 'c. 40 back on the same card, 25 due, Weekly pays 25', [...back(D, D, '19', '21', 100, 40), ...pay(W, D, 25, '28')], [800, 740, 740, 800, 800], min(D, 25));
t(2785, 'd. bought last period, back now on the same card, the 40 paid', [row(D, '10', 100, 'Invented Diner', 'Groceries', g), row(D, '21', -100, 'Invented Diner', 'Groceries', g), ...pay(B, D, 40, '28')], [700, 760, 860, 800, 800], min(D));
return T; };
