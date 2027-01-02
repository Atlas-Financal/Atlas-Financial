'use strict';
// The phone's small widget (scripts/widget.js on the real server, docs/widget/atlas-widget.js). `node test/test-widget.js`
//
// Failure it detects: the address answering, or told apart from an unknown one, without the right key; the key opening anything else or being
// taken from an address; a request that reads at Lunch Money, writes, signs in or is logged; a figure that is not the page's; the phone's
// script carrying a key or sending it anywhere else. Release decision: any failure blocks.
//
// Invented household, by hand. Pay 1,400 on Oct 23, Budget 300, one bill of 160 paid on the 26th and one of 90 due on Nov 2.
//   120.40 spent:    Surplus 1,400 - 300 - 250 = 850; Budget left 300 - 120.40 = 179.60; Bills left 250 - 160 = 90.
//   1,500.25 spent:  Surplus 1,400 - 1,500.25 - 250 = -350.25; the page's Budget then sets aside all that was spent, so 0 is left; Bills left 90.
// Saved periods that are there but were not read: the page gives a dash for Surplus, and so does the widget.
const fs = require('node:fs');
// Loaded into the real server first: everything it writes goes to a file of this test as well.
if (process.env.WIDGET_TEST_LOG) {
  if (require('node:worker_threads').isMainThread) for (const stream of [process.stdout, process.stderr]) {
    const write = stream.write.bind(stream);
    stream.write = (chunk, ...rest) => { fs.appendFileSync(process.env.WIDGET_TEST_LOG, String(chunk)); return write(chunk, ...rest); };
  }
  return;
}
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { household, H } = require('./fixtures/saved-history-household');
const { atlas, provider, settledBrowserPage, pause, TOKEN } = require('./test-server-observation-memory');
const { loadStackPage } = require('./lib/budget-page-harness');
const Live = require('../scripts/live-plan');
const PageAnswer = require('../scripts/page-answer');
const SessionGate = require('../scripts/period-history-session-gate');
const Widget = require('../scripts/widget');
const { createApplication } = require('../server.js');

const key = () => crypto.randomBytes(32).toString('hex');
const DAY = '2026-10-28', DASH = '\u2014', FIELDS = ['start', 'end', 'surplus', 'budgetLeft', 'billsLeft', 'nextPayday', 'at'];
const reading = spent => household({ day: DAY, spend: [['2026-10-25', spent]], tweak(w) {
  w.budget = w.budget.slice(0, 1);
  const bill = (id, label, amount, day) => ({ id, label, amount, frequency: 'monthly', day, confidence: 'confirmed', payee: label,
    rule: { lunchMoneyItemNames: [label], lunchMoneyRecurringIds: [id === 'hydro' ? '7001' : '7002'] } });
  w.bills = [...(w.bills || []), bill('hydro', 'Invented hydro', 160, 26), bill('phone', 'Invented phone', 90, 2)];
  w.transactions.push(H.lm({ date: '2026-10-26', amount: 160, account: 'chequing-a', category: 'Utilities', payee: 'Invented hydro', raw: { recurring_id: 7001 } }));
} });
const live = spent => Live.fromObservation(structuredClone(reading(spent))).data;
const PERIOD = { start: '2026-10-23', end: '2026-11-05', nextPayday: '2026-11-06' };

// What the page itself has for its running period: the Surplus its row names as its source, and what a tap on the two cards turns them to.
async function onThePage(data, periods = null) {
  const page = await loadStackPage({ data: structuredClone(data), periods }), rules = page.sandbox.StackBlocks, taps = {}, draw = rules.headAmounts;
  assert.equal(page.status(), 'rendered');
  rules.headAmounts = (card, html, tap) => { taps[card] = tap; return draw.call(rules, card, html, tap); };
  page.selectPeriod(page.selectedKey());
  const { recommendation } = page.context(), view = recommendation.payPeriodViews.find(row => row.start === page.selectedKey());
  const slab = page.blockHtml('waterfall').split('data-row="surplus"')[1], source = /data-source="([^"]+)"/.exec(slab)?.[1];
  const left = card => {
    const printed = new RegExp(`data-stack-turn="${card}"`).test(page.blockHtml('cards')), rest = printed && rules.leftOf(taps[card]);
    return rest ? (rest.word === 'over' ? -rest.amount : rest.amount) : null;
  };
  const surplus = slab.includes('wf-dash') ? null : source.split('.').reduce((at, part) => at[part], view);
  return { start: view.start, end: view.end, surplus, budgetLeft: left('budget'), billsLeft: left('bills'), written: slab };
}
// The server's side of the same document, in the real worker.
async function kept(data, { answerable = true } = {}) {
  const gate = SessionGate.create();
  const server = PageAnswer.create({ build: 'Running commit abc1234', gate, periodsFile: NONE, views: () => (answerable ? [data] : []), shown: () => data });
  server.prepare();
  for (let i = 0; i < 2400 && !server.widget(); i++) await pause(25);
  return { figures: server.widget(), server };
}
const NONE = path.join(__dirname, 'no-such-periods.json'); // the household's own saved file is never read here
const figuresOf = ({ start, end, surplus, budgetLeft, billsLeft }) => ({ start, end, surplus, budgetLeft, billsLeft });

// Everything a caller can see of a response.
const face = async r => ({ status: r.status, headers: Object.fromEntries([...r.headers].filter(([name]) => name !== 'date')), body: await r.text() });
const ask = (base, where, headers = {}, method = 'GET') => fetch(base + where, { method, headers, redirect: 'manual' });
// A request written out by hand, for what fetch does not send.
const raw = (base, lines) => new Promise((resolve, reject) => {
  const socket = net.connect(Number(new URL(base).port), '127.0.0.1', () => socket.write([...lines, 'Host: 127.0.0.1', 'Connection: close', '', ''].join('\r\n')));
  let text = '';
  socket.on('data', part => { text += part; }).on('end', () => resolve(text)).on('error', reject);
});

// docs/widget/atlas-widget.js in a stand-in for Scriptable. Returns what it drew, asked and kept.
const SCRIPT = fs.readFileSync(path.join(__dirname, '..', 'docs', 'widget', 'atlas-widget.js'), 'utf8');
async function phone({ answer, status = 200, keychain = {}, inApp = false, typed = '', now = Date.now(), fails = false }) {
  const seen = { texts: [], requests: [], keychain, widget: null, shown: null };
  const text = value => { const label = { value }; seen.texts.push(label); return label; };
  const stack = () => ({ addText: text, addSpacer() {}, addStack: stack, centerAlignContent() {}, addImage: () => ({}) });
  class Draw { setFillColor() {} fillEllipse() {} addPath() {} fillPath() {} getImage() { return {}; } }
  class Clock extends Date { constructor(...given) { super(...(given.length ? given : [now])); } static now() { return now; } }
  const sandbox = { Date: Clock, Color: class { constructor(hex) { this.hex = hex; } }, DrawContext: Draw, Path: class { move() {} addLine() {} closeSubpath() {} },
    Point: class {}, Rect: class {}, Size: class {}, Font: new Proxy({}, { get: () => () => ({}) }),
    Keychain: { contains: name => name in keychain, get: name => keychain[name], set(name, value) { keychain[name] = value; } },
    Alert: class { addAction() {} addCancelAction() {} addSecureTextField() {} async presentAlert() { return 0; } textFieldValue() { return typed; } },
    Request: class { constructor(url) { this.url = url; seen.requests.push(this); }
      async loadString() { if (fails) throw new Error('invented'); this.response = { statusCode: status }; return answer; } },
    ListWidget: class { constructor() { Object.assign(this, stack(), { setPadding() {}, async presentSmall() { seen.shown = this; } }); } },
    config: { runsInApp: inApp }, Script: { setWidget(widget) { seen.widget = widget; }, complete() {} } };
  await vm.runInNewContext('(async () => {' + SCRIPT + '\n})()', sandbox);
  seen.printed = seen.texts.map(label => label.value);
  return seen;
}

const CASES = {
  async 'the figures are the page\'s, to the cent'() {
    for (const [spent, surplus, budgetLeft, written] of [[120.4, 850, 179.6, '+$850'], [1500.25, -350.25, 0, '\u2212$350']]) {
      const data = live(spent), page = await onThePage(data), { figures } = await kept(data);
      assert.deepEqual(figuresOf(figures), { start: PERIOD.start, end: PERIOD.end, surplus, budgetLeft, billsLeft: 90 }, 'by hand');
      assert.deepEqual(figuresOf(figures), figuresOf(page));
      assert.ok(page.written.includes(written));
      assert.deepEqual([figures.nextPayday, figures.at], [PERIOD.nextPayday, data.liveOverlay.fetchedAt]);
    }
  },
  async 'where the page has a dash'() {
    const data = { ...live(120.4), periodHistoryStatus: { status: 'unavailable', reason: 'history-not-loaded' } }, page = await onThePage(data);
    const { figures } = await kept(data);
    assert.equal(page.surplus, null);
    assert.deepEqual(figuresOf(figures), { start: PERIOD.start, end: PERIOD.end, surplus: null, budgetLeft: 179.6, billsLeft: 90 });
    assert.deepEqual(figuresOf(figures), figuresOf(page));
    // Each of the three alone without a figure, as Forecast would leave it out.
    const Forecast = require('../public/forecast'), whole = live(120.4), { inputs } = PageAnswer.pageRules().question(Forecast, whole, null);
    for (const [name, blank] of [['surplus', view => { view.stackSummary.surplus.amount = null; }], ['billsLeft', view => { view.stackSummary.bills.paid = null; }],
      ['budgetLeft', view => { view.budgetProgress.household.actual.amount = null; }]]) {
      const advice = structuredClone(Forecast.recommend(whole.plan, whole.meta.asOf, inputs));
      blank(advice.payPeriodViews.find(view => view.role === 'active'));
      const got = Widget.read(Forecast, whole, advice);
      assert.deepEqual(figuresOf(got), { ...figuresOf({ ...PERIOD, surplus: 850, budgetLeft: 179.6, billsLeft: 90 }), [name]: null }, name);
    }
    // More spent than a Budget that is not widened by it: the page says how much over, here it is below zero.
    const over = live(1500.25), advice = structuredClone(Forecast.recommend(over.plan, over.meta.asOf, PageAnswer.pageRules().question(Forecast, over, null).inputs));
    advice.payPeriodViews.find(view => view.role === 'active').stackSummary.categoryOverage = null;
    assert.equal(Widget.read(Forecast, over, advice).budgetLeft, -1200.25);
    // A picture that cannot be dated: the page shows none.
    assert.equal(Widget.read(Forecast, { ...whole, liveOverlay: { ...whole.liveOverlay, fetchedAt: undefined } }, Forecast.recommend(whole.plan, whole.meta.asOf, inputs)).start, null);
  },
  async 'a document the page works out itself, and the page\'s answer beside the widget'() {
    const data = live(120.4), alone = await kept(data, { answerable: false });
    assert.equal(alone.figures.surplus, 850);
    assert.ok(!alone.server.body(data).includes('"forecastAnswers"'), 'nothing of it is kept for the page');
    // With the widget and without it the page is sent the same bytes.
    const sent = [];
    for (const shown of [null, () => data]) {
      const server = PageAnswer.create({ build: 'Running commit abc1234', gate: SessionGate.create(), periodsFile: NONE, views: () => [data], shown });
      server.prepare();
      for (let i = 0; i < 2400 && !server.body(data).includes('"forecastAnswers"'); i++) await pause(25);
      sent.push(String(server.body(data)));
      assert.equal(!!server.widget(), !!shown);
    }
    assert.equal(sent[0], sent[1]);
  },
  async 'never fresher than the page'() {
    // The time beside the page's refresh icon, as the page finds it.
    const Forecast = require('../public/forecast'), rules = PageAnswer.pageRules(), first = '2026-10-28T20:00:00.000Z', later = '2026-10-29T15:00:00.000Z';
    const asOfBank = (data, sync) => { data.liveOverlay.currentPeriodActuals.lastSuccessfulSyncAt = sync; return data; };
    const yesterday = '2026-10-27T18:00:00.000Z', morning = '2026-10-28T15:00:00.000Z';
    for (const [sync, at] of [[yesterday, yesterday], [morning, first]]) assert.equal((await kept(asOfBank(live(120.4), sync))).figures.at, at, 'the bank of ' + sync);
    // A kept picture has the time it was made; without one the page shows nothing.
    const keptPicture = observedAt => ({ ...live(120.4), liveOverlay: { ...live(120.4).liveOverlay, retainedRefresh: { observedAt, attempt: { attemptedAt: later, qualified: false } } } });
    const advice = Forecast.recommend(live(120.4).plan, DAY, rules.question(Forecast, live(120.4), null).inputs);
    assert.equal(Widget.read(Forecast, keptPicture(first), advice).at, first);
    assert.equal(Widget.read(Forecast, keptPicture(null), advice).surplus, null);
    // Nothing changed since. The next day a check alone moves (server-live-refresh.js): the page keeps the older time, and so does the widget.
    let now = asOfBank(live(120.4), morning);
    const server = PageAnswer.create({ build: 'Running commit abc1234', gate: SessionGate.create(), periodsFile: NONE, views: () => [now], shown: () => now });
    server.prepare();
    for (let i = 0; i < 2400 && !server.widget(); i++) await pause(25);
    const again = '2026-10-28T22:00:00.000Z';
    now = structuredClone(now); now.liveOverlay.fetchedAt = now.liveOverlay.observedAt = again;
    server.refreshed({ unchangedFrom: first, at: again });
    await pause(50);
    assert.deepEqual([server.widget().at, server.widget().surplus], [again, 850], 'the same day: the newer reading\'s');
    server.refreshed({ unchangedFrom: again, at: later });
    await pause(50);
    assert.deepEqual([server.widget().at, rules.updatedInstant(now)], [again, again], 'the next day: the page\'s, not the check\'s');
  },
  async 'no usable key: no address'() {
    const good = key(), base = { SITE_PASSWORD: key(), SESSION_SECRET: key() };
    for (const env of [{}, { ATLAS_WIDGET_KEY_1: '' }, { ATLAS_WIDGET_KEY_1: good.slice(0, 31) }, { ATLAS_WIDGET_KEY_1: 'ab'.repeat(20) }, { ATLAS_WIDGET_KEY_1: good + ' ' },
      { ATLAS_WIDGET_KEY_1: good, ATLAS_WIDGET_KEY_2: good }, { ATLAS_WIDGET_KEY_1: good, ATLAS_ASSISTANT_TOKEN: good }, { ATLAS_WIDGET_KEY: good }]) {
      const app = createApplication({ env: { ...base, ...env }, baseSource: async () => ({}) });
      const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); }), at = 'http://127.0.0.1:' + server.address().port;
      const headers = { authorization: 'Bearer ' + (env.ATLAS_WIDGET_KEY_1 || good).trim() };
      assert.deepEqual(await face(await ask(at, Widget.PATH, headers)), await face(await ask(at, '/no-such.json', headers)));
      server.closeAllConnections(); server.close();
    }
  },
  async 'the real server'() {
    const ONE = key(), TWO = key(), log = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-widget-')), 'log.txt');
    const input = reading(1500.25), bank = await provider({ accountId: 424242 }), { fetchedAt, accounts, categories, tags, transactions } = input.payload;
    bank.payload({ accounts, categories, tags: tags || [], transactions });
    fs.writeFileSync(log, '');
    const site = await atlas(bank, { canonical: input.data, preload: __filename, env: { WIDGET_TEST_LOG: log, ATLAS_LIVE_OVERLAY_NOW: fetchedAt,
      ATLAS_SYNTHETIC_OBSERVATION_IDENTITY: JSON.stringify(input.identity), ATLAS_PROVIDER_ACCOUNT_MAP_JSON: JSON.stringify({ ...input.accountMap, scope: 'live' }),
      ATLAS_WIDGET_KEY_1: ONE, ATLAS_WIDGET_KEY_2: TWO } });
    const { base, cookie } = site, by = (sent, more) => ({ authorization: 'Bearer ' + sent, ...more });
    try {
      // Before any reading: the running period from the calendar, dashes, and Lunch Money is not asked.
      let r = await ask(base, Widget.PATH, by(ONE));
      const before = await r.json();
      assert.deepEqual([r.status, Object.keys(before)], [200, FIELDS]);
      assert.deepEqual(before, { start: PERIOD.start, end: PERIOD.end, surplus: null, budgetLeft: null, billsLeft: null, nextPayday: PERIOD.nextPayday, at: null });
      assert.equal(bank.calls.length, 0, 'the widget starts no reading');

      const data = await (await settledBrowserPage(site)).json(), page = await onThePage(data);
      let got;
      for (let i = 0; i < 600; i++) { got = await (await ask(base, Widget.PATH, by(i % 2 ? ONE : TWO))).json(); if (got.at) break; await pause(100); }
      assert.deepEqual(figuresOf(got), figuresOf(page), 'as the page');
      assert.deepEqual([got.surplus, got.budgetLeft, got.nextPayday, got.at], [-350.25, 0, PERIOD.nextPayday, data.liveOverlay.fetchedAt]);

      const calls = bank.calls.length, size = fs.statSync(log).size;
      for (let i = 0; i < 20; i++) r = await ask(base, Widget.PATH, by(ONE, { 'if-none-match': '*', origin: 'https://elsewhere.test' }));
      assert.equal(r.status, 200);
      assert.equal(r.headers.get('cache-control'), 'no-store');
      for (const name of ['set-cookie', 'etag', 'access-control-allow-origin']) assert.equal(r.headers.get(name), null, name);

      // Without the key: what an unknown address answers, signed in or not. Under eight wrong tries here.
      for (const session of [{}, { cookie }]) {
        const unknown = await face(await ask(base, '/no-such.json', session)), like = async (where, headers, label) =>
          assert.deepEqual(await face(await ask(base, where, { ...headers, ...session })), unknown, label);
        await like(Widget.PATH, {}, 'no key');
        await like(Widget.PATH, by(key()), 'a wrong key');
        await like(Widget.PATH, { authorization: 'Basic ' + ONE }, 'another scheme');
        await like(Widget.PATH + '?key=' + ONE, {}, 'the key in the address');
        await like(Widget.PATH + '?key=' + ONE, by(ONE), 'the key in the address as well');
        for (const where of ['/Widget.json', Widget.PATH + '/', '//widget.json', '/widget%2ejson', '/widget.json?']) await like(where, by(ONE), where);
        for (const method of ['POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS']) {
          assert.deepEqual(await face(await ask(base, Widget.PATH, by(ONE, session), method)), await face(await ask(base, '/no-such.json', session, method)), method);
        }
        assert.equal((await ask(base, Widget.PATH, by(ONE, session), 'HEAD')).status, unknown.status, 'HEAD');
      }
      for (const lines of [[`Authorization: Bearer ${ONE}`, `Authorization: Bearer ${ONE}`], [`Authorization: Bearer ${ONE}`, 'authorization: Bearer no'],
        [`X-Authorization: Bearer ${ONE}`], [`Cookie: hfd_session=${ONE}`]]) {
        assert.match(await raw(base, ['GET /widget.json HTTP/1.1', ...lines]), /^HTTP\/1\.1 302 /, lines.length + ' lines');
      }
      // Six wrong tries so far. The key opens nothing else.
      for (const where of ['/', '/data.json', '/last-display.json', '/balance-history.json', '/periods.json', '/stack-shell.js', '/assistant/current', '/money/messages', '/login/']) {
        assert.deepEqual(await face(await ask(base, where, by(ONE))), await face(await ask(base, where)), where);
      }
      assert.equal((await ask(base, '/assistant/mcp', by(ONE), 'POST')).status, 503);
      assert.notEqual((await ask(base, Widget.PATH, by(TOKEN))).status, 200, 'nor does the assistant\'s key open this');
      await ask(base, Widget.PATH, by(key()));
      r = await ask(base, Widget.PATH, by(key()));
      assert.deepEqual([r.status, await r.text()], [429, ''], 'after eight wrong tries a wrong key is turned away');
      for (const right of [ONE, TWO]) assert.equal((await ask(base, Widget.PATH, by(right))).status, 200, 'and the right one never');
      assert.equal((await ask(base, Widget.PATH)).status, 302);
      assert.ok(await site.login(), 'and the sign-in does not');

      await pause(300);
      assert.equal(bank.calls.length, calls, 'not one more read at Lunch Money');
      const written = fs.readFileSync(log, 'utf8'), later = written.slice(size);
      for (const word of [ONE, TWO, '350.25', '1500.25', 'widget']) assert.ok(!written.includes(word), 'never in the log: ' + word.slice(0, 4));
      assert.ok(!/refresh|capture|save/.test(later), 'and no work began');
    } finally { await site.close(); await bank.close(); fs.rmSync(path.dirname(log), { recursive: true, force: true }); }
  },
  async 'a period that is over'() {
    // One day after the last day of the reading's period: no figure of it under the new dates.
    const Forecast = require('../public/forecast'), { figures } = await kept(live(120.4)), plan = live(120.4).plan, ONE = key(), real = Date.now;
    const app = require('express')();
    Widget.create({ env: { ATLAS_WIDGET_KEY_1: ONE }, plan: () => plan, figures: () => figures, tooManyAttempts: () => false, noteAttempt() {} }).mount(app);
    const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
    try {
      for (const [now, start, surplus] of [['2026-11-06T06:59:00Z', '2026-10-23', 850], ['2026-11-06T08:01:00Z', '2026-11-06', null]]) {
        Date.now = () => Date.parse(now);
        const got = await (await ask('http://127.0.0.1:' + server.address().port, Widget.PATH, { authorization: 'Bearer ' + ONE })).json();
        assert.deepEqual(Object.keys(got), FIELDS);
        assert.deepEqual([got.start, got.surplus, got.at === null], [start, surplus, surplus === null], Forecast.financialDate(now));
      }
    } finally { Date.now = real; server.closeAllConnections(); server.close(); }
  },
  async 'the phone\'s script'() {
    assert.ok(!/[0-9a-zA-Z_-]{32,}/.test(SCRIPT.replace(/https:\/\/\S+/g, '')), 'no key in it');
    assert.ok(!/[?&]\w+=/.test(SCRIPT), 'and no address with one');
    const ONE = key(), at = '2026-10-28T20:00:00.000Z', now = Date.parse(at) + 3600000, keychain = { 'atlas-widget-key': ONE };
    const body = over => JSON.stringify({ start: PERIOD.start, end: PERIOD.end, surplus: 1850.4, budgetLeft: 179.6, billsLeft: 0.4, nextPayday: PERIOD.nextPayday, at, ...over });
    let it = await phone({ answer: body(), keychain, now });
    assert.deepEqual(it.printed, ['Oct 23 \u2013 Nov 5', 'Surplus', '+$1,850', 'Budget left', '$180', 'Bills left', '$0.40', 'Next payday', 'Nov 6']);
    assert.equal(it.texts[2].textColor.hex, '#22d45c');
    const [request] = it.requests, site = new URL(request.url);
    assert.deepEqual([it.requests.length, site.protocol, site.pathname, site.search], [1, 'https:', Widget.PATH, '']);
    assert.deepEqual({ ...request.headers }, { Authorization: 'Bearer ' + ONE });
    assert.equal(request.onRedirect(), null, 'the key follows no redirect');
    assert.equal(it.widget.url, site.origin);
    it = await phone({ answer: body({ surplus: -350.25, budgetLeft: -1200.25 }), keychain, now: now + 2 * 86400000 });
    assert.deepEqual(it.printed.slice(2, 5), ['\u2212$350', 'Budget over', '$1,200']);
    assert.equal(it.texts[2].textColor.hex, '#fb9a86');
    assert.match(it.printed.at(-1), /^Read Oct 2\d, \d+ [ap]m$/, 'an old reading says when it was');
    for (const [hours, old] of [[5.9, false], [6.1, true]]) {
      it = await phone({ answer: body(), keychain, now: Date.parse(at) + hours * 3600000 });
      assert.equal(/^Read /.test(it.printed.at(-1)), old, hours + ' hours');
    }
    it = await phone({ answer: body({ surplus: null, budgetLeft: null, billsLeft: null, at: null }), keychain, now });
    assert.deepEqual([2, 4, 6].map(i => it.printed[i]), [DASH, DASH, DASH]);
    for (const [how, note] of [[{ status: 302 }, 'Key not accepted'], [{ status: 503 }, 'No answer'], [{ fails: true }, 'No connection'], [{ keychain: {} }, 'Open Scriptable, set key']]) {
      it = await phone({ answer: '{}', keychain, now, ...how });
      assert.deepEqual([it.printed[2], it.printed.at(-1)], [DASH, note]);
    }
    assert.equal(it.requests.length, 0, 'without a key nothing is asked');
    // Asked for once, in the app; a short one is not kept.
    for (const [typed, held] of [[' ' + ONE + '\n', { 'atlas-widget-key': ONE }], ['short', {}]]) {
      it = await phone({ answer: body(), inApp: true, typed, now });
      assert.deepEqual(it.keychain, held);
    }
  },
};

(async () => {
  const names = Object.keys(CASES).filter(name => !process.argv[2] || name.includes(process.argv[2]));
  assert.ok(names.length, 'no such case');
  let failed = 0;
  for (const name of names) {
    try { await CASES[name](); console.log('  PASS  ' + name); } catch (error) { failed++; console.log('  FAIL  ' + name + ': ' + error.stack); }
  }
  console.log(`the phone's widget: ${names.length - failed} of ${names.length}`);
  process.exit(failed ? 1 : 0);
})();
