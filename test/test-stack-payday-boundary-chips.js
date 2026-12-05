'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const F = require('../public/forecast');
const History = require('../scripts/private-period-history');
const Pg = require('../scripts/private-period-history-postgres');
const Live = require('../scripts/live-plan');
const H = require('./acceptance/harness');
const { loadStackPage } = require('./lib/budget-page-harness');

const CLOSING = '2026-10-09', LAST_DAY = '2026-10-22', NEW = '2026-10-23';
const BEFORE = '2026-10-23T06:59:59Z', MIDNIGHT = '2026-10-23T07:00:00Z';
const RELOAD = '2026-10-23T07:01:00Z';
const INCOME = 1400, CLOSE = 87.65;
const BEFORE_SURPLUS = 1000; // 1400 income - (300 groceries + 100 restaurants)
const AFTER_SURPLUS = 950;  // 1400 income - (350 groceries + 100 restaurants)

const archive = [
  ['2026-07-17', '2026-07-30', '2026-07-27T18:00:00Z', 712.30],
  ['2026-07-31', '2026-08-13', '2026-08-10T18:00:00Z', 615.75],
  ['2026-08-14', '2026-08-27', '2026-08-24T18:00:00Z', 521.20],
  ['2026-08-28', '2026-09-10', '2026-09-07T18:00:00Z', 412.35],
  ['2026-09-11', '2026-09-24', '2026-09-21T18:00:00Z', 308.90],
  ['2026-09-25', '2026-10-08', '2026-10-05T18:00:00Z', 234.56],
].map(([start, end, capturedAt, amount]) => ({
  schema: 'atlas-private-period-history-projection/v1', capturedAt,
  content: { kind: 'first-observed', period: { start, end, timezone: 'America/Vancouver' },
    publication: { balanceAfterDeductions: amount, balanceAfterDeductionsTrust: 'calculated' } },
}));

function reading(instant, { day, groceries = 300, payOnTime = false, earlyAmount = 0,
  includeSweep = false, sweepInBalance = includeSweep } = {}) {
  const w = H.baseWorld(day);
  const pay = (date, amount) => H.lm({ date, amount: -amount, account: 'chequing-a',
    category: 'Payroll', payee: 'Invented employer' });
  w.budget[0].plannedPayday = groceries;
  w.transactions = [pay(CLOSING, INCOME)];
  if (payOnTime) w.transactions.push(pay(NEW, INCOME));
  if (earlyAmount) w.transactions.push(pay(LAST_DAY, earlyAmount));
  if (includeSweep) {
    // Same explicit reference and posted date, opposite direction and sides.
    w.transactions.push(
      H.lm({ date: NEW, amount: CLOSE, account: 'chequing-a', category: 'Transfer', payee: 'AB987 TFR-TO ACCT' }),
      H.lm({ date: NEW, amount: -CLOSE, account: 'savings', category: 'Transfer', payee: 'AB987 TFR-FR ACCT' }));
  }
  w.accounts.find(a => a.id === 'chequing-a').value += (payOnTime ? INCOME : earlyAmount) - (sweepInBalance ? CLOSE : 0);
  w.accounts.find(a => a.id === 'savings').value += sweepInBalance ? CLOSE : 0;
  H.productionOpening(w);
  const payload = H.rawPayload(w);
  payload.fetchedAt = instant;
  for (const account of payload.plaid_accounts) account.balance_last_update = instant;
  return { payload, data: H.canonicalOf(w, H.planOf(w)), accountMap: H.accountMapOf(w), identity: H.identityOf(w), periods: [] };
}

function documentOf(input, history = archive) {
  const { data } = Live.fromObservation(input);
  assert.equal(data.liveOverlay.applied, true, 'provider evidence reached the ordinary refresh path');
  assert.equal(data.meta.asOf, input.payload.transactionWindow.endDate, 'accepted refresh reached its intended household date');
  return { ...data, periodHistory: history };
}

const chipSource = path.join(__dirname, '../public/stack-shell.js');
async function render(data, dashAt) {
  const read = fs.readFileSync;
  if (dashAt) {
    fs.readFileSync = function (file, encoding, ...rest) {
      const raw = read.call(this, file, encoding, ...rest);
      if (file !== chipSource) return raw;
      const from = 'const value = amount == null\n';
      assert.equal(raw.split(from).length, 2, 'dash mutant must replace exactly one real shell formatting branch');
      return raw.replace(from, `const value = key === ${JSON.stringify(dashAt)} || amount == null\n`);
    };
  }
  try {
    const page = await loadStackPage({ data });
    assert.equal(page.status(), 'rendered', 'real Stack shell and renderer mounted');
    return page;
  } finally {
    fs.readFileSync = read;
  }
}

const money = (n, cents = 0) => '+$' + n.toLocaleString('en-CA', { minimumFractionDigits: cents, maximumFractionDigits: cents });
function renderedChips(page) {
  const all = new Map();
  const buttons = /<button\b([^>]*? data-stack-period="([\d-]+)"[^>]*)>([\s\S]*?)<\/button>/g;
  for (const [, attrs, day, html] of page.blockHtml('timeline').matchAll(buttons)) {
    assert.ok(!all.has(day), 'one rendered chip per period');
    const cells = [...html.matchAll(/<span\b[^>]*\bdata-stack-chip-amount\b[^>]*>([^<]*)<\/span>/g)];
    assert.equal(cells.length, 1, `${day}: one visible amount cell`);
    all.set(day, { amount: cells[0][1].trim(), current: attrs.includes(' aria-current="date"') });
  }
  assert.ok(all.size > 0, 'timeline rendered chips, not an empty scan');
  return all;
}

function assertKnownChips(page, current, expected) {
  const chips = renderedChips(page);
  assert.deepEqual([...chips].filter(([, chip]) => chip.current).map(([day]) => day), [current],
    'only the independently dated current period is marked current');
  const pastAndCurrent = [...chips.keys()].filter(day => day <= current);
  assert.deepEqual(pastAndCurrent, [...expected.keys()], 'every known past or current period has a real chip');
  for (const [day, value] of expected) {
    assert.equal(chips.get(day).amount, value, `${day}: chip must keep its amount, never a dash or blank`);
  }
}

function pastExpected(oldest) {
  return new Map(archive.filter(record => record.content.period.start >= oldest)
    .map(record => [record.content.period.start, money(record.content.publication.balanceAfterDeductions, 2)]));
}

function closeRecord() {
  const posted = reading(MIDNIGHT, { day: NEW, payOnTime: true, includeSweep: true });
  const closed = History.captureClosing(posted, { now: () => new Date(MIDNIGHT) });
  assert.equal(closed.content.period.start, CLOSING, 'archive captured the period that just ended');
  assert.equal(closed.content.period.end, LAST_DAY);
  const projection = Pg.project(closed);
  assert.equal(projection.content.publication.paydayTransferDate, NEW);
  assert.equal(projection.content.publication.balanceAfterDeductions, CLOSE, 'saved close equals the one separately proved transfer');
  return projection;
}

function reloadWithClose() {
  const input = reading(RELOAD, { day: NEW, payOnTime: true, sweepInBalance: true, groceries: 350 });
  assert.equal(input.payload.transactions.length, 2, 'reload has payroll evidence but no transfer rows to reconstruct the close');
  return documentOf(input, [...archive, closeRecord()]);
}

test('midnight recognizes posted payroll once; the archived close and all known period chips stay visible', async () => {
  assert.equal(F.financialDate(BEFORE), LAST_DAY);
  assert.equal(F.financialDate(MIDNIGHT), NEW);
  const before = await render(documentOf(reading(BEFORE, { day: LAST_DAY })));
  assert.equal(before.selectedKey(), CLOSING);
  assertKnownChips(before, CLOSING, pastExpected('2026-07-17').set(CLOSING, money(BEFORE_SURPLUS)));

  const midnight = await render(documentOf(reading(MIDNIGHT, { day: NEW, payOnTime: true, includeSweep: true })));
  assert.equal(midnight.selectedKey(), NEW, 'the new period is selected on the first midnight refresh');
  assertKnownChips(midnight, NEW, pastExpected('2026-07-31').set(CLOSING, money(CLOSE, 2)).set(NEW, money(BEFORE_SURPLUS)));

  const reloaded = await render(reloadWithClose());
  assert.equal(reloaded.selectedKey(), NEW, 'ordinary reload still selects the new pay period');
  assertKnownChips(reloaded, NEW, pastExpected('2026-07-31').set(CLOSING, money(CLOSE, 2)).set(NEW, money(AFTER_SURPLUS)));
  for (const page of [midnight, reloaded]) {
    const current = page.context().recommendation.payPeriodViews.find(period => period.start === NEW);
    const receipts = current.income.filter(row => row.id === 'payroll');
    assert.equal(receipts.length, 1);
    assert.equal(receipts[0].date, NEW);
    assert.equal(receipts[0].amount, INCOME);
    assert.equal(receipts[0].status, 'received', 'scheduled payroll alone does not qualify as received');
    assert.equal(current.stackSummary.income.total.amount, INCOME);
    const total = page.blockHtml('waterfall').match(/data-row="total">([\s\S]*?)<\/li>/)?.[1];
    assert.match(total || '', /data-source="stackSummary\.income\.total\.amount">\$1,400<\/span>/);
  }
  assert.equal(reloaded.selectPeriod(CLOSING), CLOSING);
  const past = reloaded.context().recommendation.payPeriodViews.find(period => period.start === CLOSING);
  assert.equal(past.capturedClose.source, 'period-history', 'selection reads the archived close, not the new forecast');
  assert.match(reloaded.blockHtml('waterfall'), /data-source="stackSummary\.surplus\.amount">\+\$87\.65<\/span>/);
  // Do not disconnect the dash for a genuinely unknown past period.
  const unknownData = reloadWithClose();
  unknownData.periodHistory = unknownData.periodHistory.filter(record => record.content.period.start !== '2026-08-14');
  const unknown = await render(unknownData);
  assert.equal(renderedChips(unknown).get('2026-08-14').amount, '—', 'no archived figure and no historical evidence stays unknown');
});

test('turning any past or current chip into a dash fails the same printed-amount assertion', async () => {
  const data = reloadWithClose();
  const expected = pastExpected('2026-07-31').set(CLOSING, money(CLOSE, 2)).set(NEW, money(AFTER_SURPLUS));
  for (const day of [CLOSING, NEW]) {
    const mutant = await render(data, day);
    assert.throws(() => assertKnownChips(mutant, NEW, expected),
      { code: 'ERR_ASSERTION', message: new RegExp(day + ': chip must keep its amount') });
  }
});

// Explicit pre-fix target; ordinary CI still requires the on-time boundary and both renderer mutants.
// Run with --pending-1713 on the #1713 production branch to prove both known reproduction cases.
for (const [label, amount] of [['one-day-early payroll', INCOME], ['extra employer deposit', 125]]) {
  test(`#1713: ${label} never blanks known past and current chips`,
    { skip: !process.argv.includes('--pending-1713') && 'Known production gap #1713; rerun with --pending-1713' }, async () => {
      const page = await render(documentOf(reading(BEFORE, { day: LAST_DAY, earlyAmount: amount })));
      const chips = renderedChips(page);
      const known = pastExpected('2026-07-17');
      const current = chips.get(CLOSING);
      assert.ok(current?.current, 'same pay period remains current before midnight');
      assert.match(current.amount, /^[+−-]?\$[\d,]+(?:\.\d\d)?$/, 'current chip cannot blank while a posted early or extra deposit is resolved');
      for (const [day, value] of known) {
        assert.equal(chips.get(day)?.amount, value, `${day}: an unresolved employer receipt cannot rewrite saved history`);
      }
    });
}
