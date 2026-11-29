'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const Forecast = require('../../public/forecast');
const Live = require('../../scripts/live-plan');
const Assistant = require('../../scripts/assistant-packet');
const { capturePages } = require('../../scripts/figures-page-capture');
const { world } = require('../fixtures/card-coverage-aggregate-world');

const ROOT = path.join(__dirname, '..', '..');
const CHARGE = 60;
const MINIMUM = 25;
const purchase = extra => ['card', CHARGE, null, 'purchase', extra];
const pending = { is_pending: true, status: 'pending' };

function observe(rows, billsBalance, lateCost = false) {
  const input = world(rows, { identity: { rules: [], billPaymentPayees: [] }, edit(candidate) {
    candidate.payload.accounts[0].balance = billsBalance;
    // The opening issuer stock contains only the posted debit in these cases.
    candidate.payload.accounts[3].balance = 400 + CHARGE;
    for (const account of candidate.payload.accounts) account.last_fetch = candidate.asOf + 'T17:00:00Z';
    if (lateCost) {
      candidate.data.plan.defaults.targetBuffer = 20;
      candidate.data.plan.bills = [{ id: 'invented-cost', label: 'Invented cost', amount: 5000,
        frequency: 'once', date: '2026-11-15', confidence: 'confirmed', payingAccount: 'chequing-a' }];
    }
  } });
  const { data } = Live.fromObservation(input);
  assert.equal(data.liveOverlay.applied, true);
  const advice = Forecast.recommend(data.plan, input.asOf,
    Forecast.budgetRecommendInputs(data, { periods: [], settlementEvidence: null }));
  const periods = { asOf: input.asOf, periods: {
    ytd: { label: 'Invented', months: 6, spending: [{ label: 'Groceries', total: 1800 }] },
  } };
  const { runs: [page] } = capturePages(data, periods, ROOT, { instrument: false, recordHtml: true });
  assert.deepEqual(page.loadErrors, []);
  assert.equal(page.states[0].error, null);
  const packet = Assistant.buildPacket({ data, periods, questionsMarkdown: '', env: {}, now: input.payload.fetchedAt });
  return { advice, html: page.states[0].html, packet: packet.forecast.recommendation };
}

function provePendingTwinVerdict() {
  const billsBalance = 500;
  const twin = observe([purchase(), purchase(pending)], billsBalance);
  assert.equal(twin.advice.cardPurchaseCoverage.estimateBasis, 'card-purchase-replacement-unresolved');
  assert.equal(twin.advice.cardPurchaseCoverage.reservedCash, 2 * CHARGE);
  assert.ok(billsBalance - MINIMUM > 2 * CHARGE, 'today can fund even both possible charges');
  assert.deepEqual([twin.advice.mode, twin.advice.holds, twin.advice.infeasible, twin.advice.weekly],
    [null, null, null, null], 'an unevaluated twin cannot publish a negative plan verdict');
  assert.deepEqual([twin.packet.mode, twin.packet.holds, twin.packet.infeasible, twin.packet.weekly],
    [null, null, null, null], 'the packet carries the same unknown verdict');
  assert.match(twin.html['status-band'], /Current plan unavailable/);
  assert.doesNotMatch(twin.html['status-band'] + twin.html['payday-answer-body'], /INFEASIBLE|Stay under this/);
  assert.match(twin.html['operating-surface-body'], /Payday check unavailable/);
  assert.equal(twin.html['score-note'], twin.advice.cardPurchaseCoverage.estimateReason);
  assert.equal(twin.html.phases || '', '');

  for (const rows of [
    [purchase()],
    [purchase({ ...pending, plaid_metadata: { transaction_id: 'invented-pending' } }),
      purchase({ plaid_metadata: { transaction_id: 'invented-posted', pending_transaction_id: 'invented-pending' } })],
  ]) {
    const qualified = observe(rows, billsBalance);
    assert.equal(qualified.advice.cardPurchaseCoverage.reservedCash, CHARGE);
    assert.deepEqual([qualified.advice.mode, qualified.advice.holds, qualified.advice.infeasible], ['normal', true, null]);
    assert.ok(Number.isFinite(qualified.advice.weekly));
    assert.match(qualified.html['status-band'], /On plan/);
  }

  const reached = observe([purchase()], 100, true);
  const gap = 20 + CHARGE - (100 - MINIMUM + 4 * 1000 - 5000);
  assert.deepEqual([reached.advice.mode, reached.advice.holds, reached.advice.weekly], ['infeasible', false, 0]);
  assert.equal(reached.advice.infeasible.shortfall, gap);
  assert.equal(reached.packet.infeasible.shortfall, gap);
  assert.match(reached.html['status-band'], /INFEASIBLE[\s\S]+\$1,005\.00/);

  const mixed = observe([purchase(), purchase(pending)], billsBalance, true);
  assert.equal(mixed.advice.cardPurchaseCoverage.estimateBasis, 'card-purchase-replacement-unresolved');
  assert.ok(billsBalance - MINIMUM + 4 * 1000 < 5000, 'the later bill is short even with no card reserve');
  assert.deepEqual([mixed.advice.mode, mixed.advice.holds], ['infeasible', false],
    'a separate measured failure keeps its verdict when the twin is also unresolved');
}

module.exports = { provePendingTwinVerdict };
