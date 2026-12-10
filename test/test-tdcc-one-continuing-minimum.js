'use strict';
/* #2301 second case (owner, Dale 2026-12-10; #821 7585069369; Dot's FINISH #2307 7585124210): the TD credit card (debt tdcc) has ONE continuing
 * minimum obligation. The fixed-automatic-payment row (tdcc-auto17, owner fact 2026-11-21) is gone: automatic or by hand is not modelled, a card's
 * minimum is due on its due date and payments before it count toward it. The Lunch Money recurring link (3722415) moved once, from the retired
 * row's alias rule to tdcc's own rule. No household figure is printed. The statement facts themselves are supplied privately, not here.
 *   node test/test-tdcc-one-continuing-minimum.js
 */
const F = require('../public/forecast.js');
const Snap = require('../scripts/figures-snapshot.js');
const identity = require('../docs/connectivity/transaction-identity.json');
let checks = 0, failures = 0;
const ok = (cond, label, detail) => { checks++; if (!cond) failures++; console.log(`  ${cond ? 'PASS' : 'FAIL'}  ${label}${!cond && detail !== undefined ? ' — ' + detail : ''}`); };
const J = JSON.stringify;
const { data } = Snap.loadCanonicalInputs();
const rows = data.plan.obligations.filter(o => o.debtId === 'tdcc');
ok(rows.length === 1 && rows[0].id === 'tdcc', 'one TD obligation: tdcc', J(rows.map(r => r.id)));
ok(!data.plan.obligations.some(o => o.id === 'tdcc-auto17'), 'no parallel fixed-automatic obligation (tdcc-auto17 is gone)');
ok(rows[0] && rows[0].frequency === 'monthly' && rows[0].day === 17 && rows[0].lastDue === undefined && rows[0].firstDue === '2026-09-17',
  'tdcc continues: monthly on the 17th from Sep 17, no lastDue');
const rules = identity.rules.filter(r => r.eventId === 'tdcc' || r.eventId === 'tdcc-auto17');
ok(rules.length === 1 && rules[0].eventId === 'tdcc', 'one identity rule for the card (the alias rule for the retired row is gone)', J(rules.map(r => r.eventId)));
ok(J(rules[0] && rules[0].lunchMoneyRecurringIds) === J(['3722415']), 'the recurring link is on tdcc\'s rule');
ok(identity.rules.filter(r => (r.lunchMoneyRecurringIds || []).includes('3722415')).length === 1, 'the recurring link is represented once');
const AS_OF = '2026-12-10';
const plan = JSON.parse(JSON.stringify(data.plan)); plan.opening = { ...plan.opening, priorAsOf: plan.opening.asOf, asOf: AS_OF };
const events = F.expandEvents({ ...plan, opening: { ...plan.opening, representedEvents: [] } }, '2026-09-01', '2027-06-30', {})
  .filter(e => e.kind === 'obligation' && e.debtId === 'tdcc' || (e.kind === 'obligation' && /^tdcc/.test(e.id)));
const perMonth = {}; for (const e of events) perMonth[e.date.slice(0, 7)] = (perMonth[e.date.slice(0, 7)] || 0) + 1;
ok(events.length > 0 && Object.values(perMonth).every(n => n === 1), 'one TD minimum a month, none doubled', J(perMonth));
ok(events.every(e => e.id === 'tdcc'), 'every occurrence belongs to tdcc');
console.log(`\n${checks - failures}/${checks} passed`);
if (failures) process.exit(1);
