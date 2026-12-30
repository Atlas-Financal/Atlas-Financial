'use strict';
// The chat with Money, server side (scripts/money-bridge.js on the real server.js). `node test/test-money-bridge.js`
//
// Failure it detects: a message leaving without a signed-in session, to a second address, over a followed redirect, or with
// more than the closed fields; an answer taken without the right key, for a message Atlas does not know, or in any other
// shape; the answer address told apart from an unknown one without the key; a key or a word of a message in a log line, a
// response or an error; the conversation growing without bound; anything at all of the feature when a setting is missing.
// Release decision: any failure blocks.
//
// Money is played by a local stand-in. The address in the settings is https on a name that does not exist; the process's own
// fetch is wrapped so that exactly that address reaches the stand-in, with every option the bridge chose left as it is.
// Keys are made here, for this run. Invented data only.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const zlib = require('node:zlib');
const express = require('express');
const Bridge = require('../scripts/money-bridge.js');
const { createApplication } = require('../server.js');

const key = label => label + '-' + crypto.randomBytes(24).toString('base64url');
const PASS = key('page'), WEBHOOK_KEY = key('out'), REPLY_KEY = key('back');
const URL_OUT = 'https://money.example.test/hooks/' + key('path');
const ENV = { SITE_PASSWORD: PASS, SESSION_SECRET: key('session'), MONEY_WEBHOOK_URL: URL_OUT, MONEY_WEBHOOK_KEY: WEBHOOK_KEY, MONEY_REPLY_KEY: REPLY_KEY };
const SECRETS = [PASS, ENV.SESSION_SECRET, URL_OUT, WEBHOOK_KEY, REPLY_KEY];
const CANARY = 'CANARY-words-' + crypto.randomBytes(6).toString('hex');
const CSP = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; "
  + "font-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";
const DATA = async () => ({ meta: { asOf: '2026-10-14' }, plan: { opening: { asOf: '2026-10-14' } }, balanceCanary: 'CANARY-balance' });

let passed = 0;
const say = console.log.bind(console);
async function check(name, fn) { await fn(); passed += 1; say('  ok ' + name); }
// Every line this process writes, whatever writes it.
const written = [];
for (const stream of [process.stdout, process.stderr]) {
  const write = stream.write.bind(stream);
  stream.write = (chunk, ...rest) => { written.push(String(chunk)); return write(chunk, ...rest); };
}
for (const name of ['log', 'info', 'warn', 'error']) { const real = console[name].bind(console); console[name] = (...a) => { written.push(a.map(String).join(' ')); if (name === 'error') real(...a); }; }

// ------------------------------------------------------------ the stand-in for Money
const inbox = [], touched = [];
let behave = (_req, res) => res.end('accepted');
const stand = http.createServer((req, res) => {
  let body = '';
  req.on('data', c => { body += c; }).on('end', () => {
    touched.push(req.url);
    if (req.url === '/run') inbox.push({ method: req.method, headers: req.headers, body });
    behave(req, res);
  });
});
const real = globalThis.fetch, asked = [];
let standBase;
globalThis.fetch = (url, options) => {
  asked.push({ url: String(url), options });
  assert.equal(String(url), URL_OUT, 'the bridge asks for its own address and no other');
  return real(standBase + '/run', options);
};
const listen = app => new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
const addressOf = server => 'http://127.0.0.1:' + server.address().port;
const servers = [];
async function serve(env, clock) {
  const app = clock ? express() : createApplication({ env, baseSource: DATA });
  if (clock) { // the bridge alone, on a clock of the test's own
    const bridge = Bridge.create({ env, clock });
    bridge.mountAnswer(app);
    bridge.mountPage(app, { sessionActor: req => req.get('x-test-actor') || 'session-a', exclude() {} });
  }
  const server = await listen(app); servers.push(server);
  return addressOf(server);
}
async function signIn(base) {
  const r = await real(base + '/login', { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'password=' + encodeURIComponent(PASS) });
  return r.headers.get('set-cookie').split(';')[0];
}
const nonce = () => crypto.randomBytes(16).toString('hex');
const message = (over = {}) => ({ who: 'dale', text: 'Is the invented bakery groceries? ' + CANARY, picks: [], nonce: nonce(), ...over });
const PAGE = { 'x-atlas-money': 'same-origin', 'content-type': 'application/json' };
const post = (base, cookie, body, headers = {}) => real(base + Bridge.MESSAGES_PATH, { method: 'POST', redirect: 'manual', headers: { ...PAGE, ...(cookie ? { cookie } : {}), ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) });
const read = async (base, cookie, seen = '', headers = {}) => real(base + Bridge.MESSAGES_PATH + (seen ? '?seen=' + seen : ''), { redirect: 'manual', headers: { 'x-atlas-money': 'same-origin', ...(cookie ? { cookie } : {}), ...headers } });
const answer = (base, body, { bearer = REPLY_KEY, headers = {}, method = 'POST' } = {}) => real(base + Bridge.ANSWER_PATH, { method, redirect: 'manual',
  headers: { 'content-type': 'application/json', ...(bearer ? { authorization: 'Bearer ' + bearer } : {}), ...headers }, body: method === 'GET' ? undefined : typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body) });
// Everything a caller can see of a response.
const face = async r => ({ status: r.status, headers: Object.fromEntries([...r.headers].filter(([k]) => k !== 'date')), body: await r.text() });

(async () => {
  say('=== the chat with Money: server side ===');
  await new Promise(resolve => stand.listen(0, '127.0.0.1', resolve)); standBase = addressOf(stand);
  const base = await serve(ENV), cookie = await signIn(base);
  let first;

  await check('a signed-in page\'s message reaches Money once, with the key in the header and only the closed fields in the body', async () => {
    const picks = [{ kind: 'purchase', name: 'Invented Bakery', date: 'Oct 12', amount: '$18.40', row: 'Eating out' }, { kind: 'budget row', name: 'Groceries', amount: '$309 / $450', ref: 'budget:groceries' }];
    const r = await post(base, cookie, message({ who: 'amanda', picks }));
    assert.equal(r.status, 200);
    first = (await r.json()).message;
    assert.match(first.id, /^msg-[0-9a-f]{32}$/);
    assert.equal(first.state, 'sent');
    assert.equal(inbox.length, 1);
    assert.equal(inbox[0].method, 'POST');
    assert.equal(inbox[0].headers.authorization, 'Bearer ' + WEBHOOK_KEY);
    assert.equal(inbox[0].headers['content-type'], 'application/json');
    assert.ok(!('cookie' in inbox[0].headers) && !('referer' in inbox[0].headers) && !('origin' in inbox[0].headers), 'no session data goes along');
    assert.deepEqual(JSON.parse(inbox[0].body), { id: first.id, from: 'Amanda', text: 'Is the invented bakery groceries? ' + CANARY, answering: null, question: null, selected: picks });
    assert.equal(asked[0].options.redirect, 'manual');
    assert.ok(asked[0].options.signal instanceof AbortSignal && Bridge.SEND_TIMEOUT_MS <= 10000);
  });

  await check('Money\'s answer to that message is shown to the page as it came, markup and all, as plain JSON text', async () => {
    const text = 'Yes.\n<img src=x onerror=alert(1)> https://example.test OK?';
    const r = await answer(base, { id: first.id, text });
    assert.equal(r.status, 200); assert.deepEqual(await r.json(), { status: 'ok' });
    const got = await (await read(base, cookie)).json();
    assert.deepEqual(got.messages.map(m => [m.who, m.state, m.to]), [['amanda', 'answered', undefined], ['money', undefined, first.id]]);
    assert.equal(got.messages[1].text, text);
    assert.deepEqual(got.messages[0].picks, ['Invented Bakery', 'Groceries']);
    assert.equal((await read(base, cookie, got.mark)).status, 204, 'nothing new: an empty reply');
    assert.equal((await answer(base, { id: first.id, text })).status, 200, 'the same answer twice is taken once');
    assert.equal((await (await read(base, cookie)).json()).messages.length, 2);
  });

  await check('a tapped yes tells Money which sentence it answers, word for word; a typed one names none, and the other devices see which', async () => {
    const own = await serve(ENV), c = await signIn(own), told = () => JSON.parse(inbox.at(-1).body), list = async () => (await (await read(own, c)).json()).messages;
    const asked = (await (await post(own, c, message({ text: 'one' }))).json()).message;
    await answer(own, { id: asked.id, text: 'Move it to Gifts.\nOK?' });
    const line = (await list()).at(-1).id, yes = (await (await post(own, c, message({ text: 'Yes', line }))).json()).message;
    assert.deepEqual(told(), { id: yes.id, from: 'Dale', text: 'Yes', answering: asked.id, question: 'Move it to Gifts.\nOK?', selected: [] });
    await answer(own, { id: yes.id, text: 'Done.' });
    await post(own, c, message({ text: 'yes', line: null })); assert.deepEqual([told().answering, told().question], [null, null]);
    assert.deepEqual((await list()).map(m => m.line), [null, undefined, line, undefined, null]);
  });

  await check('one answer to one question: refused when the line is unknown, is not Money\'s newest word on it, or has an answer from any phone', async () => {
    const own = await serve(ENV), c = await signIn(own), say = body => post(own, c, message(body)), state = async r => [r.status, r.status === 200 ? (await r.json()).message.state : await r.text()];
    const outdated = [409, '{"status":"outdated"}'], lines = async () => (await (await read(own, c)).json()).messages.filter(m => m.who === 'money');
    const asks = async (id, text) => { assert.equal((await answer(own, { id, text })).status, 200); return (await lines()).at(-1).id; };
    // Every yes and no so far gets its answer first: what is written after one would wait for it.
    const settled = async () => { for (const m of (await (await read(own, c)).json()).messages) if (m.decides && ['sent', 'maybe'].includes(m.state)) assert.equal((await answer(own, { id: m.id, text: 'Done.' })).status, 200); };
    const ask = async () => { await settled(); const { id } = (await (await say({ text: 'A' })).json()).message; return { id, line: await asks(id, 'The bakery to Gifts. OK?') }; };
    const count = () => inbox.length;
    // Money asks twice about one message: only its newest sentence can be answered.
    const a = await ask(), newer = await asks(a.id, 'I meant the whole 480 to Gifts. OK?'); let n = count();
    assert.deepEqual(await state(await say({ text: 'Yes', line: a.line })), outdated);
    assert.deepEqual(await state(await say({ text: 'Yes', line: 'msg-' + 'a'.repeat(32) })), outdated, 'an unknown line');
    assert.deepEqual(await state(await say({ text: 'Yes', line: a.id })), outdated, 'a line that is not Money\'s');
    assert.equal(count(), n, 'none of them went out');
    assert.deepEqual(await state(await say({ text: 'Yes', line: newer })), [200, 'sent']); assert.equal(JSON.parse(inbox.at(-1).body).question, 'I meant the whole 480 to Gifts. OK?');
    // Two phones at once, in both orders: the one that comes first goes out, the other does not.
    for (const [one, two] of [['Yes', 'No'], ['No', 'Yes']]) {
      const q = await ask(); let release; const held = new Promise(resolve => { release = resolve; }); n = count();
      behave = async (_req, res) => { await held; res.end('accepted'); };
      const first = say({ text: one, line: q.line, who: 'dale' }); while (count() === n) await new Promise(resolve => setTimeout(resolve, 5));
      assert.deepEqual(await state(await say({ text: two, line: q.line, who: 'amanda' })), outdated, 'while the first is on its way');
      release(); assert.deepEqual(await state(await first), [200, 'sent']);
      assert.deepEqual(await state(await say({ text: two, line: q.line })), outdated, 'and after it'); behave = (_req, res) => res.end('accepted');
      const both = await ask(); n = count();
      const pair = await Promise.all([say({ text: one, line: both.line }), say({ text: two, line: both.line })]);
      assert.deepEqual(pair.map(r => r.status).sort(), [200, 409]); assert.equal(count(), n + 1, 'exactly one');
    }
    // A failed answer blocks nothing; once another has been taken, the failed one cannot follow it.
    const f = await ask(), lost = message({ text: 'Yes', line: f.line }); behave = (_req, res) => { res.writeHead(404); res.end(); };
    assert.deepEqual(await state(await post(own, c, lost)), [200, 'failed']); behave = (_req, res) => res.end('accepted');
    const no = { text: 'No', line: f.line }; assert.deepEqual(await state(await say(no)), [200, 'sent']); n = count();
    assert.deepEqual(await state(await post(own, c, lost)), outdated, 'Send again'); assert.equal(count(), n);
    // The same tap repeated by a phone that lost the reply gets what became of it, not a refusal.
    const own2 = await serve(ENV), c2 = await signIn(own2), g = (await (await post(own2, c2, message({ text: 'A' }))).json()).message;
    await answer(own2, { id: g.id, text: 'The bakery to Gifts. OK?' });
    const line = (await (await read(own2, c2)).json()).messages.at(-1).id, same = message({ text: 'Yes', line }); await post(own2, c2, same); n = count();
    assert.deepEqual(await state(await post(own2, c2, same)), [200, 'sent']); assert.equal(count(), n);
    for (let i = 0; i < 40; i++) assert.equal((await post(own2, c2, message({ text: 'Yes', line }))).status, 409);
    await answer(own2, { id: (await (await read(own2, c2)).json()).messages.at(-1).id, text: 'Done.' });
    assert.equal((await post(own2, c2, message({ text: 'A plain one' }))).status, 200, 'refusals spend nothing of the allowance');
  });

  await check('an answer that Money may have closes its question for every other one, and only the same one can be sent again', async () => {
    const own = await serve(ENV), c = await signIn(own), say = body => post(own, c, message(body)), state = async r => [r.status, r.status === 200 ? (await r.json()).message.state : ''];
    const { id } = (await (await say({ text: 'A' })).json()).message; await answer(own, { id, text: 'The bakery to Gifts. OK?' });
    const line = (await (await read(own, c)).json()).messages.at(-1).id, yes = message({ text: 'Yes', line }), timeout = AbortSignal.timeout;
    AbortSignal.timeout = () => timeout.call(AbortSignal, 120); behave = (_req, res) => { setTimeout(() => res.end('accepted'), 400); }; // Money has it at once and replies too late
    try { assert.deepEqual(await state(await post(own, c, yes)), [200, 'maybe']); } finally { AbortSignal.timeout = timeout; }
    behave = (_req, res) => res.end('accepted'); const n = inbox.length;
    assert.equal((await say({ text: 'No', line, who: 'amanda' })).status, 409); assert.equal((await say({ text: 'Yes', line })).status, 409); assert.equal(inbox.length, n, 'no second answer went out');
    assert.deepEqual(await state(await post(own, c, yes)), [200, 'sent']); assert.equal(JSON.parse(inbox.at(-1).body).id, JSON.parse(inbox.at(-2).body).id, 'the same message, the same id');
    await answer(own, { id: JSON.parse(inbox.at(-1).body).id, text: 'Done.' });
    const next = (await (await say({ text: 'B' })).json()).message.id; await answer(own, { id: next, text: 'One. OK?' });
    const old = message({ text: 'Yes', line: (await (await read(own, c)).json()).messages.at(-1).id }); behave = req => req.socket.destroy();
    assert.deepEqual(await state(await post(own, c, old)), [200, 'maybe']); behave = (_req, res) => res.end('accepted');
    await answer(own, { id: next, text: 'I meant two. OK?' }); assert.equal((await post(own, c, old)).status, 409, 'not after Money has written something newer');
  });

  await check('what is written after a yes or a no waits for its answer, on every phone, and goes out in its order', async () => {
    let now = 1e12; const own = await serve(ENV, () => now), say = (body, who = 'session-a') => post(own, null, message(body), { 'x-test-actor': who }), list = async () => (await (await read(own, null)).json()).messages;
    const told = () => inbox.map(m => JSON.parse(m.body)), state = async text => (await list()).find(m => m.text === text)?.state, sent = async text => { for (let i = 0; i < 200 && told().at(-1).text !== text; i++) await new Promise(resolve => setTimeout(resolve, 5)); return told().at(-1); };
    const ask = async text => { const { id } = (await (await say({ text })).json()).message; assert.equal((await answer(own, { id, text: text + '? OK?' })).status, 200); return (await list()).at(-1).id; };
    const line = await ask('Move it'), yes = (await (await say({ text: 'Yes', line })).json()).message; assert.deepEqual([yes.state, yes.decides], ['sent', true]); let n = inbox.length;
    assert.equal((await (await say({ text: 'And another thing' })).json()).message.state, 'held');
    assert.equal((await (await say({ text: 'Amanda here', who: 'amanda' }, 'session-b')).json()).message.state, 'held');
    assert.equal(inbox.length, n, 'nothing overtakes the yes');
    for (const text of ['No wait, not that one', 'Hold on', 'not that one!', 'Leave it']) assert.equal((await (await say({ text })).json()).message.state, 'sent', 'but a typed no is meant to: ' + text); n = inbox.length;
    await answer(own, { id: yes.id, text: 'Done.' }); await sent('Amanda here');
    assert.deepEqual(told().slice(n).map(m => m.text), ['And another thing', 'Amanda here']); assert.equal(await state('And another thing'), 'sent');
    // A second yes waits like any other message; what was asked about has changed meanwhile: it is not sent at all.
    const one = await ask('First'), two = await ask('Second'), second = (await list()).at(-1).to, first = (await (await say({ text: 'Yes', line: one })).json()).message;
    const held = message({ text: 'No', line: two }); assert.equal((await (await post(own, null, held)).json()).message.state, 'held'); assert.equal((await say({ text: 'Yes', line: two })).status, 409, 'it already has its answer');
    await say({ text: 'Last' }); await answer(own, { id: second, text: 'I meant the garage. OK?' }); n = inbox.length;
    await answer(own, { id: first.id, text: 'Done.' }); await sent('Last'); assert.deepEqual(told().slice(n).map(m => m.text), ['Last']); assert.equal(await state('No'), 'changed');
    // A yes that surely failed holds nothing back; one without an answer holds for five minutes.
    const lost = await ask('Third'); behave = (_req, res) => { res.writeHead(404); res.end(); };
    assert.equal((await (await say({ text: 'Yes', line: lost })).json()).message.state, 'failed'); behave = (_req, res) => res.end('accepted'); assert.equal((await (await say({ text: 'Free' })).json()).message.state, 'sent');
    await say({ text: 'Yes', line: lost }); assert.equal((await (await say({ text: 'Too soon' })).json()).message.state, 'held');
    now += Bridge.HOLD_MS; assert.equal((await (await say({ text: 'After that' })).json()).message.state, 'held', 'in its order, behind what waits');
    // "OK" as an answer to Money's question holds like a tap; as a plain word it does not.
    const other = await serve(ENV, () => now); const plain = (await (await post(other, null, message({ text: 'ok' }))).json()).message; assert.equal(plain.decides, false);
    await answer(other, { id: plain.id, text: 'Move it? OK?' }); assert.equal((await (await post(other, null, message({ text: 'ok.' }))).json()).message.decides, true); assert.equal((await (await post(other, null, message({ text: 'next' }))).json()).message.state, 'held');
  });

  await check('nothing overtakes a message that is being released: what is written meanwhile, on any phone, goes out after it', async () => {
    const own = await serve(ENV, () => 1e12), say = (body, who = 'session-a') => post(own, null, message(body), { 'x-test-actor': who }), json = async r => (await r).json(), list = async () => (await json(read(own, null))).messages;
    const told = () => inbox.map(m => JSON.parse(m.body).text), until = async (is, what) => { for (let i = 0; i < 400; i++) { if (is()) return; await new Promise(resolve => setTimeout(resolve, 5)); } throw new Error('deadline: ' + what); };
    const ask = async text => { const { id } = (await json(say({ text }))).message; await answer(own, { id, text: text + '? OK?' }); return (await list()).at(-1).id; };
    let go; const slowly = () => { behave = (_req, res) => new Promise(resolve => { go = () => { res.end('accepted'); resolve(); }; }); }, atOnce = () => { behave = (_req, res) => res.end('accepted'); };
    const other = await ask('Other'), line = await ask('Move it'), yes = (await json(say({ text: 'Yes', line }))).message; let n = inbox.length;
    assert.equal((await json(say({ text: 'Waited' }))).message.state, 'held');
    slowly(); await answer(own, { id: yes.id, text: 'Done.' }); await until(() => inbox.length === n + 1, 'the release'); const release = go; atOnce();
    // Money has not taken "Waited" yet. Three more, from two phones, one of them a yes to another question, one a typed no.
    assert.equal((await json(say({ text: 'Written next' }, 'session-b'))).message.state, 'held');
    const second = (await json(say({ text: 'Yes', line: other }))).message; assert.equal(second.state, 'held');
    assert.equal((await json(say({ text: 'And then' }))).message.state, 'held'); assert.deepEqual(told().slice(n), ['Waited'], 'in flight, and nothing beside it');
    assert.equal((await json(say({ text: 'No, stop' }))).message.state, 'sent', 'a typed no is still meant to overtake');
    release(); await until(() => told().slice(n).length === 4, 'the next two'); assert.deepEqual(told().slice(n), ['Waited', 'No, stop', 'Written next', 'Yes']);
    await answer(own, { id: second.id, text: 'Done.' }); await until(() => told().slice(n).length === 5, 'the last'); assert.equal(told().at(-1), 'And then');
    assert.equal((await json(say({ text: 'Free again' }))).message.state, 'sent');
    // A message that failed and is sent again is written now, as far as Money is concerned: behind an open yes it waits like a new one.
    behave = (_req, res) => { res.writeHead(404); res.end(); }; const lost = message({ text: 'Lost once' }); assert.equal((await json(post(own, null, lost))).message.state, 'failed'); atOnce();
    const last = (await json(say({ text: 'Yes', line: await ask('Third') }))).message; n = inbox.length; assert.equal((await json(post(own, null, lost))).message.state, 'held'); assert.equal(inbox.length, n);
    await answer(own, { id: last.id, text: 'Done.' }); await until(() => inbox.length === n + 1, 'after the yes'); assert.equal(told().at(-1), 'Lost once');
  });

  await check('a late answer to an old yes changes nothing about the newer question', async () => {
    const own = await serve(ENV, () => 1e12), say = async body => (await post(own, null, message(body))).json(), list = async () => (await (await read(own, null)).json()).messages;
    const a = (await say({ text: 'The bakery' })).message; await answer(own, { id: a.id, text: 'Move the bakery. OK?' }); const yesA = (await say({ text: 'Yes', line: (await list()).at(-1).id })).message;
    const b = (await say({ text: 'Wait, first the garage' })).message; assert.equal(b.state, 'sent'); await answer(own, { id: b.id, text: 'Move the garage. OK?' }); const askedB = (await list()).at(-1).id;
    await answer(own, { id: yesA.id, text: 'The bakery is moved.' }); // twenty minutes late
    const yesB = (await say({ text: 'Yes', line: askedB })).message; assert.equal(yesB.state, 'sent'); assert.deepEqual((({ answering, question }) => [answering, question])(JSON.parse(inbox.at(-1).body)), [b.id, 'Move the garage. OK?']);
    await answer(own, { id: yesA.id, text: 'And its note too.' }); assert.equal((await list()).find(m => m.id === yesB.id).state, 'sent', 'only its own answer settles it');
  });

  await check('a typed yes or no is the answer to the one open question, like a tap: the first counts, the second is refused, and the question is over', async () => {
    const fresh = async () => { const own = await serve(ENV, () => 1e12), say = body => post(own, null, message(body)), json = async body => (await (await say(body)).json()).message, list = async () => (await (await read(own, null)).json()).messages, told = () => JSON.parse(inbox.at(-1).body);
      const ask = async (text, reply) => { const { id } = await json({ text }); await answer(own, { id, text: reply || text + '? OK?' }); return (await list()).at(-1).id; }; return { own, say, json, list, told, ask, done: (m, text = 'Done.') => answer(own, { id: m.id, text }) }; };
    for (const [typed, reply] of [['yes', 'Done.'], ['no', 'OK, left it alone.'], ['Ok.', 'Done.']]) {
      for (const names of [true, false]) { const { say, json, told, ask, done } = await fresh(), line = await ask('Move it'), first = await json({ text: typed, line: names ? line : null });
      assert.deepEqual([first.line, first.decides, told().answering !== null, told().question], names ? [line, true, true, 'Move it? OK?'] : [null, true, false, null], typed + ': only the page names the question');
      let n = inbox.length; assert.equal((await say({ text: 'Yes', line })).status, 409); assert.equal((await say({ text: 'yes' })).status, 409, 'typed on the second phone'); await done(first, reply); assert.equal((await say({ text: 'Yes', line })).status, 409); assert.equal(inbox.length, n);
      assert.equal((await json({ text: 'ok' })).decides, false, 'nothing is open any more'); assert.equal((await json({ text: 'And this' })).state, 'sent', 'so nothing waits');
    } }
    { const { say, json, told, ask } = await fresh(), line = await ask('Move it'); await json({ text: 'Yes', line }); const n = inbox.length; assert.equal((await say({ text: 'yes' })).status, 409, 'tapped, then typed'); assert.equal(inbox.length, n);
      assert.equal((await json({ text: 'no' })).state, 'sent', 'a typed no still overtakes'); assert.equal(told().answering, null); }
    { const { json, told, ask, done } = await fresh(), one = await ask('Move one'), two = await ask('Move two'), typed = await json({ text: 'yes' }); assert.deepEqual([typed.line, told().answering], [null, null], 'two are open: Money asks which one'); await done(typed, 'Which one?');
      const first = await json({ text: 'Yes', line: one }); assert.equal(first.state, 'sent'); await done(first); assert.equal((await json({ text: 'Yes', line: two })).state, 'sent', 'and both can still be answered'); }
    { const { say, json, told, ask, done } = await fresh(), line = await ask('Move it to Gifts'); await done(await json({ text: 'To Fuel instead' }), 'It is in Fuel now.'); const n = inbox.length + 1, ok = await json({ text: 'ok' });
      assert.deepEqual([inbox.length, ok.line, told().answering, told().question], [n, null, null, null], 'an ok to what Money said since does not confirm the older question'); await done(ok); assert.equal((await say({ text: 'Yes', line })).status, 409, 'which is over, as on the page'); }
    { const { say, json, ask } = await fresh(), line = await ask('Move it'); assert.equal((await json({ text: 'No, leave it where it is' })).state, 'sent'); assert.equal((await say({ text: 'Yes', line })).status, 409, 'a no with more words closes it too'); }
    // Sent again, it is what it was: an ok that named no question names none now.
    { const { own, ask, told } = await fresh(); await ask('Move it'); const ok = message({ text: 'ok' }); behave = (_req, res) => { res.writeHead(404); res.end(); }; await post(own, null, ok); behave = (_req, res) => res.end('accepted'); const n = inbox.length;
      assert.equal((await (await post(own, null, ok)).json()).message.state, 'sent'); assert.deepEqual([inbox.length, told().text, told().answering, told().question], [n + 1, 'ok', null, null]); }
    { const { own, json, ask, done } = await fresh(), line = await ask('Move it'), yes = message({ text: 'yes' }); behave = (_req, res) => { res.writeHead(404); res.end(); }; assert.equal((await (await post(own, null, yes)).json()).message.state, 'failed'); behave = (_req, res) => res.end('accepted');
      const no = await json({ text: 'No', line }); assert.equal(no.state, 'sent', 'a typed yes that surely failed leaves it open'); assert.equal((await post(own, null, yes)).status, 409, 'and cannot follow the No'); await done(no); }
  });

  await check('a delivered yes without an answer can be asked again after a minute: the same message, the same id, once', async () => {
    let now = 1e12; const own = await serve(ENV, () => now), say = body => post(own, null, message(body));
    const { id } = (await (await say({ text: 'A' })).json()).message; await answer(own, { id, text: 'Move it. OK?' });
    const yes = message({ text: 'Yes', line: (await (await read(own, null)).json()).messages.at(-1).id }), send = async () => (await (await post(own, null, yes)).json()).message; await send(); let n = inbox.length;
    now += Bridge.ASK_AGAIN_MS - 1; await send(); assert.equal(inbox.length, n, 'too soon'); now += 1; await send(); await send(); assert.equal(inbox.length, n + 1, 'once');
    assert.deepEqual(JSON.parse(inbox.at(-1).body), JSON.parse(inbox.at(-2).body), 'word for word the same');
    now += Bridge.ASK_AGAIN_MS; behave = (_req, res) => { res.writeHead(404); res.end(); }; assert.equal((await send()).state, 'sent', 'a refusal does not take the first delivery back'); behave = (_req, res) => res.end('accepted');
    const plain = message({ text: 'B' }); await answer(own, { id: (await send()).id, text: 'Done.' }); await post(own, null, plain); now += Bridge.ASK_AGAIN_MS; n = inbox.length; await post(own, null, plain); assert.equal(inbox.length, n, 'an ordinary message is not sent twice');
  });

  await check('without the right key the answer address is an unknown address: same status, headers and body, signed in or not', async () => {
    const good = { id: first.id, text: CANARY };
    for (const session of [null, cookie]) {
      const extra = session ? { cookie: session } : {};
      const unknown = method => real(base + '/money/nothing-here', { method, redirect: 'manual', headers: { 'content-type': 'application/json', ...extra }, body: method === 'GET' ? undefined : JSON.stringify(good) }).then(face);
      const plain = await unknown('POST');
      assert.equal(plain.status, session ? 404 : 302);
      for (const bearer of ['', 'x', REPLY_KEY + 'x', REPLY_KEY.slice(0, -1), WEBHOOK_KEY, PASS]) {
        assert.deepEqual(await face(await answer(base, good, { bearer, headers: extra })), plain, 'a wrong or missing key');
      }
      assert.deepEqual(await face(await answer(base, good, { bearer: '', headers: { ...extra, authorization: 'Basic ' + REPLY_KEY } })), plain, 'another scheme');
      assert.deepEqual(await face(await answer(base, good, { bearer: '', headers: { ...extra, authorization: REPLY_KEY } })), plain, 'no scheme');
      // Another method is an unknown address even with the right key.
      for (const method of ['GET', 'PUT', 'DELETE', 'PATCH']) assert.deepEqual(await face(await answer(base, good, { method, headers: extra })), await unknown(method), method);
    }
    // Not even the ninth wrong key changes the answer, for the wrong or for the right one: nobody can lock Money out.
    for (let i = 0; i < 12; i++) assert.equal((await answer(base, good, { bearer: 'wrong' })).status, 302);
    assert.equal((await answer(base, { id: first.id, text: 'still here' })).status, 200);
  });

  await check('with the right key everything but an answer to a known message gets one short refusal and leaves no trace', async () => {
    const before = await (await read(base, cookie)).json();
    const bad = { 'an unknown id': { id: 'msg-' + '0'.repeat(32), text: CANARY }, 'an id of Money\'s own': { id: before.messages[1].id, text: CANARY },
      'no id': { text: CANARY }, 'no text': { id: first.id }, 'empty text': { id: first.id, text: ' \n ' }, 'text that is no text': { id: first.id, text: { html: CANARY } },
      'a list': [{ id: first.id, text: CANARY }], 'a third field': { id: first.id, text: CANARY, who: 'dale' }, 'an id that is no text': { id: [first.id], text: CANARY },
      'too long a text': { id: first.id, text: 'x'.repeat(Bridge.MAX_ANSWER + 1) }, 'too large a body': { id: first.id, text: 'x'.repeat(40000) },
      'broken JSON': '{"id":"' + first.id + '","text":"' + CANARY, 'a bare word': '"' + CANARY + '"', 'nothing': '', 'a prototype': '{"__proto__":{"id":"' + first.id + '"},"text":"' + CANARY + '"}' };
    for (const [name, body] of Object.entries(bad)) {
      const r = await face(await answer(base, body));
      assert.equal(r.status, 400, name); assert.equal(r.body, '{"status":"refused"}', name);
    }
    for (const type of ['text/plain', 'application/x-www-form-urlencoded', 'text/html']) {
      const r = await face(await answer(base, type.includes('form') ? 'id=' + first.id + '&text=' + CANARY : JSON.stringify({ id: first.id, text: CANARY }), { headers: { 'content-type': type } }));
      assert.equal(r.status, 400, type); assert.equal(r.body, '{"status":"refused"}');
    }
    const packed = await answer(base, zlib.gzipSync(JSON.stringify({ id: first.id, text: CANARY })), { headers: { 'content-encoding': 'gzip' } });
    assert.equal(packed.status, 415, 'a packed body meets the server\'s own refusal, as at any address');
    const after = await (await read(base, cookie)).json();
    assert.equal(after.mark, before.mark, 'nothing changed');
  });

  await check('the page\'s addresses need the session, the page\'s own header and this site; a body has to be the closed shape', async () => {
    const sent = inbox.length;
    for (const who of [null, 'hfd_session=forged.' + CANARY]) {
      assert.equal((await post(base, who, message())).headers.get('location'), '/login');
      assert.equal((await read(base, who)).headers.get('location'), '/login');
    }
    for (const headers of [{ 'x-atlas-money': '' }, { 'x-atlas-money': 'other' }, { 'sec-fetch-site': 'cross-site' }, { 'sec-fetch-site': 'same-site' }]) {
      assert.equal((await post(base, cookie, message(), headers)).status, 403);
      assert.equal((await read(base, cookie, '', headers)).status, 403);
    }
    const pick = { kind: 'purchase', name: 'Invented Bakery' };
    for (const [name, body] of Object.entries({ 'another writer': message({ who: 'money' }), 'an inherited name': message({ who: 'constructor' }), 'no text': message({ text: '  ' }),
      'too long a text': message({ text: 'x'.repeat(Bridge.MAX_TEXT + 1) }), 'a fifth field': { ...message(), balance: 5 }, 'no nonce': { who: 'dale', text: 'x', picks: [] },
      'picks that are no list': message({ picks: pick }), 'too many picks': message({ picks: Array(Bridge.MAX_PICKS + 1).fill(pick) }), 'a pick with more': message({ picks: [{ ...pick, balance: '$5' }] }),
      'a pick of another kind': message({ picks: [{ ...pick, kind: 'account' }] }), 'a pick without a name': message({ picks: [{ kind: 'purchase' }] }), 'too long a name': message({ picks: [{ ...pick, name: 'x'.repeat(81) }] }),
      'an answer to nothing real': message({ line: 'all of them' }), 'an answer to two': message({ line: [first.id, first.id] }), 'a field of the outgoing form': { ...message(), answering: first.id }, 'a made-up reference': message({ picks: [{ ...pick, ref: 'https://example.test' }] }), 'broken JSON': '{', 'too large a body': JSON.stringify(message()) + ' '.repeat(20000) })) {
      const r = await face(await post(base, cookie, body));
      assert.equal(r.status, 400, name); assert.equal(r.body, '{"status":"refused"}', name);
    }
    assert.equal((await post(base, cookie, JSON.stringify(message()), { 'content-type': 'text/plain' })).status, 400);
    assert.equal(inbox.length, sent, 'none of them left the server');
    for (const method of ['PUT', 'DELETE']) assert.equal((await real(base + Bridge.MESSAGES_PATH, { method, headers: { cookie, ...PAGE }, body: '{}' })).status, 404);
  });

  await check('a redirect is not followed; a refusal is a failure, a silence or a broken line only a maybe; the same message can be sent again', async () => {
    const m = message(), tries = [];
    const go = async () => { const r = await post(base, cookie, m); tries.push((await r.json()).message); return tries.at(-1).state; };
    for (const status of [401, 403, 404]) { behave = (_req, res) => { res.writeHead(status); res.end(); }; assert.equal(await go(), 'failed', String(status)); }
    const fetchNow = globalThis.fetch, gone = await listen(express()), nobody = addressOf(gone); await new Promise(resolve => gone.close(resolve)); // nobody there at all
    globalThis.fetch = (_url, options) => real(nobody, options); assert.equal(await go(), 'failed'); globalThis.fetch = fetchNow;
    behave = (req) => req.socket.destroy();
    assert.equal(await go(), 'maybe', 'the line broke after the message had gone');
    behave = (_req, res) => { res.writeHead(404); res.end(); };
    assert.equal(await go(), 'maybe', 'a refused second try does not take the first one back');
    const timeout = AbortSignal.timeout; let asked;
    AbortSignal.timeout = ms => { asked = ms; return timeout.call(AbortSignal, 120); };
    behave = () => {}; // accepts and never replies
    try { assert.equal(await go(), 'maybe'); } finally { AbortSignal.timeout = timeout; }
    assert.equal(asked, Bridge.SEND_TIMEOUT_MS);
    // A reply that never ends is not waited for: only its status counts.
    behave = (_req, res) => { res.writeHead(200); res.write(CANARY); };
    assert.equal(await go(), 'sent');
    const count = inbox.length;
    assert.equal(await go(), 'sent'); assert.equal(inbox.length, count, 'a delivered message is not sent a second time');
    assert.equal(new Set(tries.map(t => t.id)).size, 1, 'one message, one id');
    behave = (_req, res) => res.end('accepted');
  });

  await check('only a reply that turns the message away is a failure: a redirect (not followed), a 202 and an error behind the address leave it open', async () => {
    for (const status of [201, 202, 204, 301, 307, 400, 408, 429, 500, 502, 503, 504]) {
      behave = (_req, res) => { res.writeHead(status, { location: standBase + '/elsewhere' }); res.end(); };
      assert.equal((await (await post(base, cookie, message())).json()).message.state, 'maybe', String(status));
    }
    assert.ok(!touched.includes('/elsewhere'), 'no redirect was followed');
    behave = (_req, res) => res.end('accepted');
  });

  await check('an answer that overtakes the webhook\'s own reply counts', async () => {
    behave = async (_req, res) => { const { id } = JSON.parse(inbox.at(-1).body); assert.equal((await answer(base, { id, text: 'Quick.' })).status, 200); res.writeHead(404); res.end(); };
    assert.equal((await (await post(base, cookie, message())).json()).message.state, 'answered');
    behave = (_req, res) => res.end('accepted');
  });

  await check('limits: messages per session, answers in all, answers to one message', async () => {
    let now = 1e12; const own = await serve(ENV, () => now);
    const states = [];
    for (let i = 0; i < 31; i++) states.push((await post(own, null, message())).status);
    assert.deepEqual([states.slice(0, 30).every(s => s === 200), states[30]], [true, 429]);
    assert.equal((await post(own, null, message(), { 'x-test-actor': 'session-b' })).status, 200, 'another session still writes');
    now += 11 * 60000;
    const { id } = (await (await post(own, null, message())).json()).message;
    for (let i = 0; i < Bridge.MAX_ANSWERS_EACH; i++) assert.equal((await answer(own, { id, text: 'part ' + i })).status, 200);
    assert.equal((await answer(own, { id, text: 'one more' })).status, 400);
    for (let i = 0; i < 594; i++) assert.equal((await answer(own, { id, text: 'part 0' })).status, 200, 'repeats do not use the limit up');
    assert.equal((await answer(own, { id, text: 'part 0' })).status, 400, 'the six hundred and first in ten minutes is refused like anything else');
    now += 11 * 60000;
    assert.equal((await answer(own, { id, text: 'part 0' })).status, 200);
  });

  await check('the conversation is bounded in number and in age, and a new server knows nothing of it', async () => {
    let now = 1e12; const own = await serve(ENV, () => now);
    const ids = [];
    for (let i = 0; i < 70; i++) { if (i % 25 === 0) now += 11 * 60000; ids.push((await (await post(own, null, message())).json()).message.id); }
    const all = await (await read(own, null)).json();
    assert.equal(all.messages.length, Bridge.MAX_MESSAGES);
    assert.equal((await answer(own, { id: ids[0], text: 'late' })).status, 400, 'what was dropped is unknown');
    now += Bridge.MAX_AGE_MS + 1;
    assert.equal((await answer(own, { id: ids[69], text: 'late' })).status, 400);
    assert.deepEqual((await (await read(own, null)).json()).messages, []);
    const next = await (await read(await serve(ENV, () => now), null)).json();
    assert.deepEqual(next.messages, []);
    assert.notEqual(next.mark.split('.')[0], all.mark.split('.')[0], 'and the page can tell that it began anew');
  });

  await check('the page gets the script and its mark with the settings, and today\'s page without them; the CSP is unchanged', async () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8').replace(/\r\n/g, '\n');
    const get = async (b, c, p = '/') => { const r = await real(b + p, { headers: { cookie: c } }); assert.equal(r.headers.get('content-security-policy'), CSP); return r; };
    const on = await (await get(base, cookie)).text();
    assert.ok(on.includes('<script src="/money-bot.js"></script>') && on.includes(Bridge.ON_MARK) && !SECRETS.some(s => on.includes(s)));
    for (const name of Object.values(Bridge.NAMES)) {
      for (const gone of [undefined, '']) {
        const env = { ...ENV, [name]: gone }; if (gone === undefined) delete env[name];
        const off = await serve(env), c = await signIn(off);
        const html = (await (await get(off, c)).text()).replace(/\r\n/g, '\n');
        assert.ok(!/money/i.test(html), 'nothing of it in the page');
        assert.equal(html.replace(/(class="running-build"[^>]*>)[^<]*/, '$1'), source.replace('<script src="/money-bot.js"></script>\n', '').replace(/(class="running-build"[^>]*>)[^<]*/, '$1'));
        const unknown = await face(await real(off + '/money/nothing-here', { method: 'POST', redirect: 'manual', headers: { cookie: c, 'content-type': 'application/json' }, body: '{}' }));
        assert.deepEqual(await face(await answer(off, { id: first.id, text: 'x' }, { headers: { cookie: c } })), unknown);
        assert.deepEqual(await face(await post(off, c, message())), unknown);
        assert.equal((await read(off, c)).status, 404);
      }
    }
  });

  await check('settings that cannot be used switch it off, with one line that names no value', async () => {
    const start = written.length;
    const bad = [{ MONEY_WEBHOOK_URL: 'http://money.example.test/run' }, { MONEY_WEBHOOK_URL: 'https://me:' + CANARY + '@money.example.test/' }, { MONEY_WEBHOOK_URL: CANARY }, { MONEY_WEBHOOK_URL: ' ' + URL_OUT },
      { MONEY_REPLY_KEY: REPLY_KEY.slice(0, 31) }, { MONEY_REPLY_KEY: 'a'.repeat(40) }, { MONEY_REPLY_KEY: WEBHOOK_KEY }, { MONEY_REPLY_KEY: ENV.SESSION_SECRET }, { MONEY_WEBHOOK_KEY: PASS }, { MONEY_WEBHOOK_KEY: 'line\nbreak-0123456789' }];
    for (const over of bad) assert.equal(Bridge.create({ env: { ...ENV, ...over } }).on, false, Object.keys(over)[0]);
    assert.deepEqual(new Set(written.slice(start).map(l => l.trim())), new Set(['money chat is off: its settings are not usable']));
    assert.equal(Bridge.create({ env: ENV }).on, true);
    const quiet = written.length; Bridge.create({ env: {} }); assert.equal(written.length, quiet, 'and nothing at all when it is simply not set up');
  });

  await check('the bridge is handed no reading: it takes the settings and a session name, and needs no other module of Atlas', async () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'money-bridge.js'), 'utf8');
    assert.deepEqual([...source.matchAll(/require\('([^']+)'\)/g)].map(m => m[1]).sort(), ['./client-timing.js', 'express', 'node:crypto']);
    assert.ok(!/process\.env|writeFile|appendFile|data\.json/.test(source));
    const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    assert.deepEqual(server.match(/moneyBridge\.\w+\([^\n]*/g), ['moneyBridge.mountAnswer(app);', 'moneyBridge.mountPage(app, { sessionActor, exclude: RequestTiming.exclude });',
      "moneyBridge.page(fs.readFileSync(path.join(__dirname, 'public', 'index.html'), 'utf8'))"]);
    assert.ok(!inbox.some(m => m.body.includes('CANARY-balance')));
  });

  await check('browser fate proof: unknown/moved list is not a delivery refusal', async () => {
    require('./lib/money-chat-fate-proof')();
  });
  await check('a repeat needs the same running bridge and its proof', async () => {
    const own = await serve(ENV), c = await signIn(own);
    const mark = (await (await read(own, c)).json()).mark;
    const unsent = message({ text: 'Invented unsent note', retryMark: mark, retryId: null });
    let n = inbox.length;
    const first = await (await post(own, c, unsent)).json();
    assert.equal(inbox.length, n + 1, 'same unpruned run admits an as-yet unseen nonce');
    const other = await serve(ENV), c2 = await signIn(other);
    n = inbox.length;
    const repeat = { ...unsent, retryMark: first.mark, retryId: first.message.id };
    const refused = await post(other, c2, repeat);
    assert.equal(refused.status, 409);
    assert.deepEqual(await refused.json(), { status: 'unknown' });
    assert.equal(inbox.length, n, 'lost run never creates a new outbound id');
    const same = await (await post(own, c, repeat)).json();
    assert.equal(same.message.id, first.message.id);
    assert.equal(inbox.length, n, 'known delivered message is not sent again');
    const wrong = await post(own, c, { ...repeat, retryId: 'msg-' + 'a'.repeat(32) });
    assert.equal(wrong.status, 409); assert.equal(inbox.length, n);
    const movedInput = message({ retryMark: mark, retryId: null });
    const moved = await post(own, c, movedInput);
    assert.equal(moved.status, 200); assert.equal(inbox.length, n + 1, 'unrelated admissions do not remove nonce proof');
    const movedBody = await moved.json();
    const delayed = await post(own, c, { ...movedInput, retryMark: null, retryId: null });
    assert.equal((await delayed.json()).message.id, movedBody.message.id);
    assert.equal(inbox.length, n + 1, 'a first POST arriving after its safe repeat cannot mint another id');
    const fresh = await post(other, c2, message({ text: 'A deliberately new message' }));
    assert.equal(fresh.status, 200); assert.equal(inbox.length, n + 2);
  });

  await check('the retry window survives unrelated writes, but not forgotten nonces, and a first 429 admits nothing', async () => {
    let now = 1e12; const own = await serve(ENV, () => now);
    const mark = (await (await read(own, null)).json()).mark;
    const held = message({ retryMark: mark, retryId: null });
    const n = inbox.length;
    for (let i = 0; i < 30; i++) assert.equal((await post(own, null, message())).status, 200);
    const refused = message({ text: 'Invented rate refused' });
    assert.equal((await post(own, null, refused)).status, 429);
    assert.equal(inbox.length, n + 30);
    now += 11 * 60000;
    assert.equal((await post(own, null, refused)).status, 200);
    assert.equal(inbox.length, n + 31);
    for (let i = 0; i < 30; i++) assert.equal((await post(own, null, message(), { 'x-test-actor': 'session-b' })).status, 200);
    assert.equal((await post(own, null, held, { 'x-test-actor': 'session-c' })).status, 409);
    const freshMark = (await (await read(own, null)).json()).mark;
    const old = message({ retryMark: freshMark, retryId: null });
    now += Bridge.MAX_AGE_MS + 1;
    assert.equal((await post(own, null, old)).status, 409);
    assert.equal(inbox.length, n + 61);
  });

  await check('no key, no address and no word of a message was written to any log line; a page that keeps asking writes none', async () => {
    const lines = written.length;
    for (let i = 0; i < 3; i++) await read(base, cookie);
    await new Promise(resolve => setTimeout(resolve, 40));
    assert.equal(written.length, lines);
    const all = written.join('\n');
    for (const secret of [...SECRETS, CANARY, 'Invented Bakery', first.id]) assert.ok(!all.includes(secret), 'found in a log line');
    assert.ok(written.some(l => l.includes('{"type":"money-chat","outcome":"not-delivered","surely":')), 'positive control: the log was being read');
  });

  say(`ALL MONEY BRIDGE CHECKS PASSED (${passed})`);
})().catch(error => { process.exitCode = 1; console.error(error); }).finally(() => {
  for (const s of [...servers, stand]) { s.close(); s.closeAllConnections(); }
});
