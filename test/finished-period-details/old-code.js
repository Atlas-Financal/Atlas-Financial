'use strict';
/* What older code does with a record that carries closeDetails, on a real throwaway PostgreSQL. Invented data only; not a suite.
 *   ATLAS_PERIOD_HISTORY_LOCAL_PG_BIN=<PostgreSQL bin> node test/finished-period-details/old-code.js <checkout> [<checkout> ...]
 * For each checkout: a first record and a close by this code, then the checkout reads the archive and tries to save the next record,
 * then this code reads the archive again. It also compares what both write for the same close. */
const path = require('node:path');
const ROOT = path.join(__dirname, '..', '..');
const load = root => ({ Pg: require(path.join(root, 'scripts/private-period-history-postgres')), ...require(path.join(root, 'test/fixtures/private-period-history-input')) });
const { startLocalPg } = require('../fixtures/period-history-local-pg');

async function main() {
  const local = await startLocalPg(), now = load(ROOT);
  if (local.skip) throw new Error(local.skip);
  const using = async (code, work) => { const store = await code.Pg.openPeriodHistoryPostgres({ env: { [code.Pg.ENV_NAME]: local.url }, Client: local.LocalClient });
    try { return await work(store); } catch (error) { return 'REFUSED ' + error.code; } finally { await store.retire(); } };
  const read = code => using(code, async store => { const rows = await store.read(), last = await store.read({ revisionId: rows.at(-1).revisionId });
    return `${rows.length} records, the last ${last.content.closeDetails ? 'with' : 'without'} details`; });
  const save = (code, candidate) => using(code, async store => (await store.append({ enabled: true, candidate })).status);
  const close = code => code.capture(code.input({ day: code.NEXT, kind: 'closing' }));
  const next = code => code.capture(code.input({ day: code.NEXT, kind: 'first-observed', periodStart: code.NEXT, capturedAt: code.NEXT + 'T18:09:00Z' }));
  const raw = async () => (await local.admin('SELECT * FROM atlas_period_history.revisions ORDER BY 1')).rows.map(row => JSON.stringify(row)).join('\n');
  try {
    for (const where of process.argv.slice(2)) {
      const old = load(path.resolve(where)), say = (what, answer) => console.log(`  ${what}: ${answer}`);
      console.log(path.basename(where));
      const { closeDetails, ...rest } = now.Pg.project(close(now)).content, theirs = close(old);
      if (theirs.content.closeDetails) say('its own closes', 'carry details');
      else say('its close is this code\'s close without the details', require('node:util').isDeepStrictEqual(old.Pg.project(theirs).content, { ...rest, engine: old.Pg.project(theirs).content.engine }));
      await local.admin('TRUNCATE atlas_period_history.revisions');
      say('it saves a first record', await save(old, old.capture(old.input())));
      say('it saves a close', await save(old, theirs));
      say('this code reads both', await read(now));
      await local.admin('TRUNCATE atlas_period_history.revisions');
      await save(now, now.capture(now.input()));
      say('it reads an archive with no details yet', await read(old));
      say('this code saves a close', await save(now, close(now)));
      const before = await raw();
      say('it reads the archive with that close', await read(old));
      say('it saves the next record', await save(old, next(old)));
      const after = await raw();
      say('no saved row changed', after.startsWith(before));
      say('this code reads the archive again', await read(now));
    }
  } finally { local.stop(); }
}
main().catch(error => { console.error(error.stack); process.exitCode = 1; });
