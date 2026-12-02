'use strict';
// Forecast's published settlement for a prepaid future occurrence.
//
// The old Budget page's presentation of it (the Due and Not paid wording, and the zero-plan overspend bar markup) retired
// with that page. The Stack sheet's published Spent, zero plan and Over are pinned in test-stack-budget-sheet-figures.js
// (including a mutant that suppresses Over only when the plan is zero). What stays here is the Forecast side: an independent
// prepaid occurrence exercises Forecast's future settlement normalization, which publishes planned and upcoming for a dated
// future occurrence rather than asserting it unpaid or paid.
const assert = require('node:assert/strict');
const F = require('../public/forecast');
const fx = require('./fixtures/budget-surface-data');
const d = fx.served();
d.plan.opening.representedEvents.push({ id: 'mortgage', date: '2026-09-15' });
const a = F.recommend(d.plan, d.meta.asOf, { ...d.plan.defaults, debts: d.debts, currentPeriodActuals: d.liveOverlay.currentPeriodActuals });
const future = a.payPeriodViews.find(p => p.start === '2026-09-11');
assert.ok(future, 'the future pay period is published');
const row = future.bills.find(r => r.status === 'planned' && r.settlement === 'upcoming');
assert.ok(row, 'incumbent Forecast actually publishes planned/upcoming');
console.log('PASS #493 review regressions: Forecast publishes a future planned/upcoming occurrence with its settlement kept.');
