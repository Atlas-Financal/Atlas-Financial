'use strict';
// #2532: right after a server start the page's own speed report, or a sign-in, made the server throw away the refresh that was running:
// the first message with a body loads the text reader (a library), and the list of loaded files was part of what the refresh is checked
// against at its end. Each case is a fresh server process, a browser that had signed in before the restart, and an invented bank that
// holds its answer until the visit is over. By hand: the bank answers with 900.00 in the everyday account today, so the next opening
// shows 900.00 of today. A program file that really changes while the refresh runs still ends it without a picture.
// `node test/test-first-refresh-not-lost.js [name of one case]`
const assert = require('node:assert/strict');
const path = require('node:path'), fs = require('node:fs');
const ROOT = path.resolve(__dirname, '..');

// In the server process. The household file is invented (test-server-observation-memory.js), its date too; and a program file can be made
// to look changed on disk without touching it.
if (process.env.ATLAS_FIRST_REFRESH_CHILD === '1') {
  const stat = fs.statSync, household = path.join(ROOT, 'data.json'), changing = path.join(ROOT, 'scripts', 'live-plan.js');
  let changed = false;
  fs.statSync = function (file, ...args) {
    const made = stat.call(this, file === household ? __filename : file, ...args);
    if (changed && file === changing && typeof made.mtimeNs === 'bigint') made.mtimeNs += 1n;
    return made;
  };
  process.on('message', () => { changed = true; process.send('changed'); });
  process.channel?.unref();
  return;
}

const { spawn } = require('node:child_process'), { Worker } = require('node:worker_threads');
const helpers = require('./test-server-observation-memory');
const Fixture = require('./fixtures/budget-surface-data');
const SECRET = 'synthetic-first-refresh-session-secret', TODAY = helpers.CLOCK.slice(0, 10);
const post = (site, where, type, body) => fetch(site.base + where, { method: 'POST', redirect: 'manual', headers: { cookie: site.cookie || '', 'content-type': type }, body });
const signIn = site => post(site, '/login', 'application/x-www-form-urlencoded', 'password=' + encodeURIComponent(helpers.PASS));

async function server(mock, cookie) {
  const child = spawn(process.execPath, ['--require', path.join(__dirname, 'test-server-observation-memory.js'), '--require', __filename, path.join(ROOT, 'server.js')], {
    cwd: ROOT, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore', 'ipc'], env: { ...helpers.environment(mock.base), PORT: '0', SITE_PASSWORD: helpers.PASS,
      SESSION_SECRET: SECRET, ATLAS_ASSISTANT_TOKEN: helpers.TOKEN, ATLAS_SYNTHETIC_OBSERVATION_PRELOAD: '1', ATLAS_FIRST_REFRESH_CHILD: '1' } });
  const site = { cookie, said: '', gone: false,
    outcomes() { return site.said.split('\n').filter(line => line.includes('"live-refresh-lifecycle"')).map(line => JSON.parse(line).outcome); },
    async change() { const done = new Promise(resolve => child.once('message', resolve)); child.send('change'); await done; },
    async close() { if (site.gone) return; const end = new Promise(resolve => child.once('exit', resolve)); child.kill(); await end; } };
  child.once('exit', () => { site.gone = true; });
  child.stdout.on('data', text => { site.said += text; });
  let port = null;
  await helpers.until(() => { assert.equal(site.gone, false, 'the server starts'); port = /listening on (\d+)\r?\n/.exec(site.said)?.[1]; return port; }, 'the server listens');
  site.base = 'http://127.0.0.1:' + port;
  return site;
}

const CASES = {
  'nothing else happens': [async () => {}, true],
  'the speed report': [async site => {
    const said = await post(site, '/client-timing', 'application/json', JSON.stringify({ v: 1, page: 'stack', device: 'mobile', fetchMs: 1, computeMs: 1, renderMs: 1 }));
    assert.ok([204, 400].includes(said.status), 'the report was read: ' + said.status);
  }, true],
  'a sign-in on another device': [async site => assert.match((await signIn(site)).headers.get('set-cookie') || '', /=/), true],
  'a program file changes': [site => site.change(), false],
};

(async () => {
  const only = process.argv[2], mock = await helpers.provider({ accountId: 501 });
  const bank = { ...Fixture.payload(), tags: [] };
  bank.accounts = bank.accounts.map((account, i) => (i ? account : { ...account, balance: 900 }));
  mock.payload(bank);
  let failed = 0;
  const check = async (name, run) => {
    if (only && only !== name) return;
    try { await run(); console.log('PASS ' + name); } catch (error) { failed++; console.log('FAIL ' + name + ': ' + String(error.message).split('\n').join(' / ')); }
  };
  try {
    // What the reason above rests on: a refresh worker, which makes every figure, has no library in it.
    await check('no figure is made with a library', async () => {
      const parts = ['live-plan', 'server-observation-memory', 'coverage-diagnostics', 'scoped-card-admission', 'operating-answer', 'refresh-stage-timing'];
      const loaded = await new Promise((resolve, reject) => new Worker(`for (const file of ${JSON.stringify(parts.map(name => path.join(ROOT, 'scripts', name)))}) require(file);
        require('node:worker_threads').parentPort.postMessage(Object.keys(require.cache));`, { eval: true }).once('message', resolve).once('error', reject));
      assert.ok(loaded.includes(path.join(ROOT, 'public', 'forecast.js')), 'the planner is there');
      assert.deepEqual(loaded.filter(file => file.startsWith(path.join(ROOT, 'node_modules') + path.sep)), []);
    });
    const before = await server(mock);
    const cookie = (await signIn(before)).headers.get('set-cookie').split(';')[0];
    await before.close();
    for (const [name, [visit, good]] of Object.entries(CASES)) await check(name, async () => {
      mock.hold('/v2/categories');
      const calls = mock.calls.length, site = await server(mock, cookie);
      try {
        const open = async () => { const answer = await fetch(site.base + '/data.json', { headers: { cookie } }); assert.equal(answer.status, 200); return answer.json(); };
        await open();
        await helpers.until(() => mock.calls.slice(calls).includes('/v2/categories'), 'the first refresh is under way');
        assert.deepEqual(site.outcomes(), []);
        await visit(site);
        mock.release();
        await helpers.until(() => site.outcomes().length, 'the first refresh ends');
        assert.equal(site.outcomes()[0], good ? 'completed' : 'live-refresh-invalidated');
        const page = await open();
        if (good) assert.deepEqual([page.meta.asOf, page.plan.startingCash.breakdown.find(row => row.id === 'chequing-a').value, page.liveOverlay.retainedRefresh], [TODAY, 900, undefined]);
        else assert.equal(page.liveOverlay.applied === true && page.liveOverlay.operatingPlan !== 'unavailable', false, 'no picture from a program that changed meanwhile');
      } finally { mock.release(); await site.close(); }
    });
  } finally { await mock.close(); }
  process.exitCode = failed ? 1 : 0;
})().catch(error => { console.error(error); process.exitCode = 1; });
