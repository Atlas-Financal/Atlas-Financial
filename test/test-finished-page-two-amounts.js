'use strict';
/* Two wrong amounts on the page of a finished and saved pay period (invented figures only):
 *   Fault A (Other spending): Person one allowance (plan 120) has 200 of Shopping purchases counted in it
 *     (#1760, alsoCounted); 90 more are plain Shopping; 160 are Other spending. Running: Person one 200,
 *     Other spending 250. Finished and saved: saved shopping row has spent 290, hold 90; page must still
 *     show Person one 200, Other spending 250, and a Budget heading "spent / budget" equal to the row sum
 *     ($450 / $400), never Other spending $450 and never a dash.
 *   Fault B (Unknown card): Two outgoing e-transfers to a person (30 and 70) leave Savings
 *     (accountRole 'household-reserve', outgoingETransferIdentity true, eTransferDescriptor true, no card note,
 *     no card identity). Running: not in Credit. Finished and saved: must not appear under "Unknown card"
 *     and Credit heading must show $0 paid back, never $100.
 * Real refresh, save, and Stack page publication via test/lib/refresh-household/driver.js. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { H, at, rowsFor, identity } = require('./lib/refresh-household/scenario');
require('../scripts/scoped-card-admission');
const savedEnv = { RENDER: process.env.RENDER, RENDER_GIT_COMMIT: process.env.RENDER_GIT_COMMIT };
const driver = require('./lib/refresh-household/driver')(path.join(__dirname, '..'), { identity });
if (savedEnv.RENDER) process.env.RENDER = savedEnv.RENDER;
if (savedEnv.RENDER_GIT_COMMIT) process.env.RENDER_GIT_COMMIT = savedEnv.RENDER_GIT_COMMIT;
const origExists = fs.existsSync;
const periodsPath = path.resolve(__dirname, '..', 'public', 'periods.json');
fs.existsSync = f => (typeof f === 'string' && path.resolve(f) === periodsPath ? true : origExists.call(fs, f));
const { loadStackPage, stripMarkup } = require('./lib/budget-page-harness');

driver.setMap(H.accountMap);

const P = { start: '2026-09-18', end: '2026-10-01' };
const text = html => stripMarkup(String(html || '')).replace(/\s+/g, ' ').trim();
const row = (acct, date, cents, more = {}) => ({ acct, date, cents, from: at(date, 8), ...more });

function makeCanonical() {
  const data = H.canonical();
  data.plan.obligations = data.plan.obligations.filter(o => o.debtId === 'mortgage');
  data.plan.budget.categories = [
    { id: 'groceries', label: 'Groceries', class: 'essential', plannedPayday: 180, confidence: 'confirmed', from: ['Groceries'] },
    { id: 'dale-guilt-free', label: 'Dale guilt-free spending', class: 'discretionary', plannedPayday: 120, confidence: 'confirmed', from: ['Dale'] },
    { id: 'shopping', label: 'Shopping', class: 'discretionary', from: ['Shopping'] },
    { id: 'other-spend', label: 'Other spend', class: 'discretionary', plannedPayday: 100, targetEffectiveFrom: '2026-09-01', confidence: 'confirmed', from: ['Uncategorized', 'Misc'] },
  ];
  return data;
}

function makeSnapshot(rows, syncMs) {
  const snap = H.snapshot(rows, syncMs);
  snap.categories = snap.categories.concat([
    { id: 520, name: 'Shopping', is_income: false, exclude_from_totals: false },
    { id: 521, name: 'Payment', is_income: false, exclude_from_totals: true },
  ]);
  snap.tags = snap.tags.concat([{ id: 803, name: 'Dale' }]);
  for (const t of snap.transactions) {
    const src = rows.find(r => r.id === t.id);
    if (src?.catId != null) t.category_id = src.catId;
    if (src?.tagIds) t.tag_ids = src.tagIds;
  }
  return snap;
}

async function runScenario(extraRows) {
  const allRows = rowsFor({
    drop: e => e.kind === 'cardpay',
    rows: () => extraRows,
  });
  const session = driver.session();
  const read = async (day, hour, save) => {
    const ms = at(day, hour);
    const { data } = await session.refresh(makeCanonical(), H.iso(ms), makeSnapshot(allRows, ms - 60000), 'ok', save);
    const page = await loadStackPage({ data, periods: [] });
    page.selectPeriod(P.start);
    const ctx = page.context();
    const view = ctx.recommendation.payPeriodViews.find(v => v.start === P.start);
    const budgetHtml = page.blockHtml('cards').split('data-stack-card="budget"')[1].split('</details>')[0];
    const budgetHead = text(budgetHtml.split('</summary>')[0].match(/class="sc-f[^"]*">([\s\S]*?)<\/span>/)?.[1] || '');
    const budgetRows = [...budgetHtml.matchAll(/<li class="sc-row[\s\S]*?<\/li>/g)].map(m => text(m[0]));
    const creditHtml = page.blockHtml('credit');
    const creditHead = text((creditHtml.split('class="stack-credit-sr">paid back / spent this pay period</span>')[1] || '').split('<span class="stack-credit-go">')[0] || '');
    return { data, view, page, budgetHtml, budgetHead, budgetRows, creditHtml, creditHead, session };
  };
  const running = await read('2026-09-28', 12, false);
  // The bank is read on payday, so the period's end is seen and it can be saved (#2841).
  await read('2026-10-02', 12, true);
  const finished = await read('2026-10-05', 12, true);
  return { running, finished, session };
}

function rowAmount(rows, label) {
  const hit = rows.find(r => r.startsWith(label + ' '));
  return hit ? hit.slice(label.length + 1) : null;
}

const tests = [
  ['Fault A: finished saved period Other spending and Budget heading', async () => {
    const { running, finished, session } = await runScenario([
      row('chequing-b', '2026-09-21', 20000, { catId: 520, tagIds: [803], payee: 'Invented Shop One' }),
      row('chequing-b', '2026-09-24', 9000, { catId: 520, payee: 'Invented Shop Two' }),
      row('chequing-b', '2026-09-23', 16000, { cat: 'Uncategorized', payee: 'Invented Misc' }),
    ]);

    assert.equal(!!running.view.capturedClose, false, 'running period is not saved');
    assert.equal(rowAmount(running.budgetRows, 'Dale guilt-free spending'), '$200 / $120', 'running Person one is 200 / 120');
    assert.equal(rowAmount(running.budgetRows, 'Other spending'), '$250 / $100', 'running Other spending is 250 / 100');
    assert.equal(running.budgetHead, '$450 / $400', 'running Budget heading is 450 / 400');

    assert.equal(!!finished.view.capturedClose, true, 'finished period is saved');
    const savedClose = session.rows.map(r => JSON.parse(r.record).content).find(c => c.kind === 'closing' && c.period.start === P.start);
    const savedShop = savedClose.publication.householdBudget.find(r => r.id === 'shopping');
    assert.equal(savedShop.spent, 290, 'saved record shopping.spent is 290');
    assert.equal(savedShop.hold, 90, 'saved record shopping.hold is 90');
    assert.equal(savedClose.publication.budgetHold, 450, 'saved record budgetHold is 450');
    assert.equal(finished.view.stackSummary.surplus.amount, 2400, 'Surplus is unchanged (3100 - 250 - 450 = 2400)');

    assert.deepEqual(
      {
        personOne: rowAmount(finished.budgetRows, 'Dale guilt-free spending'),
        otherSpending: rowAmount(finished.budgetRows, 'Other spending'),
        budgetHead: finished.budgetHead,
      },
      {
        personOne: '$200 / $120',
        otherSpending: '$250 / $100',
        budgetHead: '$450 / $400',
      },
      'finished saved period shows Person one 200, Other spending 250, heading 450 / 400 (not 450 and dash)'
    );
  }],

  ['Fault B: outgoing e-transfers from Savings not in Credit after period finishes', async () => {
    const { running, finished } = await runScenario([
      row('savings', '2026-09-22', 3000, { catId: 521, payee: 'SEND E-TFR ***A1b', oname: 'SEND E-TFR ***A1b' }),
      row('savings', '2026-09-24', 7000, { catId: 521, payee: 'SEND E-TFR ***C2d', oname: 'SEND E-TFR ***C2d' }),
    ]);

    const packetTxs = running.data.liveOverlay.currentPeriodActuals.transactions.filter(t => t.accountRole === 'household-reserve' && t.amount > 0);
    assert.equal(packetTxs.length, 2, 'two reserve debits in packet');
    for (const t of packetTxs) {
      assert.equal(t.outgoingETransferIdentity, true, 'outgoingETransferIdentity is true');
      assert.equal(t.eTransferDescriptor, true, 'eTransferDescriptor is true');
      assert.equal(t.accountRole, 'household-reserve', 'accountRole is household-reserve');
      assert.equal(t.cardPaymentIdentity, false, 'no card identity');
      assert.equal(t.cardPaymentNoteDestination, undefined, 'no card note');
    }

    assert.equal(running.creditHtml.includes('Unknown card'), false, 'running Credit does not list Unknown card');
    assert.equal(running.view.stackSummary.credit.unconfirmedPayments.length, 0, 'running Credit has no unconfirmedPayments');

    assert.equal(!!finished.view.capturedClose, true, 'finished period is saved');
    assert.equal(finished.view.stackSummary.surplus.amount, 2850, 'Surplus is unchanged (3100 - 250 = 2850)');
    assert.deepEqual(
      {
        hasUnknownCard: finished.creditHtml.includes('Unknown card'),
        unconfirmedCount: finished.view.stackSummary.credit.unconfirmedPayments.length,
        creditHead: finished.creditHead,
      },
      {
        hasUnknownCard: false,
        unconfirmedCount: 0,
        creditHead: '$0 / $0',
      },
      'finished Credit must not list Unknown card or count 100 paid back'
    );
  }],

  ['Control 1: no allowance purchase in Shopping (nothing changes)', async () => {
    const { running, finished, session } = await runScenario([
      row('chequing-b', '2026-09-24', 9000, { catId: 520, payee: 'Invented Shop Two' }),
      row('chequing-b', '2026-09-23', 16000, { cat: 'Uncategorized', payee: 'Invented Misc' }),
    ]);
    assert.equal(rowAmount(running.budgetRows, 'Dale guilt-free spending'), '$0 / $120');
    assert.equal(rowAmount(running.budgetRows, 'Other spending'), '$250 / $100');
    assert.equal(running.budgetHead, '$250 / $400');

    assert.equal(!!finished.view.capturedClose, true, 'finished period is saved');
    const savedClose = session.rows.map(r => JSON.parse(r.record).content).find(c => c.kind === 'closing' && c.period.start === P.start);
    const savedShop = savedClose.publication.householdBudget.find(r => r.id === 'shopping');
    assert.equal(savedShop.spent, 90);
    assert.equal(savedShop.hold, 90);
    assert.deepEqual(
      {
        personOne: rowAmount(finished.budgetRows, 'Dale guilt-free spending'),
        otherSpending: rowAmount(finished.budgetRows, 'Other spending'),
        budgetHead: finished.budgetHead,
      },
      {
        personOne: '$0 / $120',
        otherSpending: '$250 / $100',
        budgetHead: '$250 / $400',
      }
    );
  }],

  ['Control 2: a refund in Shopping', async () => {
    const { running, finished, session } = await runScenario([
      row('chequing-b', '2026-09-21', 20000, { catId: 520, tagIds: [803], payee: 'Invented Shop One' }),
      row('chequing-b', '2026-09-24', 9000, { catId: 520, payee: 'Invented Shop Two' }),
      row('chequing-b', '2026-09-24', -4000, { catId: 520, payee: 'Invented Shop Two' }),
      row('chequing-b', '2026-09-23', 16000, { cat: 'Uncategorized', payee: 'Invented Misc' }),
    ]);
    assert.equal(rowAmount(running.budgetRows, 'Dale guilt-free spending'), '$200 / $120');
    assert.equal(rowAmount(running.budgetRows, 'Other spending'), '$210 / $100');
    assert.equal(running.budgetHead, '$410 / $400');

    assert.equal(!!finished.view.capturedClose, true, 'finished period is saved');
    const savedClose = session.rows.map(r => JSON.parse(r.record).content).find(c => c.kind === 'closing' && c.period.start === P.start);
    const savedShop = savedClose.publication.householdBudget.find(r => r.id === 'shopping');
    const savedOther = savedClose.publication.householdBudget.find(r => r.id === 'other-spending');
    assert.equal(savedShop.spent, 290, 'saved shopping.spent = 200 + 90');
    assert.equal(savedShop.hold, 90, 'saved shopping.hold = 90');
    assert.equal(savedOther.spent, 120, 'saved other-spending nets the 40 Shopping refund (160 - 40)');
    assert.equal(savedOther.hold, 120, 'saved other-spending.hold = 120');
    assert.deepEqual(
      {
        personOne: rowAmount(finished.budgetRows, 'Dale guilt-free spending'),
        otherSpending: rowAmount(finished.budgetRows, 'Other spending'),
        budgetHead: finished.budgetHead,
      },
      {
        personOne: '$200 / $120',
        otherSpending: '$210 / $100',
        budgetHead: '$410 / $400',
      }
    );
  }],

  ['Control 3: an unnamed card payment out of Savings (still shown, beside e-transfers)', async () => {
    const { running, finished } = await runScenario([
      row('savings', '2026-09-22', 3000, { catId: 521, payee: 'SEND E-TFR ***A1b', oname: 'SEND E-TFR ***A1b' }),
      row('savings', '2026-09-24', 7000, { catId: 521, payee: 'SEND E-TFR ***C2d', oname: 'SEND E-TFR ***C2d' }),
      row('savings', '2026-09-25', 8500, { cat: 'Transfer', payee: 'AB123 TFR-TO C/C', oname: 'AB123 TFR-TO C/C' }),
    ]);

    assert.equal(running.creditHtml.includes('Unknown card'), true, 'running Credit shows unnamed card payment from Savings');
    assert.equal(running.view.stackSummary.credit.unconfirmedPayments.length, 1, 'running Credit has only the 85 payment');
    assert.equal(running.creditHead, '$85 / $0', 'running Credit heading shows 85 paid back');

    assert.equal(!!finished.view.capturedClose, true, 'finished period is saved');
    assert.deepEqual(
      {
        hasUnknownCard: finished.creditHtml.includes('Unknown card'),
        unconfirmedAmounts: Array.from(finished.view.stackSummary.credit.unconfirmedPayments, p => p.amount),
        creditHead: finished.creditHead,
      },
      {
        hasUnknownCard: true,
        unconfirmedAmounts: [85],
        creditHead: '$85 / $0',
      },
      'finished Credit still shows the 85 unnamed card payment from Savings and excludes the 30 and 70 e-transfers'
    );
  }],
];

(async () => {
  await driver.ready;
  // Warm up first refresh (process first refresh loads modules / has no prior reading)
  await driver.session().refresh(makeCanonical(), H.iso(at('2026-09-25', 10)), makeSnapshot(rowsFor({ drop: e => e.kind === 'cardpay', rows: () => [] }), at('2026-09-25', 9)), 'ok', false);
  let failed = 0;
  for (const [name, fn] of tests) {
    try {
      await fn();
      console.log('PASS ' + name);
    } catch (err) {
      failed++;
      console.log('FAIL ' + name + ': ' + (err && err.message ? err.message : err));
    }
  }
  driver.close();
  process.exit(failed ? 1 : 0);
})().catch(err => { console.error(err); driver.close(); process.exit(1); });
