'use strict';

const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { loadStackPage } = require('../lib/budget-page-harness');
const { date, world } = require('./household');
const { observation } = require('./replay');
const Cards = require('../../public/forecast-card-period');

// Credit rows, owner (Dale, 2026-12-10; #821 7573426758, 7573481997; Dot's FINISH #2307 7573727114): each row is the card's name,
// its reported balance beneath it in small type at the balance's own trust, and on the right paid back / spent for the period. A
// card with no transaction feed, or a fed card whose period spending is PROVED zero, has no pair: its right side is its already
// published minimum with the page's word "Minimum" when one is due in the period, otherwise empty. A held or missing spent figure
// is not zero. The combined line sums the fed cards whose spending is observed (the same roster on both sides) and a no-feed
// card never withholds it. HELOC displays its own balance and only shows progress when applicable. Invented household only.
const SEED = 73, DAY = 9;

async function credit({ noLoanDue = false } = {}) {
  const input = world(SEED, DAY, []);
  if (noLoanDue) input.data.plan.obligations = input.data.plan.obligations.filter(o => o.debtId !== 'heloc');
  const reading = await observation(SEED, DAY, [], null, input);
  assert.ok(reading.qualified, 'the invented reading is qualified');
  const page = await loadStackPage({ data: reading.data });
  assert.equal(page.status(), 'rendered');
  const view = page.context().recommendation.payPeriodViews.find(row => row.start === date(0));
  const summary = view.stackSummary.credit;
  const html = page.blockHtml('credit');
  const rows = html.split('<li>').slice(1);
  const row = id => rows.find(item => item.includes(`data-stack-sheet="card:${id}"`));
  const plain = value => value.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  return { summary, line: id => summary.lines.find(item => item.id === id), row, plain, html };
}

async function proveCreditRowBalanceAndMinimum() {
  const c = await credit();
  const balanceOf = id => /<small class="stack-credit-bal[^"]*" data-stack-credit-row-balance role="img" aria-label="Last balance ([^"]*)">([^<]*)<\/small>/.exec(c.row(id)) || [];
  const money = amount => '$' + Math.round(amount).toLocaleString('en-US');
  const styles = readFileSync(require.resolve('../../public/stack-credit.css'), 'utf8');
  const weight = selector => styles.match(new RegExp('html\\.stack-view \\.' + selector + '\\s*\\{[^}]*font-weight:\\s*([^; }]+)'))?.[1];
  const pairWeight = weight('stack-credit-fig');
  assert.ok(Number(pairWeight) >= 700, 'the period pair is bold');
  assert.ok(['inherit', pairWeight].includes(weight('stack-credit-of')), 'spending and repayment share the row weight');

  // (1) A fed card with observed spending keeps the last known balance below its name, outside the pair.
  for (const [id, balance] of [['travelvisa', '$2,295'], ['cashback', '$1,901']]) {
    const line = c.line(id), row = c.row(id);
    assert.ok(line.spent.amount > 0, id + ' has observed spending');
    assert.deepEqual(balanceOf(id).slice(1), [balance, balance], id + ': the visible and spoken balance agree');
    assert.equal((row.match(/data-stack-credit-row-balance/g) || []).length, 1);
    assert.ok(row.indexOf('</b>') < row.indexOf('data-stack-credit-row-balance')
      && row.indexOf('data-stack-credit-row-balance') < row.indexOf('stack-credit-fig'), id + ': name, balance, progress');
    assert.match(c.plain(row), new RegExp(`\\$0 / ${money(line.spent.amount).replace('$', '\\$')}$`), id + ': the pair is paid back / spent');
    assert.match(row, /aria-label="Spent \$\d+"/, id + ': the spent side has a spoken name');
    assert.doesNotMatch(row, /Minimum/, id + ': a card with spending prints no minimum');
  }

  // (2) A card with no transaction feed (hand-entered statement): no pair, no spent side. Its balance sits under the name (at most
  // estimated) and, with no minimum due this period, the right side is empty. No dash pair.
  const mbna = c.row('mbna');
  assert.equal(c.line('mbna').noFeed, true, 'the publication marks the hand-entered card');
  assert.equal(balanceOf('mbna')[2], '$4,105');
  assert.doesNotMatch(mbna, /stack-credit-x|stack-credit-of|stack-credit-dash/, 'no pair and no dash pair on a no-feed card');
  assert.doesNotMatch(mbna, /Minimum/, 'no minimum due this period: the right side is empty');
  assert.match(mbna, /<span class="stack-credit-fig stack-n"><\/span>/);
  // A no-feed card with no balance at all has no second line and no right side: only its name.
  const triangle = c.row('triangle');
  assert.equal(c.line('triangle').noFeed, true);
  assert.doesNotMatch(triangle, /stack-credit-bal|stack-credit-x|stack-credit-dash|\$0/);

  // (3) A fed card whose own transaction evidence is missing is NOT a no-feed card and is not zero: it keeps the dash pair.
  const tdcc = c.row('tdcc');
  assert.equal(c.line('tdcc').noFeed, undefined);
  assert.match(c.plain(tdcc), /— \/ —$/, 'a fed card with missing spending keeps its dash pair');

  // (4) HELOC has the same balance treatment. Only an observed zero payment with nothing due clears its right side.
  const heloc = c.row('heloc');
  assert.deepEqual(balanceOf('heloc').slice(1), ['$2,149', '$2,149']);
  assert.match(c.plain(heloc), /\$0 \/ \$81$/);
  const quiet = await credit({ noLoanDue: true });
  const loan = quiet.line('heloc');
  assert.equal(loan.target.amount, 0);
  assert.ok(loan.minimum.reasons.includes('no-minimum-due-in-period'));
  assert.equal(loan.paidBack.amount, 0);
  assert.ok(loan.paidBack.reasons.includes('no-confirmed-paying-side-payments'));
  assert.match(quiet.row('heloc'), /aria-label="Last balance \$2,149">\$2,149<\/small>/);
  assert.match(quiet.row('heloc'), /<span class="stack-credit-fig stack-n"><\/span>/);

  // (5) A balance can change neither total: nothing on the head reads a balance, and the head stays what Forecast published.
  assert.doesNotMatch(c.html.split('stack-credit-list')[0], /4,105|2,295|1,901|2,149/);
  assert.equal(c.summary.totals.currentSpent.amount, null, 'a fed card with missing spending still withholds the combined line, whole');
  proveCombinedLineRoster();
}

// The combined line: the fed cards whose spending is observed, the same roster on both sides, no partial total.
function proveCombinedLineRoster() {
  const figure = (amount, trust = 'calculated') => ({ amount, trust, reasons: amount == null ? ['withheld'] : [] });
  const base = { paidBack: figure(0), target: figure(0), targetCovered: { value: false, trust: 'calculated', reasons: [] }, minimum: figure(0),
    minimumPaid: figure(0), minimumCovered: { value: false, trust: 'calculated', reasons: [] }, stillToPayBack: figure(0), paid: figure(0) };
  const fed = (id, spent, repaid, spentTrust) => ({ id, ...base, spent: figure(spent, spentTrust), currentPurchaseRepayment: figure(repaid) });
  const noFeed = id => ({ id, noFeed: true, ...base, spent: figure(null), currentPurchaseRepayment: figure(null), balance: figure(4105, 'estimated') });
  const totals = lines => Cards.creditHeadTotals(lines, []);
  const pair = t => [t.currentSpent.amount, t.currentRepaid.amount];

  assert.deepEqual(pair(totals([fed('a', 100, 60), fed('b', 40, 40)])), [140, 100], 'fed cards only: the plain sums');
  assert.deepEqual(pair(totals([fed('a', 100, 60), noFeed('m'), noFeed('n'), fed('heloc', 999, 999)])), [100, 60],
    'a no-feed card never withholds the line and is not counted; the credit line is outside');
  assert.equal(totals([fed('a', 100, 60), noFeed('m')]).currentSpent.trust, 'calculated');
  assert.equal(totals([fed('a', 100, 60, 'estimated'), noFeed('m')]).currentSpent.trust, 'estimated', 'the weakest existing trust of the counted cards');
  assert.deepEqual(pair(totals([fed('a', 100, null), noFeed('m')])), [null, null], 'a fed card with a withheld figure still withholds both sides: no partial total');
  assert.deepEqual(pair(totals([fed('a', null, 60), noFeed('m')])), [null, null], 'the same on the spent side');
  assert.deepEqual(pair(totals([noFeed('m'), noFeed('n')])), [null, null], 'no eligible card means unpublished, never zero');
  // A balance moves neither total.
  const withBalance = totals([fed('a', 100, 60), { ...noFeed('m'), balance: figure(999999, 'estimated') }]);
  assert.deepEqual(pair(withBalance), [100, 60]);
  assert.equal(withBalance.paidBack.amount, 0, 'the other totals are untouched');
}

module.exports = { proveCreditRowBalanceAndMinimum };
