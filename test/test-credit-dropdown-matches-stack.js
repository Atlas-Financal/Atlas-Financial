'use strict';
/* #2004. Keep paid-back and target membership aligned in Forecast. Protect a proved zero remainder,
 * withhold unsupported totals, and check that Income lists only open card spending or minimums.
 * All fixtures and figures are invented.
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

// Replace periods.json with an empty one before Live loads so no household history is read.
const periodsPath = path.resolve(__dirname, '../public/periods.json');
const readFileOriginal = fs.readFileSync;
let Live;
fs.readFileSync = (file, ...args) => (file === periodsPath ? JSON.stringify({ monthly: [] }) : readFileOriginal(file, ...args));
try {
  Live = require('../scripts/live-plan');
} finally {
  fs.readFileSync = readFileOriginal;
}
const agg = require('./fixtures/card-coverage-aggregate-world');
const { loadStackPage } = require('./lib/budget-page-harness');
const { CORE_ENGINE_PATHS } = require('./lib/engine-scripts');

const ROOT = path.join(__dirname, '..');
const readPublic = file => fs.readFileSync(path.join(ROOT, 'public', file), 'utf8');
const text = html => html.replace(/<[^>]*>/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
const dollars = s => (s == null || s === '' || s === '—' ? null : Number(String(s).replace(/[^\d.-]/g, '')));

function compileEngine(overrides = {}) {
  const c = { console };
  c.window = c;
  vm.createContext(c);
  for (const file of ['display-name.js', ...CORE_ENGINE_PATHS.map(p => p.replace(/^public\//, ''))]) {
    const src = Object.hasOwn(overrides, file) ? overrides[file] : readPublic(file);
    vm.runInContext(src, c);
  }
  return c.Forecast;
}

function readWaterfallDropdown(wfHtml) {
  const rows = new Map();
  for (const m of wfHtml.matchAll(/<li class="wf-card" data-row="card" data-debt-id="([^"]+)">([\s\S]*?)<\/li>/g)) {
    const body = m[2];
    const paid = (/data-source="stackSummary\.credit\.lines\.\d+\.minimumPaid\.amount">([^<]*)</.exec(body) || [])[1];
    const target = (/data-source="stackSummary\.credit\.lines\.\d+\.minimum\.amount">([^<]*)</.exec(body) || [])[1];
    rows.set(m[1], {
      text: text(body),
      paid: paid == null ? null : dollars(paid),
      target: target == null ? null : dollars(target),
    });
  }
  return rows;
}

function readCreditHead(cardHtml) {
  const headHtml = (/data-stack-credit-total[^>]*>([\s\S]*?)<\/span><\/span><span class="stack-credit-go"/.exec(cardHtml) || [])[1] || '';
  const [paid, target] = text(headHtml).split(' / ');
  return { raw: text(headHtml), paid: dollars(paid), target: dollars(target) };
}

async function run() {
  let checks = 0;
  const ok = (cond, msg) => { assert.ok(cond, msg); checks++; console.log('  PASS  ' + msg); };

  // 1. Overpaid business card (target 0, paidBack 200) + partly paid household card (target 120, paidBack 40).
  console.log('1. Header paid-back & target cover the exact same set of cards (business card excluded from both)');
  const bizWorld = agg.world([
    ['bills', 200, null, 'cash', { payee: 'TFR-TO C/C', category_name: 'Credit Card Payment' }],
    ['card', -200, null, 'credit', {}],
    ['card2', 120, null, 'purchase', { category_name: 'Groceries' }],
    ['bills', 40, null, 'cash', { payee: 'MBNA M/C', category_name: 'DEBT&PAYMENTS' }],
    ['card2', -40, null, 'credit', {}],
  ], {
    twoCards: true,
    edit: y => {
      y.data.debts.find(d => d.id === 'travelvisa').limit = 5000;
      y.data.plan.budget.excluded = [{ from: 'Invented business' }];
      y.data.plan.obligations = [
        { id: 'mbna-min', label: 'Second minimum', debtId: 'mbna', effect: 'payment', frequency: 'once',
          date: y.asOf, amount: 120, payingAccount: 'chequing-a', confidence: 'confirmed' },
      ];
      for (const idx of [3, 4]) {
        y.payload.accounts[idx].last_fetch = y.asOf + 'T17:00:00Z';
        y.payload.accounts[idx].plaid_last_successful_update = y.asOf + 'T17:00:00Z';
      }
    },
  });
  const bizData = Live.fromObservation(bizWorld).data;
  bizData.liveOverlay.currentPeriodActuals.transactions.find(t => t.atlasAccountId === 'travelvisa' && t.amount === -200).kindHint = 'payment';

  const page1 = await loadStackPage({ data: bizData });
  assert.equal(page1.status(), 'rendered');
  const ctx1 = page1.context();
  const view1 = ctx1.recommendation.payPeriodViews.find(v => v.role === 'active');
  const credit1 = view1.stackSummary.credit;
  const openLines1 = credit1.lines.filter(l => l.target.amount === null || l.target.amount > 0);
  const expectedPaid1 = openLines1.reduce((s, l) => s + Math.round(l.paidBack.amount * 100), 0) / 100;
  const expectedTarget1 = openLines1.reduce((s, l) => s + Math.round(l.target.amount * 100), 0) / 100;

  ok(credit1.lines.find(l => l.id === 'travelvisa').paidBack.amount === 200
    && credit1.lines.find(l => l.id === 'travelvisa').target.amount === 0,
    'business Travel card has $200 paid back and $0 household target');
  ok(credit1.totals.paidBack.amount === expectedPaid1 && expectedPaid1 === 40,
    'header paidBack sums only included open-target cards ($40, not $240)');
  ok(credit1.totals.target.amount === expectedTarget1 && expectedTarget1 === 120,
    'header target sums the same included open-target cards ($120)');

  // The business card is the sole complete spending pair. Its zeros cannot stand for missing cards.
  const t1 = credit1.totals;
  ok(t1.currentSpent.amount === null && t1.currentRepaid.amount === null
    && JSON.stringify(t1.currentSpent.reasons) === JSON.stringify(t1.currentRepaid.reasons) && t1.currentSpent.reasons.length > 0,
  'Forecast withholds both current-spending totals together, for the same reasons (one set of cards behind both)');
  const head1 = readCreditHead(page1.blockHtml('credit'));
  assert.deepEqual(Array.from(t1.currentSubtotal.ids), ['travelvisa']);
  assert.deepEqual([t1.currentSubtotal.repaid.amount, t1.currentSubtotal.spent.amount], [0, 0]);
  ok(head1.raw === '— / —' && /data-stack-credit-subtotal>Some repayments are unknown</.test(page1.blockHtml('credit')),
    'the zero-only subtotal leaves both head figures unknown with a single explanation');

  const wf1 = page1.sandbox.StackWaterfall.html(ctx1, { creditOpen: true });
  ok(!/≥/.test(wf1), 'zero ≥ marks in the Credit dropdown (scenario 1)');
  const drop1 = readWaterfallDropdown(wf1);
  assert.deepEqual([...drop1.keys()], ['mbna']);
  assert.deepEqual(drop1.get('mbna'), { text: 'Amazon Mastercard Minimum $40 / $120', paid: 40, target: 120 });
  ok(text(wf1).includes('− Credit $0 Amazon Mastercard Minimum $40 / $120')
    && !/wf-credit-deduction|Deducted/.test(wf1), 'the 120 shop covers the planning line while 80 remains payable');

  // 2. Exact minimum paid with unavailable new charges -> Forecast still publishes $0 to pay back (not withheld), and zero "≥".
  console.log('2. Exact minimum paid keeps a published $0 still to pay back, with zero "≥" marks');
  const exactWorld = agg.world([
    ['bills', 25, null, 'cash', { payee: 'TFR-TO C/C', category_name: 'Credit Card Payment',
      notes: 'card payment: Travel Visa' }],
  ]);
  const exactData = Live.fromObservation(exactWorld).data;
  exactData.liveOverlay.currentPeriodActuals.syncEvidence.find(r => r.id === 'travelvisa').syncEvidence = 'failed';

  const page2 = await loadStackPage({ data: exactData });
  assert.equal(page2.status(), 'rendered');
  const ctx2 = page2.context();
  const wf2 = page2.sandbox.StackWaterfall.html(ctx2, { creditOpen: true });
  ok(!/≥/.test(wf2), 'zero ≥ marks in the Credit dropdown when charges are unavailable');
  const drop2 = readWaterfallDropdown(wf2);
  const tv2 = drop2.get('travelvisa');
  const exact = ctx2.recommendation.payPeriodViews.find(v => v.role === 'active').stackSummary.credit.lines.find(l => l.id === 'travelvisa');
  assert.deepEqual([exact.minimumPaid.amount, exact.minimumCovered.value, exact.stillToPayBack.amount], [25, true, 0]);
  ok(!tv2 && drop2.size === 0, 'a covered minimum with no proved spending does not create an open row');

  // 3. Over-limit card with unproven payments -> zero "≥" marks (no "Left ≥ $0").
  console.log('3. Overpaid over-limit card with unproven payments prints no descriptor and zero "≥" marks');
  const overWorld = agg.world([
    ['bills', 250, null, 'cash', { payee: 'TFR-TO C/C', category_name: 'Credit Card Payment' }],
    ['card', -250, null, 'credit', {}],
  ], {
    edit: y => {
      y.payload.accounts[3].last_fetch = y.asOf + 'T17:00:00Z';
      y.payload.accounts[3].plaid_last_successful_update = y.asOf + 'T17:00:00Z';
      const debt = y.data.debts.find(d => d.id === 'travelvisa');
      debt.balance = (debt.limit || 1000) + 100;
      y.payload.accounts[3].balance = debt.balance;
    },
  });
  const overData = Live.fromObservation(overWorld).data;
  const page3 = await loadStackPage({ data: overData });
  assert.equal(page3.status(), 'rendered');
  const wf3 = page3.sandbox.StackWaterfall.html(page3.context(), { creditOpen: true });
  ok(!/≥/.test(wf3), 'zero ≥ marks on over-limit card with unproven payments');
  const tv3 = readWaterfallDropdown(wf3).get('travelvisa');
  const over = page3.context().recommendation.payPeriodViews.find(v => v.role === 'active').stackSummary.credit.lines.find(l => l.id === 'travelvisa');
  assert.deepEqual([over.paidBack.amount, over.minimumPaid.amount, over.minimumCovered.value], [250, 25, true]);
  ok(!tv3 && text(wf3).includes('− Credit $100 ='), 'a covered minimum drops out while the over-limit deduction remains');

  console.log('4. Missing spending and no minimum leave two unknown figures in Credit and no open dropdown row');
  const unknownTargetWorld = agg.world([
    ['bills', 20, null, 'cash', { payee: 'TFR-TO C/C', category_name: 'Credit Card Payment', notes: 'card payment: Travel Visa' }],
  ], {
    edit: y => { y.data.plan.obligations = []; },
  });
  const unknownTargetData = Live.fromObservation(unknownTargetWorld).data;
  unknownTargetData.liveOverlay.currentPeriodActuals.syncEvidence.find(r => r.id === 'travelvisa').syncEvidence = 'failed';
  const page4 = await loadStackPage({ data: unknownTargetData });
  assert.equal(page4.status(), 'rendered');
  const ctx4 = page4.context();
  const tvLine4 = ctx4.recommendation.payPeriodViews.find(v => v.role === 'active').stackSummary.credit.lines.find(l => l.id === 'travelvisa');
  ok(tvLine4 && tvLine4.paidBack.amount === 20 && tvLine4.target.amount === 0
    && Array.isArray(tvLine4.target.reasons) && tvLine4.target.reasons.includes('new-charges-unavailable'),
    'Forecast publishes $20 paidBack and $0 target with new-charges-unavailable');
  const creditHtml4 = page4.blockHtml('credit');
  const tvStackRow4 = (/data-stack-sheet="card:travelvisa"[\s\S]*?<\/button>/.exec(creditHtml4) || [])[0] || '';
  // #2281 (b): the $20 posted payment is not proved against any current purchase (its allocation is unavailable) and the card's
  // spending is withheld, so the row reads "— / —" (it read "+$20 / —" before). Never "$0" on either side.
  ok(/Invented travelvisa(?: \$[\d,]+)? — \/ —$/.test(text(tvStackRow4)) && !/\$/.test(text(tvStackRow4).replace(/Invented travelvisa \$[\d,]+/, 'Invented travelvisa')),
    'Credit stack displays "— / —", not "$0" or the unproved $20, when spending and repayment are both unavailable');
  const wf4 = page4.sandbox.StackWaterfall.html(ctx4, { creditOpen: true });
  const tvDrop4 = readWaterfallDropdown(wf4).get('travelvisa');
  ok(!tvDrop4 && !/data-debt-id="travelvisa"/.test(wf4), 'a legacy zero bound and a payment do not establish any amount due');

  // 5. Mutation checks: each must fail a check above.
  console.log('5. Mutation checks');
  const cpSrc = readPublic('forecast-card-period.js');

  // Mutant A: restore paidLines including zero-target business card payments.
  const mutantASrc = cpSrc.replace(
    'const unseenPaid = coverageLines.filter(line => line.paidBack.amount === null);',
    'const paidLines = lines.filter(line => cents(line.target.amount) !== 0 || cents(line.paidBack.amount) > 0); const unseenPaid = paidLines.filter(line => line.paidBack.amount === null);'
  ).replace(
    'coverageLines.reduce((sum, line) => sum + cents(line.paidBack.amount), 0)',
    'paidLines.reduce((sum, line) => sum + cents(line.paidBack.amount), 0)'
  );
  assert.notEqual(mutantASrc, cpSrc, 'mutant A modifies forecast-card-period.js');
  const mutantAForecast = compileEngine({ 'forecast-card-period.js': mutantASrc });
  const mutantAPage = await loadStackPage({ data: bizData, Forecast: mutantAForecast });
  const mutantACredit = mutantAPage.context().recommendation.payPeriodViews.find(v => v.role === 'active').stackSummary.credit;
  ok(mutantACredit.totals.paidBack.amount === 240, 'MUTANT A caught: old paidLines includes $200 business card payment ($240 != $40)');

  // Mutant B: restore remainderCents < 50 withholding exact minimum.
  const mutantBSrc = cpSrc.replace(
    'remainderCents > 0 && remainderCents < 50',
    'remainderCents < 50'
  );
  assert.notEqual(mutantBSrc, cpSrc, 'mutant B modifies remainderUnavailable');
  const mutantBForecast = compileEngine({ 'forecast-card-period.js': mutantBSrc });
  const mutantBPage = await loadStackPage({ data: exactData, Forecast: mutantBForecast });
  const mutantBLine = mutantBPage.context().recommendation.payPeriodViews.find(v => v.role === 'active').stackSummary.credit.lines.find(l => l.id === 'travelvisa');
  ok(mutantBLine.stillToPayBack.amount === null, 'MUTANT B caught: old remainderCents < 50 withholds the exact minimum\'s still-to-pay-back instead of publishing $0');

  // Mutant C: restore "≥ " prefix in stack-waterfall.js.
  const wfSrc = readPublic('stack-waterfall.js');
  const mutantCSrc = wfSrc.replace(' <i aria-hidden="true"> / </i> ${due}', ' <i aria-hidden="true"> / </i> ≥ ${due}');
  assert.notEqual(mutantCSrc, wfSrc, 'mutant C modifies stack-waterfall.js');
  vm.runInContext(mutantCSrc, page1.sandbox);
  const mutantCWf = page1.sandbox.StackWaterfall.html(ctx1, { creditOpen: true });
  ok(/\/ ≥ \$120/.test(readWaterfallDropdown(mutantCWf).get('mbna').text), 'MUTANT C caught: restoring ≥ mark is detected');

  // Mutant D restores the legacy paid-back / target row, treating a held zero bound as payable.
  const mutantDSrc = wfSrc.replace('if (!progress && !openMinimum) return', 'if (!(line.paidBack?.amount > 0)) return')
    .replace("figure(progress ? (line.paymentAboveSpending ? 'paymentAboveSpending' : 'currentPurchaseRepayment') : 'minimumPaid')", "figure('paidBack')")
    .replace("figure(progress ? 'spent' : 'minimum')", "figure('target')");
  assert.notEqual(mutantDSrc, wfSrc, 'mutant D modifies stack-waterfall.js');
  vm.runInContext(mutantDSrc, page4.sandbox);
  const mutantDWf = page4.sandbox.StackWaterfall.html(ctx4, { creditOpen: true });
  const mutantDTv = readWaterfallDropdown(mutantDWf).get('travelvisa');
  ok(mutantDTv && /\$20 \/ \$0\b/.test(mutantDTv.text),
    'MUTANT D caught: restoring paidBack / target invents an open $20 / $0 row');

  console.log(`\nPASS Credit dropdown matches Credit stack (${checks})`);
}

run().catch(err => { console.error(err); process.exit(1); });
