'use strict';
// Bills: what a ledger row is to a bill rule is read once per reading and kept for its three matching passes. The whole
// observation must be what it was when every pass read every row again: that old way is kept here as the reference.
// Real observer, invented households only. `node test/test-bill-identity-read-once.js`
const assert = require('node:assert/strict'), fs = require('node:fs'), Module = require('node:module'), path = require('node:path');
const { H, G, at, identity } = require('./lib/refresh-household/scenario');
const file = path.join(__dirname, '..', 'scripts', 'provider-observe.js');
const source = fs.readFileSync(file, 'utf8');
// The same observer with one place changed.
function observerWith(from, to) {
  assert.equal(source.split(from).length, 2, 'the place this test changes is there once: ' + from);
  const own = new Module(file, module);
  own.filename = file; own.paths = Module._nodeModulePaths(path.dirname(file));
  own._compile(source.replace(from, () => to), file);
  return own.exports.observe;
}
const observe = require(file).observe;
const readsAgain = observerWith('if (!identityReadings || !row ||', 'if (true || !row ||');
const wrongKey = observerWith('let tier = byRule.get(rule);\n  if (tier === undefined) byRule.set(rule, tier', 'let tier = byRule.get(0);\n  if (tier === undefined) byRule.set(0, tier');

// Everything in the answer, in its own order, also what JSON leaves out. A private mark is a symbol of its own per copy, so by name.
const whole = value => {
  if (value === undefined || typeof value === 'number' && (!Number.isFinite(value) || Object.is(value, -0))) return '~' + (Object.is(value, -0) ? '-0' : String(value));
  if (value === null || typeof value !== 'object') return typeof value === 'function' ? '~function' : JSON.stringify(value);
  if (Array.isArray(value)) return '[' + Array.from(value, whole).join() + ']';
  if (value instanceof Map || value instanceof Set) return '~' + value.constructor.name + whole([...value]);
  return '{' + Reflect.ownKeys(value).map(key => (typeof key === 'symbol' ? '~' + String(key) : JSON.stringify(key)) + ':' + whole(value[key])).join() + '}';
};

// Every second bill also has a recurring item that lists its rows, and some rows carry its link; some names have two bills.
const rules = identity.rules.map((rule, i) => ({ ...rule, ...(rule.direction === 'debit' && i % 2 ? { lunchMoneyRecurringIds: [String(7000 + i)] } : {}) }));
const twin = rules.find(rule => rule.direction === 'debit' && !rule.lunchMoneyRecurringIds);
const provided = { ...identity, rules: rules.concat({ ...twin, eventId: rules.find(rule => rule.direction === 'debit' && rule !== twin).eventId }) };
const own = (rule, row) => typeof rule.payeePattern === 'string' && String(row.payee || '').toLowerCase().includes(rule.payeePattern.toLowerCase());
function inputFor(seed, day) {
  const mode = ['mess', 'clean'][seed % 2], events = G.generate(seed, { mode, evidence: ['note', 'payee', 'none'][seed % 3], days: 80 }).events;
  const now = at(H.dstr(H.day(H.START) + day), 12), fetchedAt = H.iso(now), endDate = fetchedAt.slice(0, 10);
  const snap = H.snapshot(events.flatMap(event => event.rows), now, { syncMs: now - 600000 });
  const all = snap.transactions.map(row => { // about one bill row in four has its link
    const at_ = rules.findIndex(rule => rule.lunchMoneyRecurringIds && own(rule, row));
    return at_ >= 0 && row.id % 4 === 0 ? { ...row, recurring_id: 7000 + at_ } : row;
  });
  const startDate = '2026-09-18', read = from => ({ startDate: from, endDate, complete: true, hasMore: false, truncated: false });
  const items = rules.flatMap((rule, i) => (rule.lunchMoneyRecurringIds ? [{ providerId: String(7000 + i), description: null, status: 'reviewed',
    criteria: { startDate: null, endDate: null, granularity: 'month', quantity: 1, anchorDate: '2026-01-06', payee: rule.payeePattern, amount: '27.0000', currency: 'cad', plaidAccountId: '1001', manualAccountId: null },
    overrides: { payee: rule.payeePattern }, matches: { requestStartDate: startDate, requestEndDate: endDate, expectedOccurrenceDates: [], missingTransactionDates: [],
      foundTransactions: all.filter(row => own(rule, row) && row.id % 3 === 0).map(row => ({ date: row.date, transactionId: String(row.id) })) } }] : []));
  return { provider: 'lunchmoney', fetchedAt, accountMap: H.accountMap, identity: provided, data: H.canonical(), payload: { provider: 'lunchmoney', fetchedAt, accounts: snap.accounts,
    categories: Object.entries(H.CATS).map(([name, id]) => ({ id, name, is_income: name === 'Payroll', exclude_from_totals: false })), tags: [],
    transactions: all.filter(row => row.date >= startDate && row.date <= endDate), transactionWindow: read(startDate),
    pendingCoverage: { complete: true, basis: 'is_pending-unbounded', hasMore: false, startDate: null, endDate: null, truncated: false },
    recurringItems: { status: 'read', read: { items, unexpectedPaginationEvidence: false, complete: true } },
    amountHistory: { transactions: all.filter(row => row.date <= endDate), transactionWindow: read('2026-04-01') } } };
}
const run = (how, input) => { const given = structuredClone(input), report = how(given); return { text: whole({ report, given }), linked: report.representedEventCandidates.length }; };
let readings = 0, linked = 0, caught = 0;
for (let seed = 1; seed <= 12; seed++) for (const day of [3, 17, 31, 44, 58, 72]) {
  const input = inputFor(seed, day), now = run(observe, input), then = run(readsAgain, input);
  assert.ok(now.text === then.text, `household ${seed}, day ${day}: another observation`);
  readings++; linked += now.linked;
  if (seed <= 2) caught += run(wrongKey, input).text !== now.text;
}
assert.ok(linked >= 300, 'the households have bills to link: ' + linked);
assert.ok(caught >= 6, 'keeping one answer for all bills must show, or this comparison proves nothing');
console.log(`ok bill identity: ${readings} invented readings, ${linked} linked payments, the same whole observation as reading every row again for every pass`);
