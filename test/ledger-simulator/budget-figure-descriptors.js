'use strict';

// #1807. Today's qualified refresh may have a shorter transaction window than yesterday's.
// The opened Savings item keeps the last tally with its date, while the packet keeps its trust tags.
const assert = require('node:assert/strict');
const { world, date } = require('./household');
const { observation } = require('./replay');
const { loadStackPage } = require('../lib/budget-page-harness');
const { walk } = require('../lib/served-visibility');
const H = require('../acceptance/harness');
const F = require('../../public/forecast');
const Memory = require('../../scripts/server-observation-memory');
const { buildPacket } = require('../../scripts/assistant-packet');

const DESCRIPTOR = /≈|\b(?:estimat(?:e|ed)|calculated|verified|projected|approx(?:imately)?\.?)\b/i;
const ITEM = 'savings:commitment:loom';
const SEED = 37;

async function reading(day, historyDays) {
  const input = world(SEED, day, []);
  for (const goal of input.data.plan.commitments) goal.sinkingFund = true;
  input.accountMap.savingsLinks.links.find(link => link.goalRef.id === 'loom').effectiveFrom = date(-40);
  const purchase = input.payload.transactions.find(tx => tx.date === date(2) && !tx.is_pending && Number(tx.amount) > 0);
  purchase.tags = [{ id: 72102, name: 'Invented item 2' }];
  input.historyDays = historyDays;
  const result = await observation(SEED, day, [], undefined, input);
  assert.ok(result.qualified);
  const data = result.data;
  const advice = F.recommend(data.plan, F.budgetAsOf(data), F.budgetRecommendInputs(data));
  return { ...result, display: F.savingsLinkTarget.taggedDisplay(data, advice) };
}

function checkMarkup(html) {
  assert.doesNotMatch(walk(html).text, DESCRIPTOR);
  for (const [, label] of html.matchAll(/(?:aria-label|title)="([^"]*)"/g)) assert.doesNotMatch(label, DESCRIPTOR);
}

async function proveBudgetFigureDescriptors({ served = false } = {}) {
  const prior = await reading(5, 120);
  const current = await reading(6, 30);
  const context = 'invented-budget-page';
  const memory = Memory.create();
  memory.publish(context, { schema: Memory.SCHEMA, payload: prior.payload }, {
    context, credentialSource: 'env', householdAccountId: context, lastBudgetAccountId: context,
    data: prior.data, checkedAt: prior.payload.fetchedAt,
  }, undefined, undefined, prior.display);
  const data = memory.withLastKnownSavingsDisplay(context, context, current.payload.fetchedAt, current.data, current.display);
  assert.equal(prior.display.rows.find(row => row.key === 'commitment:loom').spend.amount, 1.53);
  assert.equal(current.display.rows.find(row => row.key === 'commitment:loom').coverageGap, true);

  const packet = buildPacket({ data, periods: [], questionsMarkdown: '', env: {}, now: current.payload.fetchedAt });
  assert.equal(packet.forecast.predictedEndingBalance.trust, 'estimated');
  assert.equal(packet.current.debts.facilities[0].trust, 'calculated');
  assert.equal(packet.forecast.recommendation.trust, 'unknown');

  const page = await loadStackPage({ data });
  assert.equal(page.status(), 'rendered');
  const expected = '$1.53 · as of Oct 14';
  const sheet = target => page.sandbox.StackSheet.html(page.context(), target);
  assert.ok(walk(sheet(ITEM)).text.includes('Spent | ' + expected), 'the retained amount has its original day');
  let foundDash = false;
  const periods = page.periodKeys();
  assert.ok(periods.length > 1);
  for (const period of periods) {
    assert.equal(page.selectPeriod(period), period);
    const cards = ['timeline', 'waterfall', 'cards', 'credit'].map(block => page.blockHtml(block)).join('');
    assert.ok(cards.length > 0);
    const html = [page.document.__root.innerHTML, cards,
      ...['[data-stack-period-head]', '[data-stack-cash-info]', '#stack-budget-today-evidence'].map(key => page.document.__root.querySelector(key).innerHTML)];
    for (const [, target] of cards.matchAll(/data-stack-sheet="([^"]+)"/g)) html.push(sheet(target));
    checkMarkup(html.join(''));
    if (html.some(part => part?.includes('aria-label="not available">—'))) foundDash = true;
  }
  assert.ok(foundDash, 'an unpublished amount still renders as the accessible dash');

  if (served) {
    const browser = await H.openBudget(data, { view: 'stack' });
    try {
      const root = browser.page.locator('#stack-root');
      await root.locator('[data-stack-card="savings"] > summary').click();
      await root.locator('[data-stack-sheet="' + ITEM + '"]').click();
      const dialog = browser.page.getByRole('dialog');
      assert.equal(await dialog.locator('dt').filter({ hasText: /^Spent$/ }).locator('..').locator('dd').innerText(), expected);
      assert.doesNotMatch(await root.innerText(), DESCRIPTOR);
      assert.doesNotMatch(await dialog.innerText(), DESCRIPTOR);
      // innerText omits hidden mounts and closed details. Check text nodes and
      // readable attributes throughout the real document; leave machine data-* alone.
      const misplaced = await browser.page.evaluate(() => {
        const words = /\b(?:estimated|calculated)\b/i;
        const body = document.body;
        const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
        const matches = [];
        while (walker.nextNode()) {
          const node = walker.currentNode;
          if (!node.parentElement?.closest('script,style') && words.test(node.textContent)) matches.push(node.textContent.trim());
        }
        for (const el of body.querySelectorAll('[title],[aria-label],[aria-description],[aria-valuetext],[alt],[placeholder]')) {
          for (const name of ['title', 'aria-label', 'aria-description', 'aria-valuetext', 'alt', 'placeholder']) {
            const value = el.getAttribute(name);
            if (value && words.test(value)) matches.push(name + ': ' + value);
          }
        }
        return matches;
      });
      assert.deepEqual(misplaced, [], 'the whole document has no trust words in hidden text or accessible labels');
      assert.deepEqual(browser.errors, []);
    } finally {
      await browser.close();
    }
  }
}

module.exports = { proveBudgetFigureDescriptors };
if (require.main === module) {
  proveBudgetFigureDescriptors({ served: process.argv.includes('--served') })
    .finally(() => H.closeBrowser())
    .catch(error => { console.error(error); process.exitCode = 1; });
}
