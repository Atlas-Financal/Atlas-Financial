'use strict';
// #2742 point 4: a completed goal's sheet reads its proved funding and Paid
// facts, never today's pot or the planned cost as money received.
// Invented: goal 250, qualified prior funding 180, tagged spending 60;
// Remaining = 180 - 60 = 120. A zero opening is 0 - 60 floored to 0.
// No opening or a mismatched one tells us nothing about Funded/Remaining;
// an owner saying "done" without an amount is not a payment amount.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const H = require('./acceptance/harness');
const Assistant = require('../scripts/assistant-packet');
const { loadStackPage, stripMarkup } = require('./lib/budget-page-harness');
const key = 'commitment:goal';

function input({ owner = false, spend = 60, opening = null, badMember = false, badScope = false, trust = 'calculated', goalAmount = 250 } = {}) {
  H.resetCaptures();
  const w = H.baseWorld();
  w.savingsPool = {};
  w.accounts.find(a => a.id === 'savings').value = 200;
  const date = owner ? '2026-11-20' : '2026-10-12';
  w.commitments = [{ id: 'goal', label: 'Invented goal', date, amount: goalAmount,
    confidence: 'confirmed', sinkingFund: true, ...(owner ? { settledOn: '2026-10-13' } : {}) }];
  w.tags = [{ id: 701, name: 'Invented goal tag' }];
  w.links = [{ tagId: 701, goalRef: { kind: 'commitment', id: 'goal' }, occurrenceDate: date,
    effectiveFrom: '2026-09-01', effectiveThrough: '2026-12-31' }];
  if (spend != null) w.transactions.push(H.lm({ date: '2026-10-11', amount: spend, category: 'Trip',
    tagIds: [701], account: 'savings', payee: 'Invented shop' }));
  const { data, error } = H.dataOf(w);
  assert.ifError(error);
  if (opening != null) {
    // This is the already-qualified opening field that the observation-memory
    // module serves after checking the retained picture (#2839). Its origin
    // is not re-proved here; exercise the real Forecast + Stack consumers.
    const links = data.liveOverlay.currentPeriodActuals.savingsLinks;
    data.liveOverlay.savingsItemOpenings = { asOf: links.asOf, version: links.version,
      anchorRevision: badScope ? links.anchorRevision + 1 : links.anchorRevision,
      rows: [{ key, members: [badMember ? 'wrong@2026-10-12' : 'goal@' + date],
        asOf: '2026-10-10', amount: opening, trust, tallyOnly: true }] };
  }
  return data;
}

async function rendered(data) {
  const page = await loadStackPage({ data });
  assert.equal(page.status(), 'rendered');
  const context = page.context(), current = context.recommendation.payPeriodViews.find(v => v.timelineRole === 'current');
  const detail = current.stackSummary.savings.details.find(d => d.key === key);
  assert.ok(detail.completed, 'no fabricated completed goal');
  const sheet = page.sandbox.StackSheet.html(context, 'savings:' + key);
  assert.ok(sheet, 'the actual page opens its sheet');
  return { page, current, detail, sheet: stripMarkup(sheet) };
}

for (const row of [
  { name:'dated finished, proved opening', opening:180, funded:'$180', remaining:'$120' },
  { name:'owner closed, proved amount and opening', owner:true, opening:180, funded:'$180', remaining:'$120', paid:'$60' },
  { name:'dated finished, genuine zero', opening:0, funded:'$0', remaining:'$0' },
  { name:'owner closed, genuine zero opening', owner:true, opening:0, funded:'$0', remaining:'$0', paid:'$60' },
  { name:'dated finished, no opening', funded:'—', remaining:'—' },
  { name:'owner closed, no opening but known payment', owner:true, funded:'—', remaining:'—', paid:'$60' },
  { name:'owner closed, unspecified payment', owner:true, spend:null, funded:'—', remaining:'—', paid:'—' },
  { name:'old opening belongs to a different member', opening:180, badMember:true, funded:'—', remaining:'—' },
  { name:'old opening belongs to a different link revision', owner:true, opening:180, badScope:true, funded:'—', remaining:'—', paid:'$60' },
  { name:'exact 800 funded / 250 spent', opening:800, goalAmount:1000, spend:250, funded:'$800', remaining:'$550' },
  { name:'estimated opening retains estimated remaining', opening:180, trust:'estimated', funded:'$180', remaining:'$120' },
  { name:'invalid opening trust withheld', opening:180, trust:'unknown', funded:'—', remaining:'—' },
  { name:'overspent completed goal remaining floor', opening:30, funded:'$30', remaining:'$0' },
]) test(row.name, async () => {
  const data = input(row), bytes = JSON.stringify(data);
  const { current, detail, sheet } = await rendered(data);
  const withhold = row.funded === '—';
  assert.equal(detail.completed.funded, withhold ? null : Number(row.funded.slice(1)));
  assert.ok(sheet.includes('Funded ' + row.funded + ' '), sheet);
  assert.ok(sheet.includes('Remaining ' + row.remaining), sheet);
  if (row.paid) assert.ok(sheet.includes('Paid ' + row.paid + ' '), sheet);
  if (row.spend != null || !Object.hasOwn(row, 'spend')) assert.ok(sheet.includes('Spent $' + (row.spend ?? 60)), sheet);
  if (row.spend === null) assert.ok(sheet.includes('Spent $0'), sheet);
  const item = Assistant.buildPacket({data,now:'2026-10-13T00:00:00Z',env:{},periods:null,questionsMarkdown:''}).forecast.savingsItems.items.find(item=>item.id===key);
  assert.ok(item, 'assistant includes the same completed goal');
  const expected = row.remaining === '—' ? null : Number(row.remaining.slice(1));
  assert.deepEqual(item.remaining, {status:expected===null?'withheld':'known', amount:expected, trust:expected===null?'unknown':(row.trust||'calculated')});
  assert.equal(JSON.stringify(data), bytes, 'render never alters the archive or the input');
  const cold = await rendered(input({ ...row, opening:null }));
  assert.deepEqual(JSON.parse(JSON.stringify(current.stackSummary.surplus)), JSON.parse(JSON.stringify(cold.current.stackSummary.surplus)));
  assert.deepEqual(JSON.parse(JSON.stringify(current.stackSummary.savings.totals)), JSON.parse(JSON.stringify(cold.current.stackSummary.savings.totals)),
    'completion facts do not enter allocation or totals');
});
