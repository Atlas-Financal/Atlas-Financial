'use strict';
// A typed stop that has reached the server before the claim cancels the
// unclaimed Yes, even if the assistant fetched it. Once a claim has left
// Atlas, the server cannot revoke that permit; it must keep the shared lock.
// Two separate questions may describe one change: after one claimed outcome,
// another Yes based on the earlier reading needs a fresh question.
// Invented requests and freshly generated test keys, no ledger/no Internet.
const assert = require('node:assert/strict');
const { test, after } = require('node:test');
const crypto = require('node:crypto');
const express = require('express');
const B = require('../scripts/money-bridge');
const key = label => label + '-' + crypto.randomBytes(24).toString('base64url');
const env = { MONEY_WEBHOOK_URL: 'https://money.example.test/only-invented',
  MONEY_WEBHOOK_KEY: key('out'), MONEY_REPLY_KEY: key('back'), JAMES_CHAT_KEY: key('stand') };
const realFetch = globalThis.fetch, servers = [];
globalThis.fetch = async url => {
  assert.equal(String(url), env.MONEY_WEBHOOK_URL);
  return { status: 200, body: null };
};
after(() => { globalThis.fetch = realFetch; for (const server of servers) { server.close(); server.closeAllConnections(); } });

async function home() {
  let now = 1e12; // keep several requests in the same millisecond on purpose
  const app = express(), b = B.create({ env, clock: () => now });
  b.mountAnswer(app); b.mountPage(app, { sessionActor: req => req.get('x-test-actor'), exclude() {} });
  const base = await new Promise(resolve => {
    const server = app.listen(0, '127.0.0.1', () => { servers.push(server); resolve('http://127.0.0.1:' + server.address().port); });
  });
  const auth = by => ({ authorization: 'Bearer ' + (by === 'money' ? env.MONEY_REPLY_KEY : env.JAMES_CHAT_KEY), 'content-type': 'application/json' });
  const post = async (text, line = null, who = 'dale', nonce = crypto.randomBytes(16).toString('hex')) => {
    const r = await realFetch(base + B.MESSAGES_PATH, { method:'POST', headers:{ 'x-atlas-money':'same-origin', 'content-type':'application/json', 'x-test-actor':who },
      body:JSON.stringify({ text, line, who, nonce, picks:[] }) });
    return r.status === 200 ? (await r.json()).message : r.status;
  };
  const read = async () => (await (await realFetch(base + B.MESSAGES_PATH, { headers:{ 'x-atlas-money':'same-origin' } })).json());
  const of = async id => (await read()).messages.find(m => m.id === id);
  const fetchJames = async () => (await (await realFetch(base + B.JAMES_WAITING_PATH, { headers:auth('james') })).json()).messages;
  const answer = (m, by, text, completed = false) => realFetch(base + (by === 'money' ? B.ANSWER_PATH : B.JAMES_ANSWER_PATH), {
    method:'POST', headers:auth(by), body:JSON.stringify({ id:m.id, text, ...(completed && { completed }) }) }).then(r => r.status);
  const claim = (m, by) => realFetch(base + (by === 'money' ? B.CLAIM_PATH : B.JAMES_CLAIM_PATH), {
    method:'POST', headers:auth(by), body:JSON.stringify({ id:m.id }) }).then(r => r.status);
  const ask = async (by = 'james', text = 'Move the invented purchase') => {
    const request = await post(text);
    if (by === 'james') assert.ok((await fetchJames()).some(x => x.id === request.id));
    assert.equal(await answer(request, by, text + '. OK?'), 200);
    return (await read()).messages.at(-1).id;
  };
  const advance = ms => { now += ms; };
  const silence = async () => {
    const first = await post('Anyone?'); now += B.MONEY_SILENT_MS;
    assert.ok((await fetchJames()).some(m => m.id === first.id));
    assert.equal(await answer(first, 'james', 'Here.'), 200);
  };
  return { post, read, of, fetchJames, answer, claim, ask, silence, advance };
}
for (const stop of ['No wait', 'STOP.', 'cancel the change']) test('fetched Yes then ' + stop + ' before claim', async () => {
  const w = await home(); await w.silence();
  const yes = await w.post('Yes', await w.ask());
  assert.deepEqual((await w.fetchJames()).map(m => m.id), [yes.id]);
  assert.equal((await w.post(stop, null, 'amanda')).by, 'james');
  // The real HTTP claim is the write frontier. No grant and no retry.
  assert.equal(await w.claim(yes, 'james'), 400);
  assert.equal((await w.of(yes.id)).state, 'changed');
  assert.deepEqual((await w.fetchJames()).map(m => m.text), [stop]);
  assert.equal((await w.post('Yes', yes.line, yes.who, yes.nonce)).state, 'changed');
  assert.equal(await w.answer(yes, 'james', 'Late message. OK?'), 200);
  assert.equal((await w.read()).messages.at(-1).over, true);
  assert.equal(await w.claim(yes, 'james'), 400);
});
test('a No before Money claims also cancels, without freeing an already delivered claim', async () => {
  const w = await home(), yes = await w.post('Yes', await w.ask('money'));
  await w.post('No', null, 'amanda'); assert.equal(await w.claim(yes, 'money'), 400);
  const newer = await w.post('Yes', await w.ask('money')); assert.equal(await w.claim(newer, 'money'), 200);
  await w.post('Stop'); assert.equal((await w.read()).claimOpen, true, 'a delivered permit is irrevocable here');
  assert.equal(await w.claim(newer, 'money'), 400);
  assert.equal(await w.answer(newer, 'money', 'Definite outcome.', true), 200);
  assert.equal((await w.read()).claimOpen, undefined);
});
for (const first of [0, 1]) test('two distinct fresh questions, same change: first claim ' + first + ' wins', async () => {
  const w = await home(); await w.silence();
  const questions = [await w.ask(), await w.ask()];
  const y = [await w.post('Yes', questions[0]), await w.post('Yes', questions[1], 'amanda')];
  assert.ok(y.every(m => m.id), 'two ordinary named Yes messages may have been delivered');
  assert.deepEqual((await w.fetchJames()).map(m => m.id), y.map(m => m.id));
  const winner = y[first], other = y[1-first];
  assert.equal(await w.claim(winner, 'james'), 200);
  assert.equal(await w.claim(other, 'james'), 400, 'while active');
  assert.equal(await w.answer(winner, 'james', 'Definitely done.', true), 200);
  assert.equal(await w.claim(other, 'james'), 400, 'after outcome: old question is not a fresh reading');
  assert.equal((await w.of(other.id)).state, 'changed', 'stale approval is no longer an unanswered message');
  const fresh = await w.post('Yes', await w.ask('james', 'A newly inspected invented change'));
  await w.fetchJames(); assert.equal(await w.claim(fresh, 'james'), 200, 'fresh question after confirmed outcome can claim');
});
test('an unanswered earlier question cannot receive a new Yes after a claimed outcome', async () => {
  const w = await home(); await w.silence();
  const old = await w.ask(), winner = await w.post('Yes', await w.ask());
  await w.fetchJames(); assert.equal(await w.claim(winner, 'james'), 200);
  assert.equal(await w.answer(winner, 'james', 'Done.', true), 200);
  assert.equal(await w.post('Yes', old), 409, 'a question based on the earlier reading is over, even at same timestamp');
  assert.equal((await w.of(old)).over, true);
});
test('a question sent after completion from an earlier fetch is stale too', async () => {
  const w = await home(); await w.silence();
  const request = await w.post('The same invented request'); await w.fetchJames();
  const winner = await w.post('Yes', await w.ask()); await w.fetchJames();
  assert.equal(await w.claim(winner, 'james'), 200);
  assert.equal(await w.answer(winner, 'james', 'Done.', true), 200);
  assert.equal(await w.answer(request, 'james', 'Same change. OK?'), 200);
  const q = (await w.read()).messages.at(-1);
  assert.equal(q.over, true); assert.equal(await w.post('Yes', q.id), 409);
});
for (const by of ['james', 'money']) for (const who of ['dale', 'amanda']) test('a No tapped by ' + who + ' under the same question before ' + by + ' claims', async () => {
  const w = await home(); if (by === 'james') await w.silence();
  const q = await w.ask(by), yes = await w.post('Yes', q);
  if (by === 'james') assert.deepEqual((await w.fetchJames()).map(m => m.id), [yes.id]);
  const no = await w.post('No', q, who);
  assert.equal(no.state, 'sent', 'the No is taken, not turned away as outdated');
  assert.equal(await w.claim(yes, by), 400, 'no edit after the No');
  assert.equal((await w.of(yes.id)).state, 'changed');
  assert.equal((await w.of(no.id)).state, 'sent', 'and it still reaches the assistant');
  if (by === 'james') assert.deepEqual((await w.fetchJames()).map(m => m.text), ['No']);
  assert.equal(await w.claim(no, by), 400);
  assert.equal(await w.post('Yes', q), 409, 'the question is over');
  assert.equal(await w.post('No', q), 409, 'a second No adds nothing');
});
test('a No tapped under Money\'s first question while a second Yes waits behind it: the second goes out, the No follows', async () => {
  const w = await home(), q1 = await w.ask('money'), q2 = await w.ask('money');
  const y1 = await w.post('Yes', q1), y2 = await w.post('Yes', q2); assert.equal(y2.state, 'held');
  const no = await w.post('No', q1); assert.ok(no.id);
  await new Promise(done => setTimeout(done, 50));
  assert.deepEqual([(await w.of(y1.id)).state, (await w.of(y2.id)).state, (await w.of(no.id)).state], ['changed', 'sent', 'held']);
  assert.equal(await w.claim(y1, 'money'), 400);
  assert.equal(await w.claim(y2, 'money'), 200, 'a No to one question leaves the other alone');
  assert.equal(await w.answer(y2, 'money', 'Done.', true), 200);
  await new Promise(done => setTimeout(done, 50));
  assert.equal((await w.of(no.id)).state, 'sent', 'the No is delivered, not dropped');
});
for (const fetched of [false, true]) test('a No tapped under X leaves the ' + (fetched ? 'fetched' : 'unfetched') + ' Yes to Y alone', async () => {
  const w = await home(); await w.silence();
  const x = await w.ask(), y = await w.ask(), yes = await w.post('Yes', y);
  if (fetched) await w.fetchJames();
  const no = await w.post('No', x);
  assert.equal((await w.of(yes.id)).state, 'sent');
  assert.deepEqual((await w.fetchJames()).map(m => m.id), fetched ? [no.id] : [yes.id, no.id]);
  assert.equal(await w.claim(yes, 'james'), 200);
});
for (const word of ['No', 'stop']) test('a typed ' + word + ' that names no question takes back every open Yes', async () => {
  const w = await home(); await w.silence();
  const a = await w.ask(), b = await w.ask(), c = await w.ask(); await w.post('No', c);
  const yes = [await w.post('Yes', a), await w.post('Yes', b)];
  await w.fetchJames(); assert.ok((await w.post(word)).id);
  for (const m of yes) assert.equal(await w.claim(m, 'james'), 400);
});
test('a typed No is not turned away because two assistants have open questions while an old Yes can be claimed', async () => {
  const w = await home(), q = await w.ask('money'), hers = await w.ask('money'), yes = await w.post('Yes', q);
  w.advance(B.HOLD_MS + 1); // long unanswered, still claimable
  await w.post('Anyone?'); await w.fetchJames(); await w.ask('james');
  assert.equal((await w.of(hers)).over, undefined);
  const no = await w.post('No');
  assert.ok(no.id, 'the No is taken'); assert.equal(no.by, undefined, 'and goes to Money, who has the Yes');
  assert.equal(await w.claim(yes, 'money'), 400);
});
for (const by of ['james', 'money']) test('after ' + by + ' has claimed, a No comes too late and the outcome is shown as the outcome', async () => {
  const w = await home(); if (by === 'james') await w.silence();
  const q = await w.ask(by), yes = await w.post('Yes', q); if (by === 'james') await w.fetchJames();
  assert.equal(await w.claim(yes, by), 200);
  assert.equal(await w.post('No', q), 409); await w.post('stop');
  assert.equal((await w.of(yes.id)).claimPending, true);
  assert.equal(await w.answer(yes, by, 'Done, moved.', true), 200);
  const page = await w.read(), line = page.messages.at(-1);
  assert.deepEqual([line.text, line.claimOutcome, line.to], ['Done, moved.', true, yes.id]);
  assert.equal((await w.of(yes.id)).state, 'answered'); assert.equal(page.claimOpen, undefined);
  // over only says that this line can take no Yes; the page hides no line for it, and claimOutcome sets off its refresh.
  assert.equal(line.over, true);
});
