'use strict';

// Read the current pay period from an invented ledger, through the real
// observer, Stack boot, and assistant projection. Reconcile
// each fact against hand arithmetic, not against the first renderer.
// BAD/Stack deficit are comparable only in this world: the Credit deduction is
// one card's, with no manual excess or other distinct terms. One card holds one
// amount, the larger of its purchases and its minimum (amendment 3.8, which
// replaced the part of OD-088 that held the minimum on top of the purchase). The
// Budget already holds the purchase, so the deduction is only what the minimum
// asks beyond it, and paying the card changes nothing up to that amount.
// Bills close is a different account stock; it is NEVER equated to deficit.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Forecast = require('../../public/forecast');
const Live = require('../../scripts/live-plan');
const Assistant = require('../../scripts/assistant-packet');
const { loadStackPage } = require('../lib/budget-page-harness');
const { wholeCents: whole } = require('../lib/whole-dollars');

const DAY = '2026-09-20';
const PERIOD = ['2026-09-18', '2026-10-01'];
const CARD = 'travelvisa'; // Canonical protocol role, not a household reading.
const MINIMUM = 2500;
const INCOME = 100000;
const PURCHASE = 100000;
const SMALL_PURCHASE = 1000; // below the minimum, so the minimum decides
const ALLOWANCE = 15000; // the fixture's one Budget row (groceries)
const BILLS_OPENING = 200000;
const IDENTITY = { rules: [], billPaymentPayees: [] };
const IDENTITY_FILE = path.resolve(__dirname, '../../docs/connectivity/transaction-identity.json');

function inventedWorld() {
  // The legacy fixture imports the canonical identity file. Substitute an
  // invented identity before loading it, as the Road Ahead proof does.
  const read = fs.readFileSync;
  fs.readFileSync = function (file, ...args) {
    if (typeof file === 'string' && path.resolve(file) === IDENTITY_FILE) return JSON.stringify(IDENTITY);
    return read.call(this, file, ...args);
  };
  try {
    return require('../fixtures/card-coverage-aggregate-world').world;
  } finally {
    fs.readFileSync = read;
  }
}

function expected(paid, { held = 0, purchase = PURCHASE, unproved = false } = {}) {
  // Posted payer debit and issuer receipt are one transfer, not two payments.
  const remaining = MINIMUM - paid;
  const billsNow = BILLS_OPENING - paid - held;
  // By hand (amendment 3.8). Purchase 1,000.00: the card holds max(1000, 25) = 1000, the Budget holds that same 1000, so the
  // deduction is 0 and Surplus is 1000 - 1000 - 0 = 0 whether 0, 15 or 25 of the minimum is paid (with 50.13 of other cash
  // gone, -50.13). Purchase 10.00: the card holds max(10, 25) = 25, of which the Budget's 150 already holds 10, so the
  // deduction is 15 and Surplus is 1000 - 150 - 15 = 835, before and after the payment.
  const cardHolds = Math.max(purchase, MINIMUM);
  const budget = Math.max(purchase, ALLOWANCE);
  const deduction = cardHolds - purchase;
  return { paid, remaining, billsNow, held, purchase, budget, deduction, unproved,
    deficit: INCOME - budget - deduction - held,
    billsClose: billsNow - remaining - budget, covered: remaining === 0,
    // The row prints paid / the larger of the known purchases and the minimum (3.8). By hand: the card's posted purchase is a known
    // 1,000.00 even when a movement beside it cannot be placed (78b1f4aba, 641a0317c), so max(1,000.00, 25.00) = 1,000.00 whether or
    // not the payment is proved; the old expectation counted that purchase as 0 and printed only the 25.00 minimum.
    rowTotal: cardHolds };
}

function dollarsToCents(value, label) {
  assert.ok(typeof value === 'number' && Number.isFinite(value), label + ': a known numeric value');
  return Math.round(value * 100);
}

// Text parsing is deliberately separate from the production money formatters.
// Read the digits as printed: a wrong amount cannot pass using a correct
// publication behind the displayed number.
function printedCents(value, label) {
  assert.equal(typeof value, 'string', label + ': an amount was rendered');
  const match = /^([+−-]?)\$([\d,]+)(?:\.(\d{2}))?$/.exec(value.trim());
  assert.ok(match, label + ': signed currency, not a dash or an estimate label');
  return (match[1] === '−' || match[1] === '-' ? -1 : 1)
    * (Number(match[2].replace(/,/g, '')) * 100 + Number(match[3] || 0));
}

function readAmount(html, re, label) {
  return printedCents(re.exec(html || '')?.[1], label);
}

const WATERFALL_DEDUCTIONS = {
  bills: 'stackSummary.bills.other',
  household: 'stackSummary.surplus.terms.household',
  mortgage: 'stackSummary.bills.mortgage',
  credit: 'stackSummary.surplus.terms.credit',
  savingsItemSpending: 'stackSummary.surplus.terms.savingsItemSpending',
};

function reconcileWaterfall(html, surplus, creditTotals, creditHtml) {
  const deductions = [...html.matchAll(/<li class="wf-line[^"]*" data-row="[^"]+">([\s\S]*?)<\/li>/g)]
    .map(([, row]) => row)
    .filter(row => row.includes('<span class="op" aria-hidden="true">−</span>'));
  const terms = Object.entries(surplus.terms).filter(([term]) => term !== 'income');
  const printed = terms.map(([term, value]) => {
    if (term === 'credit') {
      // The Credit line is paid / total, the sum of the card rows (rowTotals), not the deduction, so the pair is checked against
      // its published totals and against the printed rows, and the deduction itself enters the reconciliation from its published value.
      const pairs = [...html.matchAll(/<span class="wf-of">([\s\S]*?)<\/button>/g)]
        .map(([, cell]) => cell.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().match(/^(\S+) \/ (\S+)$/));
      assert.equal(pairs.length, 1, 'one printed Credit line');
      assert.ok(pairs[0], 'the Credit line is a pair of amounts');
      const [paid, total] = pairs[0].slice(1).map(cell => printedCents(cell, term));
      const published = [dollarsToCents(creditTotals.rowTotals.paid, term), dollarsToCents(creditTotals.rowTotals.total, term)];
      assert.deepEqual([paid, total], published.map(whole), 'printed Credit pair equals its published totals, in whole dollars');
      const cards = [...creditHtml.matchAll(/data-stack-sheet="card:[^"]+"[^>]*>([\s\S]*?)<\/button>/g)]
        .map(([, card]) => card.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().match(/(\S+) \/ (\S+)$/));
      assert.ok(cards.length > 0 && cards.every(Boolean), 'every Credit row prints a pair');
      assert.deepEqual([1, 2].map(side => cards.reduce((sum, card) => sum + printedCents(card[side], term), 0)), published,
        'the Credit rows, which keep their cents, add up to the totals behind the Credit line');
      return dollarsToCents(value, term);
    }
    const source = WATERFALL_DEDUCTIONS[term];
    assert.ok(source, 'the waterfall names the published term ' + term);
    const cell = `data-source="${source}">`;
    const rows = deductions.filter(row => row.includes(cell));
    assert.equal(rows.length, 1, 'one printed deduction for ' + term);
    const amount = printedCents(rows[0].split(cell)[1].split('<')[0], term);
    assert.equal(amount, whole(dollarsToCents(value, term)), 'printed ' + term + ' equals its published amount, in whole dollars');
    return dollarsToCents(value, term);
  });
  assert.equal(deductions.length, terms.length, 'there are no deductions without a published term');
  const income = readAmount(html, /data-source="stackSummary\.income\.total\.amount">([^<]+)</, 'Stack total income');
  const shown = readAmount(html, /data-source="stackSummary\.surplus\.amount">([^<]+)</, 'Stack surplus');
  // The amounts behind the printed lines reconcile to the cent; whole dollars can miss each other by one.
  const [earned, left] = [dollarsToCents(surplus.terms.income, 'income'), dollarsToCents(surplus.amount, 'surplus')];
  assert.equal(earned - printed.reduce((sum, amount) => sum + amount, 0), left, 'the deductions reconcile to the surplus');
  assert.deepEqual([income, shown], [whole(earned), whole(left)], 'and both are printed, in whole dollars');
}

// A cell of the card sheet: its amount in cents, or 'dash' when the page prints that it is not available.
function sheetCell(sheet, name) {
  const cell = new RegExp(`<dt>${name}</dt><dd class="stack-n">([\\s\\S]*?)</dd>`).exec(sheet)?.[1];
  return cell === '<span class="stack-credit-dash" role="img" aria-label="not available">—</span>' ? 'dash'
    : printedCents(cell, 'Credit sheet ' + name);
}

async function observe(world, paid, { held = 0, purchase = PURCHASE, receipt = true } = {}) {
  const debit = 'AB123 TFR-TO C/C';
  const transfer = 'SEND E-TFR INVENTED';
  const input = world([
    ['card', purchase / 100, DAY, 'purchase'],
    ['bills', paid / 100, DAY, 'cash', { payee: debit, original_name: debit, notes: 'card payment: Travel Visa' }],
    ...(receipt ? [['card', -paid / 100, DAY, 'credit']] : []),
    ...(held ? [['bills', held / 100, DAY, 'cash', { payee: transfer, original_name: transfer, category_name: 'Transfer' }]] : []),
  ], { asOf: DAY, minimumDate: DAY, edit(example) {
    example.identity = IDENTITY;
    example.payload.accounts[0].balance = (BILLS_OPENING - paid - held) / 100;
    for (const account of example.payload.accounts) account.last_fetch = DAY + 'T17:00:00Z';
  } });
  const live = Live.fromObservation(input);
  assert.ok(!live.error && live.data?.liveOverlay?.applied === true, 'invented provider observation is applied');
  const { data } = live;
  const stack = await loadStackPage({ data, periods: null, Forecast });
  assert.equal(stack.status(), 'rendered', 'real Stack boot, not the retry state');
  assert.deepEqual(stack.errors, [], 'no page boot errors');
  const ctx = stack.context();
  const advice = ctx.recommendation;
  const view = advice.payPeriodViews.find(period => period.role === 'active');
  assert.ok(view, 'Stack selected an active pay-period publication');
  const waterfall = stack.blockHtml('waterfall');
  reconcileWaterfall(waterfall, view.stackSummary.surplus, view.stackSummary.credit.totals, stack.blockHtml('credit'));
  const creditHtml = stack.blockHtml('credit');
  const cardButton = /<button\b[^>]*data-stack-sheet="card:travelvisa"[^>]*>[\s\S]*?<\/button>/.exec(creditHtml)?.[0];
  const sheet = stack.sandbox.StackSheet.html(ctx, 'card:' + CARD);
  assert.ok(cardButton && sheet, 'the exact Credit row opens its detail sheet');
  const credit = view.stackSummary.credit.lines.find(line => line.id === CARD);
  const minimumRow = view.bills.find(row => row.id === 'travel' && row.date === DAY);
  const balance = view.billsAccountPeriodBalance;
  assert.ok(credit && minimumRow && balance, 'the exact card minimum and Bills close are published');
  assert.equal(balance.scope, 'bills-only', 'Bills close has its own account scope');
  assert.equal(balance.status, 'ready', 'Bills close is qualified in this case');
  assert.equal(advice.cardPurchaseCoverage.estimateBasis ?? null, null, 'no separate card-coverage hold in this fixture');
  const packet = Assistant.buildPacket({ data, periods: null, questionsMarkdown: '' }).forecast;
  const totals = packet.payPeriodTotals.periods.find(p => p.role === 'current' && p.offset === 0);
  const ending = packet.predictedEndingBalance;
  const action = packet.currentPeriodAction;
  const actionRow = action.bills.find(row => row.id === minimumRow.id && row.date === DAY);
  assert.ok(totals && ending && actionRow, 'assistant publishes the current period and exact occurrence');
  for (const item of [ending, totals.balanceAfterDeductions, totals.stackSurplus, totals.billsEndingBalance]) {
    assert.equal(item.status, 'ok', 'assistant does not replace a comparable fact with an estimate refusal');
  }
  assert.deepEqual(Array.from(data.plan.obligations, row => row.id), [minimumRow.id],
    'cash-walk obligation total can be read as this one nonrecurring minimum');
  assert.deepEqual([totals.balanceAfterDeductions.identity, totals.stackSurplus.identity, totals.billsEndingBalance.identity],
    ['balance-after-deductions', 'stack-surplus', 'bills-ending-balance'], 'assistant identity distinguishes flows and stock');
  return {
    period: {
      stack: [view.start, view.end],
      selected: stack.selectedKey(),
      bills: [balance.start, balance.end],
      assistant: [totals.periodStart, totals.periodEnd],
      assistantDeficit: [ending.periodStart, ending.periodEnd],
      assistantAction: [action.periodStart, action.periodEnd],
    },
    deficit: {
      page: readAmount(waterfall, /data-source="stackSummary\.surplus\.amount">([^<]+)</, 'Stack deficit'),
      published: dollarsToCents(view.stackSummary.surplus.amount, 'published Stack deficit'),
      assistant: dollarsToCents(ending.amount, 'assistant active deficit'),
      assistantStack: dollarsToCents(totals.stackSurplus.amount, 'assistant Stack deficit'),
      assistantPanel: dollarsToCents(totals.balanceAfterDeductions.amount, 'assistant panel deficit'),
      postedOther: (view.householdBudget.find(row => row.id === 'other-spending')?.recon || [])
        .filter(row => row.reclassifiedCashDebit === true)
        .reduce((sum, row) => sum + dollarsToCents(row.amount, 'posted Other line'), 0),
      budgetByStack: dollarsToCents(view.stackSummary.surplus.terms.household, 'Stack Budget deduction'),
      budgetByPanel: dollarsToCents(view.predictedEndingBalanceTerms.householdBudgetHold, 'Classic Budget deduction'),
      budgetByPacket: dollarsToCents(totals.stackSurplus.terms.household, 'packet Budget deduction'),
      heldByPanel: dollarsToCents(view.predictedEndingBalanceTerms.heldOutflowSpending ?? 0, 'Classic held cash'),
      creditByStack: dollarsToCents(view.stackSummary.surplus.terms.credit, 'Stack Credit deduction'),
      creditByPacket: dollarsToCents(totals.stackSurplus.terms.credit, 'packet Credit deduction'),
      slab: /<div class="wf-slab[^"]*" data-row="surplus"><div class="sl"><span aria-hidden="true">=<\/span> ([^<]+)<\/div>/.exec(waterfall)?.[1],
      slabNegative: /<div class="wf-slab neg" data-row="surplus">/.test(waterfall),
    },
    minimum: {
      credit: dollarsToCents(credit.minimum.amount, 'Credit minimum'),
      bills: dollarsToCents(minimumRow.planned, 'Bills scheduled minimum'),
      assistant: dollarsToCents(actionRow.planned, 'assistant scheduled minimum'),
      covered: credit.minimumCovered.value,
      // Neither the row (owner, 2026-12-02) nor the sheet (the short sheet, ruling of 2026-12-21) prints a check or a minimum row
      // for a card with spending. What they do print, paid beside the card's one total, is read below.
      coverageMark: /✓|To the minimum|Minimum covered|stack-credit-tick/.test(sheet + cardButton),
      rowPaid: readAmount(cardButton, /aria-label="Paid back [^"]*">([^<]+)</, 'Credit row paid'),
      rowTotal: readAmount(cardButton, /aria-label="Total [^"]*"> \/ ([^<]+)</, 'Credit row total'),
      sheetSpent: sheetCell(sheet, 'Spent'),
      sheetOwing: sheetCell(sheet, 'Still owing'),
    },
    paidBack: {
      // #2281 (b): the Credit row and sheet print the card's proved repayment of current spending, not this paying-side Paid back, so they are
      // no longer one of the surfaces that must agree on it. They print an amount only when Forecast publishes one (here it withholds it).
      rowPrints: /aria-label="Paid back/.test(cardButton),
      sheetPrints: /<dt>Paid back<\/dt>/.test(sheet),
      currentRepaid: credit.currentPurchaseRepayment.amount === null ? null : dollarsToCents(credit.currentPurchaseRepayment.amount, 'Credit published current repayment'),
      // A zero no evidence proves is published as unavailable with its reason, never as $0.
      credit: credit.paidBack.amount === null && credit.paidBack.trust === 'unavailable'
        && credit.paidBack.reasons.includes('repayment-zero-unproved') ? 'zero unproved'
        : dollarsToCents(credit.paidBack.amount, 'Credit published Paid back'),
      // The sheet prints the payments as "Paid back". This world's one payment is no greater than the minimum, so that figure agrees
      // with the amount actually applied to the minimum, not with the minimum due.
      sheetPaidBack: sheetCell(sheet, 'Paid back'),
      minimumApplied: dollarsToCents(minimumRow.actual, 'actual applied to the minimum'),
      assistantMinimumApplied: dollarsToCents(actionRow.actual, 'assistant actual applied to the minimum'),
    },
    remaining: {
      bills: dollarsToCents(minimumRow.remaining, 'Bills row remaining'),
      billsClose: dollarsToCents(balance.remainingBills, 'Bills close remaining term'),
      walk: dollarsToCents(advice.sim.totals.obligations, 'cash walk remaining obligation'),
      assistant: dollarsToCents(actionRow.remaining, 'assistant action remaining'),
      assistantClose: dollarsToCents(totals.billsEndingBalance.terms.remainingBills, 'assistant Bills-close remaining term'),
    },
    billsClose: {
      published: dollarsToCents(balance.amount, 'published Bills close'),
      assistant: dollarsToCents(totals.billsEndingBalance.amount, 'assistant Bills close'),
      observedCash: dollarsToCents(balance.observedCash, 'observed Bills cash'),
      householdRemaining: dollarsToCents(balance.household.remaining, 'Bills-close household term'),
      futureIncome: dollarsToCents(balance.futureIncome, 'Bills-close future income'),
      otherOutflows: dollarsToCents(balance.otherOutflows, 'Bills-close other outflows'),
      additionalCardCash: dollarsToCents(balance.additionalCardCash, 'Bills-close additional card cash'),
    },
    trust: {
      publishedDeficit: view.balanceAfterDeductionsTrust,
      publishedStack: view.stackSummary.surplus.trust,
      assistantDeficit: ending.trust,
      assistantStack: totals.stackSurplus.trust,
      assistantBillsClose: totals.billsEndingBalance.trust,
      publishedBillsClose: balance.trust,
      // The current visible Stack face is plain; this is not permission for
      // the underlying published estimate to become calculated.
      stackFacePlain: !/estimated|calculated|≈/i.test(waterfall.replace(/<[^>]*>/g, ' ')),
    },
  };
}

function agree(record, e) {
  const { period, deficit, minimum, paidBack, remaining, billsClose, trust } = record;
  for (const key of ['stack', 'bills', 'assistant', 'assistantDeficit', 'assistantAction']) {
    assert.deepEqual(period[key], PERIOD, 'period.' + key);
  }
  assert.equal(period.selected, PERIOD[0], 'period.selected');
  const all = (scope, expected, row, fields) => {
    for (const key of fields) assert.equal(row[key], expected, scope + '.' + key);
  };
  assert.equal(deficit.page, whole(e.deficit), 'deficit.page, in whole dollars');
  all('deficit', e.deficit, deficit, ['published', 'assistant', 'assistantStack', 'assistantPanel']);
  all('deficit', e.deduction, deficit, ['creditByStack', 'creditByPacket']);
  // The row keeps one name; its sign, and the page's negative style, say when the figure is below zero.
  assert.equal(deficit.slab, 'Surplus after deductions', 'deficit.slab');
  assert.equal(deficit.slabNegative, e.deficit < 0, 'deficit.slabNegative');
  assert.equal(deficit.postedOther, e.held, 'deficit.postedOther');
  assert.equal(deficit.heldByPanel, 0, 'deficit.heldByPanel');
  all('deficit', e.budget + e.held, deficit, ['budgetByStack', 'budgetByPanel', 'budgetByPacket']);
  all('minimum', MINIMUM, minimum, ['credit', 'bills', 'assistant']);
  assert.equal(minimum.covered, e.covered, 'minimum.covered');
  assert.equal(minimum.coverageMark, false, 'minimum.coverageMark');
  assert.equal(minimum.rowPaid, e.paid, 'minimum.rowPaid');
  assert.equal(minimum.rowTotal, e.rowTotal, 'minimum.rowTotal');
  // By hand: the posted purchase is 1,000.00 and stays printed as Spent beside a movement nobody can place (78b1f4aba, 3.8); only Still owing is
  // unknown there (below), because more may be owed than the known purchases.
  assert.equal(minimum.sheetSpent, e.purchase, 'minimum.sheetSpent');
  // Not compared for a purchase below a part-paid minimum: the sheet prints Spent less Paid back there (0), not what is left of
  // the minimum (25 - 15 = 10), and which of the two it should print is not settled.
  if (e.covered || e.purchase >= MINIMUM) {
    assert.equal(minimum.sheetOwing, e.unproved ? 'dash' : Math.max(0, e.purchase - e.paid), 'minimum.sheetOwing');
  }
  // This world has one remittance and it is no greater than the minimum.
  // Paid back and actual applied to minimum therefore coincide here only.
  all('paidBack', e.paid, paidBack, ['minimumApplied', 'assistantMinimumApplied']);
  assert.equal(paidBack.credit, e.unproved ? 'zero unproved' : e.paid, 'paidBack.credit');
  assert.equal(paidBack.sheetPaidBack, e.unproved ? 'dash' : e.paid, 'paidBack.sheetPaidBack');
  // The stack row and sheet print Forecast's one published pair, so each shows a paid figure. With a card-side credit of unknown
  // purpose no purchase is proved repaid: the current repayment stays unpublished. Without one, the payment repays the purchase.
  assert.equal(paidBack.currentRepaid, e.purchase === PURCHASE ? null : Math.min(e.purchase, e.paid), 'paidBack.currentRepaid');
  assert.equal(paidBack.rowPrints, true, 'paidBack.rowPrints');
  assert.equal(paidBack.sheetPrints, true, 'paidBack.sheetPrints');
  all('remaining', e.remaining, remaining, ['bills', 'billsClose', 'walk', 'assistant', 'assistantClose']);
  all('billsClose', e.billsClose, billsClose, ['published', 'assistant']);
  assert.equal(billsClose.observedCash, e.billsNow, 'billsClose.observedCash');
  assert.equal(billsClose.householdRemaining, e.budget, 'billsClose.householdRemaining');
  all('billsClose', 0, billsClose, ['futureIncome', 'otherOutflows', 'additionalCardCash']);
  all('trust', 'estimated', trust, ['assistantStack', 'assistantBillsClose', 'publishedBillsClose']);
  // The unidentified card-side credit makes the deduction an estimate. Without one it is calculated (Forecast publishes a
  // calculated Balance After Deductions with a null trust; the assistant spells the word).
  const plain = e.purchase !== PURCHASE;
  all('trust', plain ? 'calculated' : 'estimated', trust, ['publishedStack', 'assistantDeficit']);
  assert.equal(trust.publishedDeficit, plain ? null : 'estimated', 'trust.publishedDeficit');
  assert.equal(trust.stackFacePlain, true, 'trust.stackFacePlain');
}

async function proveCrossSurfaceConsistency() {
  const world = inventedWorld();
  const partial = await observe(world, 1500);
  const partialExpected = expected(1500);
  agree(partial, partialExpected);
  agree(await observe(world, 2500), expected(2500));
  // The D6 debit enters Budget once and is already absent from observed
  // Bills cash, not a second remaining bill.
  agree(await observe(world, 2500, { held: 5013 }), expected(2500, { held: 5013 }));
  // The card's movement is unconfirmed and nothing is paid. The Budget still
  // holds the purchase, so the minimum is not held on top of it (3.8). The sheet
  // prints Spent as the known purchase with Still owing a dash, and the row prints $0 / $1,000: the larger of the known purchase and the minimum.
  agree(await observe(world, 0), expected(0, { unproved: true }));
  // A purchase below the minimum: the minimum decides, so there is a deduction
  // to agree on, and paying part or all of it neither cancels nor repeats it.
  // Only the paying side is recorded here; no card-side credit is unidentified.
  const small = { purchase: SMALL_PURCHASE };
  agree(await observe(world, 1500, { ...small, receipt: false }), expected(1500, small));
  agree(await observe(world, 2500, { ...small, receipt: false }), expected(2500, small));

  // Deliberately corrupt one observed read at a time. Always start from the
  // same good observation, so a failure can't be masked by an earlier one.
  for (const [scope, key, wrong] of [
    ['period', 'assistant', ['2026-10-02', '2026-10-15']],
    ['deficit', 'page', 2500],
    ['deficit', 'page', -1000], // the unpaid minimum held on top of the purchase
    ['deficit', 'published', -2500], // the whole minimum held on top of the purchase
    ['deficit', 'creditByStack', 1000],
    ['deficit', 'slab', 'Deficit after deductions'],
    ['deficit', 'slabNegative', true],
    ['minimum', 'covered', true],
    ['minimum', 'coverageMark', true],
    ['minimum', 'rowPaid', 0],
    ['minimum', 'rowTotal', 102500], // purchases and minimum added together
    ['minimum', 'sheetSpent', 'dash'],
    ['minimum', 'sheetOwing', 1000], // what is left of the minimum, not of the card's one amount
    ['paidBack', 'credit', 3000],
    ['paidBack', 'sheetPrints', false],
    ['paidBack', 'rowPrints', false],
    ['remaining', 'walk', 2000],
    ['billsClose', 'assistant', -2500],
    ['trust', 'assistantBillsClose', 'calculated'],
    ['trust', 'stackFacePlain', false],
  ]) {
    const wrongRecord = { ...partial, [scope]: { ...partial[scope], [key]: wrong } };
    assert.throws(() => agree(wrongRecord, partialExpected),
      { code: 'ERR_ASSERTION', message: new RegExp(scope + '\\.' + key) }, 'rejects independent mismatch: ' + scope + '.' + key);
  }
}

module.exports = { proveCrossSurfaceConsistency };

if (require.main === module) {
  proveCrossSurfaceConsistency().then(() => console.log('PASS simulator cross-surface consistency'), error => {
    console.error(error);
    process.exitCode = 1;
  });
}
