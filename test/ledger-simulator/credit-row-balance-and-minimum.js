'use strict';

const assert = require('node:assert/strict');
const { loadStackPage } = require('../lib/budget-page-harness');
const { date, world } = require('./household');
const { observation } = require('./replay');
const Cards = require('../../public/forecast-card-period');

// C8 and 3.6, H8: the current pair is paid / max(spending, minimum).
const SEED = 73, DAY = 9;

async function credit() {
  const input = world(SEED, DAY, []);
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

  // (1) A fed card with observed spending: name, its published balance beneath, and the C8 pair on the right.
  for (const id of ['travelvisa', 'cashback']) {
    const line = c.line(id), row = c.row(id);
    assert.ok(line.spent.amount > 0, id + ' has observed spending');
    assert.equal(balanceOf(id)[2], money(line.balance.amount), id + ': the balance beneath the name is the published balance');
    assert.ok(row.indexOf('<b>') < row.indexOf('stack-credit-bal') && row.indexOf('stack-credit-bal') < row.indexOf('stack-credit-fig'), id + ': name, then balance, then the right side');
    // Derivation (D70 3c, 3.8): 211c/212c purchases are below the 3,437c/1,103c minimums, so the larger of the two is the minimum. By hand the
    // pairs are $0 / $34.37 and $0 / $11.03: since 641a0317c a row figure with cents prints them (3.8: "as the head and the dropdown do"), where the
    // old expectation rounded to $34 and $11. The first figure of a card with no payment is a whole $0.
    const total = Math.max(line.spent.amount, line.minimum.amount ?? 0), shown = Number.isInteger(total) ? money(total) : '$' + total.toFixed(2);
    assert.match(c.plain(row), new RegExp(`\\$0 / ${shown.replace('$', '\\$').replace('.', '\\.')}$`), id + ': the pair is paid / total');
    // Derivation (D70 3c, B5): the spoken Total names the same larger-of figure as the visible second side.
    assert.ok(row.includes('aria-label="Total ' + shown + '"'), id + ': the total side has a spoken name');
    assert.doesNotMatch(row, /Minimum/, id + ': a card with spending prints no minimum');
  }

  // C8 and 3.6: no activity or minimum contributes zero on each side.
  const mbna = c.row('mbna');
  assert.equal(c.line('mbna').noFeed, true, 'the publication marks the hand-entered card');
  assert.equal(balanceOf('mbna')[2], '$4,105');
  // Derivation (3.6, D70 3c): the no-feed activity fallback uses the paid / total pair without a dash or a Minimum label.
  assert.doesNotMatch(mbna, /stack-credit-dash|Minimum/);
  // Derivation (3.6): there is neither known in-period payment nor an applicable MBNA minimum, so both sides print zero.
  assert.match(c.plain(mbna), /\$0 \/ \$0$/);
  // Derivation (D70 3c, B5): the spoken Total must also give the zero shown on the right.
  assert.match(mbna, /aria-label="Total \$0"/);
  const triangle = c.row('triangle');
  assert.equal(c.line('triangle').noFeed, true);
  // Replay supplied a known-zero roster balance (3.1). C8 keeps that balance separate.
  // Derivation (AMENDMENTS-EXPORT.md:9): replay seeded this roster balance at zero; it is a known amount.
  assert.equal(c.line('triangle').balance.amount, 0);
  // Derivation (3.6, D70 3c): the known zero gets its own last-balance line, separate from the activity pair.
  assert.equal(balanceOf('triangle')[2], '$0');
  // Derivation (3.6): the activity display has no dash for this inactive no-feed row.
  assert.doesNotMatch(triangle, /stack-credit-dash/);
  // Derivation (3.6): no activity or applicable minimum means the visible pair is $0 / $0.
  assert.match(c.plain(triangle), /\$0 \/ \$0$/);
  // 3.6: unknown activity displays zero without changing the underlying publication.
  const tdcc = c.row('tdcc');
  assert.equal(c.line('tdcc').noFeed, undefined);
  // Derivation (3.6, lines 286 and 298): missing fed activity prints the zero pair while Forecast keeps its evidence state.
  assert.match(c.plain(tdcc), /\$0 \/ \$0$/, 'unknown activity has a zero display pair');

  // C8, H17: the line's balance is separate from its supported minimum.
  const heloc = c.row('heloc');
  // Derivation (AMENDMENTS-EXPORT.md:9 and 286, D70 3c): the fixture reports a supported line balance of $2,148.69, separate from the $80.90 minimum.
  assert.equal(balanceOf('heloc')[2], money(c.line('heloc').balance.amount));
  // By hand: no payment known, the $80.90 minimum is the total; the row prints its cents (3.8, 641a0317c), so $0 / $80.90, not the old rounded $81.
  assert.match(c.plain(heloc), /\$0 \/ \$80\.90$/);

  // (5) A balance can change neither total: nothing on the head reads a balance, and the head stays what Forecast published.
  assert.doesNotMatch(c.html.split('stack-credit-list')[0], /4,105|2,295|1,901/);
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
