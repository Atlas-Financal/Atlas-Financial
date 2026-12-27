'use strict';
/* The internal identifier of an unassigned card payment stays inside Forecast. The page's published reading and the assistant's
 * packet never carry it, under any key; the server's admission check refuses a row that does; and Forecast still uses it to count
 * the payment once. Invented household: one 20 transfer to a card, from Bills, with no note naming the card.
 * `node test/test-payer-identifier-not-published.js` */
const assert = require('node:assert/strict');
const { world, date } = require('./ledger-simulator/household');
const { observation } = require('./ledger-simulator/replay');
const { loadStackPage } = require('./lib/budget-page-harness');
const { buildPacket } = require('../scripts/assistant-packet');
const F = require('../public/forecast');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');

// The admission check's own record proof, read from the shipped file (it exports only the whole admission).
function admissionRecordProof() {
  const file = path.join(__dirname, '../scripts/scoped-card-admission.js');
  const loaded = new Module(file, module);
  loaded.filename = file;
  loaded.paths = module.paths;
  loaded._compile(fs.readFileSync(file, 'utf8') + '\nmodule.exports.proof = coreSurplusRecord;', file);
  return loaded.exports.proof;
}

function strings(root) {
  const out = new Set(), seen = new Set(), stack = [root];
  while (stack.length) {
    const node = stack.pop();
    if (typeof node === 'string') out.add(node);
    if (!node || typeof node !== 'object' || seen.has(node)) continue;
    seen.add(node);
    for (const key of Object.keys(node)) { out.add(key); stack.push(node[key]); }
  }
  return out;
}

(async () => {
  const day = 3, row = { id: 779001, key: 'bills', cents: 2000, payee: 'ZZ123 TFR-TO C/C', when: day, sync: day, label: 'Payment, Transfer' };
  const event = { start: day, rows: [row], entries: [{ id: 779001, key: 'bills', cents: 2000, day }] };
  const { data, qualified } = await observation(73, day, [event], undefined, world(73, day, [event]));
  assert.ok(qualified);
  const tx = data.liveOverlay.currentPeriodActuals.transactions.find(item => item.amount === 20);
  assert.ok(tx?.coverageRef, 'the invented transfer has an internal identifier to protect');

  const periods = { monthly: [] };
  const page = await loadStackPage({ data, periods });
  const recommendation = page.context().recommendation;
  const view = recommendation.payPeriodViews.find(item => item.role === 'active');
  const payments = JSON.parse(JSON.stringify(view.stackSummary.credit.unconfirmedPayments));
  assert.deepEqual(payments.map(payment => [payment.amount, payment.date]), [[20, tx.date]], 'the payment itself is still published');
  assert.ok(payments.every(payment => Object.keys(payment).every(key => ['amount', 'date', 'reason', 'silentDestination'].includes(key))));
  const published = strings(view.stackSummary);
  assert.equal(published.has('payerCoverageRef'), false);
  assert.equal(published.has(tx.coverageRef), false, 'nor under any other key');
  const packet = buildPacket({ data, periods, questionsMarkdown: '', env: {}, now: date(day) + 'T19:00:00Z' });
  assert.equal(strings(packet).has(tx.coverageRef), false, 'the assistant never sees it either');

  // Still used in-process: the payment is deducted once, as an unassigned payment, and is not spending in the Budget as well.
  const without = await observation(73, day, [], undefined, world(73, day, []));
  const quiet = F.recommend(without.data.plan, F.budgetAsOf(without.data), F.budgetRecommendInputs(without.data))
    .payPeriodViews.find(item => item.role === 'active');
  assert.equal(view.stackSummary.surplus.unassignedPayments, 20);
  assert.equal(Math.round((quiet.stackSummary.surplus.amount - view.stackSummary.surplus.amount) * 100), 2000, 'Surplus falls by the 20 exactly once');
  // A 20 account transfer that is no card payment is Budget spending: Forecast matches it back to its own ledger row by the
  // identifier and drops it from the unassigned payments. Losing that match would take the same 20 twice.
  const moved = { ...event, rows: [{ ...row, payee: 'AB123 TFR-TO 1234567' }] };
  const other = await observation(73, day, [moved], undefined, world(73, day, [moved]));
  const once = F.recommend(other.data.plan, F.budgetAsOf(other.data), F.budgetRecommendInputs(other.data))
    .payPeriodViews.find(item => item.role === 'active').stackSummary;
  const before = quiet.stackSummary.surplus;
  assert.deepEqual(once.credit.unconfirmedPayments, []);
  assert.equal(Math.round((once.surplus.terms.household - before.terms.household) * 100), 2000, 'it is Budget spending');
  assert.equal(Math.round((before.amount - once.surplus.amount) * 100), 2000, 'and Surplus falls by the 20 exactly once');

  // The admission check: the row as published passes the row test, and the same row carrying the identifier is refused.
  const credit = extra => ({ unconfirmedPayments: [{ ...payments[0], ...extra }] });
  const { amount, trust, terms, unassignedPayments } = JSON.parse(JSON.stringify(view.stackSummary.surplus));
  const surplus = { amount, trust, terms, unassignedPayments }, proof = admissionRecordProof();
  assert.equal(proof(surplus, structuredClone(surplus), credit({})), true);
  assert.equal(proof(surplus, structuredClone(surplus), credit({ payerCoverageRef: tx.coverageRef })), false);
  assert.equal(proof(surplus, structuredClone(surplus), credit({ amount: 21 })), false, 'and still refuses a wrong total');
  // #2528: one the bank still shows as pending is in no list; the published pending total stands for it, to the cent.
  const waiting = pendingUnassigned => ({ unconfirmedPayments: [], pendingUnassigned });
  assert.equal(proof(surplus, structuredClone(surplus), waiting(20)), true);
  for (const wrong of [21, 0, -20, undefined]) assert.equal(proof(surplus, structuredClone(surplus), waiting(wrong)), false);
  assert.equal(proof(surplus, structuredClone(surplus), { ...credit({}), pendingUnassigned: 20 }), false, 'nor one payment as both');
  console.log('payer identifier not published: ok');
})().catch(error => { console.error(error); process.exitCode = 1; });
