'use strict';
// Read side of the period-history archive (#818). Invented records only.
//   R1 off when no archive is configured: no store contact, the document is unchanged; held is read-only
//   R2 first attach serves nothing and starts one background read; the next
//      attach carries the records, minimal fields only
//   R3 a failed, hanging or throwing store never throws, never delays and
//      leaves the document as it would be without history
//   R4 reads are cached for REFRESH_MS and refreshed in the background
const assert = require('node:assert/strict');
const Read = require('../scripts/period-history-read');
const SessionGate = require('../scripts/period-history-session-gate');

const ON = { [Read.FLAG]: 'on' };
const record = (kind, start, end, extra = {}) => ({
  schema: 'atlas-private-period-history-projection/v1', sourceSchema: 'atlas-private-period-history/v2',
  captureId: 'c'.repeat(64), capturedAt: end + 'T19:00:00.000Z', contentKey: 'k'.repeat(64), sequence: 1,
  previousRevision: null, baselineRevision: null, revisionId: kind[0].repeat(64),
  content: { period: { start, end, timezone: 'America/Vancouver' }, kind, asOf: end, declaredAt: null, effectiveFrom: null,
    reason: null, planBasis: 'see-baseline-revision', engine: { commit: 'a'.repeat(40), filesFingerprint: 'f'.repeat(64) },
    provenance: { provider: 'lunchmoney', fetchedAt: end + 'T18:00:00.000Z', sourceFingerprint: 's'.repeat(64),
      policyFingerprint: 'p'.repeat(64), accountMapFingerprint: 'm'.repeat(64), identityFingerprint: 'i'.repeat(64),
      transactionWindow: null, pendingCoverage: null },
    sourceCompleteness: { status: 'complete', reasons: [] }, closingState: 'complete-at-capture',
    cutoff: { rule: 'household-day', end, tz: 'America/Vancouver' },
    publication: { start, end, balanceAfterDeductions: 1000, balanceAfterDeductionsTrust: null } },
  ...extra,
});
const ROWS = [record('closing', '2026-09-25', '2026-10-08'), record('first-observed', '2026-10-09', '2026-10-22')];
function storeOf(rows, { fail, hang } = {}) {
  const calls = { open: 0, read: 0, retire: 0 };
  const open = async () => {
    calls.open++;
    if (fail === 'open') { const e = new Error('history-store-unavailable'); e.code = e.message; throw e; }
    if (hang) await new Promise(() => {});
    return {
      async read(opts) {
        calls.read++;
        if (fail === 'read') throw new Error('PRIVATE-DRIVER-TEXT');
        if (!opts?.revisionId) return rows.map(r => ({ revisionId: r.revisionId, kind: r.content.kind, period: r.content.period }));
        return rows.find(r => r.revisionId === opts.revisionId);
      },
      async retire() { calls.retire++; },
    };
  };
  return { open, calls };
}
const settle = () => new Promise(resolve => setImmediate(() => setImmediate(resolve)));
let checks = 0;
const ok = (value, label) => { assert.ok(value, label); checks++; };

(async () => {
  // R1
  for (const env of [{}, { [Read.FLAG]: 'ON' }, { [Read.FLAG]: 'true' }]) {
    const s = storeOf(ROWS), r = Read.create({ env, openStore: s.open, log: () => {} });
    const doc = { meta: { asOf: '2026-10-14' } };
    ok(r.withHistory(doc) === doc && s.calls.open === 0, 'off: unchanged document, no store contact');
  }

  // Held (switch rehearsal, Finding 5): the archive is configured and the switch is anything but exactly 'on'. Saved
  // periods are still read; nothing is written, and only reads ever reach the store.
  const URL_ENV = require('../scripts/private-period-history-postgres').ENV_NAME;
  const HOUSEHOLD = require('./fixtures/saved-history-household'), Capture = require('../scripts/period-history-refresh-capture');
  for (const flag of [undefined, 'off', 'ON', 'on ']) {
    const env = { [URL_ENV]: 'postgresql://invented', ...(flag === undefined ? {} : { [Read.FLAG]: flag }) };
    const used = new Set(), s = storeOf(ROWS), doc = { meta: { asOf: '2026-10-14' } };
    const spied = async () => new Proxy(await s.open(), { get: (t, k) => { if (typeof k === 'string' && k !== 'then') used.add(k); return t[k]; } });
    const held = Read.create({ env, openStore: spied, log: () => {}, gate: SessionGate.create() });
    const first = held.withHistory(doc);
    ok(first.periodHistoryStatus?.status === 'unavailable', 'held ' + flag + ': before the first read the page says so');
    await settle(); await settle();
    ok(held.withHistory(doc).periodHistory?.length === 2, 'held ' + flag + ': saved periods are served');
    ok([...used].sort().join() === 'read,retire', 'held ' + flag + ': the store is only read');
    let started = 0;
    const writer = Capture.create({ spawn: () => { started++; throw new Error('no worker'); }, log: () => {}, gate: SessionGate.create() });
    const refresh = HOUSEHOLD.household({ day: '2026-10-27' });
    const offered = writer.offer({ canonical: refresh.data, evidence: { payload: refresh.payload }, env, day: '2026-10-27' });
    await settle();
    ok(offered === 'disabled' && started === 0, 'held ' + flag + ': a refresh still saves nothing');
  }
  for (const env of [{ [URL_ENV]: '' }, { [URL_ENV]: '  ', [Read.FLAG]: 'off' }]) {
    const s = storeOf(ROWS), doc = { meta: {} };
    ok(Read.create({ env, openStore: s.open, log: () => {} }).withHistory(doc) === doc && s.calls.open === 0, 'no archive configured: nothing to read');
  }

  // R2 + R4
  let now = 0;
  const s = storeOf(ROWS), lines = [];
  const r = Read.create({ env: ON, openStore: s.open, clock: () => now, log: line => lines.push(JSON.parse(line)) });
  const doc = { meta: { asOf: '2026-10-14' } };
  const first = r.withHistory(doc);
  ok(first !== doc && !('periodHistory' in first) && first.meta === doc.meta
    && first.periodHistoryStatus && first.periodHistoryStatus.status === 'unavailable' && first.periodHistoryStatus.reason === 'history-not-loaded',
  'A3: first attach serves without history and says the saved history is not loaded yet (never a silent rebuild)');
  ok(!('periodHistoryStatus' in doc), 'A3: the input document is not mutated by the status');
  ok(s.calls.open === 1, 'one background read starts');
  await settle(); await settle();
  const second = r.withHistory(doc);
  ok(Array.isArray(second.periodHistory) && second.periodHistory.length === 2, 'next attach carries the records');
  ok(!('periodHistoryStatus' in second), 'A3: a successful read carries no unavailable status');
  ok(!('periodHistory' in doc), 'the input document is not mutated');
  const sent = second.periodHistory[0];
  ok(JSON.stringify(Object.keys(sent)) === JSON.stringify(['schema', 'capturedAt', 'content'])
    && JSON.stringify(Object.keys(sent.content)) === JSON.stringify(['period', 'kind', 'asOf', 'closingState', 'planBasis', 'provenance', 'publication'])
    && JSON.stringify(sent.content.provenance) === JSON.stringify({ policyFingerprint: 'p'.repeat(64) }),
  'only the reprinted fields leave the archive');
  ok(!JSON.stringify(second.periodHistory).includes('s'.repeat(64)) && !JSON.stringify(second.periodHistory).includes('a'.repeat(40)),
    'source fingerprints and engine identity stay in the archive');
  ok(s.calls.retire === 1, 'the read session is retired');
  r.withHistory(doc); r.withHistory(doc);
  ok(s.calls.open === 1, 'cached within REFRESH_MS');
  now += Read.REFRESH_MS;
  ok(Array.isArray(r.withHistory(doc).periodHistory), 'a stale cache is still served while refreshing');
  ok(s.calls.open === 2, 'a stale cache starts one background refresh');
  ok(lines.every(line => Object.keys(line).join() === 'type,outcome,records'), 'fixed log fields only');

  // R3
  for (const mode of [{ fail: 'open' }, { fail: 'read' }, { hang: true }]) {
    const b = storeOf(ROWS, mode), log = [];
    const reader = Read.create({ env: ON, openStore: b.open, log: line => log.push(line) });
    const started = process.hrtime.bigint();
    const out = reader.withHistory(doc);
    ok(Number(process.hrtime.bigint() - started) / 1e6 < 50, JSON.stringify(mode) + ': attach does not wait');
    await settle(); await settle();
    const after = reader.withHistory(doc);
    const sameBody = view => view.meta === doc.meta && !('periodHistory' in view);
    ok(sameBody(out) && sameBody(after), JSON.stringify(mode) + ': served without history, the document otherwise exactly as is');
    ok(after.periodHistoryStatus && after.periodHistoryStatus.status === 'unavailable'
      && /^history-[a-z-]+$/.test(after.periodHistoryStatus.reason),
    'A3: ' + JSON.stringify(mode) + ': the failed read is stated by a fixed code, never silent');
    ok(!log.join('').includes('PRIVATE'), JSON.stringify(mode) + ': no driver text logged');
  }
  // A later failed refresh keeps the last good records AND states the failure; the next good read clears it.
  {
    let behaviour = null, t = 0;
    const inner = storeOf(ROWS);
    const open = async () => { if (behaviour === 'fail') { const e = new Error('PRIVATE-DRIVER-TEXT'); e.code = 'history-io-failed'; throw e; } return inner.open(); };
    const reader = Read.create({ env: ON, openStore: open, clock: () => t, log: () => {}, gate: SessionGate.create() });
    reader.withHistory(doc); await settle(); await settle();
    const good = reader.withHistory(doc);
    ok(good.periodHistory.length === 2 && !('periodHistoryStatus' in good), 'refresh case: a good read serves its records with no status');
    behaviour = 'fail'; t += Read.REFRESH_MS;
    reader.withHistory(doc); await settle(); await settle();
    const stale = reader.withHistory(doc);
    ok(stale.periodHistory.length === 2 && stale.periodHistoryStatus?.status === 'unavailable' && stale.periodHistoryStatus.reason === 'history-io-failed'
      && !JSON.stringify(stale).includes('PRIVATE'),
    'refresh case: a later failed refresh keeps the last good records and states the failure by its fixed code');
    behaviour = null; t += Read.REFRESH_MS;
    reader.withHistory(doc); await settle(); await settle();
    const recovered = reader.withHistory(doc);
    ok(recovered.periodHistory.length === 2 && !('periodHistoryStatus' in recovered), 'refresh case: the next good read clears the status');
  }
  // On failure the only keys the served document gains are the status (nothing else leaks onto it).
  {
    const failing = Read.create({ env: ON, openStore: storeOf(ROWS, { fail: 'open' }).open, log: () => {}, gate: SessionGate.create() });
    failing.withHistory(doc); await settle(); await settle();
    ok(Object.keys(failing.withHistory(doc)).sort().join() === 'meta,periodHistoryStatus', 'a failed read adds exactly one key to the served document: periodHistoryStatus');
  }
  const throwing = Read.create({ env: ON, openStore: () => { throw new Error('PRIVATE'); }, log: () => {} });
  const thrown = throwing.withHistory(doc);
  ok(thrown.meta === doc.meta && !('periodHistory' in thrown) && thrown.periodHistoryStatus.status === 'unavailable',
    'a throwing opener never throws and reads as unavailable');
  ok(Read.create({ env: ON, openStore: storeOf(ROWS).open, log: () => {} }).withHistory(null) === null, 'a non-object passes through');

  console.log('PASS period-history read side: ' + checks + ' checks');
  process.exit(0);
})().catch(error => { console.error(error); process.exit(1); });
