'use strict';
/* A card minimum paid two periods early, inside a period that an older build saved without a Surplus figure. Once that period's payday
 * transfer is proven, the open period doesn't take the minimum off again: the same Surplus with no saved closes, with the old one, with the
 * last period saved beside it, and with only that one. Through the real refresh path, saved by both saves: after a refresh and the timed one.
 * Invented household, minimum 12 on the 20th, both sent in Sep 18 to Oct 1 (Sep 19 for Sep 20, Sep 24 for Oct 20):
 *   Sep 18 to Oct 1: 3,100 - 250 - 82 - 820 - 12 = 1,936, moved to savings on Oct 2. Oct 2 to 15: 2,400 - 1,300 - 155 - 60 - 820 = 65.
 *   Oct 16 to 29, open: 3,100 - 45 - 82 - 790 = 2,183, and the 12 was paid in September: 2,195. */
const assert = require('node:assert/strict'), path = require('node:path');
const { H, at, rowsFor, identity, reading } = require('./lib/refresh-household/scenario');
// In this one process a module first loaded during a reading would make the server drop that reading; its own worker thread has none of that.
require('../scripts/scoped-card-admission');
const driver = require('./lib/refresh-household/driver')(path.join(__dirname, '..'), { identity });
driver.setMap(H.accountMap);
const Read = require('../scripts/period-history-read'), { contract } = require('../scripts/private-period-history');
const FIRST = '2026-09-18', LAST = { start: '2026-10-02', end: '2026-10-15' };
const household = () => { const data = H.canonical(); data.plan.cardPurchaseCoverage.payDownOnly = ['tdcc', 'triangle', 'mbna']; return data; };
const two = (date, cents, out, into) => [{ acct: 'chequing-a', date, cents, cat: 'Transfer', ...out, from: at(date, 8) }, { cat: 'Transfer', ...into, date, cents: -cents, from: at(date, 8) }];
const minimum = (date, statement) => two(date, 1200, { payee: 'TR123 TFR-TO C/C', notes: `card payment: Triangle Mastercard\nminimum: Triangle Mastercard, ${statement} statement` }, { acct: 'triangle', payee: 'PAYMENT - THANK YOU' });
const groceries = date => ({ acct: 'chequing-b', date, cents: 82000, from: at(date, 8) });
const world = rowsFor({ drop: e => e.kind === 'cardpay' && e.econ.card === 'triangle' && e.rows[0].date < '2026-11-01',
  rows: () => [groceries('2026-09-25'), groceries('2026-10-06'), groceries('2026-10-20'), ...minimum('2026-09-19', '2026-08-14'), ...minimum('2026-09-24', '2026-09-14'),
    ...two('2026-10-02', 193600, { payee: 'AB987 TFR-TO 7000001' }, { acct: 'savings', payee: 'AB987 TFR-FR 7000002' })] });
const step = (day, hour) => { const t = at(day, hour); return [household(), H.iso(t), H.snapshot(world, t - 600000)]; };
// The archive as an older build left it: that close has no Surplus, no transfer date and no card field. Every record is chained again.
function older(rows) {
  const ids = new Map([[null, null]]);
  return rows.map(stored => {
    const { revisionId, ...body } = JSON.parse(stored.record), { kind, period, publication } = body.content;
    if (kind === 'closing' && period.start === FIRST) {
      delete publication.closeStackSurplus; delete publication.paydayTransferDate; delete publication.predictedEndingBalanceTerms?.manualCardPaymentBeyondMinimum;
    }
    for (const key of ['previousRevision', 'baselineRevision']) body[key] = ids.get(body[key]);
    ids.set(revisionId, contract.digest(body));
    return { sequence: stored.sequence, revision_id: ids.get(revisionId), record: contract.canonical({ ...body, revisionId: ids.get(revisionId) }) };
  });
}
const closes = rows => rows.map(r => JSON.parse(r.record).content).filter(c => c.kind === 'closing').map(c => [c.period.start, c.publication.closeStackSurplus?.amount ?? 'no figure']);
async function main() {
  await driver.ready;
  const s = driver.session(), hold = rows => s.rows.splice(0, s.rows.length, ...rows);
  // What the page shows for one reading of the bank over the archive as it stands: the three Surpluses.
  const page = async data => {
    const plain = structuredClone(data); delete plain.periodHistory; delete plain.periodHistoryStatus;
    const history = Read.create({ env: { ATLAS_PERIOD_HISTORY_CAPTURE: 'on', ATLAS_PERIOD_HISTORY_DATABASE_URL: 'invented' }, openStore: s.open, log() {} });
    if (s.rows.length) { history.withHistory(plain); for (let i = 0; i < 60; i++) await new Promise(done => setImmediate(done)); }
    const seen = s.rows.length ? history.withHistory(plain) : plain, view = reading(seen, driver.advise(seen));
    assert.equal(!!seen.periodHistory?.length, s.rows.length > 0, 'the saved records reach the page');
    return [view.period(FIRST).surplus, view.period(LAST.start).surplus, view.surplus];
  };
  s.saving = false; await s.refresh(...step('2026-09-28', 12));
  s.saving = true; await s.refresh(...step('2026-10-02', 12));
  assert.deepEqual(closes(s.rows), [[FIRST, 1936]]);
  const old = older(s.rows); assert.deepEqual(closes(old), [[FIRST, 'no figure']]);
  s.saving = false; const { data } = await s.refresh(...step('2026-10-16', 12));
  const HAND = [1936, 65, 2195], got = {};
  hold([]); got['no saved closes'] = await page(data);
  hold(old); got['the old one'] = await page(data);
  for (const [name, rows] of [['the old one and the last period', old], ['only the last period', []]]) for (const how of ['after a refresh', 'by the timed save']) {
    hold(rows); s.saving = how === 'after a refresh';
    if (s.saving) await s.refresh(...step('2026-10-16', 13)); else await s.timed(...step('2026-10-16', 13), LAST);
    assert.deepEqual(closes(s.rows).filter(c => c[0] === LAST.start), [[LAST.start, 65]], `${name}, ${how}: saved with its figure`);
    assert.deepEqual(s.rows.slice(0, rows.length), rows, 'the old records stay as they were');
    got[`${name}, ${how}`] = await page(data);
  }
  for (const [name, figures] of Object.entries(got)) console.log(`${figures.join(', ')}: ${name}`);
  for (const [name, figures] of Object.entries(got)) assert.deepEqual(figures, HAND, name);
  console.log('ok: the minimum paid in September comes off once, whatever is saved');
}
main().then(() => { driver.close(); process.exit(0); }, error => { console.error(error); process.exit(1); });
