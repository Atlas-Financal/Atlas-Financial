'use strict';
// The days between payday and the save. Real refresh, both savers, the real page scripts; an archive in memory only. Invented household of #2523
// (comment 8129367828), December 4 to 17: pay 1,000 and 300, hydro 120, mortgage 150, a card minimum of 60, paid, and a Budget of 200.
//   while it runs  1,300 - 120 - 150 - 60 - 200 = 770. A payment of 75 on December 17 that repays no purchase is first seen on December 19.
//   #2523: read, the finished period has 770 - 75 = 695, also while it waits to be saved (here: the 300 comes in on December 22 only).
//   #2721: a page left open over midnight on payday calls the new period "This pay period", no figure moves.
// `node test/test-finished-days.js [part of a name]`
const assert = require('node:assert/strict'), path = require('node:path');
require('../scripts/scoped-card-admission'); // loaded before the first reading, as in a server that has been running
const { loadStackPage } = require('./lib/budget-page-harness');
const rule = (eventId, payeePattern, direction) => ({ eventId, payeePattern, atlasAccountId: 'chequing-a', direction });
const identity = { schema: 'atlas-provider-transaction-identity/v1', billPaymentPayees: [], rules: [rule('payroll', 'Invented Employer', 'credit'),
  rule('second', 'Invented Workshop', 'credit'), rule('hydro', 'Invented Hydro Co', 'debit'), rule('home', 'Invented Lender', 'debit')] };
const driver = require('./lib/refresh-household/driver')(path.join(__dirname, '..'), { identity });

const START = '2026-11-06', P = '2026-12-04', NEXT = '2026-12-18';
const CASH = { 'chequing-a': 1001, 'chequing-b': 1002, savings: 1003 }, CARDS = { travelvisa: 2001, cashback: 2002, heloc: 2003 };
const NAMES = { travelvisa: 'Travel Visa', cashback: 'Cashback', heloc: 'HELOC' };
const CATEGORIES = { Groceries: 501, Payroll: 507, Transfer: 508, Utilities: 510, Mortgage: 511, 'Credit Card Payment': 515 };
const mapped = (ids, collection, role) => Object.entries(ids).map(([id, n]) => ({ providerAccountId: String(n), canonical: { collection, id }, atlasRole: role(id) }));
driver.setMap({ schema: 'atlas-provider-account-map/v1', provider: 'lunchmoney', scope: 'live',
  mappings: [...mapped(CASH, 'cash', () => 'household-cash'), ...mapped(CARDS, 'debts', id => (id === 'heloc' ? 'heloc' : 'revolving-credit'))] });
const bill = (id, label, amount, day) => ({ id, label, amount, day, payee: label, frequency: 'monthly', confidence: 'confirmed', payingAccount: 'chequing-a' });
const canonical = payDownOnly => ({ meta: { asOf: START, title: 'Invented household' }, accounts: [], revolvingExtra: [],
  debts: Object.keys(CARDS).map(id => ({ id, label: NAMES[id], structure: id === 'heloc' ? 'Interest-only revolving' : 'Revolving', secured: id === 'heloc', balance: 500,
    pending: 0, rate: 0, limit: 8000, statementCloseDay: 14, evidenceDate: START })),
  plan: { opening: { asOf: START, representedEvents: [] }, windowDays: 28, defaults: { targetBuffer: 0, extraDebtMonthly: 0 },
    startingCash: { breakdown: Object.keys(CASH).map(id => ({ id, label: 'Invented ' + id, value: 20000, evidenceDate: START, confidence: 'confirmed' })) },
    income: [{ id: 'payroll', label: 'Invented salary', frequency: 'biweekly', anchor: START, amount: 1000, confidence: 'confirmed' },
      { id: 'second', label: 'Invented second pay', frequency: 'monthly', day: 16, anchor: '2026-11-16', amount: 300, confidence: 'confirmed' }],
    bills: [bill('hydro', 'Invented Hydro Co', 120, 8), bill('home', 'Invented Lender', 150, 9)],
    obligations: [{ id: 'T-min', label: 'Invented minimum', debtId: 'travelvisa', effect: 'payment', frequency: 'monthly', day: 10, amount: 60,
      confidence: 'confirmed', payingAccount: 'chequing-a' }],
    commitments: [], groups: [], funding: { options: [] },
    cardPurchaseCoverage: { rule: 'aggregate-per-card-per-pay-period', payDownOnly,
      opening: { asOf: START, confirmed: true, currency: 'cad', fundingAccountId: 'chequing-a', purchases: [] } },
    budget: { categories: [{ id: 'groceries', label: 'Groceries', class: 'essential', plannedPayday: 200, confidence: 'confirmed', from: ['Groceries'] }] } } });

const at = (day, hour) => Date.parse(day + 'T00:00:00Z') + (hour + 8) * 3600000;
const row = (acct, date, amount, payee = 'Invented Shop', cat = 'Groceries', more) => ({ acct, date, amount, payee, cat, from: at(date, 6), ...more });
// Both sides of one payment from Bills, first seen at `from`.
function pay(card, amount, date, from = at(date, 6)) {
  const line = card === 'heloc';
  return [row('chequing-a', date, amount, line ? 'TV124 TFR-TO 7000009' : 'TV124 TFR-TO C/C', 'Transfer', { notes: 'card payment: ' + NAMES[card], from }),
    row(card, date, -amount, line ? 'TV124 TFR-FR 7000001' : 'PAYMENT - THANK YOU', line ? 'Transfer' : 'Credit Card Payment', { from })];
}
const salary = (date, hour = 6) => row('chequing-a', date, -1000, 'Invented Employer', 'Payroll', { from: at(date, hour) });
const every = second => [...['2026-11-06', '2026-11-20', P].map(date => salary(date)), salary(NEXT, 2), salary('2027-01-01', 2),
  ...['2026-11-16', second].map(date => row('chequing-a', date, -300, 'Invented Workshop', 'Payroll')),
  ...['2026-11', '2026-12'].flatMap(month => [row('chequing-a', month + '-08', 120, 'Invented Hydro Co', 'Utilities'),
    row('chequing-a', month + '-09', 150, 'Invented Lender', 'Mortgage'), ...pay('travelvisa', 60, month + '-10')])];
function snapshot(rows, time) {
  const iso = new Date(time).toISOString(), seen = rows.map((item, i) => ({ ...item, id: 500001 + i })).filter(item => item.from <= time);
  const moved = id => seen.filter(item => item.acct === id).reduce((sum, item) => sum + item.amount, 0);
  const account = (id, n, more) => ({ id: n, name: 'Invented ' + id, display_name: 'Invented ' + id, currency: 'cad', institution_name: 'Invented Bank',
    balance_last_update: iso, last_fetch: iso, plaid_last_successful_update: iso, status: 'active', ...more });
  return { tags: [], recurring: [],
    categories: Object.entries(CATEGORIES).map(([name, id]) => ({ id, name, is_income: name === 'Payroll', exclude_from_totals: /Transfer|Payment/.test(name),
      exclude_from_budget: false, archived: false, is_group: false })),
    accounts: [...Object.entries(CASH).map(([id, n]) => account(id, n, { type: 'depository', subtype: 'checking', balance: (20000 - moved(id)).toFixed(2), limit: null })),
      ...Object.entries(CARDS).map(([id, n]) => account(id, n, { type: 'credit', subtype: id === 'heloc' ? 'line of credit' : 'credit card', balance: (500 + moved(id)).toFixed(2), limit: 8000 }))],
    transactions: seen.map(item => ({ id: item.id, date: item.date, amount: item.amount.toFixed(4), currency: 'cad', payee: item.payee, original_name: item.payee,
      notes: item.notes || null, category_id: CATEGORIES[item.cat], plaid_account_id: CASH[item.acct] || CARDS[item.acct], is_pending: false,
      group_parent_id: null, status: 'reviewed', tag_ids: [], recurring_id: null, plaid_metadata: null })) };
}
const words = html => String(html || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
const buttons = page => Object.fromEntries([...page.blockHtml('timeline').matchAll(/data-stack-period="([\d-]+)"[\s\S]*?data-stack-chip-amount[^>]*>([^<]*)</g)].map(m => [m[1], m[2]]));
const saved = session => session.rows.map(item => JSON.parse(item.record).content).filter(item => item.kind === 'closing' && item.period.start === P)
  .map(item => item.publication.closeStackSurplus.amount);

// The finished period's button on December 17, on December 18 and 21 (`waits`: the 300 not in yet), and what is saved.
const SEEN = at('2026-12-19', 9), DAYS = [['2026-12-10', 10], ['2026-12-17', 10], [NEXT, 5, at('2026-12-17', 10)], ['2026-12-21', 9], ['2026-12-21', 15]];
async function play(rows, { waits = true, payDown = [], restart = null, days = DAYS } = {}) {
  const session = driver.session(), all = [...every(waits ? '2026-12-22' : '2026-12-16'), ...rows], shown = [];
  await session.refresh(canonical(payDown), new Date(at('2026-12-07', 12)).toISOString(), snapshot(all, at('2026-12-07', 11)));
  for (const [day, hour, time = at(day, hour)] of days) {
    if (restart === day) session.restart();
    const { data } = await session.refresh(canonical(payDown), new Date(at(day, hour) + 1800000).toISOString(), snapshot(all, time));
    shown.push(buttons(await loadStackPage({ data }))[P]);
  }
  return { shown: shown.slice(1), saved: saved(session), session };
}
const spent = amount => row('chequing-b', '2026-12-07', amount);
const HELD = ['+$770', '+$770'], tests = {};

for (const [name, card, payDown] of [['a pay-down card', 'travelvisa', ['travelvisa']], ['the line of credit', 'heloc', []], ['an everyday card nothing was bought on', 'cashback', []]]) {
  tests[`#2523: 75 on ${name}, read while the period waits`] = async () => {
    const late = [spent(200), ...pay(card, 75, '2026-12-17', SEEN)];
    assert.deepEqual((await play(late, { payDown })).shown, [...HELD, '+$695', '+$695']);
    assert.deepEqual((await play(late, { payDown, restart: '2026-12-21' })).shown, [...HELD, '+$695', '+$695'], 'after a restart');
    const { shown, saved: kept } = await play(late, { payDown, waits: false });
    assert.deepEqual([shown, kept], [[...HELD, '+$695', '+$695'], [695]], 'not waiting: worked out and saved as before');
  };
}
tests['#2523: with 60 of the Budget unspent'] = async () => {
  const late = [spent(140), ...pay('cashback', 75, '2026-12-17', SEEN)];
  assert.deepEqual((await play(late)).shown, [...HELD, '+$695', '+$695'], 'the last figure, less what came in since');
  const { shown, saved: kept } = await play(late, { waits: false }); // 1,300 - 120 - 150 - 60 - 140 - 75 = 755
  assert.deepEqual([shown, kept], [[...HELD, '+$755', '+$755'], [755]]);
};
tests['#2523: a payment the last reading had comes off once'] = async () => {
  for (const [card, payDown] of [['travelvisa', ['travelvisa']], ['heloc', []], ['cashback', []]]) {
    assert.deepEqual((await play([spent(200), ...pay(card, 75, '2026-12-17')], { payDown })).shown, Array(4).fill('+$695'), card);
  }
};
// 80 bought, 60 paid back, the last 20 comes in late: it repays a purchase the Budget has.
tests['#2523: a late payment that repays purchases changes nothing'] = async () => {
  const rows = [spent(120), row('cashback', '2026-12-08', 80), ...pay('cashback', 60, '2026-12-12'), ...pay('cashback', 20, '2026-12-17', SEEN)];
  assert.deepEqual((await play(rows)).shown, Array(4).fill('+$770'));
};
// The 75 is read on December 19, and on December 21 a purchase of 75 on that card, beyond the Budget: it is what the 75 repaid. 770 - 75, once.
tests['#2523: the purchase it repaid comes in after it'] = async () => {
  const rows = [spent(200), ...pay('cashback', 75, '2026-12-17', SEEN), row('cashback', '2026-12-16', 75, undefined, undefined, { from: at('2026-12-21', 12) })];
  assert.deepEqual((await play(rows)).shown, [...HELD, '+$695', '+$695']);
};

tests['#2721: left open over midnight on payday'] = async () => {
  const session = driver.session(), rows = [...every('2026-12-16'), spent(200)];
  await session.refresh(canonical([]), new Date(at('2026-12-10', 12)).toISOString(), snapshot(rows, at('2026-12-10', 11)));
  for (const [read, opened] of [['2026-12-17', at('2026-12-17', 21)], ['2026-12-16', at('2026-12-16', 20)]]) { // the second one is marked old a day before payday
    const { data } = await session.refresh(canonical([]), new Date(opened).toISOString(), snapshot(rows, at(read, 10)), 'ok', false);
    let now = opened;
    const ticks = [], clock = class extends Date { constructor(...when) { super(...(when.length ? when : [now])); } static now() { return now; } };
    const page = await loadStackPage({ data, globals: { Date: clock, setInterval: (tick, ms) => { if (ms === 60000) ticks.push(tick); return 0; } } });
    const head = () => words(page.document.__root.querySelector('[data-stack-period-head]').innerHTML), minute = when => { now = when; ticks.forEach(tick => tick()); };
    const figures = () => [buttons(page), words(page.blockHtml('waterfall')), page.selectedKey()], before = figures();
    assert.match(head(), /This pay period$/);
    minute(at(NEXT, -1.02)); // midnight is 07:00Z, an hour before at(NEXT, 0)
    assert.match(head(), /This pay period$/, 'the last evening');
    minute(at(NEXT, -0.98));
    assert.match(head(), /Last pay period$/, 'after midnight');
    assert.deepEqual(figures(), before, 'no figure and no choice of period moves');
    page.selectPeriod(NEXT);
    assert.match(head(), /This pay period$/);
    assert.match(page.blockHtml('timeline'), new RegExp(`data-stack-period="${NEXT}"[^>]*aria-current="date"`));
    assert.deepEqual(buttons(page), before[0]);
    page.selectPeriod(P);
    assert.match(head(), /Last pay period$/);
  }
};

(async () => {
  await driver.ready;
  const log = console.log, err = console.error; console.log = console.error = () => {};
  let failed = 0;
  for (const [name, test] of Object.entries(tests).filter(([name]) => !process.argv[2] || name.includes(process.argv[2]))) {
    try { await test(); log('ok - ' + name); }
    catch (error) { failed++; log('NOT OK - ' + name + '\n  ' + error.message.split('\n').slice(0, 24).join('\n  ')); }
  }
  console.log = log; console.error = err;
  driver.close();
  process.exit(failed ? 1 : 0);
})().catch(error => { process.stderr.write(error.stack + '\n'); process.exit(1); });
