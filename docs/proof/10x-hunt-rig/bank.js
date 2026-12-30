'use strict'; // fake bank feed. startBank(world,{latency}) -> {base,set(ms),extra(rows),mode,hits,close}
const http=require('http'),fs=require('fs'),H=require('../../../test/lib/refresh-household/house');
exports.startBank=async(world,{latency=0}={})=>{const all=JSON.parse(fs.readFileSync(world+'/rows.json'));const st={latency,mode:'ok',hits:0,bytes:0,log:[],extraRows:[]};let state;
 st.set=ms=>{state=H.snapshot(all.concat(st.extraRows),ms-600000);st.rows=state.transactions.length;};
 const s=http.createServer((q,r)=>{const u=new URL(q.url,'http://x'),end=u.pathname.split('/').slice(2).join('/'),p=u.searchParams;st.hits++;st.log.push(end+u.search);
  const send=(b,c=200)=>{const t=JSON.stringify(b);st.bytes+=t.length;setTimeout(()=>{r.writeHead(c,{'content-type':'application/json'});r.end(t);},st.latency);};
  if(st.mode==='down')return send({},503);if(st.mode==='drop')return q.socket.destroy();if(st.mode==='hang')return;
  const fixed={me:{id:1,account_id:424242},plaid_accounts:{plaid_accounts:state.accounts},manual_accounts:{manual_accounts:[]},categories:{categories:state.categories},tags:{tags:state.tags},recurring_items:{recurring_items:[]},'budgets/settings':{budget_period_granularity:'month',budget_period_quantity:1,budget_period_anchor_date:'2026-01-01'},summary:{aligned:false,categories:[]}}[end];
  if(fixed)return send(fixed);if(end!=='transactions')return send({},404);
  const off=+p.get('offset')||0,lim=+p.get('limit')||100,rows=state.transactions.filter(t=>p.get('is_pending')==='true'?t.is_pending:t.date>=p.get('start_date')&&t.date<=p.get('end_date'));
  send({transactions:rows.slice(off,off+lim),has_more:off+lim<rows.length});});
 await new Promise(d=>s.listen(0,'127.0.0.1',d));st.base='http://127.0.0.1:'+s.address().port+'/v2';st.close=()=>{s.closeAllConnections();s.close();};return st;};
