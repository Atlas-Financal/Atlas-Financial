'use strict';
/* Switch guard (GUARD-B4). Covers the MONEY of AFTER-THE-SWITCH item (D), "partial-head M1 note suppressed": the partial Credit
 * subtotal and the Credit head pair. The deferred gate case partial-credit-head-subtotal (its first failure is the visible note
 * wording) names this guard in its record. This guard reads no note and no wording: only figures and which cards they cover.
 *
 * Invented world: the aggregate card-coverage world (test/fixtures/card-coverage-aggregate-world.js), built exactly as gate case
 * partial-credit-head-subtotal builds it: as-of 2026-10-06 (pay period Oct 2 - Oct 15), every account fetched that day, the
 * plan's obligations removed (so no card has a minimum this period), no identity rules. The roster has six Credit lines:
 * travelvisa (the card the rows land on), cashback, tdcc, triangle, mbna and the HELOC.
 *
 * Hand arithmetic (written from those inputs, not read back from Atlas):
 *   World P (partial): one 40 purchase on travelvisa on Oct 3; no payment to any card.
 *     travelvisa is the only card with posted account evidence: spent 40, repaid 0 (no payment). Every other listed card has no
 *     figure (no account evidence), so the canonical head pair is withheld whole (null / null) and Forecast publishes the
 *     display-only subtotal over the one card with a complete pair:
 *       subtotal cards  = [travelvisa]
 *       subtotal spent  = 40                       (the one purchase)
 *       subtotal repaid = 0                        (nothing paid)
 *     Credit head pair = sum of the six rows (R29): travelvisa paid 0 / total max(spent 40, minimum 0) = 40; the five others
 *       0 / 0 (unknown sides print $0, R31; the HELOC has no minimum due) -> paid 0 + 0x5 = 0, total 40 + 0x5 = 40 -> "$0 / $40".
 *       Here the head pair and the subtotal pair coincide: $0 / $40.
 *   World T (two cards): the same purchase, and a second invented card mbna added with account evidence and no rows.
 *     mbna has a proved zero pair (spent 0, repaid 0), so it joins: subtotal cards = [travelvisa, mbna] (roster order),
 *       subtotal spent = 40 + 0 = 40, subtotal repaid = 0 + 0 = 0; head pair 0 / 40 as above -> "$0 / $40".
 *   World Z (zero control): no rows. travelvisa has a proved zero pair: subtotal [travelvisa], spent 0, repaid 0; head "$0 / $0".
 *   In every world the subtotal is no more than the head total, and never claims a card it does not cover.
 *
 * Breaks this guard was shown red under (GUARD-B4 LOG, product restored byte for byte each time):
 *   D3 the subtotal's spent side reads $1 high (forecast-card-period.js);
 *   D4 the subtotal's repaid side is summed from the spent side (forecast-card-period.js);
 *   D5 a listed card with no figure joins the subtotal (forecast-card-period.js);
 *   D1 the Credit head's paid figure prints $1 high (stack-credit.js, DEF1's D1).
 * DEF1's D2 (the rendered subtotal-pair branch, stack-credit.js:361) is not reachable on the current period: the head prints
 * Forecast's rowTotals whenever they are published (stack-credit.js:357), so that break moves no printed figure (see LOG).
 */
const assert = require('node:assert/strict');
const Live = require('../../scripts/live-plan');
const { loadStackPage } = require('../lib/budget-page-harness');

const identity = { rules: [], billPaymentPayees: [] };
const registry = require.resolve('../../docs/connectivity/transaction-identity.json');
const worldPath = require.resolve('../fixtures/card-coverage-aggregate-world');
const backfill = require.resolve('../fixtures/card-backfill-data');
const DAY = '2026-10-06';

// The aggregate world with an empty identity registry, loaded fresh and the module cache put back afterwards.
function loadWorld() {
  const modules = [registry, backfill, worldPath];
  const prior = modules.map(id => require.cache[id]);
  require.cache[registry] = { id: registry, loaded: true, exports: identity };
  try { return require(worldPath).world; }
  finally { modules.forEach((id, i) => { if (prior[i]) require.cache[id] = prior[i]; else delete require.cache[id]; }); }
}

async function serve(rows, extra = {}) {
  const world = loadWorld();
  const input = world(rows, { asOf: DAY, minimumDate: '2026-09-25', identity, ...extra, edit(candidate) {
    candidate.data.plan.obligations.length = 0;
    for (const account of candidate.payload.accounts)
      account.last_fetch = account.plaid_last_successful_update = account.updated_at = account.balance_last_update = DAY + 'T17:00:00Z';
  } });
  const { data } = Live.fromObservation(input);
  const page = await loadStackPage({ data });
  assert.equal(page.status(), 'rendered');
  const view = page.context().recommendation.payPeriodViews.find(row => row.role === 'active');
  const totals = view.stackSummary.credit.totals;
  const html = page.blockHtml('credit');
  const head = (/<button class="stack-credit-head"[\s\S]*?<\/button>/.exec(html) || [''])[0];
  const pairText = (/data-stack-credit-total[^>]*>([\s\S]*?)<\/span><\/span>/.exec(head) || [])[1] || '';
  const printed = pairText.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
  const sub = totals.currentSubtotal;
  return {
    printed,
    // Array.from: the page runs in its own VM realm; the copy is a plain array of this realm for deepEqual.
    sub: sub ? { ids: Array.from(sub.ids, String), spent: sub.spent.amount, repaid: sub.repaid.amount } : null,
    head: [totals.currentRepaid?.amount ?? null, totals.currentSpent?.amount ?? null],
  };
}

const PURCHASE = ['card', 40, '2026-10-03', 'purchase'];

async function provePartialSubtotalSumsIncludedCards() {
  // World P: subtotal [travelvisa] 40 spent / 0 repaid; canonical head withheld; printed head pair $0 / $40.
  const p = await serve([PURCHASE]);
  assert.deepEqual(p.head, [null, null], 'partial: the canonical head pair stays withheld whole');
  assert.deepEqual(p.sub, { ids: ['travelvisa'], spent: 40, repaid: 0 },
    'partial: the subtotal covers travelvisa only, spent 40 (the one purchase), repaid 0 (nothing paid)');
  assert.equal(p.printed, '$0 / $40', 'partial: the Credit head pair is the sum of the rows, paid 0 / total 40');

  // World T: mbna's proved zero joins; 40 + 0 spent, 0 + 0 repaid.
  const t = await serve([PURCHASE], { twoCards: true });
  assert.deepEqual(t.sub, { ids: ['travelvisa', 'mbna'], spent: 40, repaid: 0 },
    'two cards: the subtotal covers travelvisa and mbna, spent 40 + 0 = 40, repaid 0 + 0 = 0');
  assert.equal(t.printed, '$0 / $40', 'two cards: the Credit head pair is paid 0 / total 40');

  // World Z: nothing bought, nothing paid.
  const z = await serve([]);
  assert.deepEqual(z.sub, { ids: ['travelvisa'], spent: 0, repaid: 0 }, 'zero: the subtotal is a proved 0 / 0 over travelvisa');
  assert.equal(z.printed, '$0 / $0', 'zero: the Credit head pair is $0 / $0');

  // In every world the subtotal's spent side never exceeds the head total it sits under (40, 40, 0).
  for (const [name, w, total] of [['partial', p, 40], ['two cards', t, 40], ['zero', z, 0]])
    assert.ok(w.sub.spent <= total && w.sub.repaid <= w.sub.spent, name + ': subtotal ' + JSON.stringify(w.sub) + ' within head total ' + total);
}

module.exports = { provePartialSubtotalSumsIncludedCards };
