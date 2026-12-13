'use strict';

// Invented ledger -> observer -> real Forecast -> real Stack boot and Credit click.
// Independently parse the printed dollars and operators into integer cents. The
// renderer and Forecast never supply the expectations or do the test arithmetic.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
require('./acceptance/harness'); // Hermetic: the real observer may not load account history.
const Live = require('../scripts/live-plan');
const { loadStackPage, stripMarkup } = require('./lib/budget-page-harness');

const IDENTITY = { rules: [], billPaymentPayees: [] };
const registry = require.resolve('../docs/connectivity/transaction-identity.json');
const priorRegistry = require.cache[registry];
require.cache[registry] = { id: registry, loaded: true, exports: IDENTITY };
let world;
try {
  world = require('./fixtures/card-coverage-aggregate-world').world;
} finally {
  if (priorRegistry) require.cache[registry] = priorRegistry;
  else delete require.cache[registry];
}

const period = '2026-09-18';
const cardNames = ['Invented card A', 'Invented card B'];

function inventedData(paid = 0, unlinkedCredit = false) {
  const rows = [
    ['card', 47, null, 'purchase'],
    ['card2', 19, null, 'purchase'],
    ['bills', -73.09, null, 'cash', {
      payee: 'Invented honorarium', category_name: 'Other income', is_income: true,
    }],
    ['bills', 19.37, null, 'cash', { payee: 'Invented outing', category_name: 'Invented outing', category_id: 94103 }],
    ['bills', 6.12, null, 'cash', {
      payee: 'SEND E-TFR INVENTED', original_name: 'SEND E-TFR INVENTED', category_name: 'Transfer',
    }],
  ];
  if (paid) {
    rows.push(
      ['bills', paid, null, 'cash', {
        payee: 'AB123 TFR-TO C/C', original_name: 'AB123 TFR-TO C/C', category_name: 'Transfer',
        // Fixed protocol token for the synthetic card; the displayed name is invented.
        notes: 'card payment: Travel Visa',
      }],
      // An additional credit with unknown purpose withholds the spending pair.
      ...(unlinkedCredit ? [['card', -paid, null, 'credit', { category_name: 'Transfer' }]] : []),
    );
  }
  const input = world(rows, { twoCards: true, reserveSavings: true, savingsOpening: 800, identity: IDENTITY, edit(w) {
    w.data.plan.income[0].label = 'Invented salary';
    for (const [i, label] of cardNames.entries()) {
      w.data.debts[i].label = label;
      w.payload.accounts[3 + i].name = label;
    }
    // Keep the unused card roles observed and quiet.
    for (const [i, id] of ['cashback', 'tdcc', 'triangle'].entries()) {
      const name = 'Invented inactive card ' + i;
      w.data.debts.push({ ...w.data.debts[0], id, label: name, balance: 0 });
      w.payload.accounts.push({ ...w.payload.accounts[3], id: 95000 + i, name, balance: 0 });
      w.accountMap.mappings.push({ providerAccountId: String(95000 + i),
        canonical: { collection: 'debts', id }, atlasRole: 'revolving-credit' });
    }
    w.data.plan.obligations[0].amount = 47;
    w.data.plan.obligations.push(
      { id: 'invented-minimum', label: 'Invented second minimum', debtId: w.data.debts[1].id,
        effect: 'payment', frequency: 'once', date: w.asOf, amount: 28,
        payingAccount: 'chequing-a', confidence: 'confirmed' },
      { id: 'invented-mortgage', label: 'Invented mortgage', debtId: 'mortgage',
        effect: 'payment', frequency: 'once', date: w.asOf, amount: 347.26,
        payingAccount: 'chequing-a', confidence: 'confirmed' },
    );
    w.data.plan.bills.push({ id: 'invented-utilities', label: 'Invented utilities',
      frequency: 'once', date: w.asOf, amount: 89.57, confidence: 'confirmed' });
    w.data.plan.budget.categories[0].from = ['Groceries'];
    const due = '2026-10-15';
    const goalRef = { kind: 'commitment', id: 'invented-outing' };
    w.data.plan.commitments.push({ id: goalRef.id, label: 'Invented outing', date: due, amount: 300,
      confidence: 'confirmed', sinkingFund: true });
    w.data.plan.savingsEarmarks.pools[0].goalRefs.push(goalRef);
    w.accountMap.savingsLinks = { version: 1, anchorRevision: 1, links: [
      { categoryId: 94103, goalRef, occurrenceDate: due, effectiveFrom: '2026-09-01', effectiveThrough: '2026-10-19' },
    ] };
    for (const acct of w.payload.accounts) acct.last_fetch = acct.plaid_last_successful_update = w.asOf + 'T17:00:00Z';
  } });
  const result = Live.fromObservation(input);
  assert.ok(!result.error && result.data?.liveOverlay?.applied === true, 'invented observation was applied');
  return result.data;
}

const moneyToken = /([+−-]?)\$([\d,]+)(?:\.(\d{2}))?(?![\d.,])/g;
function amounts(html, number, label) {
  const tokens = [...stripMarkup(html).matchAll(moneyToken)];
  assert.equal(tokens.length, number, label + ': exact number of printed amounts');
  return tokens.map(([, sign, dollars, cents]) => (sign === '−' || sign === '-' ? -1 : 1)
    * (Number(dollars.replace(/,/g, '')) * 100 + Number(cents || 0)));
}
const sum = values => values.reduce((total, amount) => total + amount, 0);
const publishedCents = (value, label) => {
  assert.ok(Number.isFinite(value), label + ': published numeric fact');
  return Math.round(value * 100);
};

async function render(data, mutant) {
  // Mutate exactly one test-loaded renderer string, never a production file.
  const target = path.resolve(__dirname, '../public/stack-waterfall.js');
  const read = fs.readFileSync;
  if (mutant) fs.readFileSync = function (file, ...args) {
    const source = read.call(this, file, ...args);
    if (file !== target) return source;
    assert.equal(source.split(mutant.old).length, 2, 'one mutation anchor: ' + mutant.name);
    return source.replace(mutant.old, mutant.replacement);
  };
  let reading;
  try {
    reading = loadStackPage({ data });
  } finally {
    // The harness synchronously loads the real scripts before its first await.
    fs.readFileSync = read;
  }
  const page = await reading;
  assert.equal(page.status(), 'rendered', 'Stack did not fall back');
  assert.equal(page.selectedKey(), period, 'fixture selected its actual pay period');
  const block = page.document.__root.querySelector('[data-stack-block="waterfall"]');
  assert.match(block.innerHTML, /<ul class="wf-cards" hidden>/, 'dropdown starts closed');
  assert.equal(block.listeners.click?.length, 1, 'real waterfall registered its toggle');
  block.listeners.click[0]({ target: { closest: s => s === '[data-wf-toggle="credit"]' ? { disabled: false } : null } });
  assert.match(block.innerHTML, /<ul class="wf-cards">/, 'real waterfall click opens the list');
  const view = page.context().recommendation.payPeriodViews.find(v => v.start === period);
  return { html: block.innerHTML, publication: view?.stackSummary?.surplus, credit: view.stackSummary.credit };
}

function check({ html, publication, credit }, paid = 0, extra = 0, unlinkedCredit = false) {
  assert.ok(publication?.terms, 'Forecast published a qualified equation');
  const rows = [...html.matchAll(/<li class="wf-line[^"]*" data-row="([^"]+)">([\s\S]*?)<\/li>/g)]
    .map(([, key, body]) => ({ key, body: key === 'credit' || key === 'other' ? body.split('</button>')[0] : body,
      op: /<span class="op" aria-hidden="true">([^<]*)<\/span>/.exec(body)?.[1] }));
  const incomeRows = rows.slice(0, 3);
  assert.deepEqual(incomeRows.map(row => row.op), ['', '+', '+'], 'three printed income terms in order');
  const income = incomeRows.map(row => amounts(row.body, 1, 'income row')[0]);
  assert.deepEqual(income, [100000, 0, 7309], 'income rows agree with invented receipts and zero');
  assert.equal(rows[3]?.key, 'total', 'one total between income and deductions');
  assert.equal(rows[3]?.op, '=', 'total has the equals operator');
  const [total] = amounts(rows[3].body, 1, 'total income');
  assert.equal(sum(income), total, 'visible income rows sum to visible total');
  assert.equal(total, 107309, 'hand total income');
  assert.equal(total, publishedCents(publication.terms.income, 'income term'));

  const deductions = rows.slice(4);
  const expected = [
    ['bills', 'bills', 8957],
    ['budget', 'household', 15612],
    ['mortgage', 'mortgage', 34726],
    ['credit', 'credit', 900 + extra],
    ['savings-item', 'savingsItemSpending', 1937],
  ];
  assert.deepEqual(deductions.map(row => row.key), expected.map(item => item[0]), 'every printed deduction appears exactly once');
  assert.ok(deductions.every(row => row.op === '−'), 'every deduction prints the subtraction operator');

  const creditRow = deductions.find(row => row.key === 'credit');
  assert.doesNotMatch(html, /wf-credit-deduction|Deducted/, 'no repeated Credit deduction');
  assert.match(creditRow.body, /data-source="stackSummary\.surplus\.terms\.credit"/);
  assert.deepEqual(amounts(creditRow.body, 1, 'Credit line'), [900 + extra], 'Credit line prints only the actual deduction');
  // Both minimums remain due until paid. Budget covers 47 and 19, leaving 28 - 19 to reserve. Paying 60 on 47 adds 13 of principal.
  assert.equal(publishedCents(credit.totals.minimumsDue.amount, 'minimums due'), 7500);
  assert.equal(publishedCents(credit.totals.minimumsPaidCapped.amount, 'minimums paid'), paid);
  const first = credit.lines.find(line => line.id === 'travelvisa');
  assert.equal(publishedCents(first.minimumPaid.amount, 'first minimum paid'), paid);
  assert.equal(first.minimumCovered.value, paid === 4700);
  const cardRows = [...html.matchAll(/<li class="wf-card"[^>]*>([\s\S]*?)<\/li>/g)].map(match => match[1]);
  const rounded = extra > 0 && !unlinkedCredit;
  if (paid) {
    assert.equal(first.postedPaymentSent.amount, (paid + extra) / 100);
    assert.equal(first.spent.amount, unlinkedCredit ? null : 47);
    assert.equal(first.currentPurchaseRepayment.amount, unlinkedCredit ? null : 47);
    if (unlinkedCredit) assert.ok(first.spent.reasons.includes('card-credit-purpose-unconfirmed'));
  }
  assert.equal(first.paymentAboveSpending?.amount, rounded ? 60 : undefined);
  const names = paid === 4700 && !rounded ? ['Amazon Mastercard'] : ['Travel', 'Amazon Mastercard'];
  assert.deepEqual(cardRows.map(row => /<b>([^<]+)<\/b>/.exec(row)?.[1]), names,
    'Credit dropdown shows each open card exactly once under its Forecast name');
  const cardPairs = cardRows.map(row => amounts(row, 2, 'Credit dropdown row'));
  // The second card spent 19 and owes a 28 minimum. Its purchase progress and its deduction differ.
  assert.deepEqual(cardPairs, rounded ? [[6000, 4700], [0, 1900]] : paid === 4700 ? [[0, 1900]] : [[0, 4700], [0, 1900]],
    'Credit dropdown prints the open spending pairs');
  for (const [index, body] of cardRows.entries()) {
    if (rounded && index === 0) assert.match(body, /data-source="stackSummary\.credit\.lines\.\d+\.paymentAboveSpending\.amount"/);
    else assert.match(body, /data-source="stackSummary\.credit\.lines\.\d+\.currentPurchaseRepayment\.amount"/);
    assert.match(body, /data-source="stackSummary\.credit\.lines\.\d+\.spent\.amount"/);
  }

  const printedDeductions = deductions.map((row, i) => {
    const [, term, hand] = expected[i];
    // In this fixture the Budget already contains the qualifying card
    // purchases, so the minimum overlaps even before a payment posts.
    const actual = amounts(row.body, 1, term)[0];
    assert.equal(actual, hand, term + ': visible deduction equals the hand calculation');
    assert.equal(actual, publishedCents(publication.terms[term], term), term + ': visible deduction equals the published term');
    return actual;
  });
  const slab = /<div class="wf-slab[^"]*" data-row="surplus">([\s\S]*?)<\/section>/.exec(html)?.[1];
  assert.ok(slab && /Surplus after deductions/.test(slab), 'published Surplus slab is visible');
  const [surplus] = amounts(slab, 1, 'Surplus after deductions');
  assert.equal(total - sum(printedDeductions), surplus, 'visible income minus visible deductions equals visible Surplus');
  assert.equal(surplus, 45177 - extra, 'hand Surplus includes the 6.12 posted debit once inside Budget');
  assert.equal(surplus, publishedCents(publication.amount, 'Surplus amount'));
}

const mutants = [
  { name: 'one cent added to the printed Budget row', old: 'const value = readPath(view, source);',
    replacement: "const value = readPath(view, source) + (key === 'budget' ? 0.01 : 0);",
    message: /household: visible deduction equals the hand calculation/ },
  { name: 'the Credit deduction is misprinted', old: "const lineAmount = cell('credit')",
    replacement: "const lineAmount = cell('credit').replace('$9<', '$10<')",
    message: /Credit line prints only the actual deduction/ },
  { name: 'the second open Credit dropdown row disappears', old: 'return lines.map((line, index) => {',
    replacement: 'return lines.slice(0, 1).map((line, index) => {',
    message: /Credit dropdown shows each open card exactly once/ },
  { name: 'minimum substituted for spending', old: "figure(progress ? 'spent' : 'minimum')",
    replacement: "figure('minimum')", message: /Credit dropdown prints the open spending pairs/ },
];

async function run() {
  const data = inventedData();
  check(await render(data));
  for (const mutant of mutants) {
    const result = await render(data, mutant);
    assert.throws(() => check(result), mutant.message, mutant.name + ' must fail the unchanged proof');
  }
  check(await render(inventedData(47)), 4700);
  check(await render(inventedData(60)), 4700, 1300);
  check(await render(inventedData(47, true)), 4700, 0, true);
  check(await render(inventedData(60, true)), 4700, 1300, true);
  console.log('Waterfall reconciles before and after the posted payment. All four renderer mutants rejected.');
}

run().catch(error => { console.error(error); process.exitCode = 1; });
