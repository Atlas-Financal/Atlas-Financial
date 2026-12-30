'use strict';

// Invented ledger -> observer -> real Forecast -> real Stack boot and Credit click.
// Independently parse the printed dollars and operators into integer cents. The
// renderer and Forecast never supply the expectations or do the test arithmetic.
const assert = require('node:assert/strict');
const { wholeCents } = require('./lib/whole-dollars');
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

function inventedData(paid = 0) {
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
      ['card', -paid, null, 'credit', { category_name: 'Transfer' }],
    );
  }
  const input = world(rows, { twoCards: true, reserveSavings: true, savingsOpening: 800, identity: IDENTITY, edit(w) {
    w.data.plan.income[0].label = 'Invented salary';
    for (const [i, label] of cardNames.entries()) {
      w.data.debts[i].label = label;
      w.payload.accounts[3 + i].name = label;
    }
    // Make unused schema card roles observed, so only the two due cards have
    // dropdown rows. Otherwise a missing issuer reading would add dash rows.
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
  return { html: block.innerHTML, publication: view?.stackSummary?.surplus };
}

function check({ html, publication }, paid = 0) {
  assert.ok(publication?.terms, 'Forecast published a qualified equation');
  const rows = [...html.matchAll(/<li class="wf-line[^"]*" data-row="([^"]+)">([\s\S]*?)<\/li>/g)]
    .map(([, key, body]) => ({ key, body: key === 'credit' || key === 'other' ? body.split('</button>')[0] : body,
      op: /<span class="op" aria-hidden="true">([^<]*)<\/span>/.exec(body)?.[1] }));
  const incomeRows = rows.slice(0, 3);
  assert.deepEqual(incomeRows.map(row => row.op), ['', '+', '+'], 'three printed income terms in order');
  const income = incomeRows.map(row => amounts(row.body, 1, 'income row')[0]);
  // The page prints whole dollars (Dale, 2026-12-29): 73.09 reads $73. The published terms are checked to the cent beside them.
  assert.deepEqual(income, [100000, 0, 7309].map(wholeCents), 'income rows agree with invented receipts and zero');
  assert.equal(rows[3]?.key, 'total', 'one total between income and deductions');
  assert.equal(rows[3]?.op, '=', 'total has the equals operator');
  const [total] = amounts(rows[3].body, 1, 'total income');
  assert.equal(sum(income), total, 'visible income rows sum to visible total');
  assert.equal(total, wholeCents(107309), 'hand total income');
  assert.equal(107309, publishedCents(publication.terms.income, 'income term'));

  const deductions = rows.slice(4);
  // Hand values (invented fixture, owner rules). Budget: 3.7 ONE POT, max(budgeted 150, spent 47 + 19 card
  // groceries + 19.37 outing + 6.12 transfer debit = 91.49) = 150; the 6.12 sits inside the pot, never on top.
  // Credit: minimums 47 + 28 = 75 less the card purchases the Budget pot already counts (47 + 19 = 66; 3.8 /
  // R36 count once) = 0 + 9 = 9; with the 60 repayment (capped 47) card A's purchase is repaid, so A deducts
  // its 47 and B 9 = 56. Savings item: none. Amendment 3.5 (R13): only the exact goal tag makes a purchase a
  // savings item, paid by Savings with no Surplus term; this outing carries only a category link (no tag),
  // so it is ordinary Other spending, counted once inside the Budget pot above. No separate 19.37 term.
  const expected = [
    ['bills', 'bills', 8957],
    ['budget', 'household', 15000],
    ['mortgage', 'mortgage', 34726],
    ['credit', 'credit', paid ? 5600 : 900],
  ];
  assert.deepEqual(deductions.map(row => row.key), expected.map(item => item[0]), 'every printed deduction appears exactly once');
  assert.ok(deductions.every(row => row.op === '−'), 'every deduction prints the subtraction operator');

  const creditRow = deductions.find(row => row.key === 'credit');
  const pair = amounts(creditRow.body, 2, 'Credit line');
  assert.deepEqual(pair, [paid, 7500], 'Credit line prints capped paid over planned minimum');
  const cardRows = [...html.matchAll(/<li class="wf-card"[^>]*>([\s\S]*?)<\/li>/g)].map(match => match[1]);
  // R29 (C8, clarification 3): the dropdown lists every published Credit line once, as its paid / total pair.
  assert.deepEqual(cardRows.map(row => /<b>([^<]+)<\/b>/.exec(row)?.[1]),
    [cardNames[0], 'Invented inactive card 0', 'Invented inactive card 1', 'Invented inactive card 2', cardNames[1], 'HELOC'],
    'Credit dropdown shows each due card exactly once');
  const cardPairs = cardRows.map(row => amounts(row, 2, 'Credit dropdown row'));
  assert.deepEqual(cardPairs, [[paid, 4700], [0, 0], [0, 0], [0, 0], [0, 2800], [0, 0]],
    'Credit dropdown prints each expected paid / planned pair');
  assert.deepEqual(pair, [sum(cardPairs.map(x => x[0])), sum(cardPairs.map(x => x[1]))],
    'both visible Credit line sides equal the sums of their dropdown sides');

  const printedDeductions = deductions.map((row, i) => {
    const [, term, hand] = expected[i];
    // R29 ruling 3: the printed Credit pair is paid / planned and need not equal the deduction. The deduction
    // is read from the printed dropdown pairs: each card deducts its planned minimum less the card purchases
    // the Budget pot already counts and that are not yet repaid (3.8 / R36 count once; invented purchases:
    // card A 47.00, card B 19.00). Default run: (4700 - 4700) + (2800 - 1900) = 900.
    const counted = [4700, 0, 0, 0, 1900, 0];
    const actual = row === creditRow
      ? sum(cardPairs.map(([cardPaid, planned], c) => planned - Math.max(0, counted[c] - cardPaid)))
      : amounts(row.body, 1, term)[0];
    assert.equal(actual, row === creditRow ? hand : wholeCents(hand), term + ': visible deduction equals the hand calculation');
    assert.equal(hand, publishedCents(publication.terms[term], term), term + ': the hand calculation equals the published term');
    return hand;
  });
  const slab = /<div class="wf-slab[^"]*" data-row="surplus">([\s\S]*?)<\/section>/.exec(html)?.[1];
  assert.ok(slab && /Surplus after deductions/.test(slab), 'published Surplus slab is visible');
  const [surplus] = amounts(slab, 1, 'Surplus after deductions');
  const hand = paid ? 43026 : 47726;
  assert.equal(107309 - sum(printedDeductions), hand, 'income minus deductions equals the Surplus, to the cent');
  assert.equal(surplus, wholeCents(hand),
    'hand Surplus 1073.09 - 89.57 - 150 - 347.26 - 9 = 477.26 (repaid: credit 56, 430.26); the 6.12 debit and the link-only outing count once inside Budget');
  assert.equal(hand, publishedCents(publication.amount, 'Surplus amount'));
}

const mutants = [
  { name: 'one dollar added to the printed Budget row', old: 'const value = readPath(view, source);',
    replacement: "const value = readPath(view, source) + (key === 'budget' ? 1 : 0);",
    message: /household: visible deduction equals the hand calculation/ },
  { name: 'a different denominator printed on the Credit line', old: 'ROW_SIDE(rowTotals.total)',
    replacement: 'ROW_SIDE(rowTotals.total + 1)',
    message: /Credit line prints capped paid over planned minimum/ },
  { name: 'the second due Credit dropdown row disappears', old: 'return lines.map((line, index) => {',
    replacement: 'return lines.slice(0, 1).map((line, index) => {',
    message: /Credit dropdown shows each due card exactly once/ },
];

async function run() {
  const data = inventedData();
  check(await render(data));
  for (const mutant of mutants) {
    const result = await render(data, mutant);
    assert.throws(() => check(result), mutant.message, mutant.name + ' must fail the unchanged proof');
  }
  console.log('Stack waterfall and Credit agree term by term; all three renderer mutants rejected.');
  // #2151 is not in the starting base. Run this independent proof explicitly
  // on a composed/landed head until D3c publishes the planned repayment pair.
  if (process.argv.includes('--planned-repayment')) {
    check(await render(inventedData(60)), 4700);
    console.log('Posted excess is capped for the planned minimum, then excluded from the unpaid Credit term.');
  }
}

run().catch(error => { console.error(error); process.exitCode = 1; });
