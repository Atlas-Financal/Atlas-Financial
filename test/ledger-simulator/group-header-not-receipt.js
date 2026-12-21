'use strict';

// #2466 (Dot's FINISH, #2307 7617144342). A native Lunch Money group header is not itself a receipt, so it cannot mark an income occurrence
// received, represented or already in cash. Invented observer -> live cutover -> Forecast -> served income, with no stripping of opening events:
// each pair of worlds differs only by the one credit row's group flag. A standalone identity credit, a legacy split row (has_children), a real
// member of a group and an independently proved opening representation are unchanged.
const assert = require('node:assert/strict');
const F = require('../../public/forecast.js');
const { H, rent } = require('../fixtures/early-income-settlement-worlds');

const NATIVE = { is_group_parent: true };
const NATIVE_B = { is_group: true };
const DECLARED = { is_group_parent: true, children: [{ id: 930099 }] };
const LEGACY = { has_children: true };

function serve(w) {
  const { data, packet, error } = H.dataOf(w);
  if (error) throw error;
  const asOf = data.plan.opening.asOf;
  const opts = { debts: data.debts, targetBuffer: 0, currentPeriodActuals: packet };
  const advice = F.recommend(data.plan, asOf, opts);
  const walk = F.expandEvents(data.plan, asOf, F.addDays(asOf, 21), opts).filter(e => e.kind === 'income').map(e => e.id + '@' + e.date);
  const rows = ((advice.defaultView && advice.defaultView.calendarPeriods) || []).flatMap(p => p.income || []);
  const o = data.plan.opening;
  return { asOf, walk, rows, weekly: advice.weekly,
    represented: (o.representedEvents || []).map(e => e.id + '@' + e.date).sort(),
    notRelied: (o.notReliedUponEvents || []).map(e => e.id + '@' + e.date + ':' + e.reason).sort() };
}
const row = (r, id, date) => r.rows.find(x => x && x.id === id && x.date === date) || null;
const status = (r, id, date) => { const x = row(r, id, date); return x ? [x.status, x.settlement || null] : null; };

// In-window: payroll scheduled Oct 23 (biweekly from Oct 9), credit posted Oct 23, live Oct 24.
function payrollWorld(raw, extra = []) {
  const w = H.baseWorld('2026-10-24');
  w.transactions = [H.lm({ id: 7001, date: '2026-10-23', amount: -1400, category: 'Payroll', account: 'chequing-a', payee: 'Invented employer', raw }), ...extra];
  return w;
}
// Early: rent (monthly, due Nov 1) credit posted Oct 30, live Oct 31 (the early-income fixture, with its group flag).
function rentWorld(raw, extra = []) {
  const w = rent('early');
  const credit = w.transactions.find(t => t.id === 920001);
  Object.assign(credit, raw);
  w.transactions.push(...extra);
  return w;
}

async function proveGroupHeaderNotReceipt() {
  // 1. In-window promotion. The standalone credit settles payroll@Oct 23 once; every header shape does not.
  const noCredit = payrollWorld({});
  noCredit.transactions = [];
  const none = serve(noCredit);
  const standalone = serve(payrollWorld({}));
  assert.deepEqual(standalone.represented, ['payroll@2026-10-23'], 'control: a standalone identity credit is represented');
  assert.deepEqual(status(standalone, 'payroll', '2026-10-23'), ['received', 'represented']);
  for (const [name, raw] of [['is_group_parent', NATIVE], ['is_group', NATIVE_B], ['declared member never emitted', DECLARED]]) {
    const header = serve(payrollWorld(raw));
    assert.deepEqual(header.represented, none.represented, `${name}: a header is not represented`);
    assert.deepEqual(header.notRelied, none.notRelied, `${name}: no new reliance reason`);
    assert.deepEqual(status(header, 'payroll', '2026-10-23'), status(none, 'payroll', '2026-10-23'), `${name}: served income row equals the no-credit world`);
    assert.deepEqual(header.walk, none.walk, `${name}: walk equals the no-credit world`);
  }

  // 2. A legacy split row is not a native ledger group: unchanged from the standalone credit.
  const legacy = serve(payrollWorld(LEGACY));
  assert.deepEqual(legacy.represented, standalone.represented);
  assert.deepEqual(status(legacy, 'payroll', '2026-10-23'), status(standalone, 'payroll', '2026-10-23'));

  // 3. A header with a nonqualifying emitted member (wrong payee, positive debit) still represents nothing; a real qualifying member still settles once.
  const nonqualifying = serve(payrollWorld(NATIVE, [H.lm({ id: 7002, date: '2026-10-23', amount: 30, category: 'Groceries', account: 'chequing-a', payee: 'Invented shop', raw: { group_parent_id: 7001 } })]));
  assert.deepEqual(nonqualifying.represented, none.represented, 'a header beside a nonqualifying member represents nothing');
  const member = serve(payrollWorld(NATIVE, [H.lm({ id: 7003, date: '2026-10-23', amount: -1400, category: 'Payroll', account: 'chequing-a', payee: 'Invented employer', raw: { group_parent_id: 7001 } })]));
  assert.deepEqual(member.represented, ['payroll@2026-10-23'], 'a real eligible member settles once (the incumbent route)');
  assert.equal(member.walk.filter(x => x === 'payroll@2026-10-23').length, 0);

  // 4. A header beside an independently qualifying standalone credit does not remove that settlement or double it.
  const both = serve(payrollWorld(NATIVE, [H.lm({ id: 7004, date: '2026-10-23', amount: -1400, category: 'Payroll', account: 'chequing-a', payee: 'Invented employer' })]));
  assert.deepEqual(both.represented, ['payroll@2026-10-23']);
  assert.deepEqual(both.walk, standalone.walk);

  // 5. Early-receipt promotion: a credit posted before its scheduled date (rent, Oct 30 for Nov 1).
  const rentNone = serve(rent('control'));
  const rentStandalone = serve(rent('early'));
  assert.ok(rentStandalone.represented.includes('rent@2026-11-01'), 'control: an early standalone credit is represented');
  assert.deepEqual(status(rentStandalone, 'rent', '2026-11-01'), ['received', 'represented']);
  for (const [name, raw] of [['is_group_parent', NATIVE], ['is_group', NATIVE_B], ['declared member never emitted', DECLARED]]) {
    const header = serve(rentWorld(raw));
    assert.ok(!header.represented.includes('rent@2026-11-01'), `${name}: an early header does not represent the occurrence`);
    assert.deepEqual(status(header, 'rent', '2026-11-01'), status(rentNone, 'rent', '2026-11-01'), `${name}: served rent row is not received`);
    assert.ok(header.walk.includes('rent@2026-11-01'), `${name}: the walk still expects rent`);
  }
  const rentLegacy = serve(rentWorld(LEGACY));
  assert.deepEqual(rentLegacy.represented, rentStandalone.represented, 'a legacy split early credit is unchanged');

  // 6. Bills are not income: a header debit that matches a bill identity settles it exactly as the standalone debit does (base behaviour).
  const billWorld = raw => {
    const w = H.baseWorld('2026-10-14');
    w.bills = [{ id: 'hydro', label: 'Invented hydro', amount: 90, frequency: 'monthly', day: 12, confidence: 'confirmed', payee: 'Invented hydro' }];
    // RP-BILLS owner Rule 2 (a name alone never settles a bill): the payee-only hydro needs its own payment history, so
    // the world carries September's posted 90 (prior occurrence) beside the October debit under test.
    w.transactions = [H.lm({ id: 8100, date: '2026-09-12', amount: 90, category: 'Utilities', account: 'chequing-a', payee: 'Invented hydro' }),
      H.lm({ date: '2026-10-09', amount: -1400, category: 'Payroll', account: 'chequing-a', payee: 'Invented employer' }),
      H.lm({ id: 8101, date: '2026-10-12', amount: 90, category: 'Utilities', account: 'chequing-a', payee: 'Invented hydro', raw })];
    return w;
  };
  const billStandalone = serve(billWorld({}));
  assert.ok(billStandalone.represented.includes('hydro@2026-10-12'), 'control: the standalone bill debit settles hydro');
  for (const [name, raw] of [['is_group_parent', NATIVE], ['is_group', NATIVE_B], ['has_children', LEGACY]]) {
    assert.deepEqual(serve(billWorld(raw)).represented, billStandalone.represented, `${name}: bill settlement is unchanged`);
  }

  // 7. The salary receipt + paired transfer route: a native header is none of its three evidence rows (credit, counterpart, payroll source).
  const salaryWorld = (over = {}, extra = []) => {
    const w = H.baseWorld('2026-11-02');
    w.windowStart = '2026-09-01';
    w.accounts.push({ id: 'tennis', providerId: 9010, role: 'household-external', collection: 'cash', label: 'Invented external income', value: 0, held: true, externalId: 'tennis-income' });
    w.income.push({ id: 'amandaSalaryMonthEnd', label: 'Invented salary month-end', frequency: 'monthly', day: 31, amount: 2200, confidence: 'confirmed' });
    w.identityRules = w.identityRules.concat([{ eventId: 'amandaSalaryMonthEnd', transactionKind: 'transfer', atlasAccountId: 'chequing-a', direction: 'credit',
      counterpartExternalId: 'tennis-income', settlesWhen: 'exact-scheduled-amount', salaryReceiptPayeePatterns: ['Invented Tennis PAY'] }]);
    const t = (id, date, amount, fields) => H.lm({ id, date, amount, category: 'Payroll', ...fields });
    w.transactions = [t(799999, '2026-10-09', -1400, { account: 'chequing-a', payee: 'Invented employer' }),
      t(940001, '2026-10-29', -1733.18, { payee: 'Invented Tennis PAY', raw: { plaid_account_id: 9010, ...(over.source || {}) } }),
      t(940002, '2026-10-31', -1733.18, { account: 'chequing-a', payee: 'Invented transfer', category: 'Transfer', raw: { kind: 'transfer', ...(over.credit || {}) } }),
      t(940003, '2026-10-31', 1733.18, { payee: 'Invented transfer', category: 'Transfer', raw: { plaid_account_id: 9010, kind: 'transfer', ...(over.debit || {}) } }),
      ...extra];
    return w;
  };
  const noSalary = salaryWorld({ source: { is_group_parent: true } });
  const paired = serve(salaryWorld());
  assert.ok(paired.represented.includes('amandaSalaryMonthEnd@2026-10-31'), 'control: a valid paired receipt settles the month-end salary');
  const none2 = serve(noSalary);
  assert.ok(!none2.represented.includes('amandaSalaryMonthEnd@2026-10-31'), 'source header: not represented');
  for (const [name, over] of [['credit is_group_parent', { credit: NATIVE }], ['credit is_group', { credit: NATIVE_B }],
    ['counterpart is_group_parent', { debit: NATIVE }], ['counterpart is_group', { debit: NATIVE_B }], ['source is_group', { source: NATIVE_B }]]) {
    const r = serve(salaryWorld(over));
    assert.ok(!r.represented.includes('amandaSalaryMonthEnd@2026-10-31'), `${name}: a header is not salary evidence`);
    assert.notEqual(status(r, 'amandaSalaryMonthEnd', '2026-10-31') && status(r, 'amandaSalaryMonthEnd', '2026-10-31')[1], 'represented', `${name}: served salary row is not represented`);
  }
  // Legacy split rows and a member (parented row) in each position are unchanged from the valid pair.
  for (const [name, over] of [['credit has_children', { credit: LEGACY }], ['counterpart has_children', { debit: LEGACY }], ['source has_children', { source: LEGACY }],
    ['credit member', { credit: { group_parent_id: 940900 } }]]) {
    assert.deepEqual(serve(salaryWorld(over)).represented, paired.represented, `${name}: unchanged from the valid pair`);
  }
}

module.exports = { proveGroupHeaderNotReceipt };
if (require.main === module) proveGroupHeaderNotReceipt().then(() => console.log('group header not receipt: ok'), e => { console.error(e); process.exit(1); });
