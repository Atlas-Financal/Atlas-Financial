'use strict';
// 40 leaves Bills on Dec 30 to a card without a minimum, first seen on `seen`. Day by day; both savers.
const path=require('path');const root=process.argv[2],dir=path.join(root,'test/lib/cards-one-rule');
const src=require('fs').readFileSync(dir+'/household.js','utf8').replace(/module\.exports = \{/,'module.exports = { closes, surplus, viewOf, snapshot, at, household, PAYS, FOOD, BEFORE, PERIOD, NEXT, ');
const m=new module.constructor(dir+'/household.js',module);m.filename=dir+'/household.js';m.paths=module.constructor._nodeModulePaths(dir);m._compile(src,m.filename);const h=m.exports;
const {D,P,NOTE_D}=h.cards,B='chequing-a';
const shapes={
 'noted, 40 old debt':(s)=>[{acct:B,date:'2026-12-30',from:s,amount:40,payee:'TV123 TFR-TO C/C',cat:'Transfer',notes:NOTE_D},{acct:D,date:'2026-12-30',from:s,amount:-40,payee:'PAYMENT - THANK YOU',cat:'Transfer'}],
 'pay-down card':(s)=>[{acct:B,date:'2026-12-30',from:s,amount:40,payee:'CAN TIRE MC',cat:'Credit Card Payment',notes:'card payment: Triangle Mastercard'},{acct:P,date:'2026-12-30',from:s,amount:-40,payee:'PAYMENT - THANK YOU',cat:'Credit Card Payment'}],
 'no note':(s)=>[{acct:B,date:'2026-12-30',from:s,amount:40,payee:'TV123 TFR-TO C/C',cat:'Transfer'},{acct:D,date:'2026-12-30',from:s,amount:-40,payee:'PAYMENT - THANK YOU',cat:'Transfer'}],
 'control: a shop, 40 from Bills':(s)=>[{acct:B,date:'2026-12-30',from:s,amount:40,payee:'Invented Market',cat:'Groceries'}]};
const only=process.argv[3]&&new RegExp(process.argv[3]);
(async()=>{await h.driver.ready;
 for(const [name,mk] of Object.entries(shapes)){if(only&&!only.test(name))continue;for(const [when,seen] of [['save BEFORE the row','2027-01-02'],['save BEFORE the row','2027-01-05'],['save AFTER the row','2027-01-02']]){
  const o={plan:[200,0]},all=[...h.PAYS,...h.FOOD,...mk(seen)],step=(d,t)=>[h.household(o),h.at(d,t).toISOString(),h.snapshot(all,d,t,o)];
  const r=h.driver.session(),t=h.driver.session();const line=[];
  for(const s of [r,t])await s.refresh(...step('2026-12-17',12),'ok',false);
  await r.refresh(...step('2026-12-18',1));await t.timed(...step('2026-12-18',0),h.BEFORE);
  for(const s of [r,t])await s.refresh(...step('2026-12-31',12),'ok',false);
  const days=['2027-01-01','2027-01-02','2027-01-03','2027-01-04','2027-01-05','2027-01-06','2027-01-08'].filter(d=>when.includes('BEFORE')||d>=seen);
  for(const d of days){const g=await r.refresh(...step(d,12)).catch(e=>({err:e.message}));let tx;try{tx=await t.timed(...step(d,0),h.PERIOD);}catch(e){tx='ERR '+e.message.slice(0,60);}
   await t.refresh(...step(d,12),'ok',false).catch(()=>{});
   line.push(d.slice(5)+' page Dec '+(g.err||h.surplus(g.data,h.PERIOD.start))+' Jan '+(g.err?'':h.surplus(g.data,h.NEXT.start))+' | saved refresh '+h.closes(r,h.PERIOD).join('>')+', timer '+h.closes(t,h.PERIOD).join('>'));}
  const last=(await r.refresh(...step('2027-01-14',12))).data;const e=(await r.refresh(...step('2027-01-15',1))).data;await t.timed(...step('2027-01-15',0),h.NEXT);
  line.push('01-14 Jan '+h.surplus(last,h.NEXT.start)+'; 01-15 Dec '+h.surplus(e,h.PERIOD.start)+' Jan '+h.surplus(e,h.NEXT.start)+' saved '+h.closes(r,h.NEXT).join('>')+' timer '+h.closes(t,h.NEXT).join('>'));
  console.log('\n## '+name+' | '+when+' (seen '+seen+')\n   '+line.join('\n   '));}}
 h.driver.close();process.exit(0);})().catch(e=>{console.error(e);process.exit(1)});
