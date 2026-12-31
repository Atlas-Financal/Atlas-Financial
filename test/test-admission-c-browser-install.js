'use strict';
// Lane C (TL finding 5, s22 ruling 5): the browser never installs an incomplete
// or peer-only picture over a complete one already on screen. Invented figures only.
// Runs the release status follower (followRefresh in public/app.js) with no
// browser, network, timers or DOM, the way ASTRA-ADMISSION/client.cjs does, but
// finds the function by name instead of by line number.
//
// Hand values (invented; same world as ASTRA-ADMISSION/results.txt:15 "prior" row): income 1400,
// card purchases 60 (card A) + 410 (card B) = 470, so Surplus = 1400 - 470 = 930 with the
// complete picture. The incomplete peer reading has no Surplus (null, a dash). Rule text:
// AMENDMENTS-EXPORT.md:74 (3.3). Expected: the page keeps $930. Nothing here is derived
// by the function under test.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = process.env.ATLAS_TREE || path.resolve(__dirname, '..');
// argv[2]: optional path of an app.js to test (used to run the same checks against BASE).
const text = fs.readFileSync(process.argv[2] || path.join(root, 'public', 'app.js'), 'utf8');
const start = text.indexOf('    let follow = null;\n    function cancelFollow()');
// End before the UI wiring, irrespective of the click listener's callback signature.
const tail = text.slice(start).search(/^    refresh\.(?:moneyRefreshBusy\s*=|addEventListener\('click')/m);
const end = tail < 0 ? -1 : start + tail;
assert(start > 0 && end > start, 'followRefresh block not found in public/app.js');
const source = text.slice(start, end);
assert(source.includes('function followRefresh(previous'));

const picture = (coverage, amount, extra = {}, day = '2026-10-14') => ({
  meta: { asOf: day },
  liveOverlay: { applied: true, operatingPlan: 'live', currentPeriodActuals: { transactionCoverage: coverage }, ...extra },
  surplus: amount,
});

// One status poll. `status` = {qualified, admission, session, data}.
async function poll(previous, status, publishBackground = async f => f()) {
  const headers = {
    'X-Atlas-Observation-Qualified': String(status.qualified),
    'X-Atlas-Refresh-Admission': status.admission,
    'X-Atlas-Refresh-State': status.session ? 'display-only' : null,
  };
  const api = async () => ({ status: 200, ok: true, headers: { get: n => headers[n] }, json: async () => JSON.parse(JSON.stringify(status.data)) });
  let fn, renders = 0, noticeText = null;
  const setTimer = f => { if (f.name === 'check') fn = f; return 1; };
  const build = new Function('DATA', 'fetch', 'setTimeout', 'clearTimeout', 'console', 'rerender', 'notice', '$', 'SettlementSave', 'showRefreshNotice', 'sayRefresh',
    'formatSiteAsOfChip', 'PERIODS', 'isolateShell', 'location',
    source + '\nfollowRefresh(DATA);return ()=>DATA;');
  const read = build(previous, api, setTimer, () => {}, { debug() {} }, () => renders++, { remove() {} }, () => null,
    { publishBackground }, m => { noticeText = m; }, () => {}, () => '', null, () => {}, {});
  assert(fn, 'status follower scheduled no check');
  await fn();
  return { installed: read() !== previous, renders, data: read(), notice: noticeText };
}

const peer = (amount = null, day = '2026-10-14') => ({ qualified: false, admission: 'rejected-before-display', session: true, data: picture('incomplete', amount, {}, day) });
const qualifiedComplete = amount => ({ qualified: true, admission: 'eligible-for-display', session: false, data: picture('complete', amount) });

(async () => {
  const results = [];
  const failures = [];
  const check = async (name, fnc) => {
    try { await fnc(); results.push(name); console.log('ok   ' + name); }
    catch (error) { failures.push(name); console.log('FAIL ' + name + ' :: ' + String(error.message).split('\n')[0]); }
  };

  // RED on BASE: open tab shows the complete $930 picture; empty server hands back an incomplete peer.
  await check('complete on screen is kept against an incomplete peer ($930 stays)', async () => {
    const onScreen = picture('complete', 930);
    const r = await poll(onScreen, peer(null));
    assert.equal(r.installed, false, 'incomplete peer replaced the complete picture');
    assert.equal(r.data.surplus, 930);
    assert.equal(r.renders, 0);
    assert(r.data.liveOverlay.currentPeriodActuals.transactionCoverage === 'complete');
  });
  await check('complete on screen is kept against an incomplete peer that still carries a number', async () => {
    const r = await poll(picture('complete', 930), peer(990));
    assert.equal(r.installed, false);
    assert.equal(r.data.surplus, 930);
  });
  await check('a retained complete picture on screen is kept against an incomplete peer', async () => {
    const onScreen = picture('complete', 930, { retainedRefresh: { observedAt: '2026-10-14T18:00:00.000Z' } });
    const r = await poll(onScreen, peer(null));
    assert.equal(r.installed, false);
    assert.equal(r.data.surplus, 930);
  });
  await check('the page is told it was not updated (never blank)', async () => {
    const r = await poll(picture('complete', 930), peer(null));
    assert.equal(r.notice, 'Refresh withheld. This page has not been updated.');
  });

  // The guard keeps only the same household day: an older day never stays on screen as the current reading
  // (a kept old figure could read HIGH), so the weaker peer of another day, or one without a day, is installed.
  await check('side effect: a peer of a later household day is installed (an older complete picture is not kept)', async () => {
    const r = await poll(picture('complete', 930, {}, '2026-10-13'), peer(null, '2026-10-14'));
    assert.equal(r.installed, true);
    assert.equal(r.data.surplus, null);
  });
  await check('side effect: a peer with no household day is installed (the guard needs positive same-day evidence)', async () => {
    const noDay = peer(null); delete noDay.data.meta;
    const r = await poll(picture('complete', 930), noDay);
    assert.equal(r.installed, true);
  });

  // CONTROLS: unchanged behaviour.
  await check('control: a newer complete qualified picture replaces a complete one (complete over complete)', async () => {
    const r = await poll(picture('complete', 930), qualifiedComplete(900));
    assert.equal(r.installed, true);
    assert.equal(r.data.surplus, 900);
  });
  await check('control: complete peer-style display-only reply replaces a complete picture', async () => {
    const r = await poll(picture('complete', 930), { qualified: false, admission: 'eligible-for-display', session: true, data: picture('complete', 945) });
    assert.equal(r.installed, true);
    assert.equal(r.data.surplus, 945);
  });
  await check('control: peer shows where the page has no reading (cold shell)', async () => {
    const cold = { liveOverlay: { applied: false, operatingPlan: 'unavailable' }, surplus: null };
    const r = await poll(cold, peer(null));
    assert.equal(r.installed, true);
    assert.equal(r.data.liveOverlay.currentPeriodActuals.transactionCoverage, 'incomplete');
  });
  await check('control: peer shows where the page holds only an incomplete reading', async () => {
    const r = await poll(picture('incomplete', 990), peer(null));
    assert.equal(r.installed, true);
  });
  await check('control: peer shows where on-screen overlay is not applied', async () => {
    const r = await poll({ liveOverlay: { applied: false, currentPeriodActuals: { transactionCoverage: 'complete' } } }, peer(null));
    assert.equal(r.installed, true);
  });
  await check('control: unqualified non-display-only reply still withheld', async () => {
    const r = await poll(picture('complete', 930), { qualified: false, admission: 'rejected-before-display', session: false, data: picture('complete', 999) });
    assert.equal(r.installed, false);
    assert.equal(r.notice, 'Refresh withheld. This page has not been updated.');
  });
  await check('control: qualified incomplete reply is still refused (existing rule)', async () => {
    const r = await poll(picture('complete', 930), { qualified: true, admission: 'eligible-for-display', session: false, data: picture('incomplete', null) });
    assert.equal(r.installed, false);
  });

  await check('a follow that ends without installing says so: the arrow does not go on turning', async () => {
    const r = await poll(picture('complete', 930), qualifiedComplete(940), async () => {});
    assert.equal(r.installed, false);
    assert.equal(r.notice, 'Refresh status could not be confirmed. This page has not been updated.');
  });

  console.log(results.length + ' passed, ' + failures.length + ' failed');
  if (failures.length) process.exit(1);
})().catch(error => { console.error(error); process.exit(1); });
