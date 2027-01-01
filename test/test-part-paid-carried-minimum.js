'use strict';
const assert = require('node:assert/strict');
const walk = require('../public/forecast-card-rule')({
  savingsCents:n=>Math.round(n*100),
  savingsDate:s=>typeof s==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(s),
  addDays:(s,n)=>new Date(Date.parse(s)+n*864e5).toISOString().slice(0,10),
}).walkCards;
const min={card:'A',row:'m',obligationId:'m',due:'2026-10-21',scheduled:'2026-10-21',close:'2026-10-08',cents:2500,planned:false};
const p=(start,end,other={})=>({start,end,ended:false,charges:[],uncounted:[],goals:[],returns:[],payments:[],...other});
const charge={card:'A',cents:2500,postedPurchase:true,carryOverlapProof:true,deductionProved:false,date:'2026-10-15'};
const payment={card:'A',cents:2000,date:'2026-10-21',pairedPosted:true,plainNote:true,directPurpose:true,
  exactMinimumParts:[{obligationId:'m',scheduledDate:min.scheduled,amount:20}]};
const old=p('2026-10-09','2026-10-22',{ended:true,awaited:true,charges:[charge],payments:[payment]});
const next=p('2026-10-23','2026-11-05');
const cases=[
 ['exact',old,next,[min],0,500,0],
 ['part remainder',{...old,charges:[{...charge,cents:2200}]},next,[min],300,500,0],
 ['no purchase',{...old,charges:[]},next,[min],500,500,2000],
 ['unproved purchase',{...old,charges:[{...charge,carryOverlapProof:false}]},next,[min],500,500,0],
 ['different card purchase',{...old,charges:[{...charge,card:'B'}]},next,[min],500,500,2000],
 ['unpaired payer',{...old,payments:[{...payment,pairedPosted:false}]},next,[min],500,500,0],
 ['disputed',{...old,payments:[{...payment,disputed:true}]},next,[min],500,500,0],
 ['later purchase',{...old,charges:[{...charge,date:'2026-10-22'}]},next,[min],500,500,0],
 ['outside',{...old,external:[{card:'A',cents:2000,date:'2026-10-21',external:true}]},next,[min],500,500,0],
 ['second card',old,next,[min,{...min,card:'B',row:'b',obligationId:'b',cents:700}],700,500,0],
 ['partial next pay',old,{...next,payments:[{card:'A',cents:100,date:'2026-10-24'}]},[min],400,400,0],
 ['next refund',old,{...next,returns:[{card:'A',cents:100}]},[min],500,500,0],
 ['previous unpaid overlap',{...old,payments:[],charges:[{...charge,cents:1700}]},next,[min],800,2500,0],
];
for(const [name,before,after,minimums,held,open,off] of cases){
 const [a,b]=walk([before,after],minimums);
 assert.equal(a.off,off,name+' old deduction unchanged');
 assert.equal(b.cards.get('A').open,open,name+' minimum still open');
 assert.equal(b.held,held,name+' next hold');
}
console.log(cases.length+' part-paid carried-minimum direct controls passed');
