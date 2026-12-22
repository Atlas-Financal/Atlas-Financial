'use strict';
// Grouped Savings figures come from native Forecast publications over an invented ledger.
const assert = require('node:assert/strict');
const F = require('../public/forecast');
const contractFx = require('./fixtures/savings-daily-allocation-contract');
const chronoFx = require('./fixtures/chronological-savings-data');

const NAT_AS_OF = '2026-10-07';
function nativeWorld() {
  const input = chronoFx.policy(contractFx.advance(contractFx.fixture(), NAT_AS_OF));
  input.plan.commitments.push({ id: 'third', label: 'Invented third club cost', group: 'club',
    date: '2026-11-04', amount: 90, confidence: 'confirmed', adjustable: false, sinkingFund: true });
  const advice = F.recommend(input.plan, input.asOf, { ...input.opts, weeklyVariable: 40, debts: input.debts });
  return { input, advice };
}
{
  const { advice } = nativeWorld();
  const sf = advice.savingsFunding;
  assert.equal(sf.status, 'ready', 'native: invented world yields a ready savings publication');
  const groupRow = sf.rows.find(row => row.key === 'group:club');
  assert.deepEqual(groupRow.members, ['near@2026-10-21', 'far@2026-10-28', 'third@2026-11-04'],
    'native: the club group publishes three members');
  const [near, far, third] = groupRow.members;
  const pastView = advice.payPeriodViews.filter(view => view.timelineRole === 'past').at(-1);
  const nextView = advice.payPeriodViews.find(view => view.timelineRole === 'next');
  // Current packet: allocations are named by occurrence key.
  assert.deepEqual(sf.period.cycleAllocations.map(part => part.id), [far],
    'native current: the published allocation uses the occurrence key');
  const expected = new Map([[near,60],[far,170],[third,90]]);
  const requirements = new Map(sf.backing.items.filter(row => expected.has(row.key)).map(row => [row.key, row.needed]));
  assert.deepEqual(requirements, expected);
  assert.equal(sf.period.cycleAllocations[0].amount,80);

  // Next packet: allocations are named by bare requirement id (Finding 2).
  // One authority (2026-11-19): the projected top-up reprints the Budget's own
  // next-period funding, which closes at 80 (funding gap) and funds only far;
  // the cash-walk schedule's 135 + 10 = 145 no longer publishes here.
  const nextPacket = F.savingsFundingPublication(sf, { asOf: NAT_AS_OF, advice, periodId: nextView.id });
  assert.equal(nextPacket.period.kind, 'projected', 'native next: projected packet');
  assert.deepEqual(nextPacket.period.cycleAllocations.map(part => part.id), ['far'],
    'native next: published allocations use bare requirement ids');
  assert.equal(nextPacket.period.proposal, nextView.plannedCostFunding.contribution,
    'native next: the proposal is the Budget period funding');
  const nextRow = nextPacket.rows.find(row => row.key === 'group:club');
  assert.equal(nextRow.thisPeriod, 80, 'native next: Forecast sums the bare-id allocations into the row');
  assert.equal(nextPacket.forecastClosing.status,'unavailable');
  assert.equal(nextPacket.forecastClosing.stock,null);
  assert.equal(nextPacket.forecastClosing.diagnostics.signedSavings,-55);
  assert.deepEqual(nextPacket.forecastClosing.items,[]);

  // Historical packet: rows withhold needed while items retain it (Finding 1).
  const pastPacket = F.savingsFundingPublication(sf, { asOf: NAT_AS_OF, advice, periodId: pastView.id });
  assert.equal(pastPacket.period.kind, 'historical', 'native past: historical packet');
  const pastRow = pastPacket.rows.find(row => row.key === 'group:club');
  assert.equal(pastRow.needed, null, 'native past: the row withholds needed');
  assert.equal(pastRow.neededTrust, 'unknown', 'native past: the row withholds needed trust');
  assert.equal(pastPacket.backing.items.find(entry => entry.key === near).needed, 60,
    'native past: backing items retain the current requirement (the leak precondition)');
}
console.log('PASS grouped Savings publications keep current, projected and historical authority');
