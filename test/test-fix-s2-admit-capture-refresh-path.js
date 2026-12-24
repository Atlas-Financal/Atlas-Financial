'use strict';
// LANE-S2 (SAVE1 finding S2, test only). Names the caller of admitCapture.
//
// On seal 1, scripts/server-live-refresh.js offers a refresh to period-history
// capture (periodCapture.offer) only when ALL of these hold:
//   - the reading is a complete display (completeDisplay),
//   - the check's household equals the job's household,
//   - observations.admitCapture(context, day, household, checkedAt, fetchedAt):
//     refuses checkedAt !== fetchedAt, and on the same day refuses a capture
//     older than the newest one already admitted for the same context+account.
// No test under test/ named admitCapture; SAVE1 section C only called it alone.
// This test drives the REAL server entry (Refresh.serve, provider read in a
// real worker, loopback provider fake) and counts offers at the module
// boundary (Capture.create is replaced; no archive is opened).
//
// Cases: (1) a first complete reading is offered; (2) an older same-day reading
// for the same context+account is NOT offered (later and equal ones are);
// (3) checkedAt !== fetchedAt is NOT offered; (4) an incomplete display, or a
// different household, is NOT offered; (5) the retained-picture offer on the
// next line is a separate call, not gated by admitCapture: it is made for the
// same publication whether or not the period capture was offered.
//
// Hand values come from the rule text above (offer counts of 0 or 1 per read),
// never from the function under test. Invented household only
// (test/fixtures/budget-surface-data.js). No data.json, credential, provider
// write or network beyond the loopback fake.
// `node test/test-fix-s2-admit-capture-refresh-path.js`
const assert = require('node:assert/strict');
const threads = require('node:worker_threads');
const Fixture = require('./fixtures/budget-surface-data');
const helpers = require('./test-server-observation-memory');
const Capture = require('../scripts/period-history-refresh-capture');
const RetainedPictures = require('../scripts/retained-picture-store');

// Every period-capture offer, counted at the module boundary.
const offers = [];
Capture.create = () => Object.freeze({ offer(input) { offers.push(input); return 'counted'; } });
// Every retained-picture offer (case 5), counted at the module boundary. The
// real store is created and its other methods are untouched; only offer() is
// wrapped, and it still calls the real one.
const retainedOffers = [];
const realRetainedCreate = RetainedPictures.create;
RetainedPictures.create = (...args) => {
  const store = realRetainedCreate(...args);
  return Object.freeze({ ...store, offer: (...a) => { retainedOffers.push(a.length); return store.offer(...a); } });
};
// The worker's two answers the provider cannot make disagree with each other
// on their own (household identity, and the check's fetch time versus the
// evidence's) are rewritten at the Worker boundary, only when asked. Everything
// else the server receives is the real worker's message.
const tamper = { household: null, evidenceFetchedAt: null };
const RealWorker = threads.Worker;
threads.Worker = class extends RealWorker {
  on(event, handler) {
    if (event !== 'message') return super.on(event, handler);
    return super.on(event, message => {
      if (message?.type === 'household-identity' && tamper.household) message = { ...message, accountId: tamper.household };
      else if (message?.check?.evidence?.payload && tamper.evidenceFetchedAt) {
        message = { ...message, check: { ...message.check, evidence: { ...message.check.evidence,
          payload: { ...message.check.evidence.payload, fetchedAt: tamper.evidenceFetchedAt } } } };
      }
      return handler(message);
    });
  }
};

let checks = 0;
const eq = (actual, expected, label) => { assert.deepStrictEqual(actual, expected, label); checks++; console.log('  PASS  ' + label); };
const quiet = async fn => { const e = console.error, l = console.log; console.error = console.log = () => {};
  try { return await fn(); } finally { console.error = e; console.log = l; } };
const freshProcess = () => {
  for (const key of Object.keys(require.cache)) {
    if (/server-(live-refresh|observation-memory)\.js$/.test(key)) delete require.cache[key];
  }
  return require('../scripts/server-live-refresh');
};
const ROW = 92006; // an invented posted grocery row (see test-one-odd-row-no-blank.js)
const answer = edit => {
  const p = { ...Fixture.payload(), tags: [] };
  if (edit) edit(p.transactions.find(tx => tx.id === ROW));
  return p;
};
// Same invented day (2026-08-20), three instants (18:00 is when the fixture's balances are dated).
const T_FIRST = helpers.CLOCK; // 18:00Z
const T_MID = '2026-08-20T19:00:00.000Z';
const T_LATER = '2026-08-20T20:00:00.000Z';

(async () => {
  const mock = await helpers.provider({ accountId: 501 });
  const baseEnv = helpers.environment(mock.base);
  const realNow = Date.now;
  // One read of the real server entry at an invented instant. forceRefresh asks
  // the provider again (the refresh path), never a replay.
  const read = async (Refresh, payload, at, options = {}) => {
    mock.payload(payload);
    Date.now = () => Date.parse(at);
    let check = null;
    const before = offers.length, beforeRetained = retainedOffers.length;
    const data = await quiet(() => Refresh.serve(Fixture.canonical(), { ...baseEnv, ATLAS_LIVE_OVERLAY_NOW: at },
      { forceRefresh: true, ...options, onCheck(value) { check = value; } }));
    return { data, check, offered: offers.length - before, retained: retainedOffers.length - beforeRetained };
  };
  const check = (r, label) => {
    eq([r.check?.source, r.check?.qualified], ['provider', true], label + ': a qualified provider read (the refresh path ran)');
  };
  try {
    console.log('1. A first complete capture is offered');
    {
      const R = freshProcess();
      const a = await read(R, answer(), T_FIRST);
      check(a, 'first');
      eq(a.check.checkedAt, T_FIRST, 'first: checked at the invented instant');
      eq(a.data.liveOverlay.currentPeriodActuals.transactionCoverage, 'complete', 'first: the display is complete');
      eq(a.offered, 1, 'first complete reading: offered to period capture exactly once');
      eq(offers.at(-1).day, '2026-08-20', 'first: the offer carries the household day');
      eq(a.retained, 1, 'first: the retained-picture offer is also made');
    }

    console.log('2. An older same-day capture for the same context and account is NOT offered');
    {
      // The fixture's cash balances are dated 18:00, so 18:00 is the earliest
      // instant that qualifies; the "newest" admitted readings are later.
      const R = freshProcess();
      const first = await read(R, answer(), T_MID);
      eq(first.offered, 1, 'older case: the reading at 19:00 is offered');
      const older = await read(R, answer(), T_FIRST);
      eq(older.check?.source, 'provider', 'older: the provider was asked again (the refresh path ran)');
      eq(older.check.checkedAt, T_FIRST, 'older: this read is checked at 18:00, earlier than the admitted 19:00');
      eq(older.offered, 0, 'older same-day reading (18:00 after 19:00): NOT offered to period capture');
      const equal = await read(R, answer(), T_MID);
      eq(equal.offered, 1, 'equal instant (19:00 again): offered (only an OLDER one is refused)');
      const later = await read(R, answer(), T_LATER);
      eq(later.offered, 1, 'later same-day reading (20:00): offered');
      const olderAgain = await read(R, answer(), T_MID);
      eq(olderAgain.offered, 0, 'older than the newest admitted (19:00 after 20:00): NOT offered');
      // A fresh process has no admitted capture: the 18:00 reading alone is a first capture.
      const fresh = await read(freshProcess(), answer(), T_FIRST);
      eq(fresh.offered, 1, 'older case control: on a fresh process the 18:00 reading is a first capture and is offered');
    }

    console.log('3. checkedAt !== fetchedAt is NOT offered');
    {
      const R = freshProcess();
      tamper.evidenceFetchedAt = '2026-08-20T17:59:59.000Z';
      let mismatched;
      try { mismatched = await read(R, answer(), T_FIRST); } finally { tamper.evidenceFetchedAt = null; }
      eq(mismatched.check?.checkedAt, T_FIRST, 'mismatch: the check is dated 18:00');
      eq(mismatched.offered, 0, 'checkedAt differs from fetchedAt: NOT offered to period capture');
      const agree = await read(R, answer(), T_FIRST);
      eq(agree.offered, 1, 'mismatch control: when the two dates agree the same reading is offered');
    }

    console.log('4. An incomplete display, or a different household, is NOT offered');
    {
      const incomplete = await read(freshProcess(), answer(tx => { tx.currency = 'usd'; }), T_FIRST);
      eq(incomplete.data.liveOverlay.currentPeriodActuals.transactionCoverage, 'incomplete', 'incomplete: the reading is not a complete one');
      eq(incomplete.offered, 0, 'incomplete display: NOT offered to period capture');
      const R = freshProcess();
      tamper.household = '777';
      let other;
      try { other = await read(R, answer(), T_FIRST); } finally { tamper.household = null; }
      eq(other.offered, 0, 'different household (the check names 501, the job was told 777): NOT offered to period capture');
      const same = await read(freshProcess(), answer(), T_FIRST);
      eq(same.offered, 1, 'household control: the same reading with agreeing households is offered');
    }

    console.log('5. The retained-picture offer on the next line is not gated by admitCapture');
    {
      // Today: retainedPictures.offer(env) is called for every publication of a
      // qualified reading, in the same branch, whether or not the period capture
      // was offered. This pins that behaviour; it does not endorse it.
      const R = freshProcess();
      const a = await read(R, answer(), T_FIRST);
      const newer = await read(R, answer(), T_MID);
      const refused = await read(R, answer(), T_FIRST);
      eq([a.offered, a.retained], [1, 1], 'retained: first reading: period capture offered, retained-picture offered');
      // An older reading is refused UPSTREAM of this branch (olderThanRetainedEvidence, so it is never published):
      // neither offer is made. It does not show the retained offer is ungated by admitCapture; the next two do.
      eq([newer.offered, newer.retained], [1, 1], 'retained: a newer reading: both offers made');
      eq([refused.offered, refused.retained], [0, 0], 'retained: an older reading never reaches the publish branch: neither offer is made');
      tamper.evidenceFetchedAt = '2026-08-20T19:59:59.000Z';
      let mismatched;
      try { mismatched = await read(R, answer(), T_LATER); } finally { tamper.evidenceFetchedAt = null; }
      eq([mismatched.offered, mismatched.retained], [0, 1], 'retained: checkedAt/fetchedAt mismatch refused: retained-picture offer STILL made');
      tamper.household = '777';
      let other;
      try { other = await read(freshProcess(), answer(), T_FIRST); } finally { tamper.household = null; }
      eq([other.offered, other.retained], [0, 1], 'retained: household mismatch refused: retained-picture offer STILL made');
    }
  } finally {
    Date.now = realNow;
    await mock.close();
  }
  console.log(`\n${checks} checks passed`);
  process.exit(0);
})().catch(error => { console.error(error); process.exit(1); });
