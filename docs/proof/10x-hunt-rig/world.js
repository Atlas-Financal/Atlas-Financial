'use strict'; // node world.js OUTDIR SIZE [seed] : writes an invented household (data, identity, map, bank rows)
const path=require('path'),fs=require('fs'),R=path.join(__dirname,'../../../test/lib/refresh-household')+'/';
process.env.REFRESH_HOUSEHOLD_START='2026-09-18';
const H=require(R+'house'),G=require(R+'gen');
const [,,out,size='normal',seed='7']=process.argv,BUYS={quiet:1,normal:4,busy:20,huge:60}[size];
const g=G.generate(+seed,{mode:'mess',buys:BUYS,days:91}),rows=g.events.flatMap(e=>e.rows);
// ordinary history before the opening, so the read window is full (120 days)
const r=G.rng(+seed+1);let id=900000;for(let d=1;d<=60;d++)for(let i=0;i<BUYS;i++){const cat=['Groceries','Restaurants','Fuel','Household','Pets'][Math.floor(r()*5)];rows.push({id:++id,acct:['chequing-b','travelvisa','cashback'][Math.floor(r()*3)],date:H.dstr(G.S0-d),cents:1000+Math.floor(r()*9000),cat,payee:'Invented '+cat+' '+(1+Math.floor(r()*40)),from:0});}
fs.mkdirSync(out,{recursive:true});const w=(f,x)=>fs.writeFileSync(path.join(out,f),JSON.stringify(x));
w('data.json',H.canonical());w('identity.json',H.identity);w('periods.json',{monthly:[]});w('map.json',H.accountMap);w('rows.json',rows);w('meta.json',{size,seed,rows:rows.length});
console.log(size,rows.length,'rows');
