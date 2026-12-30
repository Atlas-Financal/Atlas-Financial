'use strict';
// Staging door for a scoped card refresh (DRAFT v2 + CORE1 clause-e change, staging work only; SEAM1 shape).
// Pure: reads the unscoped Forecast result (`advice`) and the scoped one
// (`scoped`, computed from the same data with liveOverlay.scopedCardRefresh)
// and decides whether the scoped result may be served. It never copies or
// alters a figure: on admission the caller serves the scoped data as is and
// the page recomputes from it. Forecast owns every value; this only refuses.
//
// Protections (each refusal names its clause):
//  a  the result really is a scoped card refresh of the same period and
//     observation as the unscoped one, with the operating plan available;
//  b  no spending or transfer permission is published under the hold:
//     available-now, payday sweep, the period remainder (balanceAfterDeductions,
//     which is withheld with the other balance aliases under a scoped refresh),
//     the payday spend permission / weekly cap and the savings available-now;
//  c  the scoped result is its own computation (not the unscoped object);
//  d  the cards the calculation names as affected keep cardActivityHold on
//     their own lines; cards it does not name are not required to be held.
//     Named sets: cardPurchaseCoverage.holdAffectedCards (SEAM1; every entry,
//     as forecast-page-publication.js holds every entry on the active view) and
//     cardPurchaseCoverage.refreshHoldCards (entries for this period). A shared
//     hold (sharedCardRefresh true) or a null / absent affected set: every line
//     held. A malformed set refuses. An empty affected set ([]) is a hold that
//     touches no card's own figures (Bills backing or an unassigned household
//     debit only, forecast-card-purchase-matching.js 2442-2455): no line needs a
//     hold, every cash clause (b) still applies;
//  e  a numeric Surplus only when the scoped result itself published it as an
//     exact figure on an allowed basis, unchanged from the unscoped result;
//     otherwise Surplus must be withheld (null). No "at least" path.
//     CORE1 (Surplus always shows a number, estimated): when some card is affected, or an unassigned payment is
//     published, the scoped Surplus is also admitted when it is the CORE1 core record, deep-equal to the unscoped one:
//     finite amount, trust 'estimated', none of the retired keys (reason, dependsOn, paymentHold, status,
//     budgetReserve, planningEstimate, deductions) and no basis, a terms record of finite integer-cent figures, an optional
//     unassignedPayments that is > 0 and equals the sum of the positive credit.unconfirmedPayments (counted once, in
//     full), and amount exactly income - bills - household - mortgage - credit - savingsItemSpending -
//     unassignedPayments. Surplus is a display figure: every clause (b) permission and (d) hold stays required.
//     v3 narrow case (amendment 3.1-2: a Bills cash shortfall changes only cash
//     status and its permissions; projected Surplus stays): when NO card is
//     affected — holdAffectedCards present and empty, sharedCardRefresh false,
//     no credit line held, and neither unassignedPaymentPeriod nor
//     competingPaymentPeriod published — a finite Surplus is admitted only if
//     the whole surplus record is deep-equal to the unscoped one for the same
//     period (trust in calculated/estimated, no payment hold, not to-confirm).
//     In that case balanceAfterDeductions (a plan remainder) may be numeric
//     only if deep-equal to the unscoped view's value. Every permission in (b)
//     stays required-null. The door adds nothing the unscoped calculation does
//     not itself publish.
const { isDeepStrictEqual, types: { isProxy } } = require('node:util');
const EXACT_HELD_SURPLUS_BASES = Object.freeze(['independent-budgeted-card-payments']);
const PUBLISHED_TRUST = Object.freeze(['calculated', 'estimated']);
const active = result => (Array.isArray(result?.payPeriodViews) ? result.payPeriodViews : [])
  .filter(view => view && view.role === 'active');
const absent = value => value === null || value === undefined;
const nonEmptyString = value => typeof value === 'string' && value.trim().length > 0;
const isRecord = v => !!v && typeof v === 'object' && !Array.isArray(v);
// v4 (ADMR2 finding 5): a permission container is a plain object or absent, never a primitive.
const isPlainRecordOrAbsent = v => absent(v) || isRecord(v);
// v4 (ADMR2 later list): sparse arrays are malformed (Array.prototype.every skips holes).
const dense = arr => { for (let i = 0; i < arr.length; i++) if (!(i in arr)) return false; return true; };

const RETIRED_SURPLUS_KEYS = Object.freeze(['reason', 'dependsOn', 'paymentHold', 'status', 'budgetReserve', 'planningEstimate', 'deductions']);
// v5/v6 (ADMR4 changes 1-4, ADMR5). Exact integer cents, no tolerance beyond binary float noise; closed key sets; listed
// payments validated row by row; and nothing that marks a minimum paid or an available-now may ride beside the core record.
const CORE_SURPLUS_KEYS = Object.freeze(['amount', 'trust', 'terms', 'unassignedPayments', 'basis', 'projected']);
const CORE_TERMS_KEYS = Object.freeze(['income', 'bills', 'household', 'mortgage', 'credit', 'savingsItemSpending']);
const isCents = n => typeof n === 'number' && Number.isFinite(n) && Number.isSafeInteger(Math.round(n * 100))
  && Math.abs(n * 100 - Math.round(n * 100)) < 1e-9;
const cents = n => Math.round(n * 100);
const onlyKeys = (record, allowed) => Object.keys(record).every(key => allowed.includes(key));
// CORE1: the core Surplus record (forecast-page-publication.js coreFigures) with its own arithmetic proven.
function coreSurplusRecord(surplus, unscopedSurplus, credit) {
  if (!isRecord(surplus) || !isRecord(unscopedSurplus) || !isDeepStrictEqual(surplus, unscopedSurplus)) return false;
  if (!onlyKeys(surplus, CORE_SURPLUS_KEYS)) return false;
  if (surplus.trust !== 'estimated' || !isCents(surplus.amount)) return false;
  if (surplus.projected !== undefined && typeof surplus.projected !== 'boolean') return false; // a flag, never a figure
  if (RETIRED_SURPLUS_KEYS.some(key => Object.hasOwn(surplus, key))) return false;
  if (surplus.basis !== undefined && surplus.basis !== null) return false; // no other basis rides on the core record
  const terms = surplus.terms;
  if (!isRecord(terms) || !onlyKeys(terms, CORE_TERMS_KEYS)) return false;
  for (const key of ['income', 'bills', 'household', 'mortgage', 'credit']) if (!isCents(terms[key])) return false;
  const savings = terms.savingsItemSpending === undefined ? 0 : terms.savingsItemSpending;
  if (!isCents(savings) || savings < 0) return false;
  const unassigned = surplus.unassignedPayments === undefined ? 0 : surplus.unassignedPayments;
  if (!isCents(unassigned) || (surplus.unassignedPayments !== undefined && !(unassigned > 0))) return false;
  // Unidentified posted card payments are counted once, in full: the published list is the only source of the figure.
  const published = credit?.unconfirmedPayments;
  let listed = 0;
  if (published !== undefined && published !== null) {
    if (!Array.isArray(published) || !dense(published)) return false;
    for (const row of published) {
      if (!isRecord(row) || !onlyKeys(row, UNCONFIRMED_ROW_KEYS) || !knownMarks(row) || typeof row.amount !== 'number' || !Number.isFinite(row.amount)) return false;
      if (row.amount > 0) { if (!isCents(row.amount)) return false; if (row.fromSavings !== true) listed += cents(row.amount); }
    }
  }
  if (listed !== cents(unassigned)) return false;
  return cents(surplus.amount) === cents(terms.income) - cents(terms.bills) - cents(terms.household) - cents(terms.mortgage)
    - cents(terms.credit) - cents(savings) - cents(unassigned);
}
// v6 (ADMR4 change 4, ADMR5 changes 1-5): under the core path the door also proves, over the WHOLE scoped result, that
// nothing marks a minimum paid or covered and nothing opens a permission beside the admitted Surplus.
//  - Both results must be plain data: plain objects and dense arrays only, no accessors, functions, symbol or
//    non-enumerable keys, no Proxy, no cycles, depth at most 64. Anything else refuses (fail closed).
//    reasons on a claims-nothing record are the engine's display codes; the door does not interpret them (ADMR6
//    CN14/CN15, accepted by the staging lead: no amount, no value and trust 'unavailable' is what claims nothing).
//  - Permission keys (availableNow, spendPermission, weeklyCap, paydaySweep), at any depth: absent or null. Never
//    "equal to the unscoped value": under a hold the unscoped permission must not be served.
//  - Minimum keys (minimumPaid, minimumCovered, targetCovered), at any depth: absent, null, false, a closed
//    claims-nothing record, or deep-equal to the unscoped value at the same path. Array items are matched by id /
//    cardId, otherwise by position; a watched key reached twice by the same path refuses.
//  - Claims-nothing record: only the keys amount, value, trust, reasons; trust 'unavailable'; amount absent or
//    null; value absent or 'unknown'; reasons absent or a dense array of strings.
// The door recognises these exact key names only. A figure published under any other name is outside its reach
// (it never was within it); the engine's protection checks own that.
const MINIMUM_KEYS = Object.freeze(['minimumPaid', 'minimumCovered', 'targetCovered']);
const PERMISSION_KEYS = Object.freeze(['availableNow', 'spendPermission', 'weeklyCap', 'paydaySweep']);
const CLAIMS_NOTHING_KEYS = Object.freeze(['amount', 'value', 'trust', 'reasons']);
// Exactly the keys forecast-card-period.js publishes on a row. Its internal payment identifier is not one of them, so a row that
// carries it is refused.
const UNCONFIRMED_ROW_KEYS = Object.freeze(['amount', 'date', 'reason', 'silentDestination', 'fromSavings', 'ownMove', 'name']);
// What the page shows such a row as: a move between own accounts, or an e-transfer. These two values and no others.
const UNCONFIRMED_ROW_MARKS = Object.freeze({ ownMove: true, name: 'E-transfer' });
const knownMarks = row => Object.keys(UNCONFIRMED_ROW_MARKS).every(key => !Object.hasOwn(row, key) || row[key] === UNCONFIRMED_ROW_MARKS[key]);
function plainData(root) {
  // v7 (ADMR6): a Proxy is never plain data; a sub-object shared by two parents is fine (the engine reuses
  // objects), only a true cycle refuses. `done` holds nodes already proven plain; `onPath` the current ancestors.
  const done = new Set(), onPath = new Set();
  const stack = [[root, 0, false]];
  while (stack.length) {
    const [node, depth, leaving] = stack.pop();
    if (leaving) { onPath.delete(node); done.add(node); continue; }
    if (node === null || node === undefined) continue;
    const type = typeof node;
    if (type === 'function' || type === 'symbol' || type === 'bigint') return false;
    if (type !== 'object') continue;
    if (isProxy(node)) return false;
    if (onPath.has(node) || depth > 64) return false;
    if (done.has(node)) continue;
    onPath.add(node);
    stack.push([node, depth, true]);
    const proto = Object.getPrototypeOf(node);
    if (Array.isArray(node)) {
      if (proto !== Array.prototype || !dense(node)) return false;
      if (Reflect.ownKeys(node).length !== node.length + 1) return false; // indices and length only
    } else if (proto !== Object.prototype && proto !== null) return false;
    for (const key of Reflect.ownKeys(node)) {
      if (Array.isArray(node) && key === 'length') continue;
      // v8: the engine tags two savings records with one private symbol (Symbol(validated-reported-savings-cents)).
      // A symbol key is never serialised to the page, so that one tag is skipped unread; any other symbol refuses.
      if (typeof key === 'symbol' && key.description === 'validated-reported-savings-cents') continue;
      if (typeof key !== 'string') return false;
      const d = Object.getOwnPropertyDescriptor(node, key);
      if (!d || !d.enumerable || !('value' in d)) return false;
      if (key === 'toJSON' || key === '__proto__') return false;
      stack.push([d.value, depth + 1, false]);
    }
  }
  return true;
}const claimsNothing = v => isRecord(v) && onlyKeys(v, CLAIMS_NOTHING_KEYS) && v.trust === 'unavailable' && absent(v.amount)
  && (absent(v.value) || v.value === 'unknown')
  && (v.reasons === undefined || (Array.isArray(v.reasons) && dense(v.reasons) && v.reasons.every(r => typeof r === 'string')));
// Collects watched keys by path. Returns null on a path collision.
function sideFigures(root) {
  const out = new Map();
  const stack = [[root, '']];
  while (stack.length) {
    const [node, path] = stack.pop();
    if (node === null || typeof node !== 'object') continue;
    if (Array.isArray(node)) {
      for (let i = 0; i < node.length; i++) {
        const item = node[i];
        const name = isRecord(item) && nonEmptyString(item.id) ? 'id:' + item.id
          : isRecord(item) && nonEmptyString(item.cardId) ? 'card:' + item.cardId + '#' + i : '#' + i;
        stack.push([item, path + '[' + name + ']']);
      }
      continue;
    }
    for (const key of Object.keys(node)) {
      const at = path + '.' + key;
      if (MINIMUM_KEYS.includes(key) || PERMISSION_KEYS.includes(key)) { if (out.has(at)) return null; out.set(at, { key, value: node[key] }); }
      stack.push([node[key], at]);
    }
  }
  return out;
}
function coreSideFiguresSafe(scoped, advice) {
  if (!plainData(scoped) || !plainData(advice)) return false;
  const mine = sideFigures(scoped), theirs = sideFigures(advice);
  if (!mine || !theirs) return false;
  for (const [at, { key, value }] of mine) {
    if (absent(value)) continue;
    if (PERMISSION_KEYS.includes(key)) return false;
    if (value === false || claimsNothing(value)) continue;
    if (!theirs.has(at) || !isDeepStrictEqual(value, theirs.get(at).value)) return false;
  }
  return true;
}
function wellFormedAffected(set) {
  if (!Array.isArray(set) || !dense(set)) return false;
  const seen = new Set();
  for (const card of set) {
    if (!card || typeof card !== 'object' || Array.isArray(card) || !nonEmptyString(card.cardId)) return false;
    if (seen.has(card.cardId)) return false;
    seen.add(card.cardId);
    if (typeof card.spending !== 'boolean') return false;
    if (card.periods !== null && !(Array.isArray(card.periods) && dense(card.periods)
      && card.periods.every(start => start === null || nonEmptyString(start)))) return false;
  }
  return true;
}

function scopedCardAdmission(scoped, advice) {
  const refuse = clause => ({ admit: false, clause });
  // a
  if (!scoped || scoped.scopedCardRefresh !== true) return refuse('a-not-scoped-card-refresh');
  // any truthy flag on EITHER side fails closed (ADMR1 finding 1; ADMR2 finding 7)
  if (scoped.operatingPlanUnavailable || advice?.operatingPlanUnavailable) return refuse('a-operating-plan-withheld');
  const views = active(scoped), unscopedViews = active(advice);
  if (views.length !== 1 || unscopedViews.length !== 1) return refuse('a-no-single-active-period');
  const current = views[0], unscoped = unscopedViews[0];
  // ADMR2 finding 1: the period must be named, so refreshHoldCards cannot be filtered against undefined.
  if (!nonEmptyString(current.start) || !nonEmptyString(current.end)
    || current.start !== unscoped.start || current.end !== unscoped.end
    || (scoped.defaultView?.asOf ?? null) !== (advice.defaultView?.asOf ?? null)) return refuse('a-different-period-or-observation');
  // c
  if (scoped === advice || current === unscoped) return refuse('c-not-own-computation');
  // d (shape checks, before anything reads the lines; ADMR2 findings 2, 4, 8)
  // SEAM1 always assigns sharedCardRefresh as a boolean on a scoped result (forecast-recommend.js 1950-1957),
  // so only a real boolean is accepted; absent, null or any other type refuses.
  if (typeof scoped.sharedCardRefresh !== 'boolean') return refuse('d-shared-flag-not-boolean');
  // ADMR3 change 1: the credit container must be a plain object or absent before its lines are read.
  const credit = current.stackSummary?.credit;
  if (!isPlainRecordOrAbsent(credit)) return refuse('d-lines-malformed');
  const lines = credit?.lines;
  if (!absent(lines)) {
    if (!Array.isArray(lines) || !dense(lines)) return refuse('d-lines-malformed');
    const seenLineIds = new Set();
    for (const line of lines) {
      if (!isRecord(line) || !nonEmptyString(line.id) || seenLineIds.has(line.id)) return refuse('d-lines-malformed');
      seenLineIds.add(line.id);
      if (!absent(line.cardActivityHold) && typeof line.cardActivityHold !== 'boolean') return refuse('d-lines-malformed');
    }
  }
  // No card affected (v3): the calculation names an empty affected set, the hold is not shared,
  // no credit line is held, and no unassigned / competing card payment withholding is published.
  const coverage = scoped.cardPurchaseCoverage;
  if (!isPlainRecordOrAbsent(coverage)) return refuse('d-malformed-coverage');
  const noCardAffected = scoped.sharedCardRefresh === false
    && Array.isArray(coverage?.holdAffectedCards) && coverage.holdAffectedCards.length === 0
    && (absent(lines) || lines.every(line => line.cardActivityHold !== true))
    && absent(coverage?.unassignedPaymentPeriod) && absent(coverage?.competingPaymentPeriod);
  const surplus = current.stackSummary?.surplus;
  const unscopedSurplus = unscoped.stackSummary?.surplus;
  const noPaymentHold = s => isRecord(s) && !s.paymentHold && s.status !== 'to-confirm';
  // b
  // ADMR2 finding 6: the plan remainder passes only when neither side's Surplus carries a payment hold or to-confirm.
  if (current.balanceAfterDeductions !== null
    && !(noCardAffected && Number.isFinite(current.balanceAfterDeductions)
      && isDeepStrictEqual(current.balanceAfterDeductions, unscoped.balanceAfterDeductions)
      && noPaymentHold(surplus) && noPaymentHold(unscopedSurplus)))
    return refuse('b-balance-after-deductions-published');
  // ADMR2 finding 5: permission containers must be plain objects or absent.
  if (!isPlainRecordOrAbsent(current.fromTodayFunding) || !absent(current.fromTodayFunding?.availableNow))
    return refuse('b-available-now-published');
  if (!absent(current.paydaySweep)) return refuse('b-payday-sweep-published');
  if (!isPlainRecordOrAbsent(scoped.paydayAllocation)
    || !absent(scoped.paydayAllocation?.spendPermission) || !absent(scoped.paydayAllocation?.weeklyCap))
    return refuse('b-spend-permission-published');
  if (!isPlainRecordOrAbsent(scoped.savingsFunding) || !isPlainRecordOrAbsent(scoped.savingsFunding?.period)
    || !absent(scoped.savingsFunding?.period?.availableNow))
    return refuse('b-savings-available-now-published');
  // d (holds)
  const held = id => !!lines?.some(line => line.id === id && line.cardActivityHold === true);
  const affected = coverage?.holdAffectedCards;
  if (scoped.sharedCardRefresh === true || absent(affected)) {
    // Shared hold, or no readable scope: fail closed, every line held.
    if (lines && !lines.every(line => line.cardActivityHold === true)) return refuse('d-shared-hold-line-released');
  } else {
    if (!wellFormedAffected(affected)) return refuse('d-malformed-affected-set');
    if (affected.some(card => !held(card.cardId))) return refuse('d-affected-card-line-released');
    const scope = coverage?.refreshHoldCards;
    if (scope !== undefined) {
      if (!Array.isArray(scope) || !dense(scope)) return refuse('d-malformed-held-card-set');
      // Every entry must be well formed before any is filtered out, or a malformed entry could hide a held card (ADMR1 findings 3-4).
      if (scope.some(card => !isRecord(card) || !nonEmptyString(card.cardId)
        || !nonEmptyString(card.periodStart))) return refuse('d-malformed-held-card-set');
      // The publication holds a refreshHoldCards card on the view whose period it names (forecast-page-publication.js 340-341).
      if (scope.filter(card => card.periodStart === current.start).some(card => !held(card.cardId)))
        return refuse('d-held-card-line-released');
    }
  }
  // e
  // ADMR3 change 2: stackSummary itself must be an object.
  if (!isRecord(current.stackSummary) || !isRecord(surplus)) return refuse('e-surplus-record-missing');
  if (surplus.amount !== null) {
    if (noCardAffected) {
      // v3 narrow admit: exactly what the unscoped calculation publishes for this period, nothing added.
      if (!Number.isFinite(surplus.amount) || !PUBLISHED_TRUST.includes(surplus.trust) || !noPaymentHold(surplus)
        || !isDeepStrictEqual(surplus, unscopedSurplus))
        return refuse('e-surplus-differs-from-unscoped-no-card-affected');
      return { admit: true, clause: null };
    }
    // ADMR2 finding 3: the unscoped record must itself be a valid exact publication on the same allowed basis,
    // and the amounts must be identical including the sign of zero.
    const exactIndependent = Number.isFinite(surplus.amount) && EXACT_HELD_SURPLUS_BASES.includes(surplus.basis)
      && PUBLISHED_TRUST.includes(surplus.trust) && noPaymentHold(surplus)
      && isRecord(unscopedSurplus) && Object.is(unscopedSurplus.amount, surplus.amount)
      // ADMR3 change 3: the exact held Surplus carries the same trust as the unscoped one.
      && unscopedSurplus.basis === surplus.basis && unscopedSurplus.trust === surplus.trust
      && noPaymentHold(unscopedSurplus);
    if (!exactIndependent && !(noPaymentHold(surplus) && noPaymentHold(unscopedSurplus)
      && plainData(scoped) && plainData(advice) // v7 (ADMR6): before anything reads the core record
      && coreSurplusRecord(surplus, unscopedSurplus, credit) && coreSideFiguresSafe(scoped, advice)))
      return refuse('e-surplus-not-exact-under-hold');
  }
  return { admit: true, clause: null };
}

module.exports = { scopedCardAdmission, EXACT_HELD_SURPLUS_BASES };
