'use strict';
/* KNOWN RED (D778), a real fault, fix before January 15, 2027. Not run by the required check.
 *
 * One check, moved unchanged from test/test-stack-summary-surplus.js. Pay is 1,400, a card minimum of 25 is paid, and 427.75 leaves Bills with
 * no known purpose. When nobody can read which card owns that minimum, the 427.75 still belongs inside the one Budget pot of 400 (Amendment
 * 3.7): 1,400 - 25 - 427.75 = 947.25, the same as when it can be read. The page takes the 427.75 beside the 400 and reads 547.25, 400 too low
 * (public/forecast-page-publication.js: budget.reserve + unexplainedCents). That it never reads higher is still checked in that file.
 *
 * When it is green, put it back in that file and delete this one.
 *
 * Invented data only. `node test/test-unreadable-card-ownership-pot.js` */
const H = require('./acceptance/harness.js');
const F = require('../public/forecast.js');

const w = H.baseWorld();
const transfer = H.lm({ id: 530101, date: '2026-10-12', amount: 427.75, category: 'Transfer',
  account: 'chequing-a', payee: 'Invented transfer', originalName: 'SEND E-TFR INVENTED' });
w.transactions = [H.lm({ date: '2026-10-09', amount: -1400, category: 'Payroll', account: 'chequing-a', payee: 'Invented employer' }),
  transfer, { ...transfer, id: 530103, amount: '25.00', original_name: 'SEND E-TFR CARD', notes: 'card payment: MBNA' }];
w.obligations = [{ id: 'inv-card-a', label: 'Invented card A minimum', debtId: 'mbna', effect: 'payment', frequency: 'monthly', day: 15, amount: 25,
  confidence: 'confirmed', payingAccount: 'chequing-a' }];
w.accounts.find(row => row.id === 'chequing-a').value -= 25 + 427.75;
const { data, error } = H.dataOf(w);
if (error) throw error;
data.liveOverlay.currentPeriodActuals.cardMinimumOwnership = 'unavailable';
const unread = F.recommend(data.plan, w.asOf, F.budgetRecommendInputs(data, {}))
  .payPeriodViews.find(row => row.role === 'active').stackSummary.surplus;
const pass = unread.amount === 947.25;
console.log(`  ${pass ? 'PASS' : 'FAIL'}  unreadable ownership counts the posted cash inside the one pot: 947.25 — ${unread.amount}`);
if (!pass) process.exit(1);
