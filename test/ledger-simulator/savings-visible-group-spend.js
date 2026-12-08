'use strict';

const assert = require('node:assert/strict');
const Memory = require('../../scripts/server-observation-memory');
const { loadStackPage } = require('../lib/budget-page-harness');
const { walk } = require('../lib/served-visibility');
const { build } = require('./habits');
const { update, SEED } = require('./savings-item-remaining');

async function proveSavingsVisibleGroupSpend() {
  const event = build(SEED, 'savings-card', 1);
  for (const row of event.rows) if (event.purchases[0].ids.includes(row.id))
    Object.assign(row, { tags: [72102], when: 2, sync: 2 });
  const edit = input => {
    const plan = input.data.plan;
    plan.groups = [{ id: 'invented-project', label: 'Invented project' }];
    const kite = plan.commitments.find(item => item.id === 'kite');
    const loom = plan.commitments.find(item => item.id === 'loom');
    kite.date = '2026-09-20'; // Its tally window ended before the observation.
    kite.group = loom.group = 'invented-project';
    input.accountMap.savingsLinks.links = input.accountMap.savingsLinks.links.filter(link => link.goalRef.id === 'loom');
  };
  const data = await update(Memory.create(), event, 3, 80000, 120, edit);
  const page = await loadStackPage({ data });
  assert.equal(page.status(), 'rendered');
  const current = page.context().recommendation.payPeriodViews.find(view => view.timelineRole === 'current');
  const savings = current.stackSummary.savings;
  const group = savings.items.find(item => item.id === 'group:invented-project');
  assert.deepEqual([group.saved, group.needed, savings.totals.balance], [223.92, 223.92, 800],
    'the group display does not change the allocation or reported balance');
  const detail = savings.details.find(item => item.key === group.id);
  assert.deepEqual([...detail.members], ['loom@2026-12-11'], 'only the member still on the card is in scope');
  const opening = 'savings:group:invented-project';
  const groupRow = view => view.blockHtml('cards').match(/<li[^>]*savings:group:invented-project[\s\S]*?<\/li>/)?.[0];
  const rowHtml = groupRow(page);
  assert.ok(rowHtml, 'the group still opens');
  const sheet = walk(page.sandbox.StackSheet.html(page.context(), opening)).text;
  assert.match(sheet, /Spent \| \$27\.93/, 'the opened group knows the surviving member’s spend');
  assert.match(walk(rowHtml).text, /— saved · \$27\.93 spent/, 'the row shows the same spend without claiming the remaining need was funded');
  assert.doesNotMatch(rowHtml, /sc-badge/, 'a cold observation does not prove opening funding');

  // Reuse the normal opening reader. A prior aggregate of both members
  // cannot fund the new roster, even if date and link version match.
  const { asOf, version, anchorRevision } = data.liveOverlay.currentPeriodActuals.savingsLinks;
  const withOpening = members => loadStackPage({ data: { ...data, liveOverlay: { ...data.liveOverlay,
    savingsItemOpenings: { asOf, version, anchorRevision, rows: [{
      key: group.id, members, asOf: '2026-10-09', amount: 251.85, trust: 'calculated',
    }] } } } });
  const stale = await withOpening(['kite@2026-09-20', ...detail.members]);
  assert.doesNotMatch(groupRow(stale), /sc-badge/, 'the old roster is not an opening for this narrower group');
  const exact = await withOpening([...detail.members]);
  assert.match(walk(groupRow(exact)).text, /Funded \| \$27\.93 spent of \$251\.85/,
    'an exact opening for the same roster supplies Funded independently of the remaining need');
}

module.exports = { proveSavingsVisibleGroupSpend };
if (require.main === module) proveSavingsVisibleGroupSpend().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
