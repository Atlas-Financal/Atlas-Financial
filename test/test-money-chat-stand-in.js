'use strict';
// James stands in for Money in the chat, server side (scripts/money-bridge.js). `node test/test-money-chat-stand-in.js`
//
// Failure it detects: one change that both assistants could make (a yes that reaches the one who did not ask, reaches James twice, or
// counts although the other one has or may have a yes); a message that nobody gets, or that silently waits for ever; James handed
// anything but the messages that are his; his addresses told apart from unknown ones without his key; anything of him without his setting.
// Release decision: any failure blocks. The clock is the test's own. Invented data only; keys made for the run.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const express = require('express');
const Bridge = require('../scripts/money-bridge.js');
const { createApplication } = require('../server.js');

const key = label => label + '-' + crypto.randomBytes(24).toString('base64url');
const URL_OUT = 'https://money.example.test/hooks/invented';
const ENV = { MONEY_WEBHOOK_URL: URL_OUT, MONEY_WEBHOOK_KEY: key('out'), MONEY_REPLY_KEY: key('back'), JAMES_CHAT_KEY: key('james') };
const MIN = 60000, SILENT = Bridge.MONEY_SILENT_MS, LIMIT = Bridge.JAMES_LIMIT_MS;
let passed = 0;
const say = console.log.bind(console), written = [];
for (const name of ['log', 'error']) { const old = console[name].bind(console); console[name] = (...a) => { written.push(a.join(' ')); if (name === 'error' && !/stand-in is off/.test(a[0])) old(...a); }; }
async function check(name, fn) { await fn(); passed += 1; say('  ok ' + name); }

const real = globalThis.fetch, servers = [];
let inbox = [], hook = () => 200; // Money's webhook: a status, or an error thrown
globalThis.fetch = async (url, options) => { assert.equal(String(url), URL_OUT); const m = JSON.parse(options.body); inbox.push(m); const status = await hook(m); return { status, body: null }; };
const unreachable = () => { throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } }); };
const listen = app => new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => { servers.push(s); resolve('http://127.0.0.1:' + s.address().port); }); });

// One household with its own bridge and its own clock.
async function home(env = ENV) {
  inbox = []; hook = () => 200;
  const w = { now: 1e12, env };
  const start = async () => {
    const app = express(), bridge = Bridge.create({ env, clock: () => w.now });
    bridge.mountAnswer(app); bridge.mountPage(app, { sessionActor: req => req.get('x-test-actor'), exclude() {} });
    w.base = await listen(app);
  };
  await start(); w.restart = start;
  w.wait = ms => { w.now += ms; };
  w.post = (body, actor = 'phone-a') => real(w.base + Bridge.MESSAGES_PATH, { method: 'POST', headers: { 'x-atlas-money': 'same-origin', 'content-type': 'application/json', 'x-test-actor': actor }, body: JSON.stringify(body) });
  w.body = (text, line = null, who = 'dale') => ({ who, text, picks: [], nonce: crypto.randomBytes(16).toString('hex'), line });
  w.say = async (text, line, who) => { const r = await w.post(w.body(text, line, who), who); return r.status === 200 ? (await r.json()).message : r.status; };
  w.list = async () => (await (await real(w.base + Bridge.MESSAGES_PATH, { headers: { 'x-atlas-money': 'same-origin' } })).json()).messages;
  w.of = async id => (await w.list()).find(m => m.id === id);
  const answer = (path, bearer) => async (id, text, completed = false) => (await real(w.base + path, { method: 'POST', headers: { authorization: 'Bearer ' + bearer, 'content-type': 'application/json' }, body: JSON.stringify({ id, text, ...(completed && { completed }) }) })).status;
  w.money = answer(Bridge.ANSWER_PATH, env.MONEY_REPLY_KEY); w.james = answer(Bridge.JAMES_ANSWER_PATH, env.JAMES_CHAT_KEY);
  w.claim = (id, by) => real(w.base + (by === 'money' ? Bridge.CLAIM_PATH : Bridge.JAMES_CLAIM_PATH), { method:'POST', headers:{ authorization:'Bearer ' + (by === 'money' ? env.MONEY_REPLY_KEY : env.JAMES_CHAT_KEY), 'content-type':'application/json' }, body:JSON.stringify({id}) }).then(r=>r.status);
  w.fetch = async () => (await (await real(w.base + Bridge.JAMES_WAITING_PATH, { headers: { authorization: 'Bearer ' + env.JAMES_CHAT_KEY } })).json()).messages;
  w.count = async () => (await (await real(w.base + Bridge.JAMES_COUNT_PATH, { headers: { authorization: 'Bearer ' + env.JAMES_CHAT_KEY } })).text());
  // A question of one of them, on a message of its own; its line.
  w.asksMoney = async (text = 'Move it') => { const m = await w.say(text); assert.equal(m.by, undefined); assert.equal(await w.money(m.id, text + '. OK?'), 200); return (await w.list()).at(-1).id; };
  w.asksJames = async (text = 'Move it') => { const m = await w.say(text); assert.equal(m.by, 'james'); assert.ok((await w.fetch()).some(x => x.id === m.id)); assert.equal(await w.james(m.id, text + '. OK?'), 200); return (await w.list()).at(-1).id; };
  // Money goes silent on a first message, which is James's then.
  w.silence = async () => { const m = await w.say('Anyone?'); w.wait(SILENT); await w.fetch(); assert.equal(await w.james(m.id, 'Here.'), 200); };
  return w;
}

(async () => {
  say('=== the chat with Money: James stands in ===');

  await check('the webhook refuses or cannot be reached: the message is James\'s at once, with exactly the fields Money gets', async () => {
    for (const fails of [() => 404, () => 401, () => 403, unreachable]) {
      const w = await home(); hook = fails;
      const picks = [{ kind: 'purchase', name: 'Invented Bakery', date: 'Oct 12', amount: '$18.40', row: 'Eating out' }], m = (await (await w.post({ ...w.body('That was a present', null, 'amanda'), picks })).json()).message;
      assert.deepEqual([m.by, m.state], ['james', 'sent']);
      const got = await w.fetch(); assert.deepEqual(got, [{ id: m.id, from: 'Amanda', text: 'That was a present', answering: null, question: null, selected: picks, claimRequired: true }]); assert.deepEqual(got, inbox);
      assert.equal(await w.james(m.id, 'Noted as a present. OK?'), 200);
      const line = (await w.list()).at(-1); assert.deepEqual([line.by, line.to, line.over, (await w.of(m.id)).state], ['james', m.id, undefined, 'answered']);
      assert.deepEqual(await w.fetch(), [], 'answered: it waits no longer');
    }
  });

  await check('accepted and silent: Money\'s for 2:59, James\'s from 3:00; an answer at 2:59 counts, one at 3:01 is visible but inert', async () => {
    let w = await home(), m = await w.say('Move it'); w.wait(SILENT - 1000);
    assert.deepEqual(await w.fetch(), []); assert.equal(await w.james(m.id, 'Mine?'), 400, 'not his yet'); assert.equal(await w.money(m.id, 'Move it. OK?'), 200);
    let line = (await w.list()).at(-1); assert.equal(line.over, undefined); w.wait(2000); assert.deepEqual(await w.fetch(), []); assert.equal((await w.say('Yes', line.id)).state, 'sent');
    for (const status of [200, 202, 500, 429]) {
      w = await home(); hook = () => status; m = await w.say('Move it'); w.wait(SILENT + 1000); assert.equal(await w.money(m.id, 'Move it. OK?'), 200);
      assert.deepEqual((await w.list()).filter(x=>x.to===m.id).map(x=>[x.text,x.over]),[['Move it. OK?',true]],'late text visible but inert'); assert.equal((await w.of(m.id)).by, 'james');
      const n = inbox.length;
      assert.deepEqual((await w.fetch()).map(x => x.text), ['Move it'], 'James still has the message, and no yes');
      assert.equal(await w.james(m.id, 'To Gifts? OK?'), 200); assert.equal(await w.money(m.id, 'Shall I now? OK?'), 200, 'a late one after his');
      const his = (await w.list()).find(x => x.by === 'james' && x.who === 'money'); assert.equal(his.over, undefined, 'takes nothing from his question');
      assert.equal((await w.list()).filter(x=>x.to===m.id).length,3);assert.equal(await w.say('Yes',(await w.list()).find(x=>x.text==='Shall I now? OK?').id),409); assert.equal((await w.say('Yes', his.id)).by, 'james'); assert.equal(inbox.length, n);
    }
  });

  await check('a yes to James goes to James, once, with the line it answers; Money never hears of it', async () => {
    const w = await home(); await w.silence(); const line = await w.asksJames(), n = inbox.length;
    const [one, two] = await Promise.all([w.say('Yes', line, 'dale'), w.say('Yes', line, 'amanda')]); assert.deepEqual([one, two].filter(x => x === 409).length, 1, 'two phones at once: one');
    const yes = one === 409 ? two : one; assert.deepEqual([yes.by, yes.decides], ['james', true]);
    const got = await w.fetch(); assert.deepEqual(got.map(m => [m.id, m.text, m.question]), [[yes.id, 'Yes', 'Move it. OK?']]); assert.deepEqual(Object.keys(got[0]), ['id', 'from', 'text', 'answering', 'question', 'selected', 'claimRequired']);
    assert.deepEqual(await w.fetch(), [], 'never a second time'); assert.equal(inbox.length, n);
    assert.equal(await w.money(yes.id, 'Done.'), 400, 'Money cannot answer what it was never sent');
    assert.equal(await w.james(yes.id, 'Done.'), 200); assert.equal(await w.james(yes.id, 'Done.'), 200); assert.equal((await w.list()).filter(m => m.text === 'Done.').length, 1, 'the same answer twice is one');
    assert.equal(await w.say('Yes', line), 409);
  });

  await check('a yes to Money\'s question goes to Money although James has the rest, and is never handed on', async () => {
    for (const status of [200, 404, 500]) {
      const w = await home(), line = await w.asksMoney('Move the bakery'); await w.silence(); hook = () => status; let n = inbox.length;
      const yes = await w.say('Yes', line); assert.equal(yes.by, undefined); assert.equal(inbox.length, n + 1); assert.equal(inbox.at(-1).question, 'Move the bakery. OK?');
      for (let i = 0; i < 6; i++) { w.wait(10 * MIN); assert.deepEqual(await w.fetch(), []); }
      assert.equal(await w.james(yes.id, 'Done.'), 400); assert.equal((await w.of(yes.id)).state, { 200: 'sent', 404: 'failed', 500: 'maybe' }[status]);
    }
    const w = await home(); await w.asksMoney(); const typed = await w.say('yes'); assert.equal(typed.by, undefined); w.wait(SILENT); assert.deepEqual(await w.fetch(), [], 'a typed one neither');
    assert.equal((await w.say('No wait, not that')).by, undefined, 'and a no after it follows it');
  });

  await check('one change cannot be confirmed to both: a yes to one ends what the other had asked before', async () => {
    let w = await home(), hers = await w.asksMoney(); await w.silence(); let his = await w.asksJames();
    assert.equal((await w.list()).filter(m => m.over).length, 0, 'both can be answered'); assert.equal(await w.say('yes'), 409, 'but not by a typed yes that names neither');
    const yes = await w.say('Yes', his), n = inbox.length; assert.equal((await w.of(hers)).over, true); assert.equal(await w.say('Yes', hers), 409);
    await w.fetch(); await w.james(yes.id, 'Done.'); assert.equal(await w.say('Yes', hers), 409, 'nor after it is done'); assert.equal(inbox.length, n);
    w.wait(Bridge.JAMES_FIRST_MS); const later = await w.asksMoney('Something else'); assert.equal((await w.say('Yes', later)).state, 'sent', 'asked after it, Money can be told yes');
    // The other way round: what James asked before Money had its yes, or while Money can still be at it, no yes counts for.
    w = await home(); hers = await w.asksMoney(); await w.silence(); his = await w.asksJames(); const hersYes = await w.say('Yes', hers); assert.equal(await w.say('Yes', his), 409, 'asked before it');
    w.wait(SILENT); assert.equal(await w.say('Yes', his), 409, 'nor when Money leaves it unanswered'); assert.equal(await w.money(hersYes.id, 'Done.'), 200); assert.equal(await w.say('Yes', his), 409, 'nor when it is done');
    w = await home(); hers = await w.asksMoney(); await w.silence(); await w.say('Yes', hers); w.wait(SILENT - 1000); his = await w.asksJames(); assert.equal(await w.say('Yes', his), 409, 'within the three minutes');
    // A yes that surely never arrived stands in nobody's way, and cannot follow James's.
    w = await home(); hers = await w.asksMoney(); hook = () => 404; const lost = w.body('Yes', hers); assert.equal((await (await w.post(lost)).json()).message.state, 'failed'); hook = () => 200;
    his = await w.asksJames('Move it, please'); assert.equal((await w.say('Yes', his)).by, 'james'); const count = inbox.length; assert.equal((await w.post(lost)).status, 409, 'Send again'); assert.equal(inbox.length, count);
  });

  await check('a yes that Money leaves unanswered blocks nothing: James asks anew, only the new yes counts, and the old one is void', async () => {
    for (const status of [200, 500]) {
      const w = await home(), hers = await w.asksMoney(); hook = () => status; const old = w.body('Yes', hers), oldId = (await (await w.post(old)).json()).message.id; hook = () => 200; w.wait(SILENT);
      assert.deepEqual(await w.fetch(), [], 'the old yes is never given to James'); const his = await w.asksJames('Move it, please'), other = await w.asksJames('Another request'); assert.equal((await w.of(his)).over, undefined);
      const yes = await w.say('Yes', his); assert.equal(yes.by, 'james'); assert.equal((await w.of(oldId)).state, 'changed'); assert.deepEqual((await w.fetch()).map(m => [m.id, m.question]), [[yes.id, 'Move it, please. OK?']]);
      w.wait(5 * MIN); const n = inbox.length; assert.equal((await (await w.post(old)).json()).message.state, 'changed'); assert.equal(inbox.length, n, 'Ask again on an old page sends nothing to Money'); assert.equal(await w.say('Yes', hers), 409);
      assert.equal((await w.say('Yes', other)).by, 'james', 'every other request goes on');
      assert.equal(await w.money(oldId, 'Done.'), 200, 'late receipt accepted as inert text'); assert.equal((await w.of(oldId)).state, 'changed'); assert.deepEqual((await w.list()).filter(x=>x.to===oldId).map(x=>[x.text,x.over]),[['Done.',true]]);
    }
  });

  await check('two people, one yes each: Dale\'s to Money without an answer, Amanda\'s to James; and both to one question', async () => {
    const w = await home(), hers = await w.asksMoney(); await w.say('Yes', hers, 'dale'); w.wait(SILENT); const his = await w.asksJames('Move it, please');
    const n = inbox.length, both = await Promise.all([w.say('Yes', his, 'amanda'), w.say('Yes', hers, 'dale')]); assert.equal(both[0].by, 'james'); assert.equal(both[1], 409); assert.equal(inbox.length, n);
    assert.equal(await w.say('Yes', his, 'dale'), 409); assert.deepEqual((await w.fetch()).map(m => [m.from, m.text]), [['Amanda', 'Yes']]);
  });

  await check('one shared claim: fresh Yes and old claim racing, both orderings, no duplicate edit', async () => {
    for (const first of ['money','james']) {
      const w=await home(), old=await w.say('Yes', await w.asksMoney()), same=old.id;
      w.wait(SILENT); const his=await w.asksJames('Move it, please'); let fresh, ledger=0;
      const tryOld=async()=>{const result=await w.claim(same,'money'); if(result===200)ledger++;return result;};
      const tryNew=async()=>{fresh=await w.say('Yes',his); if(fresh===409)return 409;await w.fetch();const result=await w.claim(fresh.id,'james');if(result===200)ledger++;return result;};
      const order=first==='money'?[await tryOld(),await tryNew()]:[await tryNew(),await tryOld()];
      assert.deepEqual(order,first==='money'?[200,409]:[200,400]);assert.equal(ledger,1);
      const winner=first==='money'?old:fresh, other=first==='money'?'james':'money';
      assert.equal(await w.claim(winner.id,first),400);assert.equal(await w.claim(winner.id,other),400);
      assert.equal(await w[first](winner.id,'Uncertain.'),200);
      // No confirmed completion: another otherwise valid fresh edit is refused, not silently released.
      w.wait(SILENT);const next=await w.asksJames('Another invented edit');assert.equal(await w.say('Yes',next),409);
      assert.equal(await w[first](winner.id,'Confirmed.',true),200);
      assert.equal(await w.claim(winner.id,first),400);
      assert.deepEqual((await w.list()).filter(x=>x.to===winner.id).map(x=>x.text),['Uncertain.','Confirmed.']);
      if(first==='james'){assert.equal(await w.money(old.id,'Late.'),200);assert.deepEqual((await w.list()).filter(x=>x.to===old.id).map(x=>[x.text,x.over]),[['Late.',true]]);}
    }
    for(let i=0;i<8;i++){
      const w=await home(),old=await w.say('Yes',await w.asksMoney());w.wait(SILENT);const his=await w.asksJames();
      let writes=0;await Promise.all([w.claim(old.id,'money').then(r=>{if(r===200)writes++;}),w.say('Yes',his).then(async yes=>{if(yes===409)return;await w.fetch();if(await w.claim(yes.id,'james')===200)writes++;})]);assert.equal(writes,1);
    }
    const w=await home();const request=await w.say('Ordinary');assert.equal(await w.claim(request.id,'money'),400);
    const no=await w.say('No',await w.asksMoney());assert.equal(await w.claim(no.id,'money'),400);await w.money(no.id,'OK.');
    await w.silence();const yes=await w.say('Yes',await w.asksJames());assert.equal(await w.claim(yes.id,'james'),400);
    await w.fetch();w.wait(LIMIT);assert.equal(await w.claim(yes.id,'james'),400);await w.restart();assert.equal(await w.claim(yes.id,'james'),400);
  });

  await check('two lines of James on one message: after a yes to the first, the second asks for nothing', async () => {
    const w = await home(); await w.silence(); const m = await w.say('Move it'); await w.fetch(); assert.deepEqual((await w.fetch()).map(x => x.id), [m.id], 'an ordinary message is there until it is answered, so a lost reply loses none');
    await w.james(m.id, 'Move it to Gifts. OK?'); const first = (await w.list()).at(-1).id; await w.say('Yes', first);
    await w.james(m.id, 'Shall I move it to Gifts? OK?');const lines=(await w.list()).filter(x=>x.to===m.id);assert.equal(lines.length,2);assert.equal(lines.at(-1).over,true);assert.equal(await w.say('Yes',lines.at(-1).id),409);assert.equal(await w.say('Yes', first),409);
  });

  await check('the count is a bare number, takes nothing, and does not call James again for what he has just fetched', async () => {
    const w = await home(); assert.equal(await w.count(), '0'); await w.say('One'); w.wait(SILENT); assert.equal(await w.count(), '1', 'asking for it is enough for the handover'); await w.say('Two');
    for (let i = 0; i < 20; i++) assert.equal(await w.count(), '2'); const got = await w.fetch(); assert.equal(got.length, 2); assert.equal(await w.count(), '0'); await w.james(got[0].id, 'Move it. OK?');
    w.wait(Bridge.JAMES_AGAIN_MS); assert.equal(await w.count(), '1', 'his reply can have been lost'); await w.fetch(); w.wait(MIN); assert.equal(await w.count(), '0'); await w.james(got[1].id, 'Two.');
    const yes = await w.say('Yes', (await w.list()).find(m => m.text === 'Move it. OK?').id); assert.equal(await w.count(), '1'); assert.deepEqual((await w.fetch()).map(m => m.id), [yes.id]); w.wait(Bridge.JAMES_AGAIN_MS); assert.equal(await w.count(), '0', 'a yes only once');
    for (let i = 0; i < 24 * 60; i++) { w.wait(MIN); if (await w.count() !== '0') assert.fail('once a minute, all day'); }
  });

  await check('while Money is silent new messages go to James at once, for thirty minutes; then Money is tried again', async () => {
    const w = await home(), first = await w.say('One'); w.wait(SILENT); const second = await w.say('Two'); assert.equal(second.by, 'james'); assert.equal(inbox.length, 1);
    assert.deepEqual((await w.fetch()).map(m => m.id), [first.id, second.id], 'in their order');
    w.wait(Bridge.JAMES_FIRST_MS - 1); assert.equal((await w.say('Three')).by, 'james'); w.wait(1); assert.equal((await w.say('Four')).by, undefined); assert.equal(inbox.length, 2);
    // Money answered something in between: it is not silent, only this message is late.
    const v = await home(), a = await v.say('A'); v.wait(MIN); const b = await v.say('B'); v.wait(MIN); await v.money(b.id, 'Yes.'); v.wait(MIN); assert.deepEqual((await v.fetch()).map(m => m.id), [a.id]); assert.equal((await v.say('C')).by, undefined);
  });

  await check('what waits behind a yes that Money does not answer goes to James when Money counts as silent', async () => {
    const w = await home(), line = await w.asksMoney(); await w.say('Yes', line); const n = inbox.length, held = await w.say('And how much is left?'); assert.equal(held.state, 'held');
    w.wait(SILENT); assert.deepEqual((await w.fetch()).map(m => m.id), [held.id]); w.wait(Bridge.HOLD_MS); await w.list(); assert.equal(inbox.length, n, 'and to nobody else');
  });

  await check('James does not come, or takes it and says nothing: thirty minutes, then the chat says so, and nothing goes back to Money', async () => {
    let w = await home(); await w.silence(); let n = inbox.length;
    let m = await w.say('Never fetched'); w.wait(LIMIT - 1); assert.equal((await w.of(m.id)).state, 'sent'); w.wait(1); assert.equal((await w.of(m.id)).state, 'gone'); assert.deepEqual(await w.fetch(), [], 'and then he does not get it: it can have been asked again');
    w = await home(); await w.silence(); n = inbox.length; m = await w.say('Taken'); w.wait(20 * MIN); await w.fetch(); w.wait(LIMIT - 1); assert.equal((await w.of(m.id)).state, 'sent'); w.wait(1); assert.equal((await w.of(m.id)).state, 'gone'); assert.equal(inbox.length, n);
    assert.equal(await w.james(m.id, 'Late. OK?'), 200);assert.deepEqual((await w.list()).filter(x=>x.to===m.id).map(x=>[x.text,x.over]),[['Late. OK?',true]]);
    // A yes he never fetched surely did not arrive: it can be sent again, to him. One he fetched is never given to him again.
    w = await home(); await w.silence(); let line = await w.asksJames(), body = w.body('Yes', line), send = async () => (await (await w.post(body)).json()).message; await send(); w.wait(LIMIT);
    assert.equal((await w.list()).at(-1).state, 'failed'); assert.deepEqual(await w.fetch(), []); n = inbox.length; m = await send(); assert.deepEqual([m.by, m.state], ['james', 'sent']); assert.deepEqual((await w.fetch()).map(x => x.id), [m.id]);
    w.wait(LIMIT); const overdue = await w.of(m.id); assert.deepEqual([overdue.state, overdue.overdue], ['sent', true]); await send(); assert.deepEqual(await w.fetch(), []); assert.equal(inbox.length, n);
    const again = await w.asksMoney('Afterwards'); assert.equal((await w.say('Yes', again)).state, 'sent', 'Money\'s chat is not blocked by it');
    assert.equal(await w.james(m.id, 'Done after all.'), 200); assert.deepEqual([(await w.of(m.id)).state, (await w.of(m.id)).overdue], ['answered', undefined]);
  });

  await check('a typed no before James claims the yes takes it back, even when fetched; the no still follows', async () => {
    let w = await home(); await w.silence(); let yes = await w.say('Yes', await w.asksJames()); const no = await w.say('No wait'); assert.equal(no.by, 'james'); assert.equal((await w.of(yes.id)).state, 'changed'); assert.deepEqual((await w.fetch()).map(m => m.text), ['No wait']);
    w = await home(); await w.silence(); yes = await w.say('Yes', await w.asksJames()); await w.fetch(); await w.say('No wait'); assert.equal((await w.of(yes.id)).state, 'changed'); assert.equal(await w.claim(yes.id, 'james'), 400); assert.deepEqual((await w.fetch()).map(m => m.text), ['No wait']);
  });

  await check('a restart in between: nothing is known, James is given nothing and no old question can be answered', async () => {
    const w = await home(); await w.silence(); const line = await w.asksJames(), m = await w.say('Open'); await w.fetch(); await w.restart();
    assert.deepEqual([await w.fetch(), await w.list()], [[], []]); assert.equal(await w.james(m.id, 'Here.'), 400); assert.equal(await w.money(m.id, 'Here.'), 400); assert.equal(await w.say('Yes', line), 409);
    assert.equal((await w.say('New')).by, undefined, 'Money is tried first');
  });

  await check('without the right key his addresses are unknown ones, signed in or not; a HEAD takes nothing', async () => {
    const pass = key('page'), env = { ...ENV, SITE_PASSWORD: pass, SESSION_SECRET: key('session') };
    const at = await listen(createApplication({ env, baseSource: async () => ({ meta: { asOf: '2026-10-14' }, plan: { opening: { asOf: '2026-10-14' } } }) }));
    const cookie = (await real(at + '/login', { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'password=' + encodeURIComponent(pass) })).headers.get('set-cookie').split(';')[0];
    const face = async (path, method, authorization, session) => { const r = await real(at + path, { method, redirect: 'manual', headers: { ...(session && { cookie }), ...(authorization && { authorization }), ...(method === 'POST' && { 'content-type': 'application/json' }) }, body: method === 'POST' ? '{"id":"x","text":"y"}' : undefined });
      return [r.status, (await r.text()).split(path).join('?'), JSON.stringify([...r.headers].filter(([k]) => !['date', 'content-length', 'etag'].includes(k)))]; };
    for (const session of [false, true]) for (const [path, method] of [[Bridge.JAMES_WAITING_PATH, 'GET'], [Bridge.JAMES_COUNT_PATH, 'GET'], [Bridge.JAMES_ANSWER_PATH, 'POST'], [Bridge.JAMES_CLAIM_PATH, 'POST'],[Bridge.CLAIM_PATH,'POST']]) {
      const unknown = await face('/james/nothing', method, null, session), clean = f => [f[0], f[1].replace('/james/nothing', '?'), f[2]]; assert.equal(unknown[0], session ? 404 : 302);
      for (const auth of [null, 'Bearer ', 'Bearer x', 'Bearer ' + ENV.JAMES_CHAT_KEY + 'x', ENV.JAMES_CHAT_KEY, 'Bearer ' + (path === Bridge.CLAIM_PATH ? ENV.JAMES_CHAT_KEY : ENV.MONEY_REPLY_KEY), 'Bearer ' + ENV.MONEY_WEBHOOK_KEY, 'Basic ' + ENV.JAMES_CHAT_KEY]) assert.deepEqual(clean(await face(path, method, auth, session)), clean(unknown), path + ' ' + (auth || 'no key').split(' ')[0]);
    }
    assert.equal((await face(Bridge.JAMES_WAITING_PATH, 'GET', 'Bearer ' + ENV.JAMES_CHAT_KEY))[1], '{"messages":[]}');
    assert.equal((await face(Bridge.ANSWER_PATH, 'POST', 'Bearer ' + ENV.JAMES_CHAT_KEY))[0], 302, 'his key is not Money\'s');
    const w = await home(); await w.silence(); const yes = await w.say('Yes', await w.asksJames()), auth = { authorization: 'Bearer ' + ENV.JAMES_CHAT_KEY };
    assert.equal((await real(w.base + Bridge.JAMES_WAITING_PATH, { method: 'HEAD', headers: auth })).status, 404);
    const r = await real(w.base + Bridge.JAMES_WAITING_PATH, { headers: { ...auth, 'if-none-match': '*' } }); assert.deepEqual([r.status, r.headers.get('etag'), r.headers.get('cache-control')], [200, null, 'no-store']); assert.equal((await r.json()).messages[0].id, yes.id);
    let last; for (let i = 0; i < 600; i++) last = (await real(w.base + Bridge.JAMES_WAITING_PATH, { headers: auth })).status; assert.equal(last, 400, 'rate-limited'); w.wait(11 * MIN); assert.deepEqual(await w.fetch(), []);
  });

  await check('without the setting, or with one that cannot be used, there is no James and the chat is as it was', async () => {
    const { JAMES_CHAT_KEY, ...none } = ENV;
    for (const [env, lines] of [[none, 0], [{ ...none, JAMES_CHAT_KEY: '' }, 0], [{ ...none, JAMES_CHAT_KEY: 'short' }, 1], [{ ...none, JAMES_CHAT_KEY: 'a'.repeat(40) }, 1]]) {
      const before = written.length, w = await home(env); assert.deepEqual(written.slice(before), Array(lines).fill('money chat: the stand-in is off: its setting is not usable'));
      for (const [path, method] of [[Bridge.JAMES_WAITING_PATH, 'GET'], [Bridge.JAMES_COUNT_PATH, 'GET'], [Bridge.JAMES_ANSWER_PATH, 'POST'], [Bridge.JAMES_CLAIM_PATH, 'POST'],[Bridge.CLAIM_PATH,'POST']]) assert.equal((await real(w.base + path, { method, headers: { authorization: 'Bearer ' + (path===Bridge.CLAIM_PATH ? env.MONEY_REPLY_KEY : (env.JAMES_CHAT_KEY || ENV.JAMES_CHAT_KEY)) } })).status, 404);
      const m = await w.say('Move it'); w.wait(2 * SILENT); await w.say('Next'); assert.equal(inbox.length, 2); assert.equal(await w.money(m.id, 'Move it. OK?'), 200);
      const all = await w.list(); assert.deepEqual(all.map(x => Object.keys(x).join()), ['id,who,text,picks,line,decides,state,nonce,ago', 'id,who,text,picks,line,decides,state,nonce,ago', 'id,who,to,text,ago']);
      assert.equal((await w.say('Yes', all.at(-1).id)).state, 'sent'); hook = () => 404; assert.equal((await w.say('Lost')).state, 'held');
    }
  });

  // A household at its worst: two phones, one wish, tapped, typed and repeated in any order, Money and James slow, deaf or losing their
  // reports. Each of them asks before it changes anything, looks at the ledger when it is given a message, and does what a yes to its own
  // question says, whenever it gets to it (James within his thirty minutes, and he looks again right before). Both must claim before an edit; no overlapping compliant writes.
  await check('any order of taps, silences, late work and lost reports: both use the shared claim and never make the one change twice', async () => {
    const runs = Number(process.env.ATLAS_STAND_IN_RUNS) || 60; let done = 0, his = 0;
    for (let seed = 1; seed <= runs; seed++) {
      let x = seed * 2654435761 % 4294967296; const dice = n => { x ^= x << 13; x ^= x >>> 17; x ^= x << 5; x >>>= 0; return x % n; };
      const w = await home(), made = new Set(); const work = { money: [], james: [] }, asked = new Set(), log = [], tells = { money: w.money, james: w.james };
      let mood = dice(5); hook = m => { const status = [200, 200, 200, 404, 500][mood]; if (status === 404) return 404; work.money.push({ m, saw: made.size > 0, at: w.now }); return status; };
      const act = async by => {
        const job = work[by].splice(by === 'money' ? dice(work[by].length || 1) : 0, 1)[0]; if (!job) return;
        const { m, saw, at } = job; if (by === 'james' && w.now - at >= LIMIT) return;
        if (m.question) { if (!/^y/i.test(m.text) || await w.claim(m.id,by)!==200) return;
          if (made.size) return void await tells[by](m.id,'It is there already.',true);
          if (!asked.has(m.id)) { asked.add(m.id); made.add(by); log.push(by + ' makes it'); } if (dice(3)) await tells[by](m.id, 'Done.',true); return; }
        await tells[by](m.id, saw || made.has(by) ? 'It is there already.' : 'Move it, ' + by + ' ' + dice(1000) + '. OK?');
      };
      for (let step = 0; step < 90; step++) {
        const what = dice(16);
        if (what < 2) await w.say('Move the bakery', null, dice(2) ? 'dale' : 'amanda');
        else if (what === 2) await w.say(['yes', 'ok', 'no wait', 'yes please do'][dice(4)]);
        else if (what < 6) { const lines = (await w.list()).filter(m => m.who === 'money' && /OK\?$/.test(m.text)), q = lines[dice(lines.length || 1)]; if (q) await w.say('Yes', q.id, dice(2) ? 'dale' : 'amanda'); } // any old one, whatever the page shows
        else if (what === 6) { const mine = (await w.list()).filter(m => m.who !== 'money'), m = mine[dice(mine.length || 1)]; if (m) await w.post({ who: m.who, text: m.text, picks: [], nonce: m.nonce, line: m.line }); } // sent again
        else if (what === 7 || what > 13) { const got = await w.fetch(); if (dice(5)) work.james.push(...got.map(m => ({ m, saw: made.size > 0, at: w.now }))); }
        else if (what < 13) await act(what % 2 || (seed % 2 && dice(4)) ? 'james' : 'money'); // in every second home Money hardly gets to anything
        else if (what === 13) mood = dice(5);
        w.wait([1000, 1000, 5000, 20000, 20000, MIN, MIN, 3 * MIN, 3 * MIN, 11 * MIN, dice(3) ? MIN : 31 * MIN][dice(11)]);
        assert.ok(made.size < 2, 'seed ' + seed + ': ' + log.join(', '));
      }
      done += made.size; his += made.has('james');
    }
    if (process.env.ATLAS_STAND_IN_RUNS) say('  ' + done + ' changes, ' + his + ' of them by James');
    assert.ok(done > runs / 4 && his > runs / 20, 'positive control: changes were made, by both of them in their turn: ' + done + ', ' + his);
  });

  await check('no key and no word of a message was written to a log line', async () => {
    const all = written.join('\n'); for (const secret of [...Object.values(ENV), 'Invented Bakery', 'Move it']) assert.ok(!all.includes(secret)); assert.ok(all.includes('not-delivered'), 'positive control');
  });
  say(`ALL MONEY STAND-IN CHECKS PASSED (${passed})`);
})().catch(error => { process.exitCode = 1; console.error(error); }).finally(() => { for (const s of servers) { s.close(); s.closeAllConnections(); } });
