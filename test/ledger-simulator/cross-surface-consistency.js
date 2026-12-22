'use strict';

// Read the current pay period from an invented ledger, through the real
// observer, Stack boot, and assistant projection. Reconcile
// each fact against hand arithmetic, not against the first renderer.
// BAD/Stack deficit are comparable only in this world: the Credit deduction is
// one card's, with no manual excess or other distinct terms. Two readings of it:
// with the card's purchases counted above, one card has one hold (amendment 3.8):
// the larger of its purchases and its minimum. The purchase of 1,000.00 is in the
// Budget and covers the minimum of 25.00, so nothing more is deducted; with the
// purchases unconfirmed, the minimum is the whole deduction (the fallback).
// Bills close is a different account stock; it is NEVER equated to deficit.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Forecast = require('../../public/forecast');
const Live = require('../../scripts/live-plan');
const Assistant = require('../../scripts/assistant-packet');
const { loadStackPage } = require('../lib/budget-page-harness');

const DAY = '2026-09-20';
const PERIOD = ['2026-09-18', '2026-10-01'];
const CARD = 'travelvisa'; // Canonical protocol role, not a household reading.
const MINIMUM = 2500;
const INCOME = 100000;
const PURCHASE = 100000;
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

function expected(paid, held = 0, bounded = true) {
  // Posted payer debit and issuer receipt are one transfer, not two payments.
  const remaining = MINIMUM - paid;
  const billsNow = BILLS_OPENING - paid - held;
  // Bounded: only the part of the minimum above the purchases is held beside
  // the Budget (amendment 3.8, which replaces the OD-088 spill): 25.00 is less
  // than 1,000.00, so 0, whatever was paid. By hand: 1,000.00 - 1,000.00 = 0,
  // and with 50.13 of other spending -50.13. Fallback (no card-side evidence):
  // the whole minimum.
  const deduction = bounded ? Math.max(0, MINIMUM - PURCHASE) : MINIMUM;
  return { paid, remaining, billsNow, held, deficit: INCOME - PURCHASE - deduction - held,
    billsClose: billsNow - remaining - PURCHASE, covered: remaining === 0 };
}

function dollarsToCents(value, label) {
  assert.ok(typeof value === 'number' && Number.isFinite(value), label + ': a known numeric value');
  return Math.round(value * 100);
}

// Text parsing is deliberately separate from the production money formatters.
// Read the digits as printed. A renderer that drops cents cannot pass using
// a correct publication behind the displayed number.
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
      assert.deepEqual([paid, total], [dollarsToCents(creditTotals.rowTotals.paid, term), dollarsToCents(creditTotals.rowTotals.total, term)],
        'printed Credit pair equals its published totals');
      const cards = [...creditHtml.matchAll(/data-stack-sheet="card:[^"]+"[^>]*>([\s\S]*?)<\/button>/g)]
        .map(([, card]) => card.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().match(/(\S+) \/ (\S+)$/));
      assert.ok(cards.length > 0 && cards.every(Boolean), 'every Credit row prints a pair');
      assert.deepEqual([1, 2].map(side => cards.reduce((sum, card) => sum + printedCents(card[side], term), 0)), [paid, total],
        'the Credit rows add up to the Credit line');
      return dollarsToCents(value, term);
    }
    const source = WATERFALL_DEDUCTIONS[term];
    assert.ok(source, 'the waterfall names the published term ' + term);
    const cell = `data-source="${source}">`;
    const rows = deductions.filter(row => row.includes(cell));
    assert.equal(rows.length, 1, 'one printed deduction for ' + term);
    const amount = printedCents(rows[0].split(cell)[1].split('<')[0], term);
    assert.equal(amount, dollarsToCents(value, term), 'printed ' + term + ' equals its published amount');
    return amount;
  });
  assert.equal(deductions.length, terms.length, 'there are no deductions without a published term');
  const income = readAmount(html, /data-source="stackSummary\.income\.total\.amount">([^<]+)</, 'Stack total income');
  const shown = readAmount(html, /data-source="stackSummary\.surplus\.amount">([^<]+)</, 'Stack surplus');
  assert.equal(income - printed.reduce((sum, amount) => sum + amount, 0), shown,
    'the printed deductions reconcile to the printed surplus');
}

async function observe(world, paid, held = 0) {
  const debit = 'AB123 TFR-TO C/C';
  const transfer = 'SEND E-TFR INVENTED';
  const input = world([
    ['card', PURCHASE / 100, DAY, 'purchase'],
    ['bills', paid / 100, DAY, 'cash', { payee: debit, original_name: debit, notes: 'card payment: Travel Visa' }],
    ['card', -paid / 100, DAY, 'credit'],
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
      namedDeficit: /data-row="surplus"[\s\S]*?Deficit after deductions/.test(waterfall),
    },
    minimum: {
      credit: dollarsToCents(credit.minimum.amount, 'Credit minimum'),
      bills: dollarsToCents(minimumRow.planned, 'Bills scheduled minimum'),
      assistant: dollarsToCents(actionRow.planned, 'assistant scheduled minimum'),
      covered: credit.minimumCovered.value,
      // The row prints no check (owner, Dale, 2026-12-02); coverage is shown only by the sheet's Minimum row.
      displayedCovered: /<dt>To the minimum<\/dt><dd[^>]*>(?:(?!<\/dd>)[\s\S])*✓/.test(sheet) && !/Minimum covered|stack-credit-tick/.test(cardButton),
    },
    paidBack: {
      // #2281 (b): the Credit row and sheet print the card's proved repayment of current spending, not this paying-side Paid back, so they are
      // no longer one of the surfaces that must agree on it. They print an amount only when Forecast publishes one (here it withholds it).
      rowPrints: /aria-label="Paid back/.test(cardButton),
      sheetPrints: /<dt>Paid back<\/dt>/.test(sheet),
      currentRepaid: credit.currentPurchaseRepayment.amount === null ? null : dollarsToCents(credit.currentPurchaseRepayment.amount, 'Credit published current repayment'),
      credit: dollarsToCents(credit.paidBack.amount, 'Credit published Paid back'),
      // The sheet prints the payments as "Paid back". This world's one payment is no greater than the minimum, so that figure agrees
      // with the amount actually applied to the minimum, not with the minimum due.
      sheetPaidBack: readAmount(sheet, /<dt>Paid back<\/dt><dd[^>]*>([^<]+)</, 'Credit sheet paid back'),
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
  all('deficit', e.deficit, deficit, ['page', 'published', 'assistant', 'assistantStack', 'assistantPanel']);
  // The row is named a deficit only while the figure is below zero; at 0 it reads as a surplus.
  assert.equal(deficit.namedDeficit, e.deficit < 0, 'deficit.namedDeficit');
  assert.equal(deficit.postedOther, e.held, 'deficit.postedOther');
  assert.equal(deficit.heldByPanel, 0, 'deficit.heldByPanel');
  all('deficit', PURCHASE + e.held, deficit, ['budgetByStack', 'budgetByPanel', 'budgetByPacket']);
  all('minimum', MINIMUM, minimum, ['credit', 'bills', 'assistant']);
  all('minimum', e.covered, minimum, ['covered', 'displayedCovered']);
  // This world has one remittance and it is no greater than the minimum.
  // Paid back and actual applied to minimum therefore coincide here only.
  all('paidBack', e.paid, paidBack, ['credit', 'minimumApplied', 'assistantMinimumApplied', 'sheetPaidBack']);
  // The stack row and sheet print Forecast's one published pair, so each shows a paid figure. No purchase is proved repaid in this
  // invented world: the current repayment stays unpublished.
  assert.equal(paidBack.currentRepaid, null, 'paidBack.currentRepaid');
  assert.equal(paidBack.rowPrints, true, 'paidBack.rowPrints');
  assert.equal(paidBack.sheetPrints, true, 'paidBack.sheetPrints');
  all('remaining', e.remaining, remaining, ['bills', 'billsClose', 'walk', 'assistant', 'assistantClose']);
  all('billsClose', e.billsClose, billsClose, ['published', 'assistant']);
  assert.equal(billsClose.observedCash, e.billsNow, 'billsClose.observedCash');
  assert.equal(billsClose.householdRemaining, PURCHASE, 'billsClose.householdRemaining');
  all('billsClose', 0, billsClose, ['futureIncome', 'otherOutflows', 'additionalCardCash']);
  all('trust', 'estimated', trust,
    ['publishedDeficit', 'publishedStack', 'assistantDeficit', 'assistantStack', 'assistantBillsClose', 'publishedBillsClose']);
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
  agree(await observe(world, 2500, 5013), expected(2500, 5013));
  // The fallback still applies where the card's movement is unconfirmed (no
  // card-side receipt at all, so none of the purchases are counted above): the
  // minimum is the whole deduction, and the same surfaces agree on it.
  agree(await observe(world, 0), expected(0, 0, false));

  // Deliberately corrupt one observed read at a time. Always start from the
  // same good observation, so a failure can't be masked by an earlier one.
  for (const [scope, key, wrong] of [
    ['period', 'assistant', ['2026-10-02', '2026-10-15']],
    ['deficit', 'page', 2500],
    ['deficit', 'published', -2500], // the fallback figure where the bound applies
    ['minimum', 'displayedCovered', true],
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
