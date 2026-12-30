'use strict';
/* The row of pay periods, the top card and the heads of the cards print whole dollars (owner, Dale, 2026-12-29: "lets clean up
 * the view and get rid of the cents"); lists of single purchases and payments keep their cents, to compare with the bank.
 * Failure it detects: cents in one of those places; a chip that reads another amount than the large Surplus; a minus or the
 * red colour on an amount that prints $0; a purchase without its cents; a published figure changed by the printing.
 * Release decision: any failure blocks. Invented data only. `node test/test-whole-dollars-top.js` */
const assert = require('node:assert/strict');
const { loadStackPage, stripMarkup } = require('./lib/budget-page-harness');
const fx = require('./fixtures/budget-surface-data');

const CENTS = /\$[\d,]*\.\d\d/;
let checks = 0;
const ok = (label, fn) => { fn(); checks++; console.log('  PASS  ' + label); };

(async () => {
  const page = await loadStackPage({ data: fx.served({ mortgageObligation: true }) });
  assert.equal(page.status(), 'rendered');
  const view = page.context().recommendation.payPeriodViews.find(v => v.role === 'active');
  const redraw = () => assert.equal(page.selectPeriod(view.start), view.start);
  const chip = () => {
    const tag = page.blockHtml('timeline').split('<button ').find(part => part.includes('data-stack-period="' + view.start + '"'));
    return { text: stripMarkup(/<span class="stack-chip-value[\s\S]*?<\/span>/.exec(tag)[0]), neg: /class="stack-chip is-neg|stack-chip-value is-neg/.test(tag) };
  };
  const large = () => {
    const slab = /<div class="wf-slab( neg)?" data-row="surplus">[\s\S]*?<\/div>\s*(<span class="n[\s\S]*?<\/span>)/.exec(page.blockHtml('waterfall'));
    return { text: stripMarkup(slab[2]), neg: !!slab[1] };
  };

  console.log('1. the Surplus: rounded half away from zero, the chip equal to the large figure');
  for (const [amount, text, neg] of [[1655.49, '+$1,655', false], [1655.5, '+$1,656', false], [0.49, '$0', false], [0.5, '+$1', false],
    [-0.31, '$0', false], [-0.5, '\u2212$1', true], [-1655.5, '\u2212$1,656', true], [0, '$0', false], [20, '+$20', false]]) {
    view.stackSummary.surplus.amount = amount; redraw();
    ok(amount + ' prints ' + text, () => { assert.deepEqual(chip(), { text, neg }); assert.deepEqual(large(), { text, neg }); assert.equal(view.stackSummary.surplus.amount, amount, 'published as before'); });
  }

  console.log('2. every line of the top card, its opened rows and the heads below');
  const { income, credit } = view.stackSummary;
  income.dale.amount = 2600.49; income.amanda.amount = 0.5; income.total.amount = 4050.99;
  if (income.other.items?.length) income.other.items[0].counted = 1450.5;
  view.stackSummary.bills.other = 204.5; view.stackSummary.surplus.terms.household = 730.31;
  credit.totals.rowTotals = { paid: 41.7, total: 60.5 };
  // The Credit line prints the one amount taken off, the head the pair.
  const { surplus, surplusCredit } = view.stackSummary;
  for (const [held, key] of [[surplusCredit, 'amount'], [surplus.terms, 'credit'], [surplus.deductions, 'credit']]) if (held) held[key] = 60.5;
  view.stackSummary.billsAccount.now.amount = 0.31;
  redraw();
  const row = name => stripMarkup(page.blockHtml('waterfall').split('data-row="' + name + '"')[1].split('</li>')[0].replace(/^[^>]*>/, ''));
  ok('the lines', () => {
    for (const [name, text] of [['dale', '$2,600'], ['amanda', '$1'], ['total', '$4,051'], ['bills', '$205'], ['budget', '$730']]) assert.ok(row(name).endsWith(' ' + text), name + ': ' + row(name));
    assert.match(row('credit'), /^\u2212 Credit \$61 /);
  });
  ok('the Credit head prints its pair', () => assert.match(stripMarkup(/data-stack-credit-total>[\s\S]*?<\/i>/.exec(page.blockHtml('credit'))[0]), /\$42 \/ \$61/));
  ok('a pair that only looks complete prints its cents, in the head and in the row of the top card; a complete one does not', () => {
    const head = () => stripMarkup(/data-stack-credit-total>[\s\S]*?<\/i>/.exec(page.blockHtml('credit'))[0]);
    for (const [paid, total, text] of [[41.7, 42, '$41.70 / $42'], [41.7, 41.7, '$42 / $42'], [0, 0.31, '$0 / $0.31'], [41.7, 60.5, '$42 / $61']]) {
      credit.totals.rowTotals = { paid, total }; credit.lines.find(line => line.creditRow).creditRow = { paid, total }; redraw();
      for (const shown of [head(), row('card')]) assert.ok(shown.replace(/\s+/g, ' ').includes(text), text + ': ' + shown);
    }
  });
  ok('the same for the heads of Bills and Budget', () => {
    const head = kind => stripMarkup(new RegExp('data-stack-card="' + kind + '"[\\s\\S]*?</summary>').exec(page.blockHtml('cards'))[0]);
    const { bills } = view.stackSummary, { household } = view.budgetProgress;
    for (const [paid, total, text] of [[41.7, 42, '$41.70 / $42'], [41.7, 41.7, '$42 / $42'], [41.7, 60.5, '$42 / $61']]) {
      Object.assign(bills, { paid, other: total }); household.actual.amount = paid; household.planned.amount = total;
      view.stackSummary.budgetUnsorted = null; redraw();
      for (const kind of ['bills', 'budget']) assert.ok(head(kind).replace(/\s+/g, ' ').includes(text), kind + ' ' + text + ': ' + head(kind));
    }
  });
  const flat = html => stripMarkup(html).replace(/\s+/g, ' ');
  ok('the same for one category, on its row and in its sheet', () => {
    const category = view.householdBudget.find(c => c.id === 'groceries'), before = { ...category };
    for (const [spent, planned, text] of [[41.7, 42, '$41.70 / $42'], [41.7, 41.7, '$42 / $42'], [41.7, 60.5, '$42 / $61']]) {
      Object.assign(category, { spent, planned }); redraw();
      const line = flat(new RegExp('data-stack-sheet="budget:groceries"[\\s\\S]*?</li>').exec(page.blockHtml('cards'))[0]);
      const sheet = flat(/stack-sheet-big[\s\S]*?<\/div>/.exec(page.sandbox.StackSheet.html(page.context(), 'budget:groceries'))[0]);
      for (const shown of [line, sheet]) assert.ok(shown.includes(text), text + ': ' + shown);
    }
    Object.assign(category, before); redraw();
  });
  ok('the same for one savings goal and for the head of Savings', () => {
    const { savings } = view.stackSummary, before = structuredClone(savings);
    for (const [saved, needed, pair, head] of [[41.7, 42, '$41.70 of $42', '$41.70 / $42'], [41.7, 41.7, '$42 of $42', '$42 / $42'], [41.7, 60.5, '$42 of $61', '$42 / $61']]) {
      Object.assign(savings, { items: [{ id: 'invented', label: 'Invented goal', saved, needed, trust: 'calculated' }], details: [], rowDetails: [],
        totals: { ...savings.totals, balance: saved, needed, saved, fundedGross: saved, goal: needed, balanceHeadTrust: undefined } });
      redraw();
      const card = /data-stack-card="savings"[\s\S]*?<\/details>/.exec(page.blockHtml('cards'))[0];
      assert.ok(flat(card).includes('Invented goal ' + pair), pair + ': ' + flat(card));
      assert.ok(flat(card.split('</summary>')[0]).includes(head), head + ': ' + flat(card.split('</summary>')[0]));
    }
    Object.assign(savings, before); redraw();
  });
  const heads = [...page.blockHtml('cards').matchAll(/<summary[\s\S]*?<\/summary>/g)].map(m => m[0]).join('');
  ok('no cents in the periods, the top card, its labels, or a head', () => {
    for (const [name, html] of [['periods', page.blockHtml('timeline')], ['top card', page.blockHtml('waterfall')], ['heads', heads]]) assert.doesNotMatch(html, CENTS, name);
    assert.match(stripMarkup(heads), /Bills account .*\$0 now/, 'a small balance prints $0');
  });

  console.log('3. lists of single purchases and payments keep their cents');
  ok('the purchases of a budget row', () => {
    const sheet = page.sandbox.StackSheet.html(page.context(), 'budget:groceries');
    const amounts = [...sheet.matchAll(/stack-sheet-txa stack-n">([^<]*)</g)].map(m => m[1]);
    assert.ok(amounts.includes('$96.15'), amounts.join(' '));
  });
  ok('the rows of the Bills account', () => {
    view.stackSummary.billsAccount.status = 'ready';
    view.stackSummary.billsAccount.transactions = [{ label: 'Synthetic water', date: '2026-08-18', amount: 45.27, direction: 'out' }];
    redraw(); assert.match(page.blockHtml('cards'), /Synthetic water[\s\S]*?\$45\.27/);
  });
  assert.equal(page.errors.length, 0);
  console.log(`\nWhole dollars at the top: ${checks} checks passed`);
})().catch(error => { console.error(error); process.exitCode = 1; });
