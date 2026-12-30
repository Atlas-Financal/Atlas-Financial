'use strict';
/* An id Atlas makes itself never refuses a history save, and nothing else gets through the store's privacy guard with it.
 * A reviewed Lunch Money item becomes a bill with the id lm-recurring-<12 hex>. One payee, note, tag or account name that is a piece of
 * "recurring" (here "Urri"), or a short number that is a piece of the hex, refused the whole finished period, for good.
 * Invented household, by hand: pay 1,000 every second Friday (Dec 4, Dec 18), Groceries 200 of 200 spent, one item of 20 charged to a card on
 * Dec 10. Dec 4 to Dec 17 = 1,000 - 20 - 200 = 780, whatever the shop is called.
 * "Saved" is the real refresh (worker, kept copy, replay) or the real scheduled save, and then the real PostgreSQL store's own append with its
 * projection, over the injected session of the store's tests; the row is read back through the store. `node test/test-saved-history-own-ids.js` */
const fs = require('node:fs');
const { budgetsAnswer } = require('./lib/ledger-without-budgets');
const path = require('node:path');
const threads = require('node:worker_threads');
// The refresh worker loads this file too: the invented bill rules stand in for the household's there as well.
let identity = process.env.INVENTED_IDENTITY;
const invented = () => { const read = fs.readFileSync, exists = fs.existsSync, named = (file, name) => typeof file === 'string' && path.basename(file) === name;
  fs.readFileSync = (file, ...more) => named(file, 'transaction-identity.json') ? identity : named(file, 'periods.json') ? '{"monthly":[]}' : read(file, ...more);
  fs.existsSync = file => named(file, 'periods.json') || exists(file); }; // the household's monthly file is never read
if (threads.isMainThread) main(); else invented();

function main() {
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const crypto = require('node:crypto');
if (!fs.existsSync(path.join(__dirname, '..', '.git'))) Object.assign(process.env, { RENDER: 'true', RENDER_GIT_COMMIT: 'a'.repeat(40) });
const Worker = threads.Worker;
threads.Worker = class extends Worker { constructor(file, options) { super(file, { ...options, env: { ...options.env, INVENTED_IDENTITY: identity,
  NODE_OPTIONS: options.env.NODE_OPTIONS + ` --require "${__filename.replaceAll('\\', '/')}"` } }); } };
const Atlas = require('./release-replay/atlas');
const H = require('./acceptance/harness');
const Helpers = require('./test-server-observation-memory');
const Auto = require('../scripts/period-history-auto-capture');
const History = require('../scripts/private-period-history');
const Pg = require('../scripts/private-period-history-postgres');
const { pgWorld, withClaims } = require('./fixtures/period-history-pg-double');
invented();

const ITEM = 7003, OWN = 'lm-recurring-' + crypto.createHash('sha256').update('lm-recurring-item:' + ITEM).digest('hex').slice(0, 12);
const DAY = '2026-12-18', T = 'T22:00:00.000Z', PERIOD = { start: '2026-12-04', end: '2026-12-17' }, REFUSED = 'history-projection-provider-text';
assert.equal(OWN, 'lm-recurring-825419bf666d');

// What the ledger calls one grocery purchase, its note, its tag or an account; `trusted`: a bill of 12 on the 12th that is trusted on its due date.
function household({ payee = 'Invented shop', note = null, tag = null, account = null, trusted = false } = {}) {
  const w = H.baseWorld(DAY), at = DAY + 'T17:00:00Z', tags = tag ? [{ id: 31, name: tag }] : [];
  w.budget = w.budget.slice(0, 1); w.budget[0].plannedPayday = 200;
  Object.assign(w.income[0], { amount: 1000, anchor: '2026-10-09' });
  if (trusted) { w.bills = [{ id: 'invented-fee', label: 'Invented fee', amount: 12, frequency: 'monthly', day: 12, firstDue: '2026-12-12', confidence: 'confirmed', payingAccount: 'chequing-a', householdObligation: true }];
    w.identityRules.push({ eventId: 'invented-fee', settlesWhen: 'schedule-trust-on-due' }); }
  w.debts = ['travelvisa', 'cashback', 'tdcc', 'triangle', 'mbna'].map(id => ({ id, label: 'Invented card ' + id, structure: 'Revolving', secured: false,
    balance: id === 'travelvisa' ? 20 : 0, pending: 0, rate: 0.2, limit: 1000, evidenceDate: DAY }));
  w.accounts.push(...w.debts.map((card, i) => ({ id: card.id, providerId: 9101 + i, role: 'revolving-credit', collection: 'debts', label: card.label, value: card.balance, held: true, raw: { credit_limit: 1000 } })));
  w.planPatch = plan => { plan.cardPurchaseCoverage = { rule: 'aggregate-per-card-per-pay-period', ...require('./fixtures/card-coverage-opening')('2026-10-09') }; };
  const spent = (date, amount, more) => H.lm({ date, amount, account: 'chequing-b', category: 'Groceries', payee: 'Invented grocer', ...more });
  const rows = [...['2026-10-09', '2026-10-23', '2026-11-06', '2026-11-20', '2026-12-04', '2026-12-18'].flatMap(date => [
    H.lm({ date, amount: -1000, account: 'chequing-a', category: 'Payroll', payee: 'Invented employer' }), spent(date, date === '2026-12-04' ? 175 : 200)]),
  spent('2026-12-08', 25, { payee, notes: note, tags }),
  H.lm({ id: 610001, date: '2026-12-10', amount: 20, category: 'Internet', payee: 'Zqstream', notes: 'bill verified', account: 'card',
    raw: { plaid_account_id: 9101, recurring_id: ITEM } })];
  H.productionOpening(w);
  const { plaid_accounts: accounts, categories } = H.rawPayload(w);
  for (const row of accounts) Object.assign(row, { status: 'active', balance_last_update: at, last_fetch: at, last_import: at, plaid_last_successful_update: at });
  if (account) accounts[1].name = account;
  const item = { id: ITEM, description: null, status: 'reviewed', overrides: { payee: 'Zqstream' }, created_by: 1, created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z', source: 'manual',
    transaction_criteria: { start_date: null, end_date: null, granularity: 'month', quantity: 1, anchor_date: '2026-12-10', payee: 'Zqstream', amount: '20.0000', to_base: 20, currency: 'cad', plaid_account_id: 9101, manual_account_id: null },
    matches: { request_start_date: '2026-12-01', request_end_date: DAY, expected_occurrence_dates: ['2026-12-10'], found_transactions: [{ date: '2026-12-10', transaction_id: 610001 }], missing_transaction_dates: [] } };
  return { canonical: H.canonicalOf(w, H.planOf(w)), accountMap: H.accountMapOf(w), identity: JSON.stringify(H.identityOf(w)), accounts, categories, tags, rows, items: [item] };
}

// The real store over the injected session (its connection owner's four opening questions are answered by the store's own tests).
// `change`: what is put into the savers' record by hand, sealed again, before it reaches the store.
function hosted(change) {
  const world = pgWorld(), refusals = [], candidates = []; withClaims(world.catalog);
  const session = () => { const client = new world.Client({}); client.seen = 4; return Pg.createPeriodHistoryPostgresStore({ client, claims: true }); };
  const store = session();
  return { world, refusals, candidates, read: store.read, claimWindow: store.claimWindow, onLoss: () => () => {}, retire: async () => {},
    async append(options) { const candidate = change ? forged(options.candidate, change) : options.candidate; candidates.push(candidate); try { return await store.append({ ...options, candidate }); } catch (error) { refusals.push(error.code); throw error; } },
    inserts: () => world.queries.filter(query => /^INSERT INTO "atlas_period_history"\.revisions /.test(query.text)).length,
    async closing() { const found = (await store.read()).find(row => row.kind === 'closing' && row.period.start === PERIOD.start); return found ? store.read({ revisionId: found.revisionId }) : null; } };
}

async function using(shape, run) {
  const now = household(shape), server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1'), q = url.searchParams;
    const rows = now.rows.filter(row => q.get('is_pending') === 'true' ? row.is_pending : row.date >= (q.get('start_date') || '') && row.date <= (q.get('end_date') || '9'));
    const body = { '/me': { id: 1, account_id: 424242 }, '/plaid_accounts': { plaid_accounts: now.accounts }, '/manual_accounts': { manual_accounts: [] }, '/categories': { categories: now.categories },
      '/tags': { tags: now.tags }, '/recurring_items': { recurring_items: now.items }, '/transactions': { transactions: rows, has_more: false } }[url.pathname.replace(/^\/v2/, '')] || budgetsAnswer(url.pathname);
    res.writeHead(body ? 200 : 404, { 'content-type': 'application/json' }); res.end(JSON.stringify(body || {}));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}/v2`;
  identity = now.identity; Object.assign(Atlas.World.ACCOUNT_MAP, now.accountMap, { scope: 'live' }); delete Atlas.World.ACCOUNT_MAP.savingsLinks; Atlas.clock.set(DAY + T);
  const env = { ...Helpers.environment(base), ATLAS_LIVE_OVERLAY_NOW: DAY + T, ATLAS_PROVIDER_ACCOUNT_MAP_JSON: JSON.stringify(Atlas.World.ACCOUNT_MAP) };
  try {
    return await run({
      async scheduled(change) { const store = hosted(change); const said = await Auto.runOnce({ canonical: now.canonical, env, period: PERIOD, windowStart: DAY + T, now: () => new Date(DAY + T), openStore: async () => store });
        return { store, said: said.closing }; },
      async refreshed(change) { const store = hosted(change); await Atlas.server(base, store).read(DAY, { canonical: now.canonical, archive: true }); return { store }; } });
  } finally { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
}

// A copy with something changed by hand, sealed again. A copy has no receipt for its engine commit, so it gets one no invented text is a piece of.
function forged(candidate, change) {
  const { schema, capturedAt, content } = JSON.parse(JSON.stringify(candidate)); content.engine.commit = 'f'.repeat(40); change(content.publication, content);
  return { schema, capturedAt, content, captureId: History.contract.digest({ schema, capturedAt, content }) };
}
// Every text of a stored row but its fingerprints.
const texts = value => typeof value === 'string' ? /^[0-9a-f]{40,64}$/.test(value) ? [] : [value] : value && typeof value === 'object' ? Object.values(value).flatMap(texts) : [];

// Both savers save the finished period with the hand figure, the bill keeps its id, and nothing of the ledger's words is in any stored row.
const savedByBoth = (shape, words, { change, figure = 780, look = () => {} } = {}) => using(shape, async it => {
  for (const [saver, { store }] of [['the scheduled save', await it.scheduled(change)], ['the save after the refresh', await it.refreshed(change)]]) {
    assert.deepEqual(store.refusals, [], saver + ' is not refused');
    const record = await store.closing();
    assert.ok(record, saver + ': the finished period is saved');
    assert.deepEqual(record.content.publication.bills.filter(row => /^lm-/.test(row.id)).map(row => [row.id, row.date, row.actual, row.settlement, 'label' in row]),
      [[OWN, '2026-12-10', 20, 'represented', false]], saver + ': the bill and its id, unchanged');
    assert.equal(record.content.publication.closeStackSurplus?.amount, figure, saver + ': the hand figure');
    const rows = store.world.committed.map(row => JSON.parse(row.record));
    look(record, rows, saver);
    for (const text of rows.flatMap(texts).filter(text => text !== OWN)) for (const word of [...words, 'Zqstream', 'Invented grocer', 'bill verified'])
      assert.equal(text.toLowerCase().includes(word.toLowerCase()), false, saver + ': "' + word + '" is nowhere in the store');
  }
});

test('no such text: saved (control)', () => savedByBoth({}, ['Invented shop']));
for (const [name, shape] of [['a shop', { payee: 'Urri' }], ['a note', { note: 'urri' }], ['a tag', { tag: 'Urri' }], ['an account', { account: 'Urri' }]])
  test(name + ' called "Urri": both savers save the finished period', () => savedByBoth(shape, ['urri']));
test('a note that is three digits of the id: both savers save the finished period', () => savedByBoth({ note: '541' }, ['541']));
test('an income with an id of that form, and a shop called "Urri": both savers save it, the id unchanged', () => {
  const id = 'lm-recurring-0a1b2c3d4e5f';
  return savedByBoth({ payee: 'Urri' }, [], { change: page => { page.income[0].id = id; },
    look: (record, rows, saver) => { assert.equal(record.content.publication.income[0].id, id, saver);
      assert.deepEqual(rows.flatMap(texts).filter(text => /urri/i.test(text) && text !== OWN && text !== id), [], saver); } });
});
// One of the other fixed words by the real savers, by hand 1,000 - 20 - 12 - 200 = 768.
test('a bill trusted on its due date, and a note "trust"', () => savedByBoth({ note: 'trust', trusted: true }, [], { figure: 768,
  look: (record, rows, saver) => assert.equal(record.content.publication.bills.find(row => row.id === 'invented-fee').settlementBasis, 'schedule-trust-on-due', saver) }));

// The store's answer to a record of the real scheduled save that was changed by hand: 'appended' with the row as stored, or the refusal and nothing sent.
async function answer(candidate, change) {
  const store = hosted(change);
  try { const { revisionId } = await store.append({ enabled: true, candidate }); return { said: 'appended', row: await store.read({ revisionId }) }; }
  catch (error) { assert.equal(store.world.queries.length, 0, 'refused before anything is sent'); return { said: error.code }; }
}
const taken = async shape => using(shape, async it => { const { store, said } = await it.scheduled(); assert.equal(store.candidates.length, 1, said); return store.candidates[0]; });
const ledgerNote = (content, text) => { content.evidence.input.payload.transactions.find(row => row.payee === 'Urri').notes = text; };

test('everything else that holds "urri" is still refused, each alone', async () => {
  const candidate = await taken({ payee: 'Urri' }), own = page => page.bills.find(row => row.id === OWN);
  assert.equal((await answer(candidate, () => {})).said, 'appended', 'the honest record is saved');
  for (const [what, change] of Object.entries({
    'a bill label': page => { own(page).label = 'Urri plan'; }, 'the shop as a bill label': page => { own(page).label = 'urri'; },
    'an income label': page => { page.income[0].label = 'Urri'; }, 'a budget label': page => { page.householdBudget[0].label = 'Urri'; },
    'the reason': (page, content) => { content.reason = 'after the urri payment'; }, 'a status': page => { own(page).status = 'urri'; }, 'a settlement': page => { own(page).settlement = 'urri'; },
    'another id': page => { own(page).id = 'hurricane-fund'; }, 'another income id': page => { page.income[0].id = 'hurricane-fund'; }, 'another period id': page => { page.id = 'hurricane'; },
    '11 hex': page => { own(page).id = OWN.slice(0, -1); }, '13 hex': page => { own(page).id = OWN + '0'; }, 'no hex': page => { own(page).id = 'lm-recurring-'; },
    'a letter that is no hex': page => { own(page).id = OWN.slice(0, -1) + 'g'; }, 'capital hex': page => { own(page).id = 'lm-recurring-825419BF666D'; }, 'a capital word': page => { own(page).id = 'LM-recurring-825419bf666d'; },
    'a tail': page => { own(page).id = OWN + '-x'; }, 'a space behind': page => { own(page).id = OWN + ' '; }, 'something in front': page => { own(page).id = 'x-' + OWN; }, 'a space in front': page => { own(page).id = ' ' + OWN; },
    'two of them': page => { own(page).id = OWN + OWN; }, 'the id on a budget row': page => { page.householdBudget[0].id = OWN; },
    'the exact id as a label': page => { own(page).label = OWN; }, 'as a budget label': page => { page.householdBudget[0].label = OWN; }, 'as the period label': page => { page.label = OWN; },
    'as a status': page => { own(page).status = OWN; }, 'as a settlement basis': page => { own(page).settlementBasis = OWN; }, 'as the reason': (page, content) => { content.reason = OWN; }, 'as the opening source': page => { page.openingSource = OWN; },
  })) assert.equal((await answer(candidate, change)).said, REFUSED, what);
  const noted = await answer(candidate, page => { Object.assign(own(page), { note: 'Urri', notes: 'Urri', payee: 'Urri' }); });
  assert.deepEqual([noted.said, texts(noted.row).filter(text => /urri/i.test(text))], ['appended', [OWN]], 'a note or a shop beside the row is never stored');
});

// The other fixed words Atlas alone writes: [key, where it stands, the word, a ledger note that is a piece of it].
const BASE = 'opening-plus-income-minus-bills-budget-and-annual-savings', RESERVE = 'opening-plus-income-minus-bills-budget-annual-savings-and-earlier-card-purchase-reserve';
const onBill = key => (page, content, word) => { page.bills[0][key] = word; }, onIncome = key => (page, content, word) => { page.income[0][key] = word; };
const terms = (page, content, word) => { page.plannedPeriodCloseTerms = { opening: 1, identity: word, deficit: false }; };
const unavailable = (page, content, word) => { content.periodBankBalances = { ...content.periodBankBalances, status: 'unavailable', reason: word, accounts: [] }; };
const WORDS = [
  ['settlement', onIncome('settlement'), 'not-relied-upon', 'not'], ['settlement', onIncome('settlement'), 'received-at-source', 'source'], ['settlement', onIncome('settlement'), 'estimated', 'mate'],
  ['settlementBasis', onBill('settlementBasis'), 'schedule-trust-on-due', 'trust'],
  ...[['arriving', 'riv'], ['estimated', 'mate'], ['unresolved', 'solve'], ['in opening', 'open']].map(([word, piece]) => ['status', onIncome('status'), word, piece]), ['status', onBill('status'), 'unconfirmed', 'firm'],
  ['confidence', onBill('confidence'), 'estimated', 'mate'],
  ...[['cutover-opening', 'cut'], ['cutover-walk', 'walk'], ['dated-opening', 'date'], ['payday-morning', 'morning']].map(([word, piece]) => ['openingSource', (page, content, text) => { page.openingSource = text; }, word, piece]),
  ...[['balance-missing', 'miss'], ['balance-undated', 'undated'], ['balance-ambiguous', 'balance'], ['balance-dates-differ', 'dates'], ['currency-unconfirmed', 'currency']].map(([word, piece]) => ['bank balances', unavailable, word, piece]),
  ['budget row id', (page, content, word) => { page.householdBudget[0].id = word; }, 'shopping', 'shop'],
  ...[[BASE + '-and-held-outflow-spending', 'held'], [BASE + '-and-posted-card-payments-plus-released-card-minimum', 'released'], [RESERVE + '-and-savings-item-spending-and-manual-card-payment-beyond-minimum', 'manual'],
    [RESERVE + '-and-posted-savings-transfer', 'transfer'], ['opening+income-bills-budget-annual-savings-and-prior-card-reserve-and-posted-card-payments-and-savings-item-spending-and-held-outflows-and-extra-card-payment', 'prior']]
    .map(([word, piece]) => ['the name of the planned close', terms, word, piece]),
];
test('the other fixed words Atlas writes: saved as they are; one letter more, or the word as a label, is refused', async () => {
  const candidate = await taken({ payee: 'Urri' });
  for (const [key, put, word, piece] of WORDS) {
    const set = text => (page, content) => { ledgerNote(content, piece); put(page, content, text); };
    const kept = await answer(candidate, set(word));
    assert.deepEqual([kept.said, texts(kept.row || {}).includes(word)], ['appended', true], key + ' "' + word + '" beside a note "' + piece + '"');
    if (key !== 'bank balances') assert.equal((await answer(candidate, set(word + 'x'))).said, REFUSED, key + ' "' + word + 'x"'); // the record itself allows no sixth reason
    assert.equal((await answer(candidate, (page, content) => { ledgerNote(content, piece); page.income[0].label = word; })).said, REFUSED, '"' + word + '" as a label');
  }
  for (const word of [BASE + '-and-held-outflow-spending-and-savings-item-spending', BASE + '-and-held-outflow-spending-and-held-outflow-spending', 'held ' + BASE, BASE + '-held'])
    assert.equal((await answer(candidate, (page, content) => { ledgerNote(content, 'held'); terms(page, content, word); })).said, REFUSED, 'no such name: ' + word);
});
}