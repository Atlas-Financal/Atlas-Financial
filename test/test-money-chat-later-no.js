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
  const silence = async () => {
    const first = await post('Anyone?'); now += B.MONEY_SILENT_MS;
    assert.ok((await fetchJames()).some(m => m.id === first.id));
    assert.equal(await answer(first, 'james', 'Here.'), 200);
  };
  return { post, read, of, fetchJames, answer, claim, ask, silence };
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
