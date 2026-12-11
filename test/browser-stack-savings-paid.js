'use strict';

const assert = require('node:assert/strict');
const H = require('./acceptance/harness');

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
  await H.withBudget(world, async ({ page }) => {
    const card = page.locator('#stack-root [data-stack-card="savings"]');
    await card.locator(':scope > summary').click();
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
    await paid.click();
    const dialog = page.getByRole('dialog', { name: 'Invented settled goal' });
    await dialog.waitFor();
    assert.match(await dialog.innerText(), /Invented shop/, 'the existing sheet shows the linked purchase');
    await dialog.getByRole('button', { name: 'Close' }).click();
    await completed.press('Space');
    assert.equal(await paid.isVisible(), false, 'keyboard collapses Completed again');
    const color = node => getComputedStyle(node).color;
    for (const part of ['.sc-n', '.sc-a']) {
      assert.equal(await funded.locator(part).evaluate(color), await card.evaluate(color), 'funding alone keeps ordinary ink');
    }
  });
}

run().finally(H.closeBrowser).catch(error => { console.error(error); process.exitCode = 1; });
