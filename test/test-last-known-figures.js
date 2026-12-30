'use strict';
// A refresh with nothing new worked a whole recommendation out on the server's own thread, for figures only a lost purchase reads.
// Counted here through the real refresh: none now. And the answer a lost purchase gets is the one it got when every reading worked
// its figures out at once: compared with exactly that rule over many random histories. Invented figures only.
const assert = require('node:assert/strict');
const path = require('node:path');
const Known = require('../scripts/last-known-figures');

function rng(seed) { let a = seed; return () => { a = (a * 1103515245 + 12345) % 2147483648; return a / 2147483648; }; }
let asked = 0, saved = 0;
for (let seed = 1; seed <= 400; seed++) {
  const r = rng(seed), counted = { now: 0 };
  const figuresOf = question => (question.gone ? { surplus: null, spent: null } : { surplus: question.surplus, spent: question.rows.at(-1) });
  const known = Known.create(question => { counted.now++; return figuresOf(question); });
  let atOnce = null, wholeWay = 0, shown = null;
  const note = (entry, prepared, onlyIfNone) => {
    if (onlyIfNone && atOnce) return;
    wholeWay++;
    const figures = figuresOf(entry.question);
    if (Number.isFinite(figures.surplus) && Number.isFinite(figures.spent)) atOnce = { ...entry.about, ...figures };
  };
  for (let i = 0; i < 40; i++) {
    const step = r();
    if (step < 0.05) { known.clear(); atOnce = null; if (r() < 0.5) shown = null; }
    else if (step < 0.2) { asked++; assert.deepEqual(known.read(), atOnce, 'seed ' + seed + ' step ' + i); }
    else {
      const entry = { about: { period: i % 5, at: i }, question: { gone: r() < 0.6, surplus: r() < 0.2 ? null : i * 10 + 0.5, rows: [i, undefined, r()], day: undefined } };
      if (shown) { note(shown, null, true); known.note(shown, shown.about, shown.question, null, true); }
      const prepared = r() < 0.3 ? figuresOf(entry.question) : null;
      note(entry, prepared); known.note(entry, entry.about, entry.question, prepared);
      // What is shown next may be another picture than the last one noted (after a restart).
      shown = r() < 0.8 ? entry : { about: { period: 9, at: -i }, question: { gone: r() < 0.5, surplus: -i, rows: [r()] } };
    }
  }
  assert.deepEqual(known.read(), atOnce, 'seed ' + seed + ' at the end');
  saved += wholeWay - counted.now;
}
assert.ok(asked > 1000 && saved > 3000, `${asked} questions asked, ${saved} recommendations not made`);

// Many refreshes with nothing new in a row keep a few questions, not a picture each.
{
  let made = 0;
  const known = Known.create(() => { made++; return { surplus: 5, spent: 1 }; });
  for (let i = 0; i < Known.MAX_WAITING; i++) known.note({}, { at: i }, { i }, null);
  assert.equal(made, 0);
  for (let i = 0; i < 3 * Known.MAX_WAITING; i++) known.note({}, { at: i }, { i }, null);
  assert.ok(made >= 2 && made <= 4, 'about one in ' + Known.MAX_WAITING + ' is worked out: ' + made);
  assert.deepEqual(known.read(), { at: 3 * Known.MAX_WAITING - 1, surplus: 5, spent: 1 });
}

process.env.REFRESH_HOUSEHOLD_START = '2026-09-18';
const root = path.join(__dirname, '..');
const H = require('./lib/refresh-household/house'), G = require('./lib/refresh-household/gen');
const driver = require('./lib/refresh-household/driver')(root, { identity: H.identity });
driver.setMap(H.accountMap);
(async () => {
  await driver.ready;
  const own = driver.F.recommend;
  let count = 0;
  driver.F.recommend = function (...args) { count++; return own.apply(this, args); };
  const rows = G.generate(1, { mode: 'clean', buys: 1 }).events.flatMap(event => event.rows), day = '2026-10-27';
  const at = hour => G.at(H.day(day), hour), session = driver.session();
  const refresh = async (hour, ledger, synced) => {
    count = 0;
    const got = await session.refresh(H.canonical(), H.iso(at(hour)), H.snapshot(ledger, at(synced)), 'ok', false);
    assert.equal(got.data.liveOverlay.applied, true, 'a live reading: ' + got.data.liveOverlay.reason);
    return { count, data: got.data, unchanged: got.logs.some(line => /"live-refresh-stages"/.test(line) && /"normalizeMs":null/.test(line)) };
  };
  // The first reading of a process loads modules, which reads as a changed program.
  await driver.session().refresh(H.canonical(), H.iso(at(11.1)), H.snapshot(rows, at(11)), 'ok', false);
  await refresh(11.2, rows, 11);
  await refresh(11.4, rows, 11);
  const same = await refresh(11.6, rows, 11);
  assert.equal(same.unchanged, true, 'nothing new');
  assert.equal(same.count, 0, 'a refresh with nothing new makes no recommendation');
  const more = rows.concat({ id: 9990001, acct: 'chequing-b', date: day, cents: 4321, cat: 'Groceries', payee: 'Invented new shop', from: 0 });
  const changed = await refresh(12, more, 11.9);
  assert.equal(changed.unchanged, false);
  assert.equal(changed.count, 1, 'a new purchase makes the one its own answer needs');
  driver.close();
  console.log('  PASS  A refresh with nothing new makes no recommendation, and a lost purchase still gets the last known figures ('
    + asked + ' questions over 400 invented histories, ' + saved + ' recommendations not made)');
  process.exit(0);
})().catch(error => { console.error(error); process.exit(1); });
