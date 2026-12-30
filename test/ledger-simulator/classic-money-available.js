'use strict';

// #1720 (truth audit, the #1696 adversarial read F4): the page printed the
// full pooled cash as "Money available" while the Bills account held less than
// the card purchases still to repay. The panel it stood in is gone (Dale,
// 2026-12-29); this keeps the page from printing that cash anywhere else.
// Simulator household, seed 73, opening day: one own-account transfer moves
// all but 0.41 of the Bills account into the Weekly account, so household
// cash is unchanged and the Bills account is short of the card purchases.
// The oracle is the journal: an own transfer cannot change pooled cash, and
// Bills holding less than the card reserve is the verified shortfall.
const assert = require('node:assert/strict');
const Forecast = require('../../public/forecast');
const { world } = require('./household');
const { build } = require('./habits');
const { observation } = require('./replay');
const { loadStackPage, stripMarkup } = require('../lib/budget-page-harness');

const SEED = 73;
const DAY = 0;

// The simulator's own transfer shape (its move() rows, via the park-return
// habit), kept to the one Bills-to-Weekly leg at the invented amount.
function ownTransfer(cents) {
  const event = build(SEED, 'park-return', DAY);
  const leg = event.transfers[0];
  const keep = new Set([leg.debit, leg.receipt]);
  const sized = row => ({ ...row, key: row.id === leg.receipt ? 'weekly' : row.key, cents: row.id === leg.debit ? cents : -cents });
  event.rows = event.rows.filter(row => keep.has(row.id)).map(sized);
  event.entries = event.entries.filter(row => keep.has(row.id)).map(sized);
  event.purchases = [];
  event.transfers = [{ ...leg, to: 'weekly', cents }];
  return event;
}

async function read(events) {
  const reading = await observation(SEED, DAY, events, null, world(SEED, DAY, events));
  assert.ok(reading.qualified, 'the #1720 case needs a qualified simulator observation');
  const data = reading.data;
  const advice = Forecast.recommend(data.plan, data.meta.asOf, Forecast.budgetRecommendInputs(data));
  const page = await loadStackPage({ data });
  assert.equal(page.status(), 'rendered');
  const blocks = ['timeline', 'waterfall', 'cards', 'credit'].map(name => page.blockHtml(name)).join(' ');
  const bills = data.liveOverlay.observedCash.accounts.filter(row => row.id === 'chequing-a').map(row => row.value);
  return { advice, bills, text: stripMarkup(page.document.__root.innerHTML + ' ' + blocks) };
}

async function proveClassicMoneyAvailable() {
  const clean = await read([]);
  const reserve = clean.advice.cardPurchaseCoverage.reservedCash;
  assert.ok(reserve > 0, 'the simulator household has card purchases to repay on the opening day');
  assert.equal(Forecast.cardCoverageEstimateBasis(clean.advice.cardPurchaseCoverage), null, 'no card estimate on the clean reading');
  const pooled = clean.advice.paydayAllocation.available;
  // To the cent and in whole dollars, as the top of the page prints; not as the beginning of a larger amount.
  const forms = [2, 0].map(digits => '$' + pooled.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits }));
  const prints = (text, form) => new RegExp(form.replace(/[$.]/g, '\\$&') + '(?![\\d,]|\\.\\d)').test(text);
  assert.ok(forms.every(form => prints('Money ' + form + ' now', form)) && !prints('$1,2345', '$1,234'), 'control: the search finds the amount in either form');
  assert.match(clean.text, /\$\d/, 'control: the page prints figures');

  // Move all but 0.41 of the Bills account to Weekly: Bills now holds less than the reserve.
  const billsCents = Math.round(clean.bills[0] * 100);
  const short = await read([ownTransfer(billsCents - 41)]);
  assert.deepEqual(short.bills, [0.41]);
  assert.ok(0.41 < reserve, 'Bills holds less than the card purchases still to repay');
  assert.equal(short.advice.cardPurchaseCoverage.estimateBasis, Forecast.CARD_BILLS_SHORTFALL_ESTIMATE_BASIS);
  assert.equal(short.advice.paydayAllocation.available, pooled, 'an own transfer leaves pooled cash unchanged');
  for (const form of forms) assert.ok(!prints(short.text, form), '#1720: the pooled cash ' + form + ' is printed nowhere — ' + short.text);
  assert.doesNotMatch(clean.text + short.text, /Money available/, 'and the page has no line for it');
}

module.exports = { proveClassicMoneyAvailable };

if (require.main === module) {
  proveClassicMoneyAvailable().then(() => console.log('#1720 Money available simulator case: pass'), error => {
    console.error(error);
    process.exitCode = 1;
  });
}
