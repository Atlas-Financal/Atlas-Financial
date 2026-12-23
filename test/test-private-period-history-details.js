'use strict';
/* `closeDetails`, what the record of a finished pay period keeps beside its figures (scripts/private-period-history-details.js): its closed
 * shape, what refuses it, and what it leaves alone (the content key, older records). Invented data.
 * `node test/test-private-period-history-details.js` */
const test = require('node:test');
const assert = require('node:assert/strict');
const History = require('../scripts/private-period-history');
const Pg = require('../scripts/private-period-history-postgres');
const Details = require('../scripts/private-period-history-details');
const { START, input } = require('./fixtures/private-period-history-input');
const { pgWorld, URL_VALUE } = require('./fixtures/period-history-pg-double');

const { digest, planAppend, validateCandidate } = History.contract, SEEN = 'Zqdetailsentinel';
const known = (amount, trust = 'calculated') => ({ amount, trust }), unknown = reason => ({ amount: null, reason });
const BLOCK = { version: 1, income: { main: known(2000), second: unknown('pay-not-seen'), other: known(0) }, credit: known(95, 'estimated'),
  cards: { paidBack: known(150, 'estimated'), rows: [{ card: 'travelvisa', spent: known(200.5, 'estimated'), paidBack: known(150, 'estimated') },
    { card: 'heloc', spent: unknown('not-a-spend-card'), paidBack: known(0, 'estimated') }] }, savings: known(2500), budgetTarget: unknown('no-open-reading') };
const clone = value => JSON.parse(JSON.stringify(value));
const reseal = candidate => { const body = { schema: candidate.schema, capturedAt: candidate.capturedAt, content: candidate.content }; return { ...body, captureId: digest(body) }; };
const mutated = (candidate, change) => { const copy = clone(candidate); change(copy.content); return reseal(copy); };
function closing(change) {
  const clean = clone(input({ day: '2030-02-16', kind: 'closing', periodStart: START, cash: [1000.25, 500.5, 100], sentinel: SEEN }));
  const time = clean.capturedAt; delete clean.kind; delete clean.periodStart; delete clean.capturedAt;
  if (change) change(clean);
  return History.captureClosing(clean, { now: () => new Date(time) });
}
const base = closing(), withBlock = mutated(base, c => { c.closeDetails = clone(BLOCK); }), older = mutated(base, c => { delete c.closeDetails; });
const refused = (candidate, what) => assert.throws(() => validateCandidate(candidate), error => error.code === 'history-schema-invalid', what);

test('nothing outside its shape is accepted', () => {
  validateCandidate(withBlock);
  for (const [what, change] of Object.entries({
    'an extra key': d => { d.note = 'x'; }, 'an extra key on a card': d => { d.cards.rows[0].payee = 'x'; }, 'a missing line': d => { delete d.income.second; },
    'another version': d => { d.version = 2; }, 'an unlisted reason': d => { d.savings = unknown('forgot'); }, 'a reason beside a figure': d => { d.savings = { amount: 1, trust: 'calculated', reason: 'not-published' }; },
    'a bare null': d => { d.savings = null; }, 'an unknown word of trust': d => { d.credit = known(1, 'certain'); }, 'a text amount': d => { d.credit = known('1'); },
    'a part of a cent': d => { d.credit = known(1.005); }, 'one card twice': d => { d.cards.rows[1].card = 'travelvisa'; }, 'words for a card': d => { d.cards.rows[0].card = 'my travel card'; },
  })) refused(mutated(withBlock, c => { change(c.closeDetails); }), what);
  refused(mutated(withBlock, c => { c.kind = 'reconstructed'; }), 'only a close has it');
  const legacy = clone(withBlock); legacy.schema = History.LEGACY_SCHEMA;
  for (const key of ['sourceCompleteness', 'closingState', 'cutoff', 'periodBankBalances']) delete legacy.content[key];
  refused(reseal(legacy), 'a v1 record never has it');
});

test('older records open as they are, and a retry across the change is one record', () => {
  validateCandidate(older);
  const v1 = clone(older); v1.schema = History.LEGACY_SCHEMA;
  for (const key of ['sourceCompleteness', 'closingState', 'cutoff', 'periodBankBalances']) delete v1.content[key];
  validateCandidate(reseal(v1));
  for (const record of [older, reseal(v1)]) assert.equal('closeDetails' in Pg.project(record).content, false);
  const chain = planAppend([], older).chain, stored = { ...older, ...chain, revisionId: digest({ ...older, ...chain }) };
  assert.equal(planAppend([stored], withBlock).status, 'duplicate');
});

test('the PostgreSQL archive keeps the block as it is, and reads old and new rows together', async () => {
  const projected = Pg.project(withBlock);
  assert.deepEqual(projected.content.closeDetails, BLOCK);
  assert.equal(JSON.stringify(projected).includes(SEEN), false);
  // The owner's own card id, and the fixed words, are never taken for a name the bank gave an account; any other id is.
  const named = name => mutated(withBlock, c => {
    c.evidence.input.data.debts = [{ id: 'travelvisa' }, { id: 'heloc' }];
    c.evidence.input.payload.accounts.push({ id: 'x1', name });
  });
  for (const name of ['travelvisa', 'Travel', 'seen', 'Open Reading'.replace(' ', '-')]) assert.deepEqual(Pg.project(named(name)).content.closeDetails, BLOCK, name);
  assert.throws(() => Pg.project(mutated(named('Zqother'), c => { c.closeDetails.cards.rows[0].card = 'zqother'; })), error => error.code === 'history-projection-provider-text');

  const world = pgWorld(), env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(?:PG|SSL_CERT|OPENSSL_|NODE_)/.test(key)));
  const store = await Pg.openPeriodHistoryPostgres({ env: { ...env, [Pg.ENV_NAME]: URL_VALUE }, Client: world.Client });
  const next = mutated(withBlock, c => { for (const p of [c.period, c.publication, c.cutoff]) { if (p.start) p.start = '2030-02-15'; p.end = '2030-02-28'; } c.periodBankBalances.edge.end = '2030-02-28'; });
  for (const candidate of [older, next]) assert.equal((await store.append({ enabled: true, candidate })).status, 'appended');
  const rows = await store.read();
  assert.deepEqual((await store.read({ revisionId: rows[1].revisionId })).content.closeDetails, BLOCK);
  assert.equal('closeDetails' in (await store.read({ revisionId: rows[0].revisionId })).content, false);
});

test('a provisional close is served with nothing stronger than estimated', () => {
  const copy = Details.copy(BLOCK, true);
  assert.deepEqual([copy.income.main, copy.income.second, copy.savings], [known(2000, 'estimated'), unknown('pay-not-seen'), known(2500, 'estimated')]);
  assert.deepEqual(Details.copy(BLOCK), BLOCK);
});
