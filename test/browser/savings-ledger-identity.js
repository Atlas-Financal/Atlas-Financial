'use strict';

// #1710: serve invented provider rows to the normal Stack Budget page.
const assert = require('node:assert/strict');
const Live = require('../../scripts/live-plan');
const H = require('../acceptance/harness');
const { offset } = require('../ledger-simulator/household');
const { fetchPayload } = require('../ledger-simulator/transport');

const tag = 731;
const goal = 'sample-savings';
const asOf = '2026-10-14';
const market = 'Invented market';
const pending = H.lm({ id: 601, date: '2026-10-12', amount: 17.32,
  category: 'Groceries', tags: [tag], pending: true, payee: market });
const posted = H.lm({ id: 602, date: asOf, amount: 19.46, category: 'Groceries', payee: market });

function world(transactions) {
  const w = H.baseWorld(asOf);
  w.savingsPool = true;
  w.commitments = [{ id: goal, label: 'Invented savings goal', date: '2026-11-12',
    amount: 100, confidence: 'confirmed', flexibility: 'required', sinkingFund: true }];
  w.tags = [{ id: tag, name: 'Invented private tag' }];
  w.links = [{ goalRef: { kind: 'commitment', id: goal }, tagId: String(tag),
    occurrenceDate: '2026-11-12', effectiveFrom: '2026-10-01', effectiveThrough: '2026-11-15' }];
  w.transactions = [H.lm({ date: '2026-10-09', amount: -1400, category: 'Payroll',
    account: 'chequing-a', payee: 'Invented employer' }), ...transactions];
  return w;
}

async function serveData(transactions) {
  const w = world(transactions);
  H.productionOpening(w);
  const payload = await fetchPayload(H.rawPayload(w), offset(asOf));
  const result = Live.fromObservation({ data: H.canonicalOf(w, H.planOf(w)), payload,
    accountMap: H.accountMapOf(w), identity: H.identityOf(w) });
  assert.equal(result.data.liveOverlay.applied, true);
  return result.data;
}

async function openSheet(page, card, target) {
  await page.locator(`[data-stack-card="${card}"] > summary .sc-go`).click();
  await page.locator(`[data-stack-sheet="${target}"]`).click();
  return page.locator('.stack-sheet[role="dialog"]');
}

function transactionAmounts(sheet) {
  return sheet.locator('.stack-sheet-tx li .stack-sheet-txa').allInnerTexts();
}

async function proveServedSavingsLedgerIdentity() {
  const nativePending = { ...pending, plaid_metadata: { transaction_id: 'invented-authorization' } };
  const nativePosting = { ...posted, plaid_metadata: {
    transaction_id: 'invented-posting', pending_transaction_id: 'invented-authorization',
  } };
  const authorized = '$17.32';
  const charged = '$19.46';
  const cases = [
    { name: 'same ID', rows: [posted, { ...posted }], groceryRows: [charged], groceryTotal: '$19' },
    { name: 'two unlinked IDs', rows: [posted, { ...posted, id: 603 }],
      groceryRows: [charged, charged], groceryTotal: '$39' },
    { name: 'tagged authorization', rows: [pending], savingsRows: [authorized], pending: true },
    { name: 'tag lost without a link', rows: [pending, posted],
      savingsRows: [authorized], pending: true, groceryRows: [charged], groceryTotal: '$19' },
    { name: 'tag lost with a native link', rows: [nativePending, nativePosting],
      groceryRows: [charged], groceryTotal: '$19' },
    { name: 'ledger carries the tag on the sole posting', rows: [{ ...posted, tags: [tag] }], savingsRows: [charged] },
  ];
  for (const check of cases) {
    const app = await H.openBudget(await serveData(check.rows), { view: 'stack' });
    const { page } = app;
    try {
      const savings = await openSheet(page, 'savings', 'savings:commitment:' + goal);
      assert.equal(await savings.locator('.stack-sheet-kicker').innerText(), 'Savings', check.name);
      assert.equal(await savings.locator('.stack-sheet-due').innerText(), 'Due Nov 12, 2026', check.name);
      assert.deepEqual(await transactionAmounts(savings), check.savingsRows || [], check.name);
      if (check.savingsRows) {
        const text = (await savings.innerText()).replace(/\s+/g, ' ');
        assert.ok(text.includes('Spent ' + check.savingsRows[0]), check.name);
        assert.deepEqual(await savings.locator('.stack-sheet-txl').allInnerTexts(),
          [check.pending ? `${market} · Pending` : market], check.name);
      }
      await savings.locator('[data-stack-sheet-close]').click();

      const budget = await openSheet(page, 'budget', 'budget:groceries');
      assert.deepEqual(await transactionAmounts(budget), check.groceryRows || [], check.name);
      assert.equal(await budget.locator('.stack-sheet-big > span').innerText(), check.groceryTotal || '$0', check.name);
      assert.deepEqual(app.errors, [], check.name);
    } finally { await app.close(); }
  }
}

proveServedSavingsLedgerIdentity()
  .then(() => console.log('Six invented Savings ledger identity cases rendered on the Stack Budget page.'))
  .catch(error => { console.error(error); process.exitCode = 1; })
  .finally(() => H.closeBrowser());
