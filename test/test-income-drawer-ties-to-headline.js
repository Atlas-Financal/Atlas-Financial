'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { input, START, END, NEXT } = require('./fixtures/private-period-history-input');
const { loadHeldStackPage, stripMarkup } = require('./lib/budget-page-harness');

test('archived receipt lines retain the saved contribution and receipt qualification', async () => {
  const data = input({ day: NEXT }).data;
  const income = [
    { id: 'planned', label: 'Invented planned', date: START, status: 'planned', planned: 2800, amount: 3000 },
    { id: 'unverified', label: 'Invented unverified', date: START, status: 'received', settlement: 'unverified', actual: 4100, planned: 4000 },
    { id: 'posted', label: 'Invented posted', date: START, status: 'received', settlement: 'represented', actual: 2000, planned: 1900 },
    { id: 'missing', label: 'Invented missing', date: START, status: 'received', actual: null, planned: 1000 },
  ];
  const total = 3000 + 4100 + 2000 + 1000 + 25;
  const stored = { schema: 'atlas-private-period-history-projection/v1', capturedAt: NEXT + 'T18:00:00Z',
    content: { kind: 'closing', closingState: 'complete-at-capture', asOf: END,
      period: { start: START, end: END, timezone: 'America/Vancouver' },
      publication: { incomeTotal: total, available: total, incomeTrust: 'calculated',
        income, otherIncome: { amount: 25 }, budgetHold: 0, balanceAfterDeductions: total,
      },
    },
  };
  const page = await loadHeldStackPage(data, [stored]);
  assert.equal(page.status(), 'rendered');
  assert.equal(page.selectedKey(), START);
  const html = stripMarkup(page.blockHtml('waterfall'));
  assert.match(html, /Income \$10,125\.00/);
  assert.match(html, /Invented planned.*planned \+\$3,000\.00/);
  assert.match(html, /Invented unverified.*received Unavailable Original plan \$4,000\.00/);
  assert.match(html, /Invented posted.*received \+\$2,000\.00 Original plan \$1,900\.00/);
  assert.match(html, /Invented missing.*received Unavailable Original plan \$1,000\.00/);
  assert.match(html, /Other income \$25\.00/);
  assert.doesNotMatch(html, /\+\$2,800\.00|\+\$4,100\.00|\+\$1,000\.00/);
});
