'use strict';

const assert = require('node:assert/strict');
const { world, date } = require('./household');
const { observation } = require('./replay');
const { loadStackPage } = require('../lib/budget-page-harness');

async function proveBudgetDetailPayee() {
  const seed = 37, day = 5;
  const input = world(seed, day, []);
  const purchases = input.payload.transactions.filter(tx => tx.payee === 'Invented orchard');
  const purchaseOn = offset => purchases.find(tx => tx.date === date(offset));
  Object.assign(purchaseOn(1), { payee: 'Paper Kite Market', original_name: 'PAPERKITE POS', notes: 'item: Blue ribbon' });
  Object.assign(purchaseOn(2), { payee: '', original_name: 'CLOUD BASKET POS', notes: 'item: Green ribbon' });

  const reading = await observation(seed, day, [], undefined, input);
  assert.ok(reading.qualified);
  const page = await loadStackPage({ data: reading.data });
  assert.equal(page.status(), 'rendered');
  const ctx = page.context();
  const period = ctx.recommendation.payPeriodViews.find(v => v.start === ctx.selectedPeriodKey);
  const category = period.householdBudget.find(row => row.recon?.some(tx => tx.displayedNote === 'Blue ribbon'));
  assert.ok(category?.reconMatchesSpent);
  const html = page.sandbox.StackSheet.html(ctx, 'budget:' + category.id);
  const labels = [...html.matchAll(/class="stack-sheet-txl">([^<]*)</g)].map(match => match[1]);
  // Owner, Dale, 2026-12-29 (#2739): what was bought names the purchase; a purchase without an item text keeps its payee.
  assert.ok(labels.includes('Blue ribbon') && labels.includes('Green ribbon'), 'show what was bought');
  assert.ok(!labels.includes('Paper Kite Market') && !labels.includes('CLOUD BASKET POS'), 'instead of the payee and the bank text');
  assert.ok(labels.includes('Invented orchard'), 'a purchase without an item text keeps its payee');
}

module.exports = { proveBudgetDetailPayee };
