'use strict';
// #2242 diagnostic-only proof: monotonic boot-relative integer-ms timings and closed result codes
// separating ready wait, store/session read, restore validation, identity-confirmation ordering,
// and the first non-empty server slot. Invented fixtures only; no real DB, network, or credentials.
const assert = require('node:assert/strict');
const path = require('node:path');
const test = require('node:test');
const Fixture = require('./fixtures/budget-surface-data');
const Memory = require('../scripts/server-observation-memory');
const Pg = require('../scripts/private-period-history-postgres');
const Pictures = require('../scripts/retained-picture-store');
const SessionGate = require('../scripts/period-history-session-gate');
const { provider, environment, CLOCK, until } = require('./test-server-observation-memory');
const { providerPayload } = require('./ledger-simulator/early-employer-picture');

const FLAG = Pictures.FLAG;
const URL_ENV = Pictures.URL_ENV;
const DIAG_ENV = Pictures.DIAGNOSTIC_ENV;
const CANARY = 'Zqdiagcanaryx';
const ENV_BASE = { [FLAG]: 'on', [URL_ENV]: 'postgresql://invented:' + CANARY + '@db.invalid/neondb' };
const CONTEXT = { accountMap: { invented: true }, categoryMapping: [] };
const OTHER_CONTEXT = { accountMap: { invented: 'other' }, categoryMapping: [] };
const SLOW_WORKER = path.join(__dirname, 'fixtures', 'slow-retained-picture-validation-worker.js');
const MISSING_WORKER = path.join(__dirname, 'fixtures', 'does-not-exist-worker.js');

const evidence = { schema: Memory.SCHEMA, payload: { ...Fixture.payload(), tags: [] } };
const goodAt = evidence.payload.fetchedAt;
const complete = () => Fixture.served();
const display = (data, accountId = '731001', context = CONTEXT) => ({
  context, householdAccountId: accountId, lastBudgetAccountId: accountId,
  credentialSource: 'env', checkedAt: goodAt, data,
});

function encodedValidRow(context = CONTEXT, accountId = '731001') {
  const obs = Memory.create();
  obs.publish('k', evidence, display(complete(), accountId, context));
  return { checkedAt: goodAt, record: Pictures.encode(obs.exportClear()) };
}

function encodedRenderInvalidRow() {
  // Shape-valid atlas-retained-picture/v1 envelope with live source and required top-level keys,
  // but an invalid calendar date so projectable() rejects it.
  const valid = JSON.parse(encodedValidRow().record);
  valid.picture.data.meta.asOf = '2026-02-30';
  return { checkedAt: goodAt, record: JSON.stringify(valid) };
}

function fakeDatabase(row = null) {
  const db = { row, reads: 0, opens: 0 };
  db.open = async () => {
    db.opens++;
    return {
      readPicture: async () => { db.reads++; return db.row ? db.row.record : null; },
      writePicture: async ({ checkedAt, record }) => { db.row = { checkedAt, record }; return 'written'; },
      retire: async () => {},
    };
  };
  return db;
}

const ALLOWED_KEYS = new Set([
  'type', 'outcome', 'validationMs', 'fromBootMs', 'sessionWaitMs', 'dbReadMs',
  'workerStartupMs', 'parseStructureMs', 'forecastProjectMs', 'attestState', 'readyWaitMs',
  'slot', 'reason', 'existingReason', 'restoreState', 'slotMilestone',
]);

function assertMonotonicAndClosed(records, forbiddenSubstrings = []) {
  let prevBootMs = -1;
  for (const rec of records) {
    for (const key of Object.keys(rec)) {
      assert.ok(ALLOWED_KEYS.has(key), 'unexpected log key: ' + key);
      if (key.endsWith('Ms')) {
        assert.ok(Number.isInteger(rec[key]) && rec[key] >= 0, 'expected non-negative integer for ' + key + ', got ' + rec[key]);
      }
    }
    if (Object.hasOwn(rec, 'fromBootMs')) {
      assert.ok(rec.fromBootMs >= prevBootMs, `fromBootMs went backwards: ${rec.fromBootMs} < ${prevBootMs}`);
      prevBootMs = rec.fromBootMs;
    }
    if (rec.type === 'retained-picture-ready') {
      assert.ok(Pictures.READY_OUTCOMES.includes(rec.outcome), 'closed ready outcome: ' + rec.outcome);
    }
    if (Object.hasOwn(rec, 'attestState')) {
      assert.ok(Pictures.ATTEST_STATES.includes(rec.attestState), 'closed attestState: ' + rec.attestState);
    }
    if (Object.hasOwn(rec, 'restoreState')) {
      assert.ok(Pictures.RESTORE_STATES.includes(rec.restoreState), 'closed restoreState: ' + rec.restoreState);
    }
    if (Object.hasOwn(rec, 'slotMilestone')) {
      const Refresh = require('../scripts/server-live-refresh');
      assert.ok(Refresh.PAGE_SLOT_MILESTONES.includes(rec.slotMilestone), 'closed slotMilestone: ' + rec.slotMilestone);
    }
    const raw = JSON.stringify(rec);
    for (const secret of forbiddenSubstrings) {
      assert.ok(!raw.includes(secret), 'log line leaked forbidden token: ' + secret);
    }
  }
}

// Acceptance 3: worker result, error, and timeout are byte-identical with timing added,
// apart from the optional diagnostic fields.
test('A3 worker result, error and timeout are byte-identical with diagnostics on vs off', async () => {
  const validRow = encodedValidRow();
  const validPicture = JSON.parse(validRow.record).picture;
  const renderInvalidRow = encodedRenderInvalidRow();
  const corruptText = '{"schema":"atlas-retained-picture/v1","source":"live","picture":{"bad":true}}';

  async function runPair(operation, input, waitMs, workerFile) {
    let reportOff = null, reportOn = null, timing = null;
    const resOff = await Pictures.validateOffThread(operation, input, r => { reportOff = r; }, waitMs, workerFile, null);
    const resOn = await Pictures.validateOffThread(operation, input, r => { reportOn = r; }, waitMs, workerFile, t => { timing = t; });
    assert.equal(JSON.stringify(resOn), JSON.stringify(resOff), `result mismatch for ${operation}`);
    assert.equal(reportOn, reportOff, `report mismatch for ${operation}`);
    return { resOn, reportOn, timing };
  }

  // 1. Valid decode
  const validDec = await runPair('decode', validRow.record, Pictures.RESTORE_VALIDATION_WAIT_MS);
  assert.ok(validDec.resOn && validDec.resOn.checkedAt === goodAt);
  assert.equal(validDec.reportOn, null);
  assert.ok(Number.isInteger(validDec.timing.workerStartupMs) && validDec.timing.workerStartupMs >= 0);
  assert.ok(Number.isInteger(validDec.timing.parseStructureMs) && validDec.timing.parseStructureMs >= 0);
  assert.ok(Number.isInteger(validDec.timing.forecastProjectMs) && validDec.timing.forecastProjectMs >= 0);

  // 2. Valid encode
  const validEnc = await runPair('encode', validPicture, Pictures.VALIDATION_WAIT_MS);
  assert.equal(typeof validEnc.resOn, 'string');
  assert.equal(validEnc.reportOn, null);
  assert.ok(Number.isInteger(validEnc.timing.workerStartupMs) && validEnc.timing.workerStartupMs >= 0);
  assert.ok(Number.isInteger(validEnc.timing.parseStructureMs) && validEnc.timing.parseStructureMs >= 0);
  assert.ok(Number.isInteger(validEnc.timing.forecastProjectMs) && validEnc.timing.forecastProjectMs >= 0);

  // 3. Render-invalid decode (reaches projectable and fails)
  const invalidDec = await runPair('decode', renderInvalidRow.record, Pictures.RESTORE_VALIDATION_WAIT_MS);
  assert.equal(invalidDec.resOn, null);
  assert.equal(invalidDec.reportOn, null);
  assert.ok(Number.isInteger(invalidDec.timing.parseStructureMs) && invalidDec.timing.parseStructureMs >= 0);
  assert.ok(Number.isInteger(invalidDec.timing.forecastProjectMs) && invalidDec.timing.forecastProjectMs >= 0);

  // 4. Structurally corrupt decode (fails before projectable)
  const corruptDec = await runPair('decode', corruptText, Pictures.RESTORE_VALIDATION_WAIT_MS);
  assert.equal(corruptDec.resOn, null);
  assert.equal(corruptDec.reportOn, null);
  assert.ok(Number.isInteger(corruptDec.timing.parseStructureMs) && corruptDec.timing.parseStructureMs >= 0);
  assert.equal(Object.hasOwn(corruptDec.timing, 'forecastProjectMs'), false);

  // 5. Worker error (missing worker file)
  const errRun = await runPair('decode', validRow.record, Pictures.RESTORE_VALIDATION_WAIT_MS, MISSING_WORKER);
  assert.equal(errRun.resOn, null);
  assert.equal(errRun.reportOn, 'unavailable');

  // 6. Worker timeout (slow worker with short deadline)
  const timeoutRun = await runPair('decode', validRow.record, 50, SLOW_WORKER);
  assert.equal(timeoutRun.resOn, null);
  assert.equal(timeoutRun.reportOn, 'timeout');
});

// Acceptance 1 & 2 (store seam): identical identity decisions with diagnostics on vs off across
// slow restore, missing saved row, wrong context, and render-invalid row; monotonic integers and closed codes.
test('A1+A2 store seam: identical identity decisions on vs off + monotonic integers and closed codes', async () => {
  async function runScenario(name, diagnostics) {
    const lines = [];
    const env = { ...ENV_BASE, [DIAG_ENV]: diagnostics ? 'on' : 'off' };
    const observations = Memory.create();
    const gate = SessionGate.create();
    let db;
    let storeOpts = {};
    if (name === 'slow-restore') {
      db = fakeDatabase(encodedValidRow());
      storeOpts = { restoreWaitMs: 30, validationWorker: SLOW_WORKER };
    } else if (name === 'missing-row') {
      db = fakeDatabase(null);
    } else if (name === 'wrong-context') {
      db = fakeDatabase(encodedValidRow(OTHER_CONTEXT));
    } else if (name === 'wrong-household') {
      db = fakeDatabase(encodedValidRow(CONTEXT, '731001'));
    } else if (name === 'render-invalid') {
      db = fakeDatabase(encodedRenderInvalidRow());
    }
    const store = Pictures.create({
      env, observations, open: db.open, gate, diagnostics,
      log: line => lines.push(JSON.parse(line)),
      ...storeOpts,
    });

    await store.ready(env, CONTEXT);
    if (name === 'slow-restore') {
      // Attestation arrives while slow worker is still validating (stashed-pending-restore -> stashed-applied).
      store.attestRestore(CONTEXT, '731001', () => true);
      // Until the store says how the restore ended, however slow the machine is; its own validation limit bounds that.
      while (!lines.some(line => line.type === 'retained-picture')) {
        await new Promise(resolve => setTimeout(resolve, 20));
      }
    } else if (name === 'wrong-household') {
      store.attestRestore(CONTEXT, '990001', () => true);
    } else {
      store.attestRestore(CONTEXT, '731001', () => true);
    }

    return {
      holdsPicture: observations.holdsPicture(),
      clearDisplay: observations.readClearDisplay(CONTEXT),
      exported: observations.exportClear(),
      lines,
    };
  }

  for (const scenario of ['slow-restore', 'missing-row', 'wrong-context', 'wrong-household', 'render-invalid']) {
    const off = await runScenario(scenario, false);
    const on = await runScenario(scenario, true);
    assert.equal(on.holdsPicture, off.holdsPicture, `${scenario}: holdsPicture differs`);
    assert.deepEqual(on.clearDisplay, off.clearDisplay, `${scenario}: clearDisplay differs`);
    assert.deepEqual(on.exported, off.exported, `${scenario}: exported differs`);

    // Verify off mode emits no new diagnostic records or fields.
    assert.ok(off.lines.every(l => l.type === 'retained-picture' && !Object.hasOwn(l, 'fromBootMs') && !Object.hasOwn(l, 'attestState')));

    // Verify on mode fields are monotonic integers, closed codes, and free of sensitive data.
    assertMonotonicAndClosed(on.lines, [CANARY, goodAt, 'postgresql://', '731001', '990001']);
    assert.ok(on.lines.some(l => l.type === 'retained-picture-ready'), `${scenario}: ready record emitted`);

    if (scenario === 'slow-restore') {
      assert.equal(on.holdsPicture, true);
      assert.equal(on.clearDisplay.checkedAt, goodAt);
      const readyLine = on.lines.find(l => l.type === 'retained-picture-ready');
      assert.equal(readyLine.outcome, 'timed-out');
      const attestLine = on.lines.find(l => l.type === 'retained-picture-attest');
      assert.equal(attestLine.attestState, 'stashed-pending-restore');
      const restoredLine = on.lines.find(l => l.type === 'retained-picture' && l.outcome === 'restored');
      assert.equal(restoredLine.attestState, 'stashed-applied');
      assert.ok(Number.isInteger(restoredLine.sessionWaitMs) && Number.isInteger(restoredLine.dbReadMs));
    } else if (scenario === 'missing-row') {
      assert.equal(on.holdsPicture, false);
      const line = on.lines.find(l => l.type === 'retained-picture' && l.outcome === 'none-saved');
      assert.ok(line && Number.isInteger(line.sessionWaitMs) && Number.isInteger(line.dbReadMs));
    } else if (scenario === 'wrong-context') {
      assert.equal(on.holdsPicture, false);
      const line = on.lines.find(l => l.type === 'retained-picture' && l.outcome === 'ignored-identity');
      assert.equal(line.attestState, 'ignored-identity');
    } else if (scenario === 'wrong-household') {
      assert.equal(on.holdsPicture, false);
      const attestLine = on.lines.find(l => l.type === 'retained-picture-attest');
      assert.equal(attestLine.attestState, 'rejected-identity');
    } else if (scenario === 'render-invalid') {
      assert.equal(on.holdsPicture, false);
      const line = on.lines.find(l => l.type === 'retained-picture' && l.outcome === 'ignored-unreadable');
      assert.ok(line && Number.isInteger(line.parseStructureMs) && Number.isInteger(line.forecastProjectMs));
    }
  }
});

// Acceptance 1 & 2 (full servePage / server-live-refresh path): identical served output with diagnostics
// on vs off, and first non-empty server slot separation.
test('A1+A2 servePage path: identical served output on vs off and first non-empty slot milestone', async () => {
  const refreshPath = require.resolve('../scripts/server-live-refresh');
  const fixturePath = require.resolve('./ledger-simulator/early-employer-picture');
  const savedRefresh = require.cache[refreshPath];
  const savedClock = Date.now;
  const savedOpen = Pg.openRetainedPicturePostgres;
  const savedLog = console.log;

  const mock = await provider({ accountId: 731001 });
  const canonical = Fixture.canonical();
  canonical.debts.find(debt => debt.id === 'travelvisa').evidenceDate = Fixture.AS_OF;
  canonical.plan.income = canonical.plan.income.filter(row => row.id === 'payroll');
  Date.now = () => Date.parse(CLOCK);
  mock.payload(providerPayload(false));

  const baseEnv = {
    ...environment(mock.base),
    ATLAS_INVENTED_EARLY_EMPLOYER: '1',
    NODE_OPTIONS: '--require "' + fixturePath.replace(/\\/g, '/') + '"',
    [FLAG]: 'on',
    [URL_ENV]: 'postgresql://invented:' + CANARY + '@db.invalid/neondb',
  };

  const database = { row: null };
  Pg.openRetainedPicturePostgres = async () => ({
    readPicture: async () => database.row ? database.row.record : null,
    writePicture: async ({ checkedAt, record }) => { database.row = { checkedAt, record }; return 'written'; },
    retire: async () => {},
  });
  const freshController = () => { delete require.cache[refreshPath]; return require(refreshPath); };

  try {
    // Seed a valid saved row via the real refresh controller.
    const seeder = freshController();
    await seeder.serve(canonical, { ...baseEnv, [DIAG_ENV]: 'off' }, { forceRefresh: true });
    await until(() => database.row !== null, 'saved row seeded');
    const validSaved = database.row;

    async function runServePageBoot(row, diagnosticsOn, accountId = 731001) {
      database.row = row;
      mock.account(accountId);
      mock.hold('/v2/plaid_accounts');
      const captured = [];
      console.log = (...args) => {
        if (typeof args[0] === 'string' && args[0].startsWith('{')) {
          try {
            const parsed = JSON.parse(args[0]);
            if (parsed.type?.startsWith('retained-picture') || parsed.type === 'live-refresh-page-slot') {
              captured.push(parsed);
            }
          } catch (_) { /* ignore */ }
        }
      };
      const env = { ...baseEnv, [DIAG_ENV]: diagnosticsOn ? 'on' : 'off' };
      const controller = freshController();
      try {
        // Cold open before /v2/me confirms: empty slot.
        const coldPath = [];
        const coldPage = await controller.servePage(canonical, env, {
          browserPage: true, preferObservation: true, browserActor: 'invented-session',
          onServedPath: p => coldPath.push(p),
        });
        // Trigger boot warm-up /v2/me.
        const calls = mock.calls.length;
        const warm = controller.serve(canonical, env, { preferObservation: true }).catch(() => {});
        await until(() => mock.calls.slice(calls).includes('/v2/me'), '/v2/me ran');

        let afterPage;
        const afterPath = [];
        if (row === validSaved && accountId === 731001) {
          await until(async () => {
            afterPath.length = 0;
            afterPage = await controller.servePage(canonical, env, {
              browserPage: true, preferObservation: true, refreshStatusOnly: true,
              browserActor: 'invented-session', onServedPath: p => afterPath.push(p),
            });
            return afterPath[0] === 'retained';
          }, 'retained slot served');
          // One more poll to confirm 'subsequent' milestone.
          await controller.servePage(canonical, env, {
            browserPage: true, preferObservation: true, refreshStatusOnly: true,
            browserActor: 'invented-session',
          });
        } else {
          await new Promise(resolve => setTimeout(resolve, 250));
          afterPage = await controller.servePage(canonical, env, {
            browserPage: true, preferObservation: true, refreshStatusOnly: true,
            browserActor: 'invented-session', onServedPath: p => afterPath.push(p),
          });
        }
        mock.release();
        await warm;
        return { coldPage, coldPath, afterPage, afterPath, captured };
      } finally {
        console.log = savedLog;
        mock.release();
      }
    }

    // 1. Valid saved row (same household): compare diagnostics ON vs OFF
    const validOff = await runServePageBoot(validSaved, false, 731001);
    const validOn = await runServePageBoot(validSaved, true, 731001);
    assert.deepEqual(validOn.coldPage, validOff.coldPage, 'cold shell output identical on vs off');
    assert.deepEqual(validOn.coldPath, validOff.coldPath);
    assert.deepEqual(validOn.afterPage, validOff.afterPage, 'restored page output identical on vs off');
    assert.deepEqual(validOn.afterPath, validOff.afterPath);

    assertMonotonicAndClosed(validOn.captured, [CANARY, 'postgresql://', '731001']);
    const slotLines = validOn.captured.filter(l => l.type === 'live-refresh-page-slot');
    assert.equal(slotLines[0].slot, 'none');
    assert.equal(slotLines[0].slotMilestone, 'before-first-non-empty');
    const firstNonEmpty = slotLines.find(l => l.slotMilestone === 'first-non-empty');
    assert.ok(firstNonEmpty && firstNonEmpty.slot !== 'none', 'first non-empty slot recorded');
    assert.equal(firstNonEmpty.restoreState, 'confirmed');
    assert.ok(slotLines.some(l => l.slotMilestone === 'subsequent'), 'subsequent slot milestone recorded');
    assert.equal(validOff.captured.filter(l => l.type === 'live-refresh-page-slot').every(l => !Object.hasOwn(l, 'fromBootMs')), true);

    // 2. Missing saved row: compare ON vs OFF
    const missingOff = await runServePageBoot(null, false, 731001);
    const missingOn = await runServePageBoot(null, true, 731001);
    assert.deepEqual(missingOn.afterPage, missingOff.afterPage, 'missing-row output identical on vs off');
    assert.deepEqual(missingOn.afterPath, missingOff.afterPath);
    assertMonotonicAndClosed(missingOn.captured, [CANARY, 'postgresql://', '731001']);

    // 3. Wrong household: compare ON vs OFF
    const wrongOff = await runServePageBoot(validSaved, false, 990000);
    const wrongOn = await runServePageBoot(validSaved, true, 990000);
    assert.deepEqual(wrongOn.afterPage, wrongOff.afterPage, 'wrong-household output identical on vs off');
    assert.deepEqual(wrongOn.afterPath, wrongOff.afterPath);
    assertMonotonicAndClosed(wrongOn.captured, [CANARY, 'postgresql://', '990000']);

    // 4. Render-invalid row: compare ON vs OFF
    const badRow = encodedRenderInvalidRow();
    const badOff = await runServePageBoot(badRow, false, 731001);
    const badOn = await runServePageBoot(badRow, true, 731001);
    assert.deepEqual(badOn.afterPage, badOff.afterPage, 'render-invalid output identical on vs off');
    assert.deepEqual(badOn.afterPath, badOff.afterPath);
    assertMonotonicAndClosed(badOn.captured, [CANARY, 'postgresql://', '731001']);
  } finally {
    console.log = savedLog;
    Date.now = savedClock;
    Pg.openRetainedPicturePostgres = savedOpen;
    if (savedRefresh) require.cache[refreshPath] = savedRefresh;
    else delete require.cache[refreshPath];
    await mock.close();
  }
});
