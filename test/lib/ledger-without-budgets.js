'use strict';
// What Lunch Money answers for a household that has set no budget: its monthly period, and no category with an amount. For the
// imitated ledgers of the tests; `budgetsAnswer(pathname)` is null for any other route.
const settings = { budget_period_granularity: 'month', budget_period_quantity: 1, budget_period_anchor_date: '2026-01-01' };
const summary = { aligned: false, categories: [] };
const budgetsAnswer = pathname => (/\/budgets\/settings$/.test(pathname) ? settings : /\/summary$/.test(pathname) ? summary : null);
module.exports = { settings, summary, budgetsAnswer };
