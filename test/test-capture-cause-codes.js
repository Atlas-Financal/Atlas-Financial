'use strict';
// A reading the save refuses has its own returned code; every other failure of
// the calculation keeps the one other files compare. The log names the stage,
// the statement, the kind of error and the cause, each a fixed word. No text of
// the caught error, and no household content, may reach the log. Invented data
// only.
const test = require('node:test');
const assert = require('node:assert/strict');
const Forecast = require('../public/forecast');
const Live = require('../scripts/live-plan');
const Observer = require('../scripts/provider-observe');
const Operating = require('../scripts/operating-answer');
const History = require('../scripts/private-period-history');
const { START, NEXT, input } = require('./fixtures/private-period-history-input');

const CRASHED = 'history-forecast-capture-failed', REFUSED = 'history-reading-refused';
const PRIVATE = 'Invented Market 12.34 on 2030-02-01 to 7000001';
function attempt(kind, change = () => {}) {
  const { capturedAt, kind: ignored, periodStart, ...raw } = input({ day: NEXT, periodStart: START, income: true });
  // The plan was opened on the period's first day; the reading is a later one.
  raw.data.meta.asOf = raw.data.plan.opening.asOf = START;
  for (const row of raw.data.plan.startingCash.breakdown) row.evidenceDate = START;
  change(raw);
  const lines = [], real = console.error;
  console.error = (...parts) => lines.push(parts.join(' '));
  let code = null;
  try {
    const now = () => new Date(capturedAt);
    if (kind === 'closing') History.captureClosing(raw, { now }); else History.capture({ ...raw, kind }, { now });
  } catch (error) { code = error.code; } finally { console.error = real; }
  return { code, causes: lines.filter(line => line.includes('period-history-capture-cause')) };
}
const line = (stage, statement, kind, cause) => JSON.stringify({ type: 'period-history-capture-cause', stage, statement, kind, cause });
// A close judges its reading first to name the period, so its first refusal comes from that stage.
const stageOf = kind => kind === 'closing' ? 'closing-period' : kind;
function causeIs(returned, statement, errorKind, cause, change) {
  for (const kind of ['closing', 'original']) {
    assert.deepEqual(attempt(kind, change), { code: returned, causes: [line(stageOf(kind), statement, errorKind, cause)] }, kind + ', ' + cause);
  }
}
const accounts = edit => raw => { raw.payload.accounts = raw.payload.accounts.map((row, i) => i === 0 ? edit(row) : row).filter(Boolean); };
const dated = day => row => ({ ...row, balance_as_of: day, updated_at: day, balance_last_update: day });

test('the balances of the reading: each refusal has its own word', () => {
  causeIs(REFUSED, 'reading', 'refusal', 'stale-live-cash-evidence', raw => { raw.payload.accounts = raw.payload.accounts.map(dated('2030-02-12T18:00:00Z')); });
  causeIs(REFUSED, 'reading', 'refusal', 'missing-live-cash-evidence', accounts(() => null));
  causeIs(REFUSED, 'reading', 'refusal', 'unknown-live-cash-evidence', accounts(({ balance_as_of, updated_at, balance_last_update, ...row }) => row));
});

test('a bank still dated the day before stops the opening baseline only', () => {
  const yesterday = raw => { raw.payload.accounts = raw.payload.accounts.map(dated('2030-02-15T06:30:00Z')); };
  assert.deepEqual(attempt('original', yesterday), { code: REFUSED,
    causes: [line('original', 'reading', 'refusal', 'stale-live-cash-evidence')] });
  assert.deepEqual(attempt('closing', yesterday), { code: 'history-closing-date-invalid', causes: [] });
});

test('an account map that is not the live one', () => {
  causeIs(CRASHED, 'account-map', 'Error', 'unlisted', raw => { raw.accountMap.scope = 'fixture'; });
});

test('every other statement: its own words, and never the text of the error', () => {
  const live = text => Object.assign(new Error(text), { code: 'live-plan-failed' });
  const both = ['closing-period', 'original'];
  for (const [owner, name, error, statement, errorKind, cause, stages, returned = CRASHED] of [
    [Live, 'fromObservation', live(PRIVATE), 'reading', 'Error', 'unlisted', both],
    [Live, 'fromObservation', new TypeError(PRIVATE), 'reading', 'TypeError', 'unlisted', both],
    [Live, 'fromObservation', null, 'reading', 'other', 'unlisted', both],
    [Live, 'fromObservation', live('stale-live-cash-evidence: ' + PRIVATE), 'reading', 'refusal', 'stale-live-cash-evidence', both, REFUSED],
    [Live, 'fromObservation', live('The overlay would leave the opening cash incomplete: ' + PRIVATE), 'reading', 'refusal', 'opening-cash-incomplete', both, REFUSED],
    [Live, 'fromObservation', new Error('observation-input-invalid'), 'reading', 'Error', 'observation-input-invalid', both],
    [Observer, 'normalizeLunchMoneyPayload', new Error(PRIVATE), 'payload', 'Error', 'unlisted', ['original', 'closing']],
    [Operating, 'asOfFrom', new Error(PRIVATE), 'financial-date', 'Error', 'unlisted', both],
    [Operating, 'recommendOpts', new SyntaxError(PRIVATE), 'forecast-options', 'SyntaxError', 'unlisted', ['original', 'closing']],
    [Forecast, 'recommend', new Error('stale-live-cash-evidence: ' + PRIVATE), 'forecast', 'Error', 'unlisted', ['original', 'closing']],
    [Forecast, 'recommend', new Error('The household cash-walk allowance is unavailable.'), 'forecast', 'Error', 'daily-allowance-unavailable', ['original', 'closing']],
    [Forecast, 'recommend', new Error('Invalid bill fundingAccount contract: ' + PRIVATE), 'forecast', 'Error', 'bill-funding-account-invalid', ['original', 'closing']],
  ]) {
    for (const stage of stages) {
      // Each owner is also used inside the reading and, for a close, by the first stage; only the capture's own call fails.
      const real = owner[name], read = Live.fromObservation;
      let reading = false, readings = 0;
      Live.fromObservation = (...args) => { readings++; reading = true; try { return read(...args); } finally { reading = false; } };
      owner[name] = (...args) => {
        if (reading || (stage === 'closing' && readings < 2 && owner !== Observer)) return real(...args);
        throw error;
      };
      let result;
      try { result = attempt(stage === 'original' ? 'original' : 'closing'); } finally { Live.fromObservation = read; owner[name] = real; }
      assert.deepEqual(result, { code: returned, causes: [line(stage, statement, errorKind, cause)] }, stage + ', ' + name + ': ' + cause);
    }
  }
});

test('a capture that is computed writes no cause', () => {
  for (const kind of ['closing', 'original']) assert.deepEqual(attempt(kind).causes, [], kind);
});
