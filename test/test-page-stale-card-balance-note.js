'use strict';
/* Forecast publishes its stale-card verdict beside figures built from a stale
 * card balance (#1305), and nothing when the balance is current.
 *
 * The old Budget page's printed note and tile for it retired with that page;
 * what stays is the Forecast publication it printed from: projectDebts marks
 * the walk estimated and names each stale balance with its date, utilisation
 * tags the card's balance estimated with the same date, and a current balance
 * publishes neither. Invented card, statement close day 17, as-of 2026-09-20
 * (cycle from 2026-09-17): dated 2026-09-10 is stale, 2026-09-18 is current.
 *
 * `node test/test-page-stale-card-balance-note.js`
 */
const F = require('../public/forecast.js');

let failures = 0;
const ok = (cond, label, detail) => {
  if (!cond) failures++;
  console.log(`  ${cond ? 'PASS' : 'FAIL'}  ${label}${detail !== undefined ? ' — ' + detail : ''}`);
};

const AS_OF = '2026-09-20';
const plan = { opening: { asOf: AS_OF }, windowDays: 60, startingCash: { amount: 2500 },
  income: [], bills: [], obligations: [], commitments: [], budget: { categories: [] },
  defaults: { targetBuffer: 0 } };
const debts = balanceAsOf => [{ id: 'invented-card', label: 'Invented card', structure: 'Revolving', secured: false,
  balance: 400, pending: 0, rate: 19.99, limit: 2000, payment: 25, statementCloseDay: 17, confidence: 'confirmed', balanceAsOf }];
const staleUtilisationRows = util => ((util && util.rows) || []).filter(r => r && r.balanceTrust === 'estimated')
  .map(r => ({ id: r.id, balanceAsOf: r.balanceAsOf || null }));

console.log('=== a stale card balance ===');
{
  const ds = debts('2026-09-10');
  const walk = F.projectDebts(plan, ds, AS_OF, { debtHorizonDays: 30 });
  ok(walk.trust === 'estimated', 'Forecast marks the debt walk estimated');
  ok(Array.isArray(walk.staleBalances) && walk.staleBalances.length === 1
      && walk.staleBalances[0].id === 'invented-card' && walk.staleBalances[0].balanceAsOf === '2026-09-10',
    'the walk names the stale card and its balance date', JSON.stringify(walk.staleBalances));
  const util = F.utilisation(ds, [], plan);
  const rows = staleUtilisationRows(util);
  ok(rows.length === 1 && rows[0].id === 'invented-card' && rows[0].balanceAsOf === '2026-09-10',
    'credit left tags the same card estimated with the same balance date', JSON.stringify(rows));
}

console.log('\n=== a current card balance ===');
{
  const ds = debts('2026-09-18');
  const walk = F.projectDebts(plan, ds, AS_OF, { debtHorizonDays: 30 });
  ok(walk.trust === undefined && !(walk.staleBalances && walk.staleBalances.length), 'no stale verdict when the balance is current');
  ok(staleUtilisationRows(F.utilisation(ds, [], plan)).length === 0, 'utilisation tags no stale balance either');
}

if (failures) { console.log(`\n${failures} failure(s)`); process.exit(1); }
console.log('\nAll stale-card verdict checks passed.');
