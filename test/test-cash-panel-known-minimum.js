'use strict';
/* The cash panel behind the (i) button keeps the bills and minimums it knows when only the everyday account's balance is a day behind (#2609).
 * Invented household only, served through the real page. By hand: one card minimum of 25 is due and nothing of it is paid, so 25 is
 * required, whatever the everyday balance is. Surplus is 1,000 - 150 Budget = 850 (the 80 bought and the 25 are inside the Budget).
 * What is not known stays a dash: the cash itself, every case in which the Bills balance is the one behind, and a minimum with no
 * amount (Forecast's total then leaves it out, so it reads 0 or too low).
 * The panel carries no confirmation wording in any state (Amendment 3.3; the owner, December 27, 2026, #821 comment 8130660746).
 * `node test/test-cash-panel-known-minimum.js` */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
process.env.REFRESH_HOUSEHOLD_START = '2026-12-18';
const F = require('../public/forecast');
const Live = require('../scripts/live-plan');
const { world } = require('./fixtures/card-coverage-aggregate-world');
const { withSimulatorCardEvidence } = require('./lib/invented-card-evidence');
const { loadStackPage, stripMarkup } = require('./lib/budget-page-harness');

let checks = 0, failures = 0;
const check = (name, got, want) => {
  checks++;
  try { assert.deepEqual(got, want); console.log('  PASS  ' + name); } catch {
    failures++; console.log('  FAIL  ' + name + '\n        got  ' + JSON.stringify(got) + '\n        want ' + JSON.stringify(want));
  }
};
const CONFIRMING = /confirm/i;
// The panel the button opens, read block by block: what stands in its heading line, and what stands under it when it is opened.
function panelOf(page) {
  const root = page.document.getElementById('stack-root');
  const id = /aria-controls="([^"]+)"/.exec(root.querySelector('[data-stack-cash-info]').innerHTML)[1];
  const html = root.querySelector('#' + id).innerHTML;
  assert.doesNotMatch(stripMarkup(html), CONFIRMING, 'the whole panel');
  return Object.fromEntries(['Money available', 'Bills & required minimums'].map(title => {
    const block = html.split('data-payday-breakdown="' + title.replace('&', '&amp;') + '"')[1].split('</details>')[0];
    const [, summary, detail] = /<summary><h3>[^<]*<\/h3>([\s\S]*?)<\/summary>([\s\S]*)$/.exec(block);
    return [title, [stripMarkup(summary), stripMarkup(detail)]];
  }));
}
const behind = index => w => { const a = w.payload.accounts[index]; a.updated_at = a.balance_last_update = '2026-09-19T17:00:00Z'; };
async function read(edit = () => {}, minimum) {
  const x = world([['card', 80, '2026-09-19', 'purchase']], { edit });
  const data = Live.fromObservation(x).data;
  withSimulatorCardEvidence(data, F);
  if (minimum !== undefined) data.plan.obligations[0].amount = minimum;
  const page = await loadStackPage({ data, periods: { monthly: [] } });
  assert.equal(page.status(), 'rendered');
  const view = page.context().recommendation.payPeriodViews.find(row => row.timelineRole === 'current');
  return { ...panelOf(page), surplus: view.stackSummary.surplus.amount };
}
const NONE = ['Unavailable', 'Money available: unavailable.'], DASH = ['—', 'Bills & required minimums: unavailable.'];
const BILLS = 0, EVERYDAY = 1;

(async () => {
  // Every state at once: no text this panel can print (the shell up to its two blocks) speaks of confirming. A payday before the bank sync is played in
  // ledger-simulator/payday-previous-day-budget.js.
  const source = fs.readFileSync(path.join(__dirname, '../public/stack-boot.js'), 'utf8');
  const start = source.indexOf('function paydayInstructionShellHtml('), end = source.indexOf('if (onlyMoneyAndBills) {', start);
  const printed = source.slice(start, end).split('\n').filter(line => !line.trim().startsWith('//')).join('\n');
  check('no text of the panel speaks of confirming', [start > 0 && end > start, printed.match(CONFIRMING)], [true, null]);

  const today = await read();
  check('control, both balances read today', today, { 'Money available': ['$500.00', ''], 'Bills & required minimums': ['$25.00', ''], surplus: 850 });

  const lag = await read(behind(EVERYDAY));
  check('the everyday balance a day behind: the 25 stands, the cash is not known',
    lag, { 'Money available': NONE, 'Bills & required minimums': ['$25.00', ''], surplus: 850 });
  const short = await read(w => { w.payload.accounts[BILLS].balance = 10; behind(EVERYDAY)(w); });
  check('the same with 10 in Bills beside the 80 on the card', short['Bills & required minimums'], ['$25.00', '']);

  check('the Bills balance a day behind: as before', await read(behind(BILLS)),
    { 'Money available': NONE, 'Bills & required minimums': DASH, surplus: 850 });
  check('a minimum of unknown amount is never $0', (await read(behind(EVERYDAY), null))['Bills & required minimums'], DASH);
  check('a minimum of 0 is $0, with nothing to fund', (await read(behind(EVERYDAY), 0))['Bills & required minimums'], ['$0.00', '']);

  // Through the real refresh: the last day of a period and the payday after it. The amount is the one the panel prints with every balance read.
  const { H, at, rowsFor, identity } = require('./lib/refresh-household/scenario');
  require('../scripts/scoped-card-admission');
  const driver = require('./lib/refresh-household/driver')(path.join(__dirname, '..'), { identity });
  driver.setMap(H.accountMap);
  await driver.ready;
  await driver.session().refresh(H.canonical(), H.iso(at('2026-12-31', 12)), H.snapshot(rowsFor({ rows: () => [] }), at('2026-12-31', 11))); // warms the worker
  for (const [day, before] of [['2026-12-31', '2026-12-30'], ['2027-01-01', '2026-12-31']]) {
    const serve = async lagging => {
      const payload = H.snapshot(rowsFor({ rows: () => [] }), at(day, 11));
      const account = payload.accounts.find(row => row.id === H.ACCT['chequing-b']);
      if (lagging) account.balance_last_update = account.last_fetch = account.plaid_last_successful_update = H.iso(at(before, 11));
      const { data } = await driver.session().refresh(H.canonical(), H.iso(at(day, 12)), payload);
      return panelOf(await loadStackPage({ data }))['Bills & required minimums'];
    };
    const [full] = await serve(false);
    assert.match(full, /^\$[\d,]+\.\d\d$/, day + ': the control prints an amount');
    check(day + ', the everyday balance from the day before', await serve(true), [full, '']);
  }
  console.log(failures ? `\n${failures} of ${checks} FAILED` : `\nAll ${checks} checks passed`);
  process.exit(failures ? 1 : 0);
})().catch(error => { console.error(error); process.exit(1); });
