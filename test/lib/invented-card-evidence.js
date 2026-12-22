'use strict';
/* SWITCH2: invented card evidence for test worlds that carry no card at all.
 *
 * The candidate's Credit deduction is exact-or-dash: with no card evidence its new-charges figure is unknown, the Credit
 * adjustment is unknown, and Balance After Deductions / Surplus read as a dash (null), not a wrong sum. A test whose subject is
 * the arithmetic identity (income - bills - household budget = Surplus) therefore needs a world in which the cards are known.
 * Owner ruling 2026-12-18: give those setups invented card data and leave their identity assertions as they were.
 *
 * What this adds: every card in the engine's fixed roster that the world does not already declare, each an invented
 * revolving card with a known 0 balance dated on the as-of day, no limit use, no activity. A known 0 balance dated inside the
 * period is the evidence the Forecast's V4 rule accepts as "owes nothing to repay" (public/forecast-card-period.js, knownZeroBalance),
 * so the Credit deduction is a known 0 and every identity in the world keeps the figures it was written with. Cards the world
 * already declares are left exactly as they are. No names or figures belong to any household.
 *
 * Found by probe on the overlay: all five roster cards are needed (a subset still leaves the deduction unknown).
 */
const ROSTER = Object.freeze(['travelvisa', 'cashback', 'tdcc', 'triangle', 'mbna']);

function inventedZeroCards(asOf, existing = []) {
  const have = new Set((existing || []).map(card => card && card.id));
  return ROSTER.filter(id => !have.has(id)).map(id => ({
    id, label: 'Invented card ' + id, structure: 'Revolving', secured: false,
    balance: 0, pending: 0, rate: 0.2, limit: 1000, evidenceDate: asOf,
  }));
}

// debts: what the world already declares. Returns the declared cards plus the invented zero-balance roster cards.
function withInventedCards(asOf, debts = []) {
  return [...(debts || []), ...inventedZeroCards(asOf, debts)];
}

module.exports = { ROSTER, inventedZeroCards, withInventedCards };

// Card-period endpoint evidence (atlas-card-period-balance-evidence/v1) for worlds that call Forecast directly with no live observation.
// Every card in `debts` gets a confirmed opening point at `start` and a confirmed closing point at `through`, both at the card's declared
// balance (an invented card with no movement in the period), each with its own evidence reference. Pass the result as
// opts.cardPeriodBalanceEvidence. No figure here belongs to any household.
function inventedCardBalanceEvidence({ asOf, start, through = asOf, debts }) {
  const point = (id, date, amount, claim) => ({ confirmed: true, currency: 'CAD', date, amount, temporalClaim: claim,
    evidenceRef: 'invented-' + id + '-' + date + '-' + claim });
  return { schema: 'atlas-card-period-balance-evidence/v1', currency: 'CAD', asOf, start, through,
    cards: (debts || []).filter(d => d && d.id && d.id !== 'heloc' && Number.isFinite(d.balance)).map(d => ({ id: d.id,
      opening: point(d.id, start, d.balance, 'before-period-posted-movements'),
      closing: point(d.id, through, d.balance, 'through-published-posted-coverage') })) };
}
module.exports.inventedCardBalanceEvidence = inventedCardBalanceEvidence;

// Full invented card evidence for a world that calls Forecast directly: a live overlay that dates every declared card's balance, a
// ledger window declared complete, a proven sync row per card, and the endpoint packet above. Use:
//   const ev = inventedCardLedger({ asOf, start, debts });  // debts = withInventedCards(...)
//   packet = { ...packet, ...ev.packetFields };  opts = { ...opts, debts, cardLiveOverlay: ev.cardLiveOverlay, cardPeriodBalanceEvidence: ev.cardPeriodBalanceEvidence }
// Every card has no movement in the period (balance at the start = balance at the as-of). No figure belongs to any household.
function inventedCardLedger({ asOf, start, debts, coverageStart = start, coverageThrough = asOf }) {
  const cards = (debts || []).filter(d => d && d.id && d.id !== 'heloc');
  return {
    cardLiveOverlay: { applied: true, overlays: cards.map(d => ({ locator: 'debts:' + d.id, field: 'balance', proposedValue: d.balance, evidenceDate: asOf })) },
    cardPeriodBalanceEvidence: inventedCardBalanceEvidence({ asOf, start, through: asOf, debts }),
    packetFields: {
      cardCoverageRequired: true, cardCoverageUnconfirmed: [], currencyUnconfirmed: [],
      transactionWindow: { startDate: coverageStart, endDate: coverageThrough, complete: true, hasMore: false, truncated: false },
      syncEvidence: cards.map(d => ({ id: d.id, role: 'revolving-credit', syncEvidence: 'proven', fields: { last_fetch: true } })),
    },
  };
}
module.exports.inventedCardLedger = inventedCardLedger;

// One call for a direct Forecast.recommend / budgetRecommendInputs opts object: returns opts with the declared cards plus the invented
// roster, the card live overlay, the endpoint packet, and (when there is a current-period packet, or one is wanted) the ledger
// fields merged into that packet. `start` is the pay period's first day. `packet: true` creates an empty complete packet.
function inventedCardOpts(asOf, start, opts = {}, { packet = false } = {}) {
  const debts = withInventedCards(asOf, opts.debts || []);
  const ev = inventedCardLedger({ asOf, start, debts });
  let actuals = opts.currentPeriodActuals;
  if (!actuals && packet) actuals = { schema: 'atlas-current-period-actuals/v1', observationAsOf: asOf, coverageStart: start, coverageThrough: asOf,
    pendingCoverage: 'complete', transactionCoverage: 'complete', transactions: [], representedActuals: [] };
  if (actuals) actuals = { ...actuals, ...ev.packetFields, transactionWindow: actuals.transactionWindow || ev.packetFields.transactionWindow,
    syncEvidence: actuals.syncEvidence || ev.packetFields.syncEvidence };
  return { ...opts, debts, cardLiveOverlay: opts.cardLiveOverlay || ev.cardLiveOverlay,
    cardPeriodBalanceEvidence: opts.cardPeriodBalanceEvidence || ev.cardPeriodBalanceEvidence, ...(actuals ? { currentPeriodActuals: actuals } : {}) };
}
module.exports.inventedCardOpts = inventedCardOpts;

// Forecast.recommend over a world that has no card evidence: a first pass finds the current pay period's first day, the second
// pass runs with the invented card evidence for that period (see inventedCardOpts). Owner ruling 2026-12-18.
function recommendWithInventedCards(F, plan, asOf, opts = {}, flags = { packet: true }) {
  const first = F.recommend(plan, asOf, opts);
  const start = ((first && first.payPeriodViews) || []).find(v => v.timelineRole === 'current' || v.role === 'active')?.start || asOf;
  // Invented card-coverage opening (confirmed, no purchases) at the pay-period start, so card purchase coverage is ready.
  if (!plan.cardPurchaseCoverage) plan = Object.assign({}, plan, { cardPurchaseCoverage: {
    rule: 'aggregate-per-card-per-pay-period',
    opening: { asOf: start, confirmed: true, currency: 'cad', fundingAccountId: 'chequing-a', purchases: [] } } });
  return F.recommend(plan, asOf, inventedCardOpts(asOf, start, opts, flags));
}
module.exports.recommendWithInventedCards = recommendWithInventedCards;

// Card endpoint evidence for an OBSERVED world (the ledger simulator's household world, or any world that reaches Forecast through
// Live.fromObservation). Mutates `data` in place (the caller owns it; it is a fresh observation result):
//  - adds the invented known-zero roster cards the observation did not declare;
//  - for every non-HELOC card, emits the two endpoint points atlas-card-period-balance-evidence/v1 asks for. The closing point is the
//    card's declared balance at the as-of; the opening point is that balance less the card's own posted movement in the period, summed
//    from the observation's transaction rows (`liveOverlay.currentPeriodActuals.transactions`, role revolving-credit, posted, dated
//    inside [period start, as-of]). So closing - opening equals the card's posted movement by construction of the journal, which is the
//    reconciliation the candidate checks, and a card with no movement gets equal points;
//  - adds a sync row where the observation left a card out; a sync row that is not proven (a manual card with no feed) is attested proven,
//    see the comment at that line. It adds NO balance overlay rows: the cases that test the 'no overlay row' path (card-match-proven-date,
//    quiet-card-reading-date) need the observation's own dating left alone, and the cards in the simulator already carry it.
// The period start comes from a first Forecast pass over the observed data (the current pay period's first day).
// No figure here belongs to any household.
// `unread` names cards whose bank feed the world cut on purpose. They get no evidence at all.
function withSimulatorCardEvidence(data, F, unread = []) {
  const lo = data && data.liveOverlay;
  if (!lo || lo.applied !== true) return data;
  const asOf = data.meta && data.meta.asOf;
  data.debts = withInventedCards(asOf, data.debts || []);
  const first = F.recommend(data.plan, asOf, F.budgetRecommendInputs(data, { periods: [], settlementEvidence: null }));
  const view = ((first && first.payPeriodViews) || []).find(v => v.timelineRole === 'current' || v.role === 'active');
  const start = view && view.start;
  if (!start) return data;
  const packet = lo.currentPeriodActuals || {};
  const rows = Array.isArray(packet.transactions) ? packet.transactions : [];
  const cards = data.debts.filter(d => d && d.id && d.id !== 'heloc' && Number.isFinite(d.balance) && !unread.includes(d.id));
  const cents = n => Math.round(Number(n) * 100);
  const point = (id, date, amountCents, claim) => ({ confirmed: true, currency: 'CAD', date, amount: amountCents / 100,
    temporalClaim: claim, evidenceRef: 'invented-sim-' + id + '-' + date + '-' + claim });
  lo.cardPeriodBalanceEvidence = { schema: 'atlas-card-period-balance-evidence/v1', currency: 'CAD', asOf, start, through: asOf,
    cards: cards.map(d => {
      const moved = rows.filter(t => t && t.accountRole === 'revolving-credit' && (t.atlasAccountId || t.account) === d.id
        && t.pending === false && t.date >= start && t.date <= asOf).reduce((s, t) => s + cents(t.amount), 0);
      return { id: d.id, opening: point(d.id, start, cents(d.balance) - moved, 'before-period-posted-movements'),
        closing: point(d.id, asOf, cents(d.balance), 'through-published-posted-coverage') };
    }) };
  lo.overlays = Array.isArray(lo.overlays) ? lo.overlays : [];
  const sync = Array.isArray(packet.syncEvidence) ? packet.syncEvidence : (packet.syncEvidence = []);
  for (const d of cards) {
    const row = sync.find(r => r && r.id === d.id);
    if (!row) sync.push({ id: d.id, role: 'revolving-credit', syncEvidence: 'proven', fields: { last_fetch: true } });
    // A manual card the observation marks sync 'absent' (no feed) is attested complete here: the world declares its ledger window complete and
    // its rows are in the packet. Without this the candidate withholds that card's deduction by design (a $0 target with unknown new
    // charges is not published), and so Balance After Deductions and the Surplus. The invented card owes this attestation to the setup.
    else if (row.syncEvidence !== 'proven') { row.syncEvidence = 'proven'; row.fields = { last_fetch: true }; delete row.reason; }
  }
  return data;
}
module.exports.withSimulatorCardEvidence = withSimulatorCardEvidence;
