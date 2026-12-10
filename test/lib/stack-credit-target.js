'use strict';
// Test helper for page tests that stub Forecast.stackCreditLines with invented lines: give each line the `target` Forecast
// publishes (OD-028) in the simplest case, equal to its minimum (no new charges above it, not over the limit). A minimum
// of "no-minimum-due-in-period" is a $0 target (nothing to repay); any other withheld minimum withholds the target. The
// page prints the published target and never computes it, so this keeps each stub's existing "X / minimum" reading, and
// the tests that need a target above the minimum set it explicitly. Invented data only.
function targetFromMinimum(line) {
  if (!line || typeof line !== 'object' || Object.hasOwn(line, 'target')) return line;
  const m = line.minimum || { amount: null, trust: 'unavailable', reasons: [] };
  const noneDue = m.amount == null && Array.isArray(m.reasons) && m.reasons.includes('no-minimum-due-in-period');
  const target = m.amount != null ? { amount: m.amount, trust: m.trust, reasons: [] }
    : noneDue ? { amount: 0, trust: 'calculated', reasons: [] }
    : { amount: null, trust: 'unavailable', reasons: ['minimum-unavailable'] };
  return { ...line, target: { ...target, newCharges: null, minimum: m.amount, overLimitBy: 0 } };
}
// OD-033: each stub line also gets the two fields Forecast publishes beside the target, worked here by hand the way Forecast
// works them, unless the stub sets them itself: paidToward, paidBack (posted payments onto the card; the stub's paid stands in for it,
// a withheld paid withholds it) and targetCovered (paid back has reached a target above $0). stillToPayBack likewise.
const cents = v => Math.round(v * 100);
function paidBackFields(line) {
  if (!line || typeof line !== 'object') return line;
  const out = { ...line };
  if (!Object.hasOwn(out, 'paidToward')) {
    out.paidToward = out.paid && out.paid.amount != null ? { amount: out.paid.amount, trust: out.paid.trust, reasons: [] }
      : { amount: null, trust: 'unavailable', reasons: ['paid-unavailable'] };
  }
  // paidBack: paidToward qualified for display (never negative), as Forecast publishes it.
  if (!Object.hasOwn(out, 'paidBack')) {
    out.paidBack = out.paidToward && out.paidToward.amount != null && out.paidToward.amount < 0
      ? { amount: null, trust: 'unavailable', reasons: ['payment-direction-unresolved'] } : out.paidToward;
  }
  const t = out.target && out.target.amount, w = out.paidBack && out.paidBack.amount;
  const known = t != null && w != null;
  if (!Object.hasOwn(out, 'targetCovered')) {
    out.targetCovered = known ? { value: cents(t) > 0 && cents(w) >= cents(t), trust: 'calculated', reasons: [] }
      : { value: 'unknown', trust: 'unavailable', reasons: [] };
  }
  // #2281 (b): the row's proved repayment of current spending, which Forecast publishes beside `paid`. A stub that does not set
  // it gets the stub's posted payments onto the card (the same hand-worked stand-in as paidBack above); a withheld paid withholds it.
  // Totals are never defaulted here: each test states its own currentSpent / currentRepaid, summed by hand.
  if (!Object.hasOwn(out, 'currentPurchaseRepayment') && out.id !== 'heloc' && out.state !== 'not-a-spend-card') {
    out.currentPurchaseRepayment = out.paidBack && out.paidBack.amount != null
      ? { amount: out.paidBack.amount, trust: out.paidBack.trust, reasons: [] }
      : { amount: null, trust: 'unavailable', reasons: ['paid-unavailable'] };
  }
  // The part of the payments that went to the minimum, as Forecast's minimumPaid publishes it (a hand-worked stand-in, unless the stub
  // sets it): the whole minimum when the stub says it is covered, the stub's paid (capped at the minimum) when it is not, withheld when
  // there is no minimum or coverage is unknown.
  if (!Object.hasOwn(out, 'minimumPaid')) {
    const m = out.minimum, cv = out.minimumCovered && out.minimumCovered.value;
    out.minimumPaid = m && m.amount != null && cv === true ? { amount: m.amount, trust: m.trust, reasons: [] }
      : m && m.amount != null && cv === false && out.paid && out.paid.amount != null
        ? { amount: Math.min(out.paid.amount, m.amount), trust: 'calculated', reasons: [] }
        : { amount: null, trust: 'unavailable', reasons: ['minimum-paid-unavailable'] };
  }
  // The sheet's current-purchase remainder (Spent minus the current-purchase Paid back, as Forecast publishes it), worked here by hand:
  // known only when both figures are known and the repayment does not exceed the spending; otherwise withheld, never a zero.
  if (!Object.hasOwn(out, 'currentPurchaseRemainder') && out.id !== 'heloc' && out.state !== 'not-a-spend-card') {
    const sp = out.spent, rp = out.currentPurchaseRepayment;
    const ok = sp && rp && sp.amount != null && rp.amount != null && cents(rp.amount) >= 0 && cents(rp.amount) <= cents(sp.amount);
    out.currentPurchaseRemainder = ok
      ? { amount: (cents(sp.amount) - cents(rp.amount)) / 100, trust: sp.trust === 'estimated' || rp.trust === 'estimated' ? 'estimated' : 'calculated', reasons: [] }
      : { amount: null, trust: 'unavailable', reasons: ['current-purchase-remainder-unavailable'] };
  }
  if (!Object.hasOwn(out, 'stillToPayBack')) {
    out.stillToPayBack = known ? { amount: Math.max(0, cents(t) - cents(w)) / 100, trust: 'calculated', reasons: [] }
      : { amount: null, trust: 'unavailable', reasons: [] };
  }
  return out;
}
const withTargets = lines => (Array.isArray(lines) ? lines.map(line => paidBackFields(targetFromMinimum(line))) : lines);
// Desk ruling (E) (#1573): Forecast publishes each view's Credit lines on the view (stackSummary.credit) and the page reads
// them there, calling no Forecast function. Page tests that stub Forecast.cardPeriodMovements / stackCreditLines keep their
// stubs: this stand-in plays Forecast, calling the stubs as Forecast does and placing the result on the selected view before
// the page reads it (no stub: no publication). Wrap a block renderer or a sheet's html with standIn.
function publishCredit(c) {
  const views = c && c.recommendation && Array.isArray(c.recommendation.payPeriodViews) ? c.recommendation.payPeriodViews : [];
  // Nothing to publish (no recommendation, or no payPeriodViews): a genuine no-op, e.g. a test that never renders Credit.
  if (!views.length) return;
  // Forecast marks the current view timelineRole 'current' (public/forecast.js:20011) and role 'active' (:602); it never uses role 'current'.
  const isCurrent = v => v && (v.timelineRole === 'current' || v.role === 'active');
  const view = c.selectedPeriodKey ? views.find(v => v && v.start === c.selectedPeriodKey) : views.find(isCurrent);
  // Views exist but none match: fail loudly rather than skip, or the test passes without ever exercising Credit.
  if (!view) throw new Error('stack-credit-target: no pay-period view matches ' + (c.selectedPeriodKey ? 'selectedPeriodKey ' + JSON.stringify(c.selectedPeriodKey) : 'the current view (timelineRole current / role active)') + '; views: ' + views.map(v => v && v.start).join(', '));
  const F = (c && c.Forecast) || {};
  const pub = typeof F.cardPeriodMovements === 'function'
    ? F.cardPeriodMovements(c.plan, c.data && c.data.debts, c.data && c.data.meta && c.data.meta.asOf, { start: view.start, end: view.end },
      { liveOverlay: null }) : null;
  const credit = typeof F.stackCreditLines === 'function' ? F.stackCreditLines(pub, view.stackSummary ? view.stackSummary.bills : null) : null;
  view.stackSummary = { ...(view.stackSummary || {}), credit: credit || null };
}
const standIn = fn => (first, c, ...rest) => {
  // A block renderer is (el, ctx); a sheet's html is (ctx, key).
  const ctx = c && typeof c === 'object' && c.recommendation ? c : first;
  publishCredit(ctx);
  return fn(first, c, ...rest);
};
module.exports = { targetFromMinimum, paidBackFields, withTargets, publishCredit, standIn };
