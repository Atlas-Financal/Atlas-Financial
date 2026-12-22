'use strict';

// A credit into Bills that nobody has identified turned the cash panel's "Shortfall" into "Covered" and took the "!" off the pay period.
// Rule (amendment 3.3, decision 4): no spending permission from unidentified evidence. Whether Bills runs short is now read without such
// credits. The panel still opens at the bank balance: money in the bank stays the bank balance, identified or not.
//
// Hand values, the world of second-earner-pay-by-payer (seed 73), read Fri 2026-10-16, the pay period ending October 22:
//   Bills 6,837.41, the other account 2,124.12: 8,961.53 together. Still to leave by October 22: bills and minimums
//   65.76 + 126.30 = 192.06, a dated cost 254.82, and the household budget: 481.39 set aside in Bills, 464.80 of it not spent yet.
//   A 6,500 purchase on October 20:
//     Bills: 6,837.41 - 192.06 - 254.82 - 481.39 - 6,500 = -590.86. Short, with or without a credit nobody has identified.
//     1,337.40 named: Bills ends at 746.54, so it is covered, and the panel reads both accounts: it opens at 10,298.93 and closes at
//     10,298.93 - 192.06 - 254.82 - 464.80 - 6,500 = 2,887.25.
//     400 moved out of Bills and back in: the move out counts as 400 of the household budget sent, so 81.39 is still set aside and
//     Bills is 190.86 short. That was so before this change.
//   A 9,000 purchase, no credit: both accounts together are 8,961.53 - 192.06 - 254.82 - 464.80 - 9,000 = -950.15.
//     Bills alone is 6,837.41 - 192.06 - 254.82 - 481.39 - 9,000 = -3,090.86.
//   A 17,500 purchase on December 1 is outside the period: 8,961.53 - 192.06 - 254.82 - 464.80 = 8,049.85.
const assert = require('node:assert/strict');
const { loadStackPage } = require('../lib/budget-page-harness');
const { read } = require('./second-earner-pay-by-payer');

let nextId = 971000;
const row = (amount, when, label = 'Uncategorised') => ({ id: ++nextId, key: 'bills', cents: Math.round(amount * 100), label, payee: 'Invented sender', when, sync: when });
const SHAPES = { none: () => [], 'unfiled 1337.40': () => [row(-1337.40, 6)], 'two unfiled 1337.40': () => [row(-1337.40, 6), row(-1337.40, 5)],
  'unfiled 400': () => [row(-400, 6)], 'unmatched transfer 400': () => [row(-400, 6, 'Transfer')], 'named 1337.40': () => [row(-1337.40, 6, 'Reimbursement')],
  'out of Bills and back in': () => [row(400, 6, 'Transfer'), row(-400, 7, 'Transfer')] };
const UNKNOWN = { 'unfiled 1337.40': 1337.40, 'two unfiled 1337.40': 2674.80, 'unfiled 400': 400, 'unmatched transfer 400': 400 };

// What the page prints: the cash panel, the "!" on the pay period and the payday marker, drawn by stack-shell.js.
async function printedCash(shape, amount, date) {
  const { data, plan, recommendation } = await read(7, SHAPES[shape](), undefined, w => w.commitments.push({ id: 'purchase', label: 'Invented purchase', amount, date,
    confidence: 'estimated', adjustable: false }));
  assert.equal(plan, 'live');
  const page = await loadStackPage({ data }), root = page.document.__root;
  assert.equal(page.status(), 'rendered');
  const panel = root.querySelector('#stack-budget-today-evidence').querySelector('[data-stack-operating-cash]').innerHTML;
  const figures = [...panel.matchAll(/<dd>([^<]*)<\/dd>/g)].map(match => Number(match[1].replace(/[$,]/g, '').replace('\u2212', '-')));
  return { cash: { status: panel.match(/data-cash-status="(\w+)"/)[1], account: panel.match(/stack-cash-title">([^<]*)</)[1], open: figures[0], low: figures[1], close: figures[2],
    warned: root.querySelector('[data-stack-block="timeline"]').innerHTML.includes('Cash shortfall') },
  payday: page.blockHtml('cards').includes('Payday shortfall reported'), least: Math.round(recommendation.knowledge.min.balance * 100) / 100 };
}
const billsShort = (open, close) => ({ status: 'shortfall', account: 'Bills account', open, low: close, close, warned: true });
const both = (status, open, close) => ({ status, account: 'Cash until payday', open, low: close, close, warned: status !== 'covered' });
const cents = value => Math.round(value * 100) / 100;

async function proveBillsShortfallWithoutUnknownCredit() {
  const cash = async (shape, amount, date) => (await printedCash(shape, amount, date)).cash;
  assert.deepEqual(await cash('none', 6500, '2026-10-20'), billsShort(6837.41, -590.86), 'hand values without a credit');
  for (const [shape, credit] of Object.entries(UNKNOWN)) {
    assert.deepEqual(await cash(shape, 6500, '2026-10-20'), billsShort(cents(6837.41 + credit), -590.86), shape + ': as short as without it, opening at the bank balance');
  }
  assert.deepEqual(await cash('named 1337.40', 6500, '2026-10-20'), both('covered', 10298.93, 2887.25), 'the credit is named: covered');
  assert.deepEqual(await cash('out of Bills and back in', 6500, '2026-10-20'), billsShort(6837.41, -190.86), 'money out of Bills and back in adds none');
  for (const shape of Object.keys(SHAPES)) assert.equal((await printedCash(shape, 6500, '2026-10-20')).payday, false, 'no payday marker beside 6,500, ' + shape);
  // The larger purchase stays short in every shape.
  assert.equal((await printedCash('none', 9000, '2026-10-20')).payday, true, 'the payday marker beside 9,000');
  assert.deepEqual(await cash('none', 9000, '2026-10-20'), both('shortfall', 8961.53, -950.15), '9000 without a credit');
  for (const shape of Object.keys(SHAPES)) assert.equal((await cash(shape, 9000, '2026-10-20')).status, 'shortfall', '9000, ' + shape);
  assert.deepEqual(await cash('none', 17500, '2026-12-01'), both('covered', 8961.53, 8049.85), 'a purchase after the period is not in it');
}

module.exports = { proveBillsShortfallWithoutUnknownCredit, printedCash, SHAPES, UNKNOWN };
