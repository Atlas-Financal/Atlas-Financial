'use strict';

// #1720: the classic "Today's money" sheet must not print the full pooled cash
// as "Money available" while the Bills account holds less than the card
// purchases still to repay (Forecast's Bills-backing shortfall estimate).
// Invented accounts only. The expected amounts are the invented balances set
// below, written by hand; nothing is read back from the renderer under test.
// The served-page twin is test/browser-classic-money-available-card-estimate.js.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const periodsPath = path.resolve(__dirname, '../public/periods.json');
const dataPath = path.resolve(__dirname, '../data.json');
const read = fs.readFileSync;
fs.readFileSync = function (file, ...opts) {
  const absolute = typeof file === 'string' ? path.resolve(file) : file;
  if (absolute === periodsPath) return '{"monthly":[]}';
  if (absolute === dataPath) throw new Error('This test uses invented observations');
  return read.call(this, file, ...opts);
};

const Forecast = require('../public/forecast');
const Live = require('../scripts/live-plan');
const { world } = require('./fixtures/card-coverage-aggregate-world');

let checks = 0;
const ok = (cond, label, detail = '') => {
  assert.ok(cond, label + (detail ? ' — ' + detail : ''));
  checks++;
  console.log('  PASS  ' + label);
};

// Bills account balance, other chequing balance, card purchases on the card.
function scenario(bills, other, charges) {
  const input = world(charges ? [['card', charges, null, 'purchase']] : [], { reserveSavings: true, edit(candidate) {
    candidate.identity = { rules: [], billPaymentPayees: [] };
    candidate.payload.accounts[0].balance = bills;
    candidate.payload.accounts[1].balance = other;
    candidate.data.plan.startingCash.breakdown[0].value = bills;
    candidate.data.plan.startingCash.breakdown[1].value = other;
    for (const account of candidate.payload.accounts) account.last_fetch = candidate.asOf + 'T17:00:00Z';
  } });
  const { data } = Live.fromObservation(input);
  const advice = Forecast.recommend(data.plan, input.asOf, Forecast.budgetRecommendInputs(data));
  return { data, advice, active: advice.payPeriodViews.find(view => view.role === 'active') };
}

// The classic page's own renderer, public/plan.js, in a bare page context.
const stub = () => ({ innerHTML: '', value: '', dataset: {}, style: {}, classList: { add() {}, remove() {}, toggle() {} },
  addEventListener() {}, querySelector() { return null; }, querySelectorAll() { return []; }, appendChild() {}, replaceChildren() {} });
const page = vm.createContext({ Forecast, console, setTimeout, clearTimeout, addEventListener() {},
  document: { getElementById: stub, querySelectorAll() { return []; }, addEventListener() {}, documentElement: { dataset: {}, style: {} } },
  localStorage: { getItem() { return null; }, setItem() {} }, location: { pathname: '/', search: '?view=classic' } });
page.window = page;
page.matchMedia = () => ({ matches: false, addEventListener() {} });
const script = name => read(path.join(__dirname, '..', 'public', name + '.js'), 'utf8');
vm.runInContext(script('app'), page);
vm.runInContext('App.boot=()=>{};', page);
for (const name of ['bill-detail', 'savings-inventory', 'budget-surface', 'plan']) vm.runInContext(script(name), page);

function moneyAvailableBlock(s) {
  page.advice = s.advice;
  page.period = s.active;
  page.overlay = s.data.liveOverlay;
  const html = vm.runInContext('paydayInstructionShellHtml(advice, period, null, overlay)', page);
  const block = html.split('data-payday-breakdown="Money available"')[1];
  assert.ok(block, 'the Money available block is rendered');
  return block.split('</details>')[0].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
}

console.log('1. Bills account short of the card purchases: Money available is withheld');
{
  // Invented: Bills 5.00 against a 10.00 card purchase still to repay; the other chequing holds 3,000.00.
  const short = scenario(5, 3000, 10);
  ok(short.advice.cardPurchaseCoverage.estimateBasis === Forecast.CARD_BILLS_SHORTFALL_ESTIMATE_BASIS,
    'the fixture is the Bills-backing shortfall estimate', JSON.stringify(short.advice.cardPurchaseCoverage.estimateBasis));
  ok(short.advice.paydayAllocation.available === 3005,
    'the engine still carries the full pooled cash 3,005.00 (the figure that must not print)', String(short.advice.paydayAllocation.available));
  const text = moneyAvailableBlock(short);
  ok(!text.includes('3,005'), 'the pooled 3,005.00 is not printed', text);
  ok(text.includes('Money available: unavailable.'), 'the existing unavailable words print instead', text);
}

console.log('2. Controls: no shortfall, the same cash prints exactly as before');
{
  // Invented: Bills 50.00 covers the 10.00 card purchase; 50 + 3,000 = 3,050.00.
  const covered = scenario(50, 3000, 10);
  ok(Forecast.cardCoverageEstimateBasis(covered.advice.cardPurchaseCoverage) == null, 'no card estimate when Bills covers the purchase');
  const text = moneyAvailableBlock(covered);
  ok(text.includes('$3,050.00') && !text.includes('unavailable'), 'Money available prints $3,050.00', text);
  // Invented: no card purchase at all; 5 + 3,000 = 3,005.00.
  const none = scenario(5, 3000, 0);
  const plain = moneyAvailableBlock(none);
  ok(plain.includes('$3,005.00') && !plain.includes('unavailable'), 'with nothing on the card, Money available prints $3,005.00', plain);
}

console.log(`\n${checks} checks passed`);
