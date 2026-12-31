'use strict';
/* The households of the rule for money that comes back, every figure worked out by hand (household.js says what each figure is and what a household has
 * without its own rows). A day such as '19' is in December 2026; J('02') is January 2, 2027. `from` and `until` are the days a row is seen. Invented figures only. */
const W = 'chequing-b', B = 'chequing-a', { C, M, P, D, NOTE_D } = require('./household').cards, TRIP = 801, GIFTS = 802;
const row = (acct, date, amount, payee, cat, more) => ({ acct, date: date.length === 2 ? '2026-12-' + date : date, amount, payee, cat, ...more });
const diner = (acct, date, amount, more) => row(acct, date, amount, 'Invented Diner', 'Restaurants', more);
const grocer = (acct, date, amount, more) => row(acct, date, amount, 'Invented Market', 'Groceries', more);
const hobby = (acct, date, amount, more) => row(acct, date, amount, 'Invented Hobbies', 'Hobby', more);
const none = { cat: null };
const NOTE = 'card payment: ' + C;
const sent = (from, amount, date) => [row(from, date, amount, 'TV123 TFR-TO C/C', 'Transfer', { notes: NOTE }), row(C, date, -amount, 'PAYMENT - THANK YOU', 'Transfer')];
const J = d => '2027-01-' + d;
const trip = { tag: TRIP }, air = (acct, date, amount, more) => row(acct, date, amount, 'Invented Airline', 'Hobby', more);
const CCP = 'Credit Card Payment', bounce = (paid, back) => [...sent(B, 100, paid).map(r => ({ ...r, cat: CCP })), row(C, back, 100, 'PAYMENT REVERSED', CCP), row(B, back, -100, 'TV123 TFR-FR C/C PAYMENT REVERSAL', CCP, { notes: NOTE })];
const phone = (date, more) => row(B, date, 70, 'Invented Phone Co', 'Phone', more);
const PHONE = { bills: [{ id: 'phone', label: 'Invented Phone Co', amount: 70, day: 22, payee: 'Invented Phone Co', frequency: 'monthly', confidence: 'confirmed', payingAccount: B }] };
// As before this rule: a group over two accounts with no money coming back keeps the timed save waiting, and the other one until January 15. The page reads right.
const unsaved = figure => [figure, 'not saved', figure, figure], LATER = [800, 'not saved', 'not saved'];
const cases = {};
let list;
const c = (name, rows, hand, options) => list.push({ name, rows, hand, options });
// A household that turns on questions 2, 3 or 6 of the paper (comment 8203724884 on #2488). `before` is what it reads until the owner answers, as before
// this rule; `hand` is the figure once each of its questions has its line in MONEY_BACK_QUESTIONS (public/forecast-ledger-reading.js).
const { otherAccountOrLine, severalPurchases, daysAfterPurchase } = require('../../../public/forecast').classifyCurrentPeriodTransaction.MONEY_BACK_QUESTIONS;
const answered = { 2: otherAccountOrLine, 3: severalPurchases, 6: daysAfterPurchase > 0 };
const asks = (questions, before, name, rows, hand, options) => c(`question ${questions.join(' and ')}: ${name}`, rows, questions.every(q => answered[q]) ? hand : { ...hand, ...before }, options);

// The purchase and its return stand in the same pay period.
cases.samePeriod = list = [];
c('same period, same line, full', [diner(C, '19', 100), diner(C, '22', -100)], {});
c('same period, partial 40', [diner(C, '19', 100), diner(C, '22', -40)], { finished: 740 });
c('same period, two partial, same day', [diner(C, '19', 100), diner(C, '22', -40), diner(C, '22', -35)], { finished: 775 });
c('same period, two equal, same day', [diner(C, '19', 100), diner(C, '22', -30), diner(C, '22', -30)], { finished: 760 });
asks([2], { running: 700, finished: 700 }, 'same period, filed under another line', [grocer(C, '19', 100), grocer(C, '22', -100, { cat: 'Restaurants' })], {});
asks([2], { running: 700, finished: 700 }, 'same period, no category', [diner(C, '19', 100), diner(C, '22', -100, none)], {});
c('a refund that ends in thank you', [diner(C, '19', 100), diner(C, '22', -100, { bank: 'INVENTED DINER REFUND THANK YOU' })], {});
c('the same, the payee is the bank text', [diner(C, '19', 100), diner(C, '22', -100, { payee: 'INVENTED DINER REFUND THANK YOU' })], {});
c('the same, line without a plan row', [hobby(C, '19', 100), hobby(C, '22', -100, { bank: 'INVENTED HOBBIES REFUND THANK YOU' })], {});
c('same period, line without a plan row', [hobby(C, '19', 100), hobby(C, '22', -100)], {});
c('same period, back to another card', [diner(C, '19', 100), diner(M, '22', -100)], {});
c('same period, back to Bills', [diner(C, '19', 100), diner(B, '22', -100)], {});
asks([2], { running: 700, finished: 700 }, 'same period, another card and no category', [diner(C, '19', 100), diner(M, '22', -100, none)], {});
c('pending the 22nd, posted the 24th', [diner(C, '19', 100), diner(C, '22', -100, { pending: true, until: '24' }), diner(C, '24', -100)], {});
c('same period, 5 more back than bought', [hobby(C, '19', 100), hobby(C, '22', -105)], {});
c('same period, cash to cash, no plan row', [hobby(W, '19', 100), hobby(W, '22', -100)], {});
c('same period, over the plan', [diner(C, '19', 300), diner(C, '22', -100)], { running: 600, finished: 600 });
asks([2], { running: 500, finished: 500 }, 'over the plan, returned without category', [diner(C, '19', 300), diner(C, '22', -100, none)], { running: 600, finished: 600 });

// The return comes one or two pay periods later, after the purchase's own period was saved.
cases.laterPeriod = list = [];
asks([6], { finished: 800 }, 'later, same line', [diner(C, '10', 100), diner(C, '22', -100)], { before: 700, finished: 900 });
asks([6], { later: 800 }, 'two periods later', [diner(C, '10', 100), diner(C, J('05'), -100)], { before: 700, later: 900 });
asks([2, 6], { finished: 800 }, 'later, filed under another line', [grocer(C, '10', 100), grocer(C, '22', -100, { cat: 'Restaurants' })], { before: 700, finished: 900 });
asks([2, 6], { finished: 800 }, 'later, no category', [diner(C, '10', 100), diner(C, '22', -100, none)], { before: 700, finished: 900 });
asks([6], { finished: 800 }, 'later, line without a plan row', [hobby(C, '10', 100), hobby(C, '22', -100)], { before: 700, finished: 900 });
asks([2, 6], { finished: 800 }, 'later, to another card', [diner(C, '10', 100), diner(M, '22', -100)], { before: 700, finished: 900 });
asks([2, 6], { finished: 800 }, 'later, to Bills', [diner(C, '10', 100), diner(B, '22', -100)], { before: 700, finished: 900 });
asks([6], { finished: 800 }, 'later, two equal the same day', [diner(C, '10', 100), diner(C, '22', -30), diner(C, '22', -30)], { before: 700, finished: 860 });
// A different posted ref is not a bank link. Wait for five additional delivered days after Jan 2's first absence.
const vanishedDays = ['02', '03', '04', '05', '06', '07'].map(J);
asks([6], { later: 800 }, 'pending Dec 30, posted Jan 2', [diner(C, '19', 100), diner(C, '30', -100, { pending: true, until: J('02') }), diner(C, J('02'), -100)], { running: 700, finished: 700, later: 900 }, { waitUntil: { days: vanishedDays, amount: 700 } });
asks([6], { finished: 800 }, '#2687: 48 back, 28.35 on another card', [diner(C, '10', 48), diner(C, '22', -48), diner(M, '23', 28.35)], { before: 752, finished: 819.65 });
asks([6], { running: 600, finished: 600 }, 'later, over the plan', [diner(C, '10', 100), diner(C, '22', -100), grocer(W, '23', 200)], { before: 700, running: 700, finished: 700 });
c('already back in its own period, a second credit later', [diner(C, '10', 100), diner(W, '14', -100), diner(C, '22', -100)], {});
asks([6], { finished: 800, later: 800 }, '60 back, 60 again a period later', [diner(C, '10', 100), diner(C, '22', -60), diner(C, J('06'), -60)], { before: 700, finished: 860, later: 840 });
c('grouped, a period later', [diner(C, '10', 100, { group: 1 }), diner(C, '22', -100, { group: 1 })], { before: 700, finished: 900 });
c('grouped, other shop text, same period', [diner(C, '19', 100, { group: 1 }), diner(C, '22', -40, { group: 1, payee: 'RETOUR 881' })], { finished: 740 });
asks([6], { finished: 800 }, 'card repaid, then the return', [diner(C, '10', 100), ...sent(B, 100, '20'), diner(C, '22', -100)], { before: 700, finished: 900 });
asks([6], { running: 740 }, 'the return, then the card paid all the same', [diner(C, '10', 100), diner(C, '22', -100), ...sent(B, 100, '28')], { before: 700, running: 640, finished: 800 });
asks([6], { finished: 800 }, 'later on a pay-down card', [diner(P, '10', 100), diner(P, '22', -100)], { before: 700, finished: 900 });
asks([6], { finished: 800 }, 'another store number and a return text', [diner(C, '10', 100, { bank: 'INV DINER 0042 COAST' }), diner(C, '22', -100, { bank: 'INV DINER 0077 REFUND' })], { before: 700, finished: 900 });
asks([2, 6], { finished: 800 }, 'restart before payday', [diner(C, '10', 100), diner(M, '22', -100, none)], { before: 700, finished: 900 }, { restart: true });

// Presents a Savings goal paid for: Spent falls, Surplus stays.
cases.goals = list = [];
c('goal: both tagged, not grouped', [air(C, '19', 90, trip), air(C, '22', -30, trip)], { trip: 60 });
c('goal: both tagged, grouped', [air(C, '19', 90, { ...trip, group: 1 }), air(C, '22', -30, { ...trip, group: 1 })], { trip: 60 });
c('goal: tag only on the group, rows', [air(C, '19', 90, { group: 1, groupTag: TRIP }), air(C, '22', -30, { group: 1 })], { trip: 60 });
c('goal: tag only on the group, one line', [air(C, '19', 90, { group: 1, groupTag: TRIP }), air(C, '22', -30, { group: 1 })], { trip: 60 }, { form: 'line' });
c('goal: both tagged, a period later, another account', [air(C, '10', 90, trip), air(W, '22', -90, trip)], { trip: 0 });
c('goal: return without its tag', [air(C, '19', 90, trip), air(C, '22', -90)], { trip: 90 });
c('goal: groceries and their return at the same shop', [air(C, '19', 90, trip), air(C, '20', 80, { cat: 'Groceries' }), air(C, '22', -20, { cat: 'Groceries' })], { running: 740, finished: 740, trip: 90 });
c('goal: income in the tagged group', [air(C, '19', 90, { ...trip, group: 1, groupTag: TRIP }), row(B, '22', -25, 'Invented Aunt', 'Payroll', { group: 1 })], { running: 765, finished: 825, trip: 90 });
c('goal: an ordinary and a goal purchase, either could be meant', [air(C, '19', 90, trip), air(C, '20', 90), air(C, '22', -90)], { finished: 710, running: 710, trip: 90 });
c('goal: tagged return larger than its purchase', [air(C, '19', 90, trip), air(C, '22', -120, trip)], { trip: 0 });
c('goal: two purchases, one returned with its tag', [air(C, '10', 90, trip), air(C, '19', 200, trip), air(C, '22', -90, trip)], { trip: 200 });
c('goal: returned twice with its tag', [air(C, '19', 90, trip), air(C, '22', -60, trip), air(C, '23', -60, trip)], { trip: 0 });
c('goal: tagged return pending', [air(C, '19', 90, trip), air(C, '30', -30, { ...trip, pending: true, until: J('02') }), air(C, J('02'), -30, { ...trip, from: J('02') })], { trip: 60 }, { waitUntil: { days: vanishedDays, amount: 800 } });
c('goal: tagged return without a purchase', [air(C, '22', -50, trip)], { trip: 0 });
c('goal: grouped too much beside another purchase', [air(C, '18', 200, trip), air(C, '19', 90, { ...trip, group: 1 }), air(C, '22', -30, { ...trip, group: 1 }), air(C, '23', -40, trip)], { trip: 220 });
c('goal: more back than it cost, then another present wholly returned in its group', [air(C, '10', 90, trip), air(C, '19', -100, trip), air(M, '20', 80, { ...trip, group: 1 }), air(M, '22', -80, { ...trip, group: 1 })], { trip: 0 });
c('goal: returned with the other goal\'s tag', [air(C, '19', 90, trip), air(C, '22', -30, { tag: GIFTS })], { trip: 90 });
// A monthly bill of 70 from Bills, paid in November and in December: 1,000 - 200 - 70 = 730 finished, 1,000 - 260 - 70 = 670 running.
c('a phone bill in a tagged group', [air(C, '19', 90, { group: 1, groupTag: TRIP }), phone('22', { group: 1 }), phone('2026-11-22')], { running: 670, finished: unsaved(730), later: LATER, trip: 90 }, PHONE);
c('a tagged group with a bill, one line', [air(C, '19', 90, { group: 1, groupTag: TRIP }), air(C, '22', -30, { group: 1 }), diner(C, '20', 50)], { finished: 750, trip: 60 }, { form: 'line' });
c('a transfer in the tagged group', [air(C, '19', 90, { ...trip, group: 1, groupTag: TRIP }), row(W, '22', 40, 'TV55 TFR-TO SAVINGS', 'Transfer', { group: 1 })], { trip: 90, finished: unsaved(800), later: LATER });
c('groceries without a tag in the tagged group', [air(C, '19', 90, { ...trip, group: 1, groupTag: TRIP }), grocer(C, '20', 27, { group: 1 })], { trip: 117 });
// The group and its tag exist only since December 22: the first period was saved before that, 800 - 90, and stays so.
c('tag on the group, returned a period later', [air(C, '10', 90, { group: 1, groupTag: TRIP }), air(C, '22', -30, { group: 1, from: '22' })], { before: 710, trip: 60 });

// A shop where a goal bought and an ordinary purchase was made too, and what is left of that one says whose the credit can be. What a switched-off question
// leaves open is held out, as before: 80 of groceries at the shop, 90 or 80 tagged there, and 80 back without a tag.
const airFood = (acct, date, amount) => air(acct, date, amount, { cat: 'Groceries' });
c('goal: the groceries there came back already', [airFood(C, '10', 80), airFood(C, '11', -80), air(C, '19', 80, trip), airFood(C, '22', -80)], { trip: 80 });
c('goal: the groceries there came back already, in one period', [airFood(C, '18', 80), airFood(C, '19', -80), air(C, '20', 80, trip), airFood(C, '22', -80)], { trip: 80 });
asks([6], { finished: 800 }, 'goal: the groceries there are a period older', [air(C, '10', 90, trip), airFood(C, '11', 80), airFood(C, '22', -80)], { before: 720, finished: 880, trip: 90 });
asks([2], { running: 720, finished: 720 }, 'goal: the groceries there were on another card', [air(C, '19', 90, trip), airFood(M, '20', 80), airFood(C, '22', -80)], { trip: 90 });

// What is no return, or can't be known to be one: Surplus is never higher for it.
cases.noReturn = list = [];
c('statement credit filed under a line', [diner(C, '19', 100), row(C, '22', -20, 'STATEMENT CREDIT', 'Restaurants')], { running: 700, finished: 700 });
c('cash back without a category', [diner(C, '19', 100), row(C, '22', -20, 'CASH BACK', null)], { running: 700, finished: 700 });
c('cash back filed under groceries', [row(C, '22', -20, 'CASH BACK REWARD', 'Groceries')], {});
// A payment to the card is no shop's, whatever line it is filed under. A bare "thank you" names no purchase it could give back, so it gives back nothing
// (the paper, sentences 3 and 12): Surplus is not higher for it.
for (const text of ['PAYMENT - THANK YOU', 'PAYMENT RECEIVED THANK YOU', 'THANK YOU', 'Thank you!']) c(`"${text}" filed under restaurants`, [diner(C, '19', 100), row(C, '22', -100, text, 'Restaurants')], { running: 700, finished: 700 });
c('from the shop, but the posted text says thank you alone', [diner(C, '19', 100), diner(C, '22', -100, { bank: 'THANK YOU' })], { running: 700, finished: 700 });
c('a card payment that bounced', [diner(C, '10', 100), ...bounce('20', '23')], { before: 700 });
c('a payment of old debt that bounced', bounce('20', '23'), {});
c('bounced, for a purchase of the same period', [diner(C, '19', 100), ...bounce('20', '23')], { running: 700, finished: 700 });
c('bounced, and the purchase returned', [diner(C, '19', 100), ...bounce('20', '23'), diner(C, '27', -100)], {});
c('a friend pays half the dinner, filed under restaurants', [diner(C, '19', 100), row(W, '22', -50, 'INTERAC E-TRANSFER FROM PAT', 'Restaurants')], { running: 700, finished: 700 });
c('a friend sends money, no category', [diner(C, '19', 100), row(W, '22', -50, 'E-TRANSFER PAT', null)], { running: 700, finished: 700 });
c('another shop, no category', [diner(C, '19', 100), row(C, '22', -100, 'Invented Pub', null)], { running: 700, finished: 700 });
c('another shop a period later', [diner(C, '10', 100), diner(C, '22', -100, { payee: 'Invented Pub' })], { before: 700 });
c('no purchase at all', [diner(C, '22', -100, none)], {});
c('the credit is older than the purchase', [diner(C, '19', -100, none), diner(C, '22', 100)], { running: 700, finished: 700 });
c('income from the shop where they also buy', [diner(C, '19', 100), diner(B, '22', -50, { cat: 'Payroll' })], { running: 750, finished: 750 });
c('payment service, two shops', [diner(C, '10', 100, { payee: 'INVENTED PAY', bank: 'INVENTED PAY *DINER' }), diner(C, '22', -100, { payee: 'INVENTED PAY', bank: 'INVENTED PAY *BISTRO' })], { before: 700 });
asks([6], { finished: 800 }, 'payment service, the same shop', [diner(C, '10', 100, { payee: 'INVENTED PAY', bank: 'INVENTED PAY *DINER' }), diner(C, '11', 50, { payee: 'INVENTED PAY', bank: 'INVENTED PAY *BISTRO' }), diner(C, '22', -100, { payee: 'INVENTED PAY', bank: 'INVENTED PAY *DINER' })], { before: 650, finished: 900 });
c('money in at the machine, filed like a purchase', [hobby(W, '19', 100), row(W, '22', -47, 'CASH DEPOSIT AT MACHINE', 'Hobby')], { running: 700, finished: 700 });
// The credit may be the income the plan expects or the shop's return. The page reads 800 either way; both savers go on waiting for the income, as before.
c('a rebate the plan expects, filed like a purchase', [hobby(W, '19', 100), hobby(W, '22', -100)], { running: 800, finished: [800, 'not saved', 'no figure', 800] }, { income: [{ id: 'rebate', label: 'Invented rebate', frequency: 'once', date: '2026-12-22', amount: 100, confidence: 'confirmed' }] });
c('a credit the ledger grouped with a transfer', [diner(C, '19', 100), row(W, '22', 60, 'TV55 TFR-TO SAVINGS', 'Transfer', { group: 1 }), diner(C, '22', -60, { group: 1 })], { running: 700, finished: 700 });
c('a pending payment to the card that carries a shop\'s words', [row(C, '19', 50, 'Invented Pay Desk', 'Restaurants'), row(C, '30', -50, 'Invented Pay Desk', 'Credit Card Payment', { pending: true })], { finished: [750, 'not saved', 'not saved', 750] }, { holdBeyond: true });
c('the pending payment is still listed after five days, then the same row posts', [row(C, '19', 50, 'Invented Pay Desk', 'Restaurants'),
  row(C, '30', -50, 'Invented Pay Desk', 'Credit Card Payment', { id: 988001, pending: true, until: J('10') }),
  row(C, '30', -50, 'Invented Pay Desk', 'Credit Card Payment', { id: 988001, from: J('10') })], { finished: 750 }, { waitUntil: { days: [J('09'), J('10')], amount: 750 } });

// Several purchases, several shops, cards and minimums.
cases.severalAtOneShop = list = [];
c('one credit for two receipts', [diner(C, '19', 40), diner(C, '20', 60), diner(C, '22', -100)], {});
asks([2, 3, 6], { finished: 800 }, 'one credit for two receipts, a period later, no category', [diner(C, '10', 40), diner(C, '11', 60), diner(C, '22', -100, none)], { before: 700, finished: 900 });
asks([6], { finished: 800 }, 'two shops in one line, the second one returns', [diner(C, '10', 100), diner(C, '11', 100, { payee: 'Invented Bistro' }), diner(C, '22', -100, { payee: 'Invented Bistro' })], { before: 600, finished: 900 });
asks([2, 3], { running: 670, finished: 670 }, 'bought at one shop in two lines, returned without category', [grocer(C, '19', 80), grocer(C, '20', 50, { cat: 'Hobby' }), grocer(C, '22', -50, none)], { running: 720, finished: 720 });
asks([3, 6], { finished: 800 }, 'half of it from the period before, half from this one', [diner(C, '10', 50), diner(C, '19', 50), diner(C, '22', -100)], { before: 750, finished: 850 });
c('the same day, the same amount, twice bought, once back', [diner(C, '19', 30), diner(C, '19', 30), diner(C, '22', -30)], { finished: 770 });
// As today the credit lowers its line, whatever it gives back. Once it is a proved return, the card it was bought on is still owed whole.
asks([2], { running: 740, finished: 800 }, 'another card, card paid in full after', [diner(C, '19', 100), diner(M, '22', -100), ...sent(B, 100, '28')], { running: 640, finished: 700 });
asks([2], { finished: 700 }, 'minimum paid, return without category', [diner(C, '19', 100), diner(C, '22', -100, none), ...sent(B, 40, '28')], { running: 700, finished: 760 });
c('nothing returned', [diner(C, '19', 100)], { running: 700, finished: 700 });
c('one purchase credited twice, beside another shop in the line', [diner(C, '19', 100), diner(M, '19', 100, { payee: 'Invented Bistro' }), diner(C, '21', -100), diner(C, '22', -100)], { running: 700, finished: 700 });
c('back to Weekly, once more to the card, the purchase a period older', [diner(C, '10', 100), diner(M, '19', 100, { payee: 'Invented Bistro' }), diner(W, '21', -100, none), diner(C, '22', -100)], { before: 700, finished: 800 });
c('a credit of no known shop first, then the real return', [diner(C, '19', 100), diner(C, '21', -60, { payee: 'CR 8812' }), diner(C, '22', -100)], {});
c('lent to a friend, paid back', [row(W, '10', 50, 'INTERAC E-TRANSFER TO PAT', null), row(W, '22', -50, 'INTERAC E-TRANSFER FROM PAT', null)], { before: 750 });
c('the same with the same bank text', [row(W, '10', 50, 'E-TRANSFER PAT', null), row(W, '22', -50, 'E-TRANSFER PAT', null)], { before: 750 });
c('wages from the shop where they also buy, not filed', [grocer(C, '19', 100), grocer(B, '22', -100, { cat: null, bank: 'INVENTED MARKET PAYROLL' })], { running: 700, finished: 700 });
asks([6], { finished: 800 }, 'a shop with a bank word in its name', [diner(C, '10', 100, { payee: 'Rewards Coffee Bar' }), diner(C, '22', -100, { payee: 'Rewards Coffee Bar' })], { before: 700, finished: 900 });
c('two receipts and their return in one group', [diner(C, '19', 60, { group: 1 }), diner(C, '20', 40, { group: 1 }), diner(C, '22', -100, { group: 1 })], {});
asks([3, 6], { finished: 800 }, 'bought in two periods, all of it back in the second', [diner(C, '10', 60), diner(C, '19', 50), diner(C, '28', -110)], { before: 740, finished: 860 });
asks([6], { finished: 800, later: 800 }, 'one purchase back in two periods', [diner(C, '10', 100), diner(C, '22', -40), diner(C, J('05'), -60)], { before: 700, finished: 840, later: 860 });
c('an exchange a period later', [diner(C, '10', 100), diner(C, '22', -100), diner(C, '22', 120)], { before: 700, finished: 780 });
asks([6], { later: 800 }, 'back in January, and another card used', [diner(C, '19', 100), diner(C, J('05'), -100), row(M, J('06'), 70, 'Invented Cafe', 'Restaurants')], { running: 700, finished: 700, later: 830 });
asks([6], { finished: 800 }, 'more comes back than the period spends', [diner(C, '10', 400), diner(C, '22', -400)], { before: 400, finished: 1200 });
asks([6], { finished: 730 }, 'part of a paid bill given back', [phone('2026-11-22'), phone('22'), phone('27', { amount: -20 })], { running: 670, finished: 750 }, PHONE);
for (const [name, first] of [['the second charge and its return in one group', {}], ['both charges and the return in one group', { group: 1 }]]) c('a bill charged twice and given back once, ' + name,
  [phone('2026-11-22'), phone('22', first), phone('23', { group: 1 }), phone('24', { amount: -70, group: 1 })], { running: 670, finished: 730 }, PHONE);
c('a purchase and its return at a shop that is a bill too', [phone('2026-11-22'), phone('22'), row(C, '19', 50, 'Invented Phone Co', 'Hobby'), row(C, '27', -50, 'Invented Phone Co', 'Hobby')],
  { running: 670, finished: 730 }, PHONE);

// What the rule itself could get wrong, and the households that broke the earlier attempts (#2519, #2536, #2624, #2687).
cases.edges = list = [];
c('grouped, back to another card', [diner(C, '19', 100, { group: 1 }), diner(M, '22', -100, { group: 1 })], {});
c('grouped, 5 more back than bought', [diner(C, '19', 100, { group: 1 }), diner(C, '22', -105, { group: 1 })], {});
c('goal gift at one shop, a credit of no known shop in the line', [air(C, '19', 90, trip), diner(C, '20', 100), diner(C, '22', -50, { payee: 'CR 8812' })], { running: 700, finished: 700, trip: 90 });
c('dearer than bought: 120 back on 100, the line has 100 more elsewhere', [diner(C, '19', 100), diner(M, '19', 100, { payee: 'Invented Bistro' }), diner(C, '22', -120)], { finished: 700, running: 700 });
c('a selling site pays out what was sold there', [hobby(W, '19', 100), hobby(W, '22', -80, { cat: null, bank: 'INVENTED HOBBIES PAYOUT' })], { running: 700, finished: 700 });
asks([2, 6], { running: 740, finished: 800 }, 'later return, the card minimum paid', [diner(D, '10', 100), row(B, '27', 25, 'TV123 TFR-TO C/C', 'Transfer', { notes: NOTE_D }), row(D, '27', -25, 'PAYMENT - THANK YOU', 'Transfer'),
  diner(C, '22', -100)], { before: 700, running: 715, finished: 875 }, { minimums: [[D, 28, 25]] });
c('bought and returned on the last day', [diner(C, '31', 100), diner(C, '31', -100)], {});
asks([2, 6], { later: 800 }, 'returned on payday', [diner(C, '31', 100), diner(M, J('01'), -100)], { running: 700, finished: 700, later: 900 });
c('from the shop but the posted text says statement credit', [diner(C, '10', 100), diner(C, '22', -100, { bank: 'STATEMENT CREDIT' })], { before: 700 });
c('tagged purchase, tag on the group too, another account', [air(C, '19', 90, { group: 1, groupTag: TRIP }), air(W, '22', -30, { group: 1 })], { trip: 60 });
c('over the plan, back to another card', [diner(C, '19', 300), diner(M, '22', -100)], { running: 600, finished: 600 });
asks([2], { running: 500, finished: 500 }, 'over the plan, back to Bills without a category', [diner(C, '19', 300), diner(B, '22', -100, none)], { running: 600, finished: 600 });
asks([2], { running: 500, finished: 500 }, 'no plan row, over the plan, back to another card', [hobby(C, '19', 300), hobby(M, '22', -100)], { running: 600, finished: 600 });
asks([6], { running: 600, finished: 600 }, 'no plan row, later, over the plan', [hobby(C, '10', 100), hobby(C, '22', -100), grocer(W, '23', 200)], { before: 700, running: 700, finished: 700 });
asks([2, 3], { running: 670, finished: 670 }, 'two lines, part of each back in one credit', [grocer(C, '19', 80), grocer(C, '20', 50, { cat: 'Hobby' }), grocer(C, '22', -100, none)], { running: 740, finished: 770 });
asks([2], { running: 620, finished: 620 }, 'return, then a new purchase there', [diner(C, '19', 100), diner(C, '22', -100, none), diner(C, '27', 80)], { running: 720, finished: 720 });
c('91 days later', [diner(C, '2026-09-20', 100), diner(C, '22', -100)], {});

// A credit in a ledger group gives back what that group bought, once and no more, whatever its own text says; it never takes another purchase.
const back = (acct, date, amount, n) => row(acct, date, amount, 'RETOUR 88' + n, 'Restaurants', { group: 1 }), bistro = (acct, date, amount) => diner(acct, date, amount, { payee: 'Invented Bistro' });
c('a group credited twice, beside another dinner', [diner(C, '19', 100, { group: 1 }), bistro(M, '20', 100), back(C, '22', -100, 1), back(C, '23', -100, 2)], { running: 700, finished: 700 });
c('two in a group, more back than they cost, beside another dinner', [diner(C, '18', 30, { group: 1 }), diner(C, '19', 20, { group: 1 }), bistro(M, '20', 100), back(C, '22', -90, 1)], { running: 700, finished: 700 });
c('a transfer in the group of a dinner is no return of it', [diner(C, '19', 100, { group: 1 }), row(C, '22', -100, 'RETOUR 883', 'Transfer', { group: 1 })], { running: 700, finished: 700 });
// 40 and 60 bought, 25 back: 75 is owed and Bills pays it on the 28th. The 25 it sends in January is for old debt and comes off then: 740 and 800 less 25.
const pair = more => [diner(C, '19', 40, more), diner(C, '20', 60, more), diner(C, '22', -25, more)], paid = sent(B, 75, '28'), older = sent(B, 25, J('08'));
c('two in a group and part of it back, the card paid', [...pair({ group: 1 }), ...paid], { running: 725, finished: 725 });
c('the same, and 25 of old debt paid in January', [...pair({ group: 1 }), ...paid, ...older], { running: 725, finished: 725, next: 715, later: 775 });
c('the same without a group', [...pair(), ...paid, ...older], { running: 725, finished: 725, next: 715, later: 775 });
c('75 bought, nothing back, and 25 of old debt', [diner(C, '19', 75), ...paid, ...older], { running: 725, finished: 725, next: 715, later: 775 });

// A return that lands on another card. The Budget counts the purchase less by it, but its own card is still owed whole: what leaves Bills lowers Surplus,
// once, and less debt on another card is no money in Bills (the owner, December 21). 40 of 100 back: 1,000 - 260 = 740 and 1,000 - 200 - 60 = 740; with
// the 100 paid whole 40 more is gone: 700. What the return covers of purchases on the card it landed on does cost Bills that much less.
cases.otherCard = list = [];
const g = { group: 1 }, hundred = (back, ...more) => [diner(C, '19', 100, g), diner(back, '21', -40, g), ...more], fifty = diner(D, '20', 50, { payee: 'Invented Bistro' });
const toD = (amount, date) => [row(B, date, amount, 'TV123 TFR-TO C/C', 'Transfer', { notes: NOTE_D }), row(D, date, -amount, 'PAYMENT - THANK YOU', 'Transfer')];
c('back to another card, its own card paid whole', hundred(D, ...sent(B, 100, '28')), { running: 700, finished: 700 });
c('back to its own card, paid whole', hundred(C, ...sent(B, 100, '28')), { running: 700, finished: 700 });
c('back to Bills, the card paid whole', hundred(B, ...sent(B, 100, '28')), { finished: 740 });
c('back to another card, nothing paid', hundred(D), { finished: 740 });
c('back to another card, 60 paid', hundred(D, ...sent(B, 60, '28')), { finished: 740 });
c('back to another card, 80 paid', hundred(D, ...sent(B, 80, '28')), { running: 720, finished: 720 });
c('back to another card, paid whole in January', hundred(D, ...sent(B, 100, J('08'))), { finished: 740, next: 700, later: 760 });
c('paid whole first, then back to another card', [diner(C, '19', 100, g), ...sent(B, 100, '20'), diner(D, '23', -40, g)], { running: 700, finished: 700 });
// 50 bought on the other card: 100 + 50 - 40 = 110, and 100 + 10 pays all of it.
c('50 bought where it lands, both cards paid what they are owed', hundred(D, fifty, ...sent(B, 100, '28'), ...toD(10, '28')), { running: 690, finished: 690 });
c('50 bought where it lands, both cards paid whole', hundred(D, fifty, ...sent(B, 100, '28'), ...toD(50, '28')), { running: 650, finished: 650 });
c('50 bought where it lands, only that card paid', hundred(D, fifty, ...toD(50, '28')), { running: 650, finished: 650 });
c('a period later to another card, its own card then paid whole', [diner(C, '10', 100, g), diner(D, '21', -40, g), ...sent(B, 100, '28')], { before: 700, running: 700, finished: 800 });
c('repaid, and a period later back to another card', [diner(C, '10', 100, g), ...sent(B, 100, '12'), diner(D, '21', -40, g)], { before: 700, finished: 840 });
// The same from Weekly, or from both: whichever of the household's cash accounts sends it, those 40 are gone, once. Beyond what the card is owed only
// Bills' cash counts, as before.
const fromWeekly = (amount, date) => [row(W, date, amount, 'Invented card payment', CCP, { notes: NOTE }), row(C, date, -amount, 'PAYMENT - THANK YOU', CCP)];
c('back to another card, Weekly pays it whole', hundred(D, ...fromWeekly(100, '28')), { running: 700, finished: 700 });
c('back to another card, Weekly pays it whole, pending until December 30', hundred(D, ...fromWeekly(100, '28').flatMap(r => [{ ...r, pending: true, until: '2026-12-30' }, { ...r, from: '2026-12-30' }])), { running: 700, finished: 700 });
c('back to another card, Weekly pays 30', hundred(D, ...fromWeekly(30, '28')), { finished: 740 });
c('back to another card, Weekly pays 60 and Bills 40', hundred(D, ...fromWeekly(60, '24'), ...sent(B, 40, '28')), { running: 700, finished: 700 });
c('back to another card, Bills pays 60 and Weekly 40', hundred(D, ...sent(B, 60, '24'), ...fromWeekly(40, '28')), { running: 700, finished: 700 });
c('back to another card, Weekly pays 150', hundred(D, ...fromWeekly(150, '28')), { running: 700, finished: 700 });
c('back to another card, Bills pays 100 and Weekly 100', hundred(D, ...sent(B, 100, '24'), ...fromWeekly(100, '28')), { running: 700, finished: 700 });
c('back to another card, Weekly pays 100 and Bills 20', hundred(D, ...fromWeekly(100, '24'), ...sent(B, 20, '28')), { running: 680, finished: 680 });
c('back to another card, Weekly pays it whole in January', hundred(D, ...fromWeekly(100, J('08'))), { finished: 740, next: 700, later: 760 });
c('a period later to another card, Weekly then pays it whole', [diner(C, '10', 100, g), diner(D, '21', -40, g), ...fromWeekly(100, '28')], { before: 700, running: 700, finished: 800 });
c('back to Weekly, Weekly pays the card whole', hundred(W, ...fromWeekly(100, '28')), { finished: 740 });
// Bought before the household was opened on November 6: the read of January 1 no longer reaches back to it, the ledger's group still ties the two.
for (const [name, options] of [['its return', {}], ['the purchase', { groupDay: 'first' }]]) for (const acct of [W, C]) {
  c(`bought before the opening on ${acct === W ? 'Weekly' : 'a card'}, given back in a group dated by ${name}`, [diner(acct, '2026-11-02', 60, g), diner(acct, '22', -60, g)], { finished: 860 }, options);
}

module.exports = cases;
