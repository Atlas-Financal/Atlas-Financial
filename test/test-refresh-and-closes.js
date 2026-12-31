'use strict';
// Money through the real refresh path, reading after reading: what the page shows now and what each closed period shows.
// Every expected figure is hand arithmetic on invented rows (test/lib/refresh-household/cases.js).
const assert = require('node:assert/strict'), path = require('node:path'), { execFileSync } = require('node:child_process');
const root = path.join(__dirname, '..'), lib = path.join(__dirname, 'lib', 'refresh-household');
const { H, identity, play } = require('./lib/refresh-household/scenario'), cases = require('./lib/refresh-household/cases');
const pathEnv = process.env.PATH, home = process.env.HOME;
const driver = require('./lib/refresh-household/driver')(root, { identity });
driver.setMap(H.accountMap);

const row = (r, ...keys) => keys.map(k => r[k]);
function workers(name) {
  const text = execFileSync(process.execPath, ['--require', path.join(lib, 'preload.js'), path.join(lib, 'workers.js'), name],
    { env: { PATH: pathEnv, HOME: home, SIM_ROOT: root, SIM_IDENTITY: JSON.stringify(identity) }, encoding: 'utf8', timeout: 240000 });
  return JSON.parse(text.split('\n').find(line => line.startsWith('RESULT ')).slice(7));
}
const tests = {
  async 'a bill proved by its past payments is paid, the page stays current and its period closes'() {
    const r = await play(driver, cases.provedByHistory);
    assert.deepEqual(r.map(x => x.kept || x.blank), [null, null, null, null, null], 'no reading is kept or blank');
    // 2400 - 155 - 1300 - 1000 - 60 = -115
    assert.deepEqual([r[1].surplus, r[1].spent, r[1].bills.phone], [-115, 1000, 'paid']);
    assert.equal(r[2].close, 'appended', 'the close is saved');
    for (const x of r.slice(2)) assert.deepEqual(row(x.period('2026-10-02'), 'surplus', 'spent', 'saved'), [-115, 1000, true]);
  },
  async 'the same bill through real worker threads, running and just restarted'() {
    const kept = workers('provedByHistory');
    assert.deepEqual(kept.map(x => x.kept || x.blank), [null, null, null, null, null]);
    assert.deepEqual([kept[1].surplus, kept[1].bills.phone], [-115, 'paid']);
    const fresh = workers('provedByHistoryRestart');
    assert.deepEqual(fresh.map(x => x.kept || x.blank), [null, null, null]);
    assert.deepEqual([fresh[0].surplus, fresh[0].bills.phone], [-115, 'paid']);
  },
  async 'a bill paid before its period starts is counted once'() {
    const r = await play(driver, cases.paidEarly);
    assert.deepEqual(r.map(x => x.kept || x.blank), [null, null, null, null]);
    // Sep 18: 3100 - 250 bills - 820 groceries - 82 minimums = 1948; the 70 is the October bill, not September spending.
    assert.deepEqual([r[0].surplus, r[0].spent], [1948, 820]);
    // Oct 2: 2400 - 155 (the 70 included) - 1300 - 790 - 60 = 95, and the bill reads paid.
    for (const x of r.slice(1, 3)) {
      assert.deepEqual([x.surplus, x.spent, x.bills.phone], [95, 0, 'paid']);
      assert.deepEqual(row(x.period('2026-09-18'), 'surplus', 'spent'), [1948, 820]);
    }
    assert.deepEqual(row(r[3].period('2026-10-02'), 'surplus', 'spent'), [885, 0]);
  },
  async 'a named payment that could be last month\'s late one never clears the next bill'() {
    const [r] = await play(driver, cases.paidEarlyOrLate);
    assert.deepEqual([r.surplus, r.bills.phone, r.period('2026-09-18').spent], [95, 'due', 890]);
  },
  async 'a card purchase that shows up late still counts in the period it belongs to'() {
    const r = await play(driver, cases.lateCard);
    assert.deepEqual(row(r[0].period('2026-09-18'), 'surplus', 'spent', 'saved'), [1948, 820, true]);
    // 3100 - 250 - (820 + 80) - 82 = 1868, and none of it is in the new period.
    for (const x of r.slice(1)) {
      assert.deepEqual(row(x.period('2026-09-18'), 'surplus', 'spent'), [1868, 900]);
      assert.deepEqual([x.surplus, x.spent], [95, 0]);
    }
  },
  async 'a late card hold joins the closed period at once, and its posting adds nothing'() {
    const r = await play(driver, cases.lateCardHold);
    // OD-029: a pending charge counts as spent, once with its posting; OD-089: the first evidence of a purchase counts.
    assert.deepEqual(r.map(x => row(x.period('2026-09-18'), 'surplus', 'spent')), [[1948, 820], ...Array(3).fill([1868, 900])]);
  },
  async 'a posted copy of a card purchase already counted while pending is not added again'() {
    const r = await play(driver, cases.lateCardCopy);
    for (const x of r) assert.deepEqual(row(x.period('2026-09-18'), 'surplus', 'spent'), [1868, 900]);
  },
  async 'a period that could not be saved shows its last-day reading, never its opening day'() {
    const r = await play(driver, cases.noClose);
    assert.deepEqual([r[0].surplus, r[1].surplus], [95, -115]);
    // OD-045: a figure Atlas knew keeps its last known value. Its close still lacks the bill on Oct 31, so none is saved.
    assert.deepEqual(r.slice(2).map(x => row(x.period('2026-10-02'), 'surplus', 'trust', 'saved')),
      [[-115, 'estimated', false], [-115, 'estimated', false], [-115, 'estimated', false]]);
  },
  async 'the last-day reading is that period\'s own, even when payday starts on the evening before\'s bank data'() {
    const r = await play(driver, cases.noCloseLateSync);
    assert.deepEqual([r[0].start, r[1].start, r[1].surplus], ['2026-10-02', '2026-10-16', 2183]);
    for (const x of r.slice(1)) assert.equal(x.period('2026-10-02').surplus, -115, x.at);
  },
  async 'later spending that the last-day reading did not allow for comes off it (amendment 3.12)'() {
    const r = await play(driver, cases.noCloseMoreSpent);
    // -115 - (1030 - 1000) = -145
    assert.deepEqual(r.slice(1).map(x => row(x.period('2026-10-02'), 'surplus', 'spent')), [[-115, 1000], [-145, 1030]]);
  },
  async 'with no reading on its last day that period keeps the newest one it had, also through a restart'() {
    const missed = await play(driver, cases.noLastDay), restarted = await play(driver, cases.noCloseRestart);
    // Read on Oct 2 (95, nothing spent yet) and on Oct 14 (-115, the 1000 spent): Oct 14's stands, never its opening day's.
    assert.deepEqual(row(missed[2].period('2026-10-02'), 'surplus', 'trust', 'asOf'), [-115, 'estimated', '2026-10-14']);
    assert.equal(restarted[2].period('2026-10-02').surplus, -115);
  },
  async 'a corrected closed period stays corrected through a failed check and later periods'() {
    const r = await play(driver, cases.corrected);
    assert.deepEqual(row(r[0].period('2026-09-18'), 'surplus', 'spent', 'saved'), [1948, 820, true]);
    for (const x of r.slice(1)) assert.deepEqual(row(x.period('2026-09-18'), 'surplus', 'spent'), [1868, 900], x.at);
  },
  async 'a late purchase whose amount changes corrects the closed period by what it is now (amendment 3.12)'() {
    const r = await play(driver, cases.withdrawn);
    // 3100 - 250 - (820 + 80) - 82 = 1868, then 3100 - 250 - (820 + 30) - 82 = 1918
    assert.deepEqual(r.map(x => row(x.period('2026-09-18'), 'surplus', 'spent')), [[1948, 820], [1868, 900], [1918, 850]]);
  },
  async 'a payday reading that lost a purchase seen the day before does not close the old period'() {
    // 3100 - 250 bills - (820 + 50) spent - 82 minimums = 1898; without the lost 50 it would read 1948.
    const r = await play(driver, cases.goneAtClose);
    assert.deepEqual(r.map(x => x.start), ['2026-09-18', '2026-09-18', ...Array(4).fill('2026-10-02')]);
    assert.deepEqual(r.slice(2).map(x => x.close), ['history-closing-incomplete', 'history-closing-incomplete', 'appended', 'already-captured']);
    for (const x of r.slice(2)) assert.equal(x.period('2026-09-18').surplus, 1898, x.at);
    const all = await play(driver, cases.goneAllPayday);
    assert.deepEqual(all.slice(2).map(x => x.close), ['history-closing-incomplete', 'history-closing-incomplete', 'appended'], 'saved once it is back');
    for (const x of all.slice(2)) assert.equal(x.period('2026-09-18').surplus, 1898, x.at);
  },
  async 'a cancelled hold delays that close to the limit and no longer'() {
    const r = await play(driver, cases.goneForGood);
    const said = r.slice(2).map(x => [x.close, x.period('2026-09-18').surplus]);
    assert.deepEqual([said[0], said.at(-2), said.at(-1)],
      [['history-closing-incomplete', 1898], ['history-closing-incomplete', 1898], ['appended', 1948]]); // its sole proved Budget hold lasts to the five-delivery save
    assert.ok(said.slice(0, -1).every(([close]) => close === 'history-closing-incomplete'));
  },
  async 'a payment marked otherwise after its period ended changes nothing there, nor what the next period carries'() {
    // 3100 - 250 - 820 - (40 sent to one card + 10 + 60) = 1920. The next period: 95 while it runs, 885 with nothing spent.
    for (const [name, sc] of [['for a later statement', cases.markedForLater], ['for the line of credit', cases.markedForCredit]]) {
      const r = await play(driver, sc), old = x => [...row(x.period('2026-09-18'), 'surplus', 'spent', 'saved'), x.money('2026-09-18').load, x.money('2026-09-18').minimums];
      for (const x of r.slice(1)) assert.deepEqual(old(x), [1920, 820, true, 332, { 'triangle-min': ['PAID', 0], 'mbna-min': ['PAID', 0], 'heloc-min': ['PAID', 0] }], name + ' ' + x.at);
      assert.deepEqual(r.slice(1).map(x => [x.period('2026-10-02').surplus, x.money('2026-10-02').load]), [95, 95, 95, 95, 885].map(v => [v, 1515]), name);
    }
  },
  async 'a bill still pending on the last day counts in that period, and not again when it posts in the next one'() {
    const r = await play(driver, cases.pendingAcross);
    // 2400 - 155 - 1300 - 1000 - 60 = -115, the 70 among the 155. Next: 3100 - 45 - 790 - 82 = 2183.
    for (const x of r.slice(2)) assert.deepEqual([...row(x.period('2026-10-02'), 'surplus', 'spent'), x.period('2026-10-02').bills.phone], [-115, 1000, 'paid'], x.at);
    assert.deepEqual(r.slice(2, 4).map(x => [x.surplus, x.spent]), [[2183, 0], [2183, 0]]);
  },
  async 'an empty bank list never replaces a picture that has transactions'() {
    // 3100 - 45 - 790 - 82 = 2183: the 200 is inside the 790 budget.
    const r = await play(driver, cases.emptied);
    assert.deepEqual(r.map(x => [x.surplus, x.spent, x.kept]), [[2183, 200, null], [2183, 200, '2026-10-20'], [2183, 200, null]]);
    const c = await play(driver, cases.emptiedAtClose);
    assert.deepEqual([c[1].start, c[1].surplus], ['2026-09-18', 1948]);
    assert.deepEqual(row(c[2].period('2026-09-18'), 'surplus', 'spent', 'saved'), [1948, 820, true]);
    assert.deepEqual([c[2].surplus, c[2].kept], [95, null]);
  },
};
(async () => {
  await driver.ready;
  await play(driver, { ...cases.provedByHistory, reads: cases.provedByHistory.reads.slice(0, 1) }); // first use loads every module
  const only = process.argv[2];
  let failed = 0;
  for (const [name, run] of Object.entries(tests)) {
    if (only && !name.includes(only)) continue;
    try { await run(); console.log('  PASS  ' + name); } catch (error) { failed++; console.log('  FAIL  ' + name + '\n' + (error.stack || error)); }
  }
  driver.close();
  process.exit(failed ? 1 : 0);
})();
