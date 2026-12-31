'use strict';

const assert = require('node:assert/strict');
const H = require('./acceptance/harness');
const F = require('../public/forecast');
const Memory = require('../scripts/server-observation-memory');

// Savings rule (public/forecast-savings.js itemFunding): a completed goal's row reads Spent of what the goal HELD, not of its planned cost, and what it held
// is only ever the opening the server proved from earlier readings. So the household is served as the server serves it: untouched on
// Oct 11 (300 in Savings), the goal bought on Oct 12 and still open on Oct 13 (200 left), then this closed reading, through the real memory.
function servedBySession(world) {
  const memory = Memory.create(), context = 'invented-savings-session';
  const serve = w => {
    const { data, error } = H.dataOf(w);
    assert.equal(error, null);
    const advice = F.recommend(data.plan, F.budgetAsOf(data), F.budgetRecommendInputs(data));
    const display = F.savingsLinkTarget.taggedDisplay(data, advice), raw = H.rawPayload(w), checkedAt = raw.fetchedAt;
    const payload = { ...raw, provider: 'lunchmoney', accounts: raw.plaid_accounts,
      transactionWindow: { ...raw.transactionWindow, truncated: false }, pendingCoverage: { ...raw.pendingCoverage, truncated: false } };
    memory.observeBudget(context);
    memory.publish(context, { schema: Memory.SCHEMA, payload }, { context, householdAccountId: context, lastBudgetAccountId: context,
      credentialSource: 'env', checkedAt, data }, undefined, F.cardActivityForDisplay(data, advice), display);
    return memory.withLastKnownSavingsDisplay(context, context, checkedAt, data, display).liveOverlay;
  };
  const earlier = (asOf, savings, bought) => {
    const w = H.clone(world);
    w.asOf = asOf;
    w.accounts.find(account => account.id === 'savings').value = savings;
    delete w.commitments.find(goal => goal.id === 'settled').settledOn;
    if (!bought) w.transactions = [];
    return w;
  };
  serve(earlier('2026-10-11', 300, false));
  serve(earlier('2026-10-13', 200, true));
  return serve(H.clone(world)).savingsItemOpenings;
}

async function run() {
  const world = H.baseWorld();
  world.accounts.find(account => account.id === 'savings').value = 200;
  world.savingsPool = {};
  const goal = { date: '2026-11-20', amount: 100, confidence: 'confirmed', sinkingFund: true };
  world.commitments = [
    { ...goal, id: 'settled', label: 'Invented settled goal', settledOn: '2026-10-12' },
    { ...goal, id: 'funded', label: 'Invented funded goal' },
  ];
  world.tags = [{ id: 701, name: 'Invented goal tag' }];
  world.links = [{ tagId: 701, goalRef: { kind: 'commitment', id: 'settled' },
    occurrenceDate: goal.date, effectiveFrom: '2026-09-01', effectiveThrough: '2026-12-31' }];
  world.transactions.push(H.lm({ date: '2026-10-12', amount: 100, category: 'Trip', tagIds: [701],
    account: 'savings', payee: 'Invented shop' }));
  const openings = servedBySession(world);
  assert.deepEqual(openings?.rows, [{ key: 'commitment:settled', members: ['settled@2026-11-20'], asOf: '2026-10-11', amount: 100, trust: 'calculated',
    tallyOnly: true }], 'the closed goal keeps the 100 it was proved to hold before its purchase');
  world.dataPatch = data => { data.liveOverlay.savingsItemOpenings = openings; };
  await H.withBudget(world, async ({ page }) => {
    const card = page.locator('#stack-root [data-stack-card="savings"]');
    await card.locator(':scope > summary .sc-go').click();
    const row = id => card.locator('[data-stack-sheet="savings:commitment:' + id + '"]');
    const paid = row('settled'), funded = row('funded');
    const completed = card.locator('summary').filter({ hasText: /^COMPLETED$/ });
    assert.equal(await completed.count(), 1, 'one Completed disclosure');
    assert.equal(await paid.isVisible(), false, 'completed goals start collapsed');
    assert.equal(await funded.isVisible(), true, 'Funded is not Completed');
    await completed.press('Enter');
    assert.equal(await paid.isVisible(), true, 'keyboard expands Completed');
    assert.equal(await funded.isVisible(), true);
    // Owner-closed goal (owner routing on #2307, 02:59 UTC): the Completed badge replaces the Paid row, Spent of the goal beneath.
    assert.match(await paid.locator('.sc-a').innerText(), /Completed\s*\$100 spent of \$100/);
    // #2248 (Dale, 2026-12-07): a goal funded to its need is not Paid. Since the Savings card wording change its row reads '$funded of $goal'
    // (here $100 of $100), with no Funded word and no Paid badge.
    assert.match(await funded.innerText(), /\$100 of \$100/, 'fully funded without a settlement');
    assert.doesNotMatch(await funded.innerText(), /Paid\b/);
    assert.equal(await funded.locator('.sc-due').innerText(), 'Due Nov 20, 2026');
    assert.equal(await paid.locator('.sc-due').count(), 0);
    await paid.click();
    const dialog = page.getByRole('dialog', { name: 'Invented settled goal' });
    await dialog.waitFor();
    assert.match(await dialog.innerText(), /Invented shop/, 'the existing sheet shows the linked purchase');
    assert.equal(await dialog.locator('.stack-sheet-kicker').innerText(), 'Savings');
    assert.equal(await dialog.locator('.stack-sheet-due').count(), 0);
    await dialog.getByRole('button', { name: 'Close' }).click();
    await completed.press('Space');
    assert.equal(await paid.isVisible(), false, 'keyboard collapses Completed again');
    const color = node => getComputedStyle(node).color;
    for (const part of ['.sc-n', '.sc-a']) {
      assert.equal(await funded.locator(part).evaluate(color), await card.evaluate(color), 'funding alone keeps ordinary ink');
    }
  });
}

run().finally(H.closeBrowser).then(() => console.log('PASS paid and completed Savings rows')).catch(error => { console.error(error); process.exitCode = 1; });
