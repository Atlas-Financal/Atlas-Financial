'use strict';

// #1720 (truth audit, the #1696 adversarial read F4): on the classic page's
// "Today's money" sheet, "Money available" printed the full pooled cash while
// the Bills account held less than the card purchases still to repay.
// Simulator household, seed 73, opening day: one own-account transfer moves
// all but 0.41 of the Bills account into the Weekly account, so household
// cash is unchanged and the Bills account is short of the card purchases.
// The oracle is the journal: an own transfer cannot change pooled cash, and
// Bills holding less than the card reserve is the verified shortfall.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const Forecast = require('../../public/forecast');
const { world } = require('./household');
const { build } = require('./habits');
const { observation } = require('./replay');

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

// The classic page's own renderer, public/plan.js, in a bare page context.
function classicPage() {
  const stub = () => ({ innerHTML: '', value: '', dataset: {}, style: {}, classList: { add() {}, remove() {}, toggle() {} },
    addEventListener() {}, querySelector() { return null; }, querySelectorAll() { return []; }, appendChild() {}, replaceChildren() {} });
  const page = vm.createContext({ Forecast, console, setTimeout, clearTimeout, addEventListener() {},
    document: { getElementById: stub, querySelectorAll() { return []; }, addEventListener() {}, documentElement: { dataset: {}, style: {} } },
    localStorage: { getItem() { return null; }, setItem() {} }, location: { pathname: '/', search: '?view=classic' } });
  page.window = page;
  page.matchMedia = () => ({ matches: false, addEventListener() {} });
  for (const name of ['app', 'bill-detail', 'savings-inventory', 'budget-surface', 'plan', 'stack-boot']) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, '../../public', name + '.js'), 'utf8'), page);
    if (name === 'app') vm.runInContext('App.boot=()=>{};', page);
  }
  return page;
}

async function read(events) {
  const reading = await observation(SEED, DAY, events, null, world(SEED, DAY, events));
  assert.ok(reading.qualified, 'the #1720 case needs a qualified simulator observation');
  const data = reading.data;
  const advice = Forecast.recommend(data.plan, data.meta.asOf, Forecast.budgetRecommendInputs(data));
  const page = classicPage();
  page.advice = advice;
  page.period = advice.payPeriodViews.find(view => view.role === 'active');
  page.overlay = data.liveOverlay;
  const html = vm.runInContext('paydayInstructionShellHtml(advice, period, null, overlay)', page);
  const block = html.split('data-payday-breakdown="Money available"')[1];
  assert.ok(block, 'the classic Money available block is rendered');
  const bills = data.liveOverlay.observedCash.accounts.filter(row => row.id === 'chequing-a').map(row => row.value);
  return { advice, bills, text: block.split('</details>')[0].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim() };
}

async function proveClassicMoneyAvailable() {
  const clean = await read([]);
  const reserve = clean.advice.cardPurchaseCoverage.reservedCash;
  assert.ok(reserve > 0, 'the simulator household has card purchases to repay on the opening day');
  assert.equal(Forecast.cardCoverageEstimateBasis(clean.advice.cardPurchaseCoverage), null, 'no card estimate on the clean reading');
  const pooled = clean.advice.paydayAllocation.available;
  const printed = '$' + pooled.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  assert.ok(clean.text.includes(printed), 'control: the clean reading prints Money available ' + printed + ' — ' + clean.text);

  // Move all but 0.41 of the Bills account to Weekly: Bills now holds less than the reserve.
  const billsCents = Math.round(clean.bills[0] * 100);
  const short = await read([ownTransfer(billsCents - 41)]);
  assert.deepEqual(short.bills, [0.41]);
  assert.ok(0.41 < reserve, 'Bills holds less than the card purchases still to repay');
  assert.equal(short.advice.cardPurchaseCoverage.estimateBasis, Forecast.CARD_BILLS_SHORTFALL_ESTIMATE_BASIS);
  assert.equal(short.advice.paydayAllocation.available, pooled, 'an own transfer leaves pooled cash unchanged');
  assert.ok(!short.text.includes(printed), '#1720: the pooled cash is not printed as Money available — ' + short.text);
  assert.ok(short.text.includes('Money available: unavailable.'), '#1720: the existing unavailable words print — ' + short.text);
}

module.exports = { proveClassicMoneyAvailable };

if (require.main === module) {
  proveClassicMoneyAvailable().then(() => console.log('#1720 classic Money available simulator case: pass'), error => {
    console.error(error);
    process.exitCode = 1;
  });
}
