'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Live = require('../../scripts/live-plan');
const Memory = require('../../scripts/server-observation-memory');
const { date, providerId, world } = require('./household');
const { fetchPayload } = require('./transport');
const { loadStackPage } = require('../lib/budget-page-harness');

const SEED = 73;
const DAY = 5;
const stamp = day => date(day) + 'T18:00:00.000Z';

async function observe(kind) {
  const sourceDay = kind === 'coherent-yesterday' ? DAY - 1 : DAY;
  const input = world(SEED, sourceDay, []);
  input.payload.fetchedAt = stamp(DAY);
  input.payload.transactionWindow.endDate = date(DAY);
  const weekly = input.payload.plaid_accounts.find(row => row.id === providerId('weekly'));
  if (kind === 'undated') delete weekly.balance_last_update;
  if (kind === 'conflict') input.payload.plaid_accounts.push({ ...weekly, balance: '333.33' });
  if (kind === 'missing') input.payload.plaid_accounts = input.payload.plaid_accounts.filter(row => row !== weekly);
  const evidence = await fetchPayload(input.payload, DAY, kind === 'mixed' ? 'account-behind' : null, input.previousWeekly);
  const env = { ATLAS_LIVE_OVERLAY: 'live', LUNCHMONEY_ACCESS_TOKEN: 'SYNTHETIC-CREDENTIAL-CANARY',
    ATLAS_LUNCHMONEY_API_BASE: 'http://127.0.0.1:9/v2',
    ATLAS_PROVIDER_ACCOUNT_MAP_JSON: JSON.stringify({ ...input.accountMap, scope: 'live' }) };
  const identityPath = path.resolve(__dirname, '../../docs/connectivity/transaction-identity.json');
  const read = fs.readFileSync;
  fs.readFileSync = (file, ...options) => {
    if (typeof file !== 'string' || path.resolve(file) !== identityPath) return read(file, ...options);
    const identity = JSON.stringify(input.identity);
    return options[0] ? identity : Buffer.from(identity);
  };
  try {
    let receipt;
    const data = await Live.applyForServer(input.data, env, {
      evidence: { schema: Memory.SCHEMA, payload: evidence },
      onObservation(check) { receipt = check; },
    });
    return { data, receipt, opening: input.data.plan.startingCash.breakdown };
  } finally { fs.readFileSync = read; }
}

async function render(data) {
  const page = await loadStackPage({ data });
  assert.equal(page.status(), 'rendered');
  const recommendation = page.context().recommendation;
  const active = recommendation.payPeriodViews.find(view => view.start === page.selectedKey());
  assert.equal(active.role, 'active');
  const next = recommendation.payPeriodViews.find(view => view.timelineRole === 'next');
  assert.ok(next && page.periodKeys().includes(next.start), 'the next chip survives a cold refusal');
  // The served refresh-trust record (scripts/refresh-trust.js) is the text the household is given about the refusal;
  // the Stack page carries it in its context. Its published limit and note texts are read, not the retired page's markup.
  const served = page.context().data.refreshTrust;
  const trust = [...(served.coverageLimits || []), ...(served.unresolvedMaterial || [])].map(row => row.text).join(' ');
  return { active, next, trust, waterfall: page.blockHtml('waterfall') };
}

async function proveCashRefusalPresentation() {
  const prior = await observe('coherent-yesterday');
  assert.equal(prior.receipt.qualified, true);
  assert.equal(prior.data.meta.asOf, date(DAY - 1));
  const saved = await render(prior.data);
  assert.ok(Number.isFinite(saved.active.stackSummary.surplus.amount));

  // #1714: one account a day behind no longer blanks the current period.
  // The other figures print, and only the lagging account's item shows to
  // confirm: its row keeps yesterday's date, the trust packet reads
  // partially-current with the stale-balance limit, and the Cash-needed
  // sheet names exactly that account. The next period's opening stays
  // unpublished — it is projected from the unconfirmed cash — while its
  // chip still prints its surplus.
  const mixed = await observe('mixed');
  assert.equal(mixed.receipt?.qualified, true, 'mixed qualifies');
  assert.equal(mixed.data.liveOverlay.applied, true, 'mixed applies the overlay');
  assert.equal(mixed.data.meta.asOf, date(DAY), 'mixed advances to today');
  assert.equal(mixed.data.refreshTrust.displayState, 'attention-needed', 'mixed asks for attention: the lagging balance is withheld');
  assert.ok(mixed.data.refreshTrust.coverageLimits.some(row => row.id === 'required-cash-balance-stale'),
    'mixed carries the stale-balance coverage limit');
  const lagging = mixed.data.plan.startingCash.breakdown.find(row => row && row.id === 'chequing-b');
  const fresh = mixed.data.plan.startingCash.breakdown.find(row => row && row.id === 'chequing-a');
  assert.ok(lagging && lagging.evidenceDate === date(DAY - 1), 'mixed keeps yesterday as the lagging account date');
  assert.equal(lagging.value, null, 'mixed withholds the lagging balance (never summed with today\'s readings)');
  assert.ok(fresh && fresh.evidenceDate === date(DAY), 'mixed dates the accounts that read today');
  assert.equal(mixed.data.liveOverlay.observedCash.complete, false, 'mixed leaves observed cash incomplete');
  assert.ok(!(mixed.data.liveOverlay.observedCash.accounts || []).some(row => row && row.id === 'chequing-b'),
    'mixed omits the lagging account from observed cash');
  const live = await render(mixed.data);
  const liveSummary = live.active.stackSummary;
  // Atlas blocker 1 (#2196), both sides in one served case. Withheld: everything built on the
  // combined opening cash (surplus after deductions, balance after deductions, predicted ending,
  // available). Kept: the figures that do not depend on it (period income and the Household hold).
  assert.equal(live.active.operatingPlanUnavailable, false, 'mixed keeps the current plan for its independent figures');
  assert.ok([liveSummary.income.total.amount, live.active.budgetHold].every(Number.isFinite),
    'mixed keeps the qualified current-period income and Household hold printing');
  // RP-PLAN re-point (amendment 3.3: Surplus always shows a number when income, bills and budget are known; 3.1-2: plan
  // is separate from cash). Surplus after deductions is income less its deductions; it never reads the opening cash, so a
  // lagging account does not withhold it. Everything that IS built on the combined opening cash stays withheld, exactly as
  // before (no mixed-day sum). Hand derivation (an identity over independently published pieces, no product total read):
  // Surplus = income - bills - Household - mortgage - credit, where income is the period's published income total, bills is
  // the published Bills "other" part and Household is the published Household hold; to the cent.
  assert.ok([live.active.balanceAfterDeductions, live.active.predictedEndingBalance, live.active.available]
    .every(value => value == null), 'mixed withholds every figure built on the withheld opening cash (no mixed-day sum)');
  const t = liveSummary.surplus.terms || {};
  const cents = v => Math.round(Number(v) * 100);
  assert.ok(Number.isFinite(liveSummary.surplus.amount) && [t.income, t.bills, t.household, t.mortgage, t.credit].every(Number.isFinite),
    'mixed (3.3): income, bills and Budget are known, so Surplus shows a number with all its terms');
  assert.equal(cents(t.income), cents(liveSummary.income.total.amount), 'mixed (3.3): the Surplus income term is the published period income');
  assert.equal(cents(t.household), cents(live.active.budgetHold), 'mixed (3.3): the Surplus Household term is the published Household hold');
  assert.equal(cents(t.bills), cents(liveSummary.bills.other), 'mixed (3.3): the Surplus bills term is the published Bills part');
  assert.equal(cents(liveSummary.surplus.amount), cents(t.income) - cents(t.bills) - cents(t.household) - cents(t.mortgage) - cents(t.credit),
    'mixed (3.3): Surplus = income - bills - Household - mortgage - credit, to the cent (no opening cash in it)');
  const signedExact = v => (v < 0 ? '\u2212' : '+') + '$' + Math.abs(v).toFixed(2).replace(/\.00$/, '').replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  assert.ok(live.waterfall.includes('data-source="stackSummary.surplus.amount">' + signedExact(liveSummary.surplus.amount) + '<'),
    'mixed (3.3) prints the published Surplus on the slab, signed, to the cent (no dash)');
  assert.ok(Number.isFinite(live.next.stackSummary.surplus.amount), 'mixed keeps the next chip printing');
  assert.equal(live.next.opening, null, 'mixed withholds the next opening, projected from unconfirmed cash');
  assert.match(live.trust, /A required spendable-cash balance is dated before today/,
    'mixed names the stale balance in the trust text');
  assert.doesNotMatch(live.trust, /Live balances were not fresh enough/,
    'mixed no longer carries the whole-cohort refusal');
  const stale = (live.active.fromTodayFunding?.evidenceFailures || [])
    .filter(row => row && row.code === 'cash-account-stale');
  assert.equal(stale.length, 1, 'mixed names exactly one stale account');
  assert.equal(stale[0].accountLabel, lagging.label, 'mixed names the lagging account');

  for (const [kind, reason, limit, copy] of [
    ['missing', 'missing-live-cash-evidence', 'missing-live-cash-evidence',
      /Required live cash evidence was missing, so the dated opening was kept\./],
    ['undated', 'unknown-live-cash-evidence', 'unknown-live-cash-evidence',
      /A required live cash balance was unknown, so the dated opening was kept\./],
    ['conflict', 'conflicting-live-cash-evidence', 'conflicting-live-cash-evidence',
      /Required live cash evidence conflicted, so the dated opening was kept\./],
  ]) {
    const failed = await observe(kind);
    assert.equal(failed.receipt?.qualified, false, kind);
    assert.equal(failed.data.liveOverlay.applied, false, kind);
    assert.equal(failed.data.liveOverlay.reason, reason, kind + ' retains the cohort refusal');
    assert.deepEqual(failed.data.plan.startingCash.breakdown, failed.opening, kind + ' retains the dated opening');
    const cold = Live.withoutCompleteRefresh(failed.data);
    const shown = await render(cold);
    const summary = shown.active.stackSummary;
    assert.equal(shown.active.operatingPlanUnavailable, true, kind);
    assert.deepEqual([summary.income.total.amount, summary.surplus.amount, summary.billsAccount.now.amount,
      shown.active.budgetHold, shown.active.balanceAfterDeductions, shown.next.opening], [null, null, null, null, null, null], kind);
    assert.match(shown.waterfall, /Surplus after deductions<\/div>[^\n]*class="wf-dash"[^>]*>\u2014<\/span>/u, kind);
    assert.ok(cold.refreshTrust.coverageLimits.some(row => row.id === limit), '#1714 ' + kind + ' has its own trust reason');
    assert.match(shown.trust, copy, kind + ' names its own reason in the trust text');
    assert.doesNotMatch(shown.trust, /Live balances were not fresh enough/,
      kind + ' no longer carries the whole-cohort stale wording');
  }
}

module.exports = { proveCashRefusalPresentation };
