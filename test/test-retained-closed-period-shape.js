'use strict';
// Invented retained picture shape: no empty lost marker and no empty list hiding the current nonempty list.
{
const assert=require('node:assert/strict');const F=require('./fixtures/budget-surface-data');const M=require('../scripts/server-observation-memory');
function picture(lost){const data=F.served();data.liveOverlay.closedPeriods={readings:[],reviews:[],reads:[],lost};return {data,context:{synthetic:true},householdAccountId:424242,checkedAt:data.liveOverlay.fetchedAt};}
const first=picture({});M.joinClosedPeriods(first,[]);assert.equal(Object.hasOwn(first.data.liveOverlay.closedPeriods,'lost'),false,'empty lost must be absent from dated publication');assert.deepEqual(first.data.liveOverlay.closedPeriods.reads,[]);console.log('PASS empty absent and dated block preserved');
const kept=picture({'synthetic-missing-ref':1});M.joinClosedPeriods(kept,[]);assert.deepEqual(kept.data.liveOverlay.closedPeriods.lost,{'synthetic-missing-ref':1});console.log('PASS nonempty lost remains exactly');
const recalled=picture({});const row=recalled.data.liveOverlay.currentPeriodActuals.transactions.find(r=>r.coverageRef);assert.ok(row);recalled.data.liveOverlay.closedPeriods.lost[row.coverageRef]=1;M.joinClosedPeriods(recalled,[]);assert.equal(Object.hasOwn(recalled.data.liveOverlay.closedPeriods,'lost'),false);console.log('PASS returned reference clears final lost key');

}
{
const assert=require('node:assert/strict'),F=require('./fixtures/budget-surface-data'),M=require('../scripts/server-observation-memory');
const context={synthetic:1},id='424242',mem=M.create();
function picture(){const data=F.served();return {data,context,householdAccountId:id,lastBudgetAccountId:id,credentialSource:'env',checkedAt:data.liveOverlay.fetchedAt};}
function pub(p){const payload=F.payload(); payload.tags=[];payload.fetchedAt=p.checkedAt;mem.publish(context,{schema:M.SCHEMA,payload},p);}
const prior=picture();prior.openRows=[];const S=require("../scripts/retained-picture-store");const decoded=S.decode(S.encode(prior));assert.ok(decoded);assert.equal(mem.restoreClear(decoded),true);assert.equal(mem.confirmRestored(id),true);assert.deepEqual(mem.readClearDisplay(context).openRows,[]);
const held=picture();held.checkedAt='2026-08-20T19:00:00.000Z';held.data.liveOverlay.fetchedAt=held.checkedAt;held.data.liveOverlay.operatingPlan='unavailable';held.data.liveOverlay.currentPeriodActuals.transactions.push({id:'synthetic-open',coverageRef:'synthetic-open',date:'2026-08-20',amount:17,pending:true,atlasAccountId:'chequing-a',accountRole:'household-cash'});pub(held);assert.deepEqual(mem.readClearDisplay(context).openRows,[]);const lists=mem.readDisplay(context).openRows;assert.ok(lists?.some(x=>x.rows.some(y=>y.ref==='synthetic-open')),'withheld display remembers open row');
const blank=picture();blank.checkedAt='2026-08-20T20:00:00.000Z';blank.data.liveOverlay.fetchedAt=blank.checkedAt;blank.data.meta.asOf='invalid';blank.data.liveOverlay.operatingPlan='unavailable';pub(blank);assert.ok(mem.readDisplay(context).openRows?.some(x=>x.rows.some(y=>y.ref==='synthetic-open')),'no-period reading must keep actual open list, not empty earlier clear');console.log('PASS empty prior cannot hide nonempty current open list');

}
