'use strict';
// JOB79: invented loopback messages only; no actual settings or external calls.
const assert=require('node:assert/strict'),test=require('node:test'),crypto=require('node:crypto'),express=require('express');
const B=require('../scripts/money-bridge');
const key=()=>crypto.randomBytes(32).toString('base64url');
const ENV={MONEY_WEBHOOK_URL:'https://money.example.test/invented',MONEY_WEBHOOK_KEY:key(),MONEY_REPLY_KEY:key(),JAMES_CHAT_KEY:key()};
const real=globalThis.fetch,servers=[];let outgoing=[];
globalThis.fetch=async(url,opts)=>{assert.equal(String(url),ENV.MONEY_WEBHOOK_URL);outgoing.push(JSON.parse(opts.body));return {status:200,body:null};};
async function home(standIn=true){
 const env={...ENV};if(!standIn)delete env.JAMES_CHAT_KEY;let now=1e12;outgoing=[];
 const app=express(),bridge=B.create({env,clock:()=>now});bridge.mountAnswer(app);bridge.mountPage(app,{sessionActor:()=> 'invented',exclude(){}});
 const server=await new Promise(r=>{const s=app.listen(0,'127.0.0.1',()=>r(s));});servers.push(server);const endpoint='http://127.0.0.1:'+server.address().port;
 const headers={'x-atlas-money':'same-origin','content-type':'application/json'},auth=by=>({authorization:'Bearer '+(by==='money'?ENV.MONEY_REPLY_KEY:ENV.JAMES_CHAT_KEY),'content-type':'application/json'});
 const post=async(text,line=null)=>{const r=await real(endpoint+B.MESSAGES_PATH,{method:'POST',headers,body:JSON.stringify({who:'dale',text,picks:[],nonce:crypto.randomBytes(16).toString('hex'),line})});return r.ok?(await r.json()).message:r.status;};
 const read=async()=>await (await real(endpoint+B.MESSAGES_PATH,{headers})).json();
 const answer=(m,text,by='money',completed=false)=>real(endpoint+(by==='money'?B.ANSWER_PATH:B.JAMES_ANSWER_PATH),{method:'POST',headers:auth(by),body:JSON.stringify({id:m.id,text,...(completed?{completed:true}:{})})}).then(r=>r.status);
 const claim=(m,by='money')=>real(endpoint+(by==='money'?B.CLAIM_PATH:B.JAMES_CLAIM_PATH),{method:'POST',headers:auth(by),body:JSON.stringify({id:m.id})}).then(r=>r.status);
 const fetchJames=async()=>await (await real(endpoint+B.JAMES_WAITING_PATH,{headers:auth('james')})).json();
 const ask=async(by='money')=>{const m=await post('Invented change');if(by==='james')await fetchJames();assert.equal(await answer(m,'Invented change. OK?',by),200);return (await read()).messages.findLast(x=>x.to===m.id).id;};
 return {post,read,answer,claim,ask,fetchJames,advance:ms=>now+=ms};
}
test.after(()=>{globalThis.fetch=real;for(const s of servers){s.close();s.closeAllConnections();}});
const lines=(p,m)=>p.messages.filter(x=>x.to===m.id);
test('definite failure after progress is visible and releases only its claim',async()=>{
 const w=await home(),yes=await w.post('Yes',await w.ask());assert.equal(await w.claim(yes),200);
 assert.equal(await w.answer(yes,'Working on it.'),200);assert.equal(await w.answer(yes,'It failed, nothing was changed.','money',true),200);
 const p=await w.read();assert.deepEqual(lines(p,yes).map(x=>x.text),['Working on it.','It failed, nothing was changed.']);assert.deepEqual(lines(p,yes).map(x=>x.claimOutcome),[undefined,true]);assert.equal(p.claimOpen,undefined);
 assert.equal(await w.claim(yes),400);const next=await w.post('Yes',await w.ask());assert.equal(await w.claim(next),200);
});
test('James reports a definite outcome after the 30 minute window: text visible, old Yes not revived',async()=>{
 const w=await home(),m=await w.post('Anyone?');w.advance(B.MONEY_SILENT_MS);await w.fetchJames();assert.equal(await w.answer(m,'Here.','james'),200);
 const yes=await w.post('Yes',await w.ask('james'));await w.fetchJames();assert.equal(await w.claim(yes,'james'),200);w.advance(31*60000);
 assert.equal((await w.read()).messages.find(x=>x.id===yes.id).overdue,true);assert.equal(await w.answer(yes,'Done.','james',true),200);
 const p=await w.read();assert.deepEqual(lines(p,yes).map(x=>[x.text,x.over]),[['Done.',true]]);assert.equal(p.messages.find(x=>x.id===yes.id).state,'answered');assert.equal(p.claimOpen,undefined);assert.equal(await w.claim(yes,'james'),400);
});
test('five ordinary parts, duplicate once, late Money visible but cannot reopen its question',async()=>{
 const w=await home(),m=await w.post('What was it?');for(const text of ['Looking.','It was the bakery.','Third.','Fourth.','Fifth.'])assert.equal(await w.answer(m,text),200);
 assert.equal(await w.answer(m,'Fifth.'),200);assert.equal(await w.answer(m,'Sixth.'),400);assert.deepEqual(lines(await w.read(),m).map(x=>x.text),['Looking.','It was the bakery.','Third.','Fourth.','Fifth.']);
 const delayed=await w.post('Another invented question');w.advance(B.MONEY_SILENT_MS);await w.fetchJames();assert.equal(await w.answer(delayed,'Late Money. OK?'),200);
 assert.equal(await w.answer(delayed,'James asks. OK?','james'),200);const p=await w.read(),old=lines(p,delayed).find(x=>x.text.startsWith('Late Money')),fresh=lines(p,delayed).find(x=>x.text.startsWith('James'));
 assert.equal(old.over,true);assert.equal(fresh.over,undefined);assert.equal(await w.post('Yes',old.id),409);const yes=await w.post('Yes',fresh.id);assert.equal(yes.by,'james');assert.equal(await w.post('Yes',fresh.id),409);
});
test('no stand-in: no claim address or flag; ordinary answer shape and five parts remain',async()=>{
 const w=await home(false),m=await w.post('What was it?');assert.equal(await w.claim(m),404);assert.equal(Object.hasOwn(outgoing[0],'claimRequired'),false);
 for(let i=1;i<=5;i++)assert.equal(await w.answer(m,'Part '+i),200);assert.equal(await w.answer(m,'Part 6'),400);const p=await w.read();assert.deepEqual(Object.keys(p),['mark','messages']);
 assert.deepEqual(lines(p,m).map(x=>Object.keys(x).join(',')),Array(5).fill('id,who,to,text,ago'));assert.equal(lines(p,m).length,5);
});
test('unfinished claim blocks changes, not questions; open notice and normal 48h expiry',async()=>{
 const w=await home(),yes=await w.post('Yes',await w.ask());assert.equal(outgoing.at(-1).claimRequired,true);const old=await w.read();assert.equal(await w.claim(yes),200);
 const active=await w.read();assert.equal(active.claimOpen,true);assert.notEqual(active.mark,old.mark);
 const q=await w.post('What was the total?');assert.equal(q.state,'sent');assert.equal(await w.answer(q,'Invented answer.'),200);assert.equal(lines(await w.read(),q)[0].text,'Invented answer.');
 const next=await w.ask();assert.equal(await w.post('Yes',next),409);const no=await w.post('No',next);assert.equal(no.state,'sent');assert.equal(await w.answer(no,'No change.'),200);
 w.advance(B.MAX_AGE_MS);assert.equal((await w.read()).claimOpen,undefined);assert.equal(await w.claim(yes),400);const newYes=await w.post('Yes',await w.ask());assert.equal(await w.claim(newYes),200);
});

test('definite outcome is visible even after five progress parts, and duplicate completion upgrades one line only',async()=>{
 const w=await home(),yes=await w.post('Yes',await w.ask());assert.equal(await w.claim(yes),200);
 for(let i=1;i<=5;i++)assert.equal(await w.answer(yes,'Progress '+i),200);assert.equal(await w.answer(yes,'Extra progress'),400);
 assert.equal(await w.answer(yes,'Confirmed.','money',true),200);assert.equal(await w.answer(yes,'Confirmed.','money',true),200);
 assert.deepEqual(lines(await w.read(),yes).map(x=>x.text),['Progress 1','Progress 2','Progress 3','Progress 4','Progress 5','Confirmed.']);
 const y=await w.post('Yes',await w.ask());assert.equal(await w.claim(y),200);assert.equal(await w.answer(y,'Done.'),200);assert.equal(await w.answer(y,'Done.','money',true),200);
 assert.deepEqual(lines(await w.read(),y).map(x=>[x.text,x.claimOutcome]),[['Done.',true]]);
});
