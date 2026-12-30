'use strict';
// A save must never be refused because of a harmless ledger category name. Atlas's own headings ("Other spending",
// "This Pay Period", "Oct 9–Oct 22") were compared with every category name, so a category called "Other", "Pay" or
// "Oct" refused every save, always. The privacy check itself is not weaker: private text in a saved record is refused
// wherever it was refused before. Invented data only.
const assert = require('node:assert/strict');
const { household, clockOf, H } = require('./fixtures/saved-history-household');
const History = require('../scripts/private-period-history');
const Pg = require('../scripts/private-period-history-postgres');

let checks = 0;
const eq = (a, b, m) => { assert.deepEqual(a, b, m); checks++; };
const CAT = 777, SPEND = [['2026-10-12', 50]];
// The category is in the ledger and in use: a purchase and a refund, plus a bill and the payday move to savings.
const world = (name, day, more = {}) => household({ day, spend: SPEND, ...more, tweak: w => {
  w.categories.push({ id: CAT, name });
  w.bills = [{ id: 'hydro', label: 'Hydro', amount: 90, day: 15, anchor: '2026-10-15', frequency: 'monthly', confidence: 'estimated' }];
  w.transactions.push(H.lm({ date: '2026-10-13', amount: 33, category: CAT, account: 'chequing-a', payee: 'Zqpayee Shop', notes: 'zqnote private' }),
    H.lm({ date: '2026-10-14', amount: -7, category: CAT, account: 'chequing-a', payee: 'Zqrefund Shop' }));
} });
const taken = (input, kind, periodStart) => { const { payload, ...rest } = structuredClone(input);
  return History.capture({ ...rest, payload, kind, ...(periodStart ? { periodStart } : {}) }, { now: clockOf(input) }); };
const saved = candidate => { try { return Pg.project(candidate).schema === Pg.PROJECTION_SCHEMA ? 'saved' : 'odd'; } catch (error) { return error.code; } };
// A copy has no receipt for its engine commit, so it gets one no invented id is a piece of.
const reseal = c => { const { schema, capturedAt, content } = c; content.engine.commit = 'f'.repeat(40); return { schema, capturedAt, content, captureId: History.contract.digest({ schema, capturedAt, content }) }; };

// 1. Real captures, whole path, for the names most likely to clash.
for (const name of ['Me', 'TV', 'Pay', 'Oct', 'Eat', 'Pending', 'Other', 'Other spending', 'This Pay Period']) {
  eq([saved(taken(world(name, '2026-10-14'), 'first-observed')),
    saved(taken(world(name, '2026-10-26', { sweep: ['2026-10-23', 600] }), 'closing', '2026-10-09'))], ['saved', 'saved'], 'a category called ' + name);
}
// 2. Every short piece of every heading Atlas prints, and common household words.
{
  const base = [taken(world('Zqplaceholder', '2026-10-09'), 'original'), taken(world('Zqplaceholder', '2026-10-26', { sweep: ['2026-10-23', 600] }), 'closing', '2026-10-09')];
  const words = new Set(['TV', 'Me', 'Us', 'Car', 'Gas', 'Fun', 'Kids', 'Food', 'Rent', 'Pet', 'Dining', 'Bills', 'Bill', 'Income', 'Savings', 'Budget',
    'Household', 'Groceries', 'Restaurants', 'Transfer', 'Card', 'Lunch', 'Money', 'Snapshot', 'Paid', 'Estimated', 'Calculated', 'Date', '2026', 'Uncategorized']);
  for (const heading of ['This Pay Period', 'Previous Pay Period', 'Next Pay Period', 'Other spending', 'other-spending', 'Eating out', 'Dog food', 'Oct 9–Oct 22', 'past:2026-10-09']) {
    words.add(heading); heading.split(/[ :–-]+/).forEach(word => { words.add(word); for (let i = 0; i + 3 <= word.length; i++) words.add(word.slice(i, i + 3)); });
  }
  const refused = [];
  for (const name of words) for (const candidate of base) {
    const copy = JSON.parse(JSON.stringify(candidate).replaceAll('Zqplaceholder', name));
    if (saved(reseal(copy)) !== 'saved') refused.push(name + ' (' + copy.content.kind + ')');
  }
  eq(refused, [], 'no harmless name refuses a save (' + words.size + ' names)');
}
// 3. Private text is still refused, everywhere a label is stored, whatever the category is called.
for (const name of ['Other', 'Zqcategory']) {
  const input = world(name, '2026-10-26'), candidate = taken(input, 'closing', '2026-10-09');
  eq(saved(candidate), 'saved', name + ': the honest record is saved');
  const places = { 'budget label': (p, t) => { p.householdBudget[0].label = t; }, 'income label': (p, t) => { p.income[0].label = t; },
    'bill label': (p, t) => { p.bills[0].label = t; }, 'period label': (p, t) => { p.label = t; }, 'date range': (p, t) => { p.rangeLabel = t; }, 'row id': (p, t) => { p.householdBudget[0].id = t; } };
  for (const [what, put] of Object.entries(places)) {
    for (const text of ['Zqpayee Shop', 'zqnote private', 'Other spending Zqpayee Shop', 'This Pay Period · zqnote private', 'Oct 9–Oct 22 Zqrefund Shop', ...(name === 'Zqcategory' ? ['Zqcategory extra'] : [])]) {
      const forged = JSON.parse(JSON.stringify(candidate));
      put(forged.content.publication, text);
      eq(saved(reseal(forged)), 'history-projection-provider-text', what + ' holding "' + text + '" is refused');
    }
  }
}
// The same holds for a note or tag that is a piece of a heading; copied into a label on its own it is still refused.
{
  const input = household({ day: '2026-10-26', spend: SPEND, tweak: w => w.transactions.push(H.lm({ date: '2026-10-13', amount: 5, category: 'Groceries', account: 'chequing-a', payee: 'Zqpayee', notes: 'Pay' })) });
  const candidate = taken(input, 'closing', '2026-10-09');
  eq(saved(candidate), 'saved', 'a note that says "Pay" does not refuse a save');
  for (const text of ['Pay', 'Pay Zqpayee', 'This Pay']) {
    const forged = JSON.parse(JSON.stringify(candidate));
    forged.content.publication.income[0].label = text;
    eq(saved(reseal(forged)), 'history-projection-provider-text', '"' + text + '" as an income label is refused');
  }
}
console.log('PASS a harmless category name never refuses a history save (' + checks + ' checks)');
