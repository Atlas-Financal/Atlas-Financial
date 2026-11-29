'use strict';
/* #1727 item 2 (Forecast withholding map, part 2 gate 6). One unreadable scheduled amount or date withholds the
 * Forecast figures that depend on it (weekly, low point, verdicts, allocation, cap and the rest), but the
 * assistant packet's `forecast` block still read `ok` with no reason: a reader of the block saw blanks and `ok`.
 * The block now carries Forecast's own scheduled-amount reason and the named unknowns. Its status stays `ok`
 * (publications the unknowns do not touch stay ready; this is not the operating-plan gate) and no figure moves.
 *
 * Invented fixture only (test/fixtures/budget-surface-data.js). Expected values are hand-read from the fixture:
 * the internet bill is due the 24th, so its first unknown occurrence after the 2026-08-20 plan date is 2026-08-24.
 *
 * `node test/test-assistant-scheduled-amount-reason.js`
 */
const assert = require('node:assert/strict');
const fx = require('./fixtures/budget-surface-data.js');
const Assistant = require('../scripts/assistant-packet.js');

let checks = 0;
const check = (cond, label) => { assert.ok(cond, label); checks++; };
const packetOf = data => Assistant.buildPacket({ data, periods: null, questionsMarkdown: '',
  now: '2026-08-20T18:00:00.000Z', env: {} });
const MISSING = 'A scheduled amount or date is missing or invalid, so its dependent totals and spending claims are unknown.';
const DATED = 'A scheduled bill or commitment has a missing or invalid date, so its dependent totals and spending claims are unknown.';
// Every key of the block except the two this change adds.
const figures = block => { const { reason, scheduledAmounts, ...rest } = block; return rest; };

console.log('1. Control: a readable schedule has no block reason');
const clean = packetOf(fx.served());
check(clean.forecast.status === 'ok', 'control: the block reads ok');
check(!Object.hasOwn(clean.forecast, 'reason') && !Object.hasOwn(clean.forecast, 'scheduledAmounts'),
  'control: no reason and no scheduled-amount state on the block');
check(typeof clean.forecast.recommendation.weekly === 'number', 'control: the weekly figure publishes');

console.log('2. One unreadable bill amount: the block names why its figures are blank');
for (const bad of ['1,900', null, '', '$85', 'NaN']) {
  const data = fx.served();
  data.plan.bills.find(b => b.id === 'internet').amount = bad;
  const packet = packetOf(data), block = packet.forecast;
  check(block.status === 'ok', `amount ${JSON.stringify(bad)}: the block status is unchanged (ok)`);
  check(block.recommendation.weekly === null && block.horizon.minBalance === null,
    `amount ${JSON.stringify(bad)}: the dependent figures stay withheld`);
  check(block.reason === MISSING, `amount ${JSON.stringify(bad)}: the block carries Forecast's reason`);
  check(block.scheduledAmounts.status === 'unavailable' && block.scheduledAmounts.reason === MISSING
    && block.scheduledAmounts.unknowns[0].carrier === 'bill' && block.scheduledAmounts.unknowns[0].id === 'internet'
    && block.scheduledAmounts.unknowns[0].date === '2026-08-24',
    `amount ${JSON.stringify(bad)}: the block names the internet bill on 2026-08-24`);
  check(JSON.stringify(block.scheduledAmounts) === JSON.stringify(packet.uncertainty.scheduledAmounts),
    `amount ${JSON.stringify(bad)}: one fact, one shape: the block and uncertainty agree`);
  check(Assistant.looksSanitized(packet), `amount ${JSON.stringify(bad)}: the packet stays sanitized`);
}

console.log('3. One unreadable bill date: the dated reason');
{
  const data = fx.served();
  const bill = data.plan.bills.find(b => b.id === 'internet');
  bill.frequency = 'once';
  bill.date = '2026-02-31';
  const block = packetOf(data).forecast;
  check(block.status === 'ok' && block.reason === DATED, 'an impossible date: the block carries the dated reason');
}

console.log('4. Only the reason is added: every other key of the block is what main published');
{
  const data = fx.served();
  data.plan.bills.find(b => b.id === 'internet').amount = '1,900';
  const block = packetOf(data).forecast;
  const keys = Object.keys(figures(block));
  check(keys.join(',') === Object.keys(clean.forecast).join(','), 'the block keeps its incumbent key set and order');
}

console.log(`\nPASS assistant scheduled-amount reason: ${checks} checks`);
