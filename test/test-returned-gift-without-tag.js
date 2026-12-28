'use strict';
/* A gift bought with a goal tag was paid by Savings and never was in the Budget (Amendment 3.5). When it is returned and the return has no
 * tag, it must not lower the ordinary spending of the category the ledger files it in, whatever bank text it carries. An ordinary return
 * goes on lowering its category. Where either could be meant, the Surplus stays the lower one.
 * By hand: pay 1,400, Budget 400, groceries 600 at one shop, a gift of 200 at another: 1,400 - 600 = 800. The gift's return changes nothing.
 * An ordinary return of 100: 1,400 - 500 = 900. A credit of 300, more than any gift cost: 1,400 - max(400, 300) = 1,000.
 * Invented data only. `node test/test-returned-gift-without-tag.js` */
const H = require('./acceptance/harness.js');
const F = require('../public/forecast.js');
const History = require('../scripts/private-period-history');

let failures = 0, checks = 0;
const is = (got, want, label) => { checks++; const good = got === want; if (!good) failures++; console.log(`  ${good ? 'PASS' : 'FAIL'}  ${label}: ${got}${good ? '' : ', by hand ' + want}`); };
const DAY = '2026-12-10', TAG = 201;
const pay = date => H.lm({ date, amount: -1400, category: 'Payroll', account: 'chequing-a', payee: 'Invented employer' });
const food = H.lm({ id: 1, date: '2026-10-10', amount: 600, category: 'Groceries', payee: 'INVENTED GROCER 12' });
const gift = (id, amount, more) => H.lm({ id, date: '2026-10-11', amount, category: 'Groceries', tagIds: [TAG], payee: 'INVENTED TOYS 0042', ...more });
const back = (amount, more) => H.lm({ id: 9, date: '2026-10-13', amount: -amount, category: 'Groceries', payee: 'INV TOYS REFUND WEB', ...more });

function world(rows, asOf, paydays, categoryLink, base = [food]) {
  const w = H.baseWorld(asOf);
  w.commitments = [{ id: 'gifts', label: 'Invented gifts', date: DAY, amount: 900, confidence: 'confirmed', sinkingFund: true }];
  w.savingsPool = {};
  w.tags = [{ id: TAG, name: 'invented-gift-tag' }];
  w.links = [{ ...(categoryLink ? { categoryId: 106 } : { tagId: TAG }), goalRef: { kind: 'commitment', id: 'gifts' }, occurrenceDate: DAY, effectiveFrom: '2026-09-01', effectiveThrough: '2026-12-31' }];
  w.transactions = [...paydays.map(pay), ...base, ...rows];
  return w;
}
function surplus(rows, { finished, categoryLink, base } = {}) {
  const w = world(rows, finished ? '2026-10-26' : '2026-10-14', finished ? ['2026-10-09', '2026-10-23'] : ['2026-10-09'], categoryLink, base);
  const { data, error } = H.dataOf(w);
  if (error) throw error;
  data.periodHistory = []; // the harness keeps the saves of the worlds before this one
  return F.recommend(data.plan, w.asOf, F.budgetRecommendInputs(data, {})).payPeriodViews.find(v => v.start === '2026-10-09').stackSummary.surplus.amount;
}
function saved(rows) {
  const w = world(rows, '2026-10-26', ['2026-10-09', '2026-10-23']);
  H.productionOpening(w);
  const input = { data: H.canonicalOf(w, H.planOf(w)), payload: H.rawPayload(w), accountMap: H.accountMapOf(w), identity: H.identityOf(w), periods: [] };
  const { publication, period } = History.captureClosing(input, { now: () => new Date(new Date(input.payload.fetchedAt).getTime() + 60000) }).content;
  if (period.start !== '2026-10-09') throw Error('another period');
  return publication.closeStackSurplus?.amount ?? null;
}

const g = gift(2, 200);
is(surplus([g]), 800, 'the gift alone');
for (const [label, rows, hand] of [
  ['returned, the shop\'s own text, same account', [g, back(200, { payee: 'INVENTED TOYS 0042' })], 800],
  ['returned under another text', [g, back(200)], 800],
  ['returned to another account', [g, back(200, { payee: 'INVENTED TOYS 0042', account: 'chequing-a' })], 800],
  ['a quarter returned, another text', [g, back(50)], 800],
  ['two gifts of one shop returned as one, another text', [gift(2, 120), gift(3, 80), back(200)], 800],
  ['returned with its tag', [g, back(200, { tagIds: [TAG] })], 800],
  ['an ordinary return with its shop\'s text', [g, back(100, { payee: 'INVENTED GROCER 12' })], 900],
  ['a return, and no gift was bought', [back(100)], 900],
  ['a credit larger than any gift', [g, back(300)], 1000],
  ['a return from before the gift', [g, back(100, { date: '2026-10-10' })], 900],
  ['either could be meant: the lower one', [g, back(100)], 800],
  ['returned under another text, and an ordinary 100 beside it', [g, back(200), back(100, { id: 10, payee: 'INVENTED GROCER 12' })], 900],
]) {
  is(surplus(rows), hand, label);
  is(surplus(rows, { finished: true }), label === 'a credit larger than any gift' ? 1100 : hand, label + ', finished');
}
is(saved([g]), 800, 'saved, the gift alone');
is(saved([g, back(200)]), 800, 'saved, returned under another text');
is(saved([g, back(100, { payee: 'INVENTED GROCER 12' })]), 900, 'saved, an ordinary return');
// Returned a period later, and that period bought groceries too: 300 on September 28, the gift on October 1, nothing since. 1,400 finished.
// The gift's return still changes nothing. An ordinary return of 100 comes back: 1,500 (#2624).
const earlier = [{ ...food, amount: '300.0000', date: '2026-09-28' }, gift(2, 200, { date: '2026-10-01' })];
for (const [label, more, hand] of [['the shop\'s own text', [back(200, { payee: 'INVENTED TOYS 0042' })], 1400], ['another text', [back(200)], 1400],
  ['an ordinary one', [back(100, { payee: 'INVENTED GROCER 12' })], 1500], ['none', [], 1400]]) is(surplus(more, { finished: true, base: earlier }), hand, 'a period later, ' + label);
// Only its category belongs to the goal, no tag: it was ordinary spending, so its return lowers it. 1,400 - 600 - 200 = 600, returned 800.
const trip = more => H.lm({ id: 2, date: '2026-10-11', amount: 200, category: 'Trip', payee: 'INVENTED TOYS 0042', ...more });
is(surplus([trip()], { categoryLink: true }), 600, 'a purchase only its category ties to the goal');

console.log(failures ? `${failures} of ${checks} FAILED` : `All ${checks} checks passed`);
process.exit(failures ? 1 : 0);
