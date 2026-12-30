'use strict';

const assert = require('node:assert/strict');
const { reading, debit } = require('./savings-contract-fixture');
const { date } = require('./household');
const { walk } = require('../lib/served-visibility');

function plain(goal) {
  const html = goal.row + goal.sheet;
  const words = [walk(html).text, ...Array.from(html.matchAll(/(?:aria-label|title)="([^"]*)"/gi), m => m[1])];
  for (const text of words) assert.doesNotMatch(text,
    /≈|\b(?:ledger|trust|verified|calculated|estimated?|unverified|unconfirmed|confirmed|to confirm|projected|approximate(?:ly)?)\b/i,
    'no ledger or trust descriptor on the row or sheet');
}

// Rule 6. Read the visible pair on both surfaces. The existing Completed and
// Funded badges do not belong on a mixed open tally, even above plan.
async function proveSavingsWording() {
  const mixed = day => reading({ day, opening: 55000, event: debit(1, 26000, 72102), edit(input) {
    const tx = input.payload.transactions.find(row => row.tag_ids?.includes(72102));
    tx.payee = tx.original_name = 'Invented shop';
    input.payload.transactions.push({ ...tx, id: 912345, amount: '5.00', payee: 'Invented extra', is_pending: true });
    if (day === 8) input.data.plan.commitments.find(g => g.id === 'loom').settledOn = date(6);
  } });
  const { goal, page } = await mixed(3);
  const open = goal('loom'), full = goal('kite');
  assert.equal(open.text, 'Invented loom | Due Dec 11, 2026 | Over goal | $265 spent of $251.85', 'published spend replaces the zero allocation, and 265 is over the 251.85 goal');
  assert.deepEqual([...open.row.matchAll(/sc-badge[^>]*>([^<]*)</g)].map(m => m[1]), ['Over goal'], 'the one badge states the overspend, never Completed or Funded');
  // By hand: net funding 0 (nothing left to fund), so Funded = min(goal 251.85, 0 + spent 265) = 251.85 (savings-row-matches-sheet, case 6).
  assert.deepEqual(open.terms, { Goal: '$251.85', Funded: '$251.85', Spent: '$265', Remaining: '$0' });
  assert.equal(walk(open.sheet).text, 'Savings | Invented loom | Due Dec 11, 2026 | Over goal | Goal | $251.85 | Funded | $251.85 | Spent | $265 | Remaining | $0'
    + ' | Oct 10 | Invented shop | $260 | Oct 10 | Invented extra | $5');
  assert.equal(full.text, 'Invented kite | Due Oct 21, 2026 | ✓ | Funded | $0 spent of $251.85');
  const next = page.context().recommendation.payPeriodViews.find(view => view.timelineRole === 'next');
  assert.equal(page.selectPeriod(next.start), next.start);
  const nextRow = page.blockHtml('cards').match(/<li[^>]*><span><b class="sc-n">Invented loom<\/b>[\s\S]*?<\/li>/);
  assert.equal(walk(nextRow[0]).text, 'Invented loom | Due Dec 11, 2026 | $251.85 | of $251.85', 'the pending caption is Current only; the same Funded evidence stands');

  const closed = (await mixed(8)).goal('loom');
  assert.equal(closed.text, 'Invented loom | ✓ | Completed | $265 spent of $251.85');
  assert.ok(closed.completed && !closed.detail.showSpentOfGoal);
  const unknown = (await reading({ day: 3, history: 30 })).goal('loom');
  assert.equal(unknown.text, 'Invented loom | Due Dec 11, 2026 | —');
  // The plan's goal is known; what funded it is not, so only the evidence rows are dashes.
  assert.deepEqual(unknown.terms, { Goal: '$251.85', Funded: '—', Spent: '—', Remaining: '—' });
  for (const state of [open, full, closed, unknown]) plain(state);
}

module.exports = { proveSavingsWording };
