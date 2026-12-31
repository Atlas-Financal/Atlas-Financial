'use strict';
/* The Credit line of the top card prints the one amount Surplus takes off for Credit (owner decision, 2026-12-29): income less the printed
 * lines is the printed Surplus, to the cent, in the running period, a coming one, a finished one and a saved one (#2806), also beside a card
 * payment no card is known for. A running period that publishes no such amount has a dash there, never the pair. A saved close whose record
 * does not say keeps the pair "paid / total". A finished period whose Surplus is the payday transfer shows what its saved minimums took off
 * (test-finished-page-credit-line.js), and a dash until it is saved, never the pair (3.13). The pair also stays on the Credit card and
 * in the rows under the line, which hold nothing else.
 *
 * The real refresh and the real page, in an invented household (test/lib/refresh-household). `node test/test-credit-line-is-taken-off.js` */
const assert = require('node:assert/strict');
const { amountsBehind, printed: inDollars } = require('./lib/whole-dollars');
const path = require('node:path');
const { H, at, rowsFor, identity } = require('./lib/refresh-household/scenario');
const { loadStackPage } = require('./lib/budget-page-harness');
const driver = require('./lib/refresh-household/driver')(path.join(__dirname, '..'), { identity });
driver.setMap(H.accountMap);

const plain = html => String(html).replace(/<svg.*?<\/svg>/g, '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
// The printed lines: what stands right of the label, before the rows a line opens to.
function printed(html) {
  const out = {};
  for (const part of html.split('data-row="').slice(1)) {
    const key = part.slice(0, part.indexOf('"'));
    if (!['total', 'bills', 'budget', 'mortgage', 'credit', 'savings-item', 'surplus'].includes(key)) continue;
    const head = part.split('<ul class="wf-cards"')[0].split('</li>')[0];
    out[key] = plain(key === 'credit' ? head.split('Credit</span>')[1] : key === 'surplus' ? head.split('</div>')[1] : '<p ' + head.slice(head.indexOf('"') + 1).split('</span>').slice(-2).join('</span>'));
  }
  return out;
}
const cents = text => { const m = /([+\u2212]?)\$([\d,]+(?:\.\d\d)?)/.exec(text || ''); return m ? (m[1] === '\u2212' ? -1 : 1) * Math.round(Number(m[2].replace(/,/g, '')) * 100) : null; };
function check(page, start, name, keepsPair = false) {
  page.selectPeriod(start);
  const html = page.blockHtml('waterfall'), lines = printed(html), view = page.context().recommendation.payPeriodViews.find(v => v.start === start);
  if (!keepsPair) assert.doesNotMatch(lines.credit, / \/ /, name + ': one amount, no pair');
  assert.doesNotMatch(html.split('data-row="credit"')[1].split('<ul class="wf-cards"')[0], /title=|aria-description|<small/, name + ': no words beside it');
  const rows = html.split('data-row="credit"')[1].split('<ul class="wf-cards"')[1].split('</ul>')[0];
  for (const row of rows.match(/<li class="wf-card" data-row="card".*?<\/li>/g) || []) assert.match(plain(row), / (?:\$[\d,.]+|\u2014) \/ (?:\$[\d,.]+|\u2014)$/, name + ': a row is paid / total alone');
  const heading = plain(page.blockHtml('credit').split('data-stack-credit-total')[1].split('stack-credit-go')[0]);
  if (view.timelineRole !== 'future') assert.match(heading, / \/ /, name + ': the pair stays on the Credit card');
  return { lines, view, heading };
}
function adds(page, start, name) {
  const { lines, view } = check(page, start, name);
  // The page prints whole dollars (Dale, 2026-12-29). The amounts behind the lines, each checked against its print, add up to the cent.
  const behind = amountsBehind(page.blockHtml('waterfall').replace(/<ul class="wf-cards"[\s\S]*?<\/ul>/g, ''), view), exact = {};
  for (const [key, text] of Object.entries(lines)) { const source = Object.keys(behind).find(name => page.blockHtml('waterfall').split('data-row="' + key + '"')[1]?.split('data-row=')[0].includes('data-source="' + name + '"')); if (source && cents(text) !== null) exact[key] = Math.round(behind[source] * 100); }
  const taken = ['bills', 'budget', 'mortgage', 'credit', 'savings-item'].map(key => exact[key] || 0);
  assert.notEqual(cents(lines.credit), null, name + ': the line has its amount');
  assert.equal(exact.total - taken.reduce((a, b) => a + b, 0), exact.surplus, name + ': ' + JSON.stringify(lines));
  return { lines, view };
}

(async () => {
  await driver.ready;
  const row = (acct, date, amount, payee, cat, notes) => ({ acct, date, cents: amount, payee, cat, notes, from: at(date, 5) });
  const bought = [row('travelvisa', '2026-10-04', 21345, 'Invented Grocer', 'Groceries'), row('travelvisa', '2026-10-05', 9900, 'Invented Trips', 'Travel'),
    row('chequing-a', '2026-10-06', 10000, 'QZ201 TFR-TO C/C', 'Transfer', 'card payment: Travel Visa'), row('travelvisa', '2026-10-06', -10000, 'PAYMENT - THANK YOU', 'Transfer')];
  const unnamed = row('chequing-a', '2026-10-06', 6300, 'QZ202 TFR-TO C/C', 'Transfer');
  const sweep = [row('chequing-a', '2026-10-16', 30000, 'SV301 TFR-TO INVENTED-SAV', 'Transfer'), row('savings', '2026-10-16', -30000, 'SV301 TFR-FR INVENTED-BILLS', 'Transfer')];
  const pages = async (more, days, capture, own = bought) => {
    const session = driver.session(), rows = rowsFor({ rows: () => [...own, ...more] });
    let data;
    for (const day of ['2026-10-02', ...days]) ({ data } = await session.refresh(H.canonical(), H.iso(at(day, 12)), H.snapshot(rows, at(day, 12) - 600000), 'ok', capture === true));
    assert.equal(data.liveOverlay.applied, true);
    return loadStackPage({ data, periods: [] });
  };
  const RUN = '2026-10-02', NEXT = '2026-10-16';

  const running = await pages([], ['2026-10-07']);
  const now = adds(running, RUN, 'running');
  assert.notEqual(cents(now.lines.credit), 10000);
  adds(running, NEXT, 'coming');
  const doubt = adds(await pages([unnamed], ['2026-10-07']), RUN, 'a card payment without a card');
  assert.equal(doubt.view.stackSummary.surplus.unassignedPayments, 63);
  console.log('PASS income less the lines is the Surplus');

  adds(await pages([], ['2026-10-07', '2026-10-20']), RUN, 'finished');
  const swept = check(await pages(sweep, ['2026-10-07', '2026-10-20']), RUN, 'finished with its transfer', true);
  assert.equal(swept.view.stackSummary.surplus.basis, 'posted-payday-transfer');
  assert.equal(swept.view.capturedClose, undefined, 'not saved yet');
  assert.equal(swept.lines.credit, '\u2014', 'not saved yet: a dash, never the pair');
  assert.match(swept.heading, /\$[\d,.]+ \/ \$[\d,.]+/, 'the pair stays on the Credit card: ' + swept.heading);
  console.log('PASS finished periods');

  // Saved: the same amount as before the save, from the record's own minimums and what the cards were paid beyond them. By hand: minimums of 25, 20
  // and 15 are 60. Bought 312.45 on a card without a minimum in the period, and sent to it 100; 313, so 0.55 too much; 100, and 63 to no card known.
  // Read on the period's last day too: a period nobody read then waits for five more days of the bank (#2781).
  const DAYS = ['2026-10-07', '2026-10-15', '2026-10-20'], to = (date, sum, ref) => [row('chequing-a', date, sum, ref + ' TFR-TO C/C', 'Transfer', 'card payment: Triangle Mastercard'), row('triangle', date, -sum, 'PAYMENT - THANK YOU', 'Transfer')];
  const other = [row('triangle', '2026-10-04', 21345, 'Invented Grocer', 'Groceries'), row('triangle', '2026-10-05', 9900, 'Invented Trips', 'Travel'), ...to('2026-10-06', 10000, 'QZ204')];
  assert.equal(adds(await pages([], ['2026-10-07', '2026-10-20'], true, other), RUN, 'not read at its end').view.capturedClose, undefined, 'not saved yet');
  let saved;
  for (const [name, rows, byHand] of [['saved', [], 60], ['saved, more sent than bought', to('2026-10-07', 21300, 'QZ205'), 60.55], ['saved, a payment without a card', [unnamed], 123]]) {
    const before = adds(await pages(rows, DAYS, false, other), RUN, name + ', before it'), page = await pages(rows, DAYS, true, other), after = adds(page, RUN, name);
    assert.equal(after.view.capturedClose.source, 'period-history');
    assert.deepEqual([after.lines.credit, after.lines.surplus], [before.lines.credit, before.lines.surplus], name + ': as before the save');
    assert.equal(after.view.stackSummary.surplusCredit.amount, byHand, name + ': by hand');
    saved ||= page;
  }
  // Paid 100 to the card with the minimum of 25, for the 312.45 bought on it: the 25 repay purchases the Budget has, so 35 come off, not 60. The
  // record has the minimums in full; 35 is what its other lines leave of its Surplus: 2,400 - 155 - 1,300 - 312.45 - 597.55.
  const before = adds(await pages([], DAYS), RUN, 'a minimum that repaid purchases, before the save'), coveredPage = await pages([], DAYS, true);
  const covered = adds(coveredPage, RUN, 'saved, a minimum that repaid purchases');
  assert.deepEqual([covered.lines.credit, covered.view.stackSummary.surplusCredit.amount, covered.lines.surplus], [before.lines.credit, 35, before.lines.surplus]);
  const lineOf = async (page, edit) => {
    const data = structuredClone(page.context().data), close = data.periodHistory.find(item => item.content.kind === 'closing' && item.content.period.start === RUN).content.publication;
    edit(close, close.predictedEndingBalanceTerms);
    const own = await loadStackPage({ data, periods: [] });
    own.selectPeriod(RUN);
    return printed(own.blockHtml('waterfall')).credit;
  };
  // A line that is missing, or wrong in one of the places the record has it: the pair, as before. So is one whose rest cannot be Credit.
  for (const page of [saved, coveredPage]) for (const [name, edit] of [
    ['no terms', close => { delete close.predictedEndingBalanceTerms; }], ['terms that do not close', (_, terms) => { terms.closes = false; }],
    ['no other income', close => { delete close.otherIncome; }], ['savings items, which have no line here', (_, terms) => { terms.savingsItemSpending = 10; }],
    ['another Surplus', close => { close.closeStackSurplus.amount += 10; }], ['another Budget', close => { close.budgetHold += 10; }], ['another Budget in the terms', (_, terms) => { terms.householdBudgetHold += 10; }],
    ['other bills in the terms', (_, terms) => { terms.assignedBills += 10; }], ['another income', close => { close.incomeTotal += 10; }], ['another income in the terms', (_, terms) => { terms.periodIncome += 10; }],
    ['another Budget in both places, by more than the minimums', (close, terms) => { close.budgetHold += 100; terms.householdBudgetHold += 100; }],
    ['less Budget in both places', (close, terms) => { close.budgetHold -= 100; terms.householdBudgetHold -= 100; }]]) {
    assert.match(await lineOf(page, edit), / \/ /, name);
  }
  // What stays unseen: the same small mistake in both places. It stands in Credit, inside the bounds, and the lines still add up.
  assert.equal(await lineOf(coveredPage, (close, terms) => { close.budgetHold += 10; terms.householdBudgetHold += 10; }), '$25');
  // Its bills cannot be told apart: one line for all of them, the card minimums in it, and no Credit line beside it.
  for (const edit of [close => { close.bills = close.bills.filter(bill => bill.id !== 'tdcc-min'); }, close => { close.periodBillLoad += 10; }]) assert.equal(await lineOf(saved, edit), undefined);
  console.log('PASS saved periods');

  // Withheld while running: a dash although the pair is known. A saved close without the amount: the pair, a dash for a side not known.
  const view = structuredClone(now.view), line = v => printed(running.sandbox.StackWaterfall.html({ data: { debts: [] }, recommendation: { payPeriodViews: [v] }, selectedPeriodKey: v.start }, {})).credit;
  assert.ok(view.stackSummary.credit.totals.rowTotals.total > 0);
  view.stackSummary.surplus = { amount: null, terms: null, trust: 'unavailable', projected: false };
  assert.match(line(view), /\u2014$/);
  view.capturedClose = { source: 'period-history' };
  view.stackSummary.credit.totals.rowTotals = { paid: 100, total: 312.45 };
  assert.equal(line(view), `$100 / ${inDollars(312.45)}`);
  view.stackSummary.credit.totals.rowTotals = { paid: null, total: 312.45 };
  assert.equal(line(view), `\u2014 / ${inDollars(312.45)}`);
  delete view.stackSummary.credit;
  assert.match(line(view), /\u2014$/);
  console.log('PASS a dash while running, the pair in a saved period');
})().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => driver.close());
