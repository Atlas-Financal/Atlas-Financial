'use strict';
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { CASE_NAMES, runCase } = require('../scripts/live-refresh-benchmark');

// SHA-256 of each entire JSON document produced by the offline provider run
// on 619ddcf84c710729916d1d92b3db549b61c7fff8, including field order.
// Keeping only digests here avoids checking in megabytes of generated output.
// Re-pinned for #1624: the recommendation options echo extraFacilities instead of revolvingExtra (both empty here).
// Renaming that key back in simOptions and planOptions reproduces all three previous digests exactly; no figure moved.
// These invented cases have no qualifying paying-side transfer. Removing the empty unconfirmedPayments list
// and restoring the prior reasons on paidToward, paidBack, stillToPayBack, targetCovered and minimumCovered
// reproduces the d70784b1 Forecast digests. The budget case also requires the previous totals.minimumsPaid.reasons
// and totals.minimumsCoveredTrust (now unavailable where payer evidence is missing). No amount or data digest changed.
// Re-pinned for #1664: all three Forecast digests differ from c8f6cd5c. Restoring the zero remainders, the reasons on
// already-withheld remainders, and the corresponding dropdown cells reproduces that head's digests exactly.
// All three refresh-publication digests are unchanged.
// Re-pinned for the Credit dropdown matching the stack (#2006): a card whose target is a $0 published only because new charges
// are unknown is a dash in the Credit stack and now keeps a dash row in each creditBreakdown (amount null, trust unavailable).
// A whole-document JSON diff against current main (18a4c297) shows only those added creditBreakdown.rows entries on the
// payPeriodViews, pastPeriodViews and defaultView.calendarPeriods; no amount, total or trust moved, and all three data digests
// are unchanged. Removing the added dash rows reproduces main's Forecast digests.
// Re-pinned for new Lunch Money categories (OD-091): all six digests differ from main e38c9068. A whole-document diff shows only
// additions that name categories and carry no figure: the data publication's currentPeriodActuals gains categoryDiscovery and a
// categoryRef on rows in a discovered category, the Forecast options echo that packet, and the budget case's Other spending rows
// gain a details list. Removing exactly those from each output reproduces main's six digests byte for byte; no amount, total or
// trust moved.
const snapshots = {
  budget: {
    data: '9bd1b277391ab3d28adb670b82047073273f14a27ee502a2640f45b4309f3646',
    // Re-pinned for desk ruling (E) (#1573): each view adds stackSummary.credit / creditBreakdown and the options carry the
    // card publication's evidence; a whole-document diff against main shows only those additions (no figure moved).
    // Re-pinned again for review 7106640633 (option (c)): a whole-document diff against 4bbaf67e shows only three periods'
    // balanceAfterDeductionsTrust null -> estimated and stackSummary.surplus.trust calculated -> estimated (toward caution).
    // Re-pinned for the desk's over-limit ruling (Neon 7113251603 item 2): a whole-document diff against b68bd89e shows only
    // one card target's reasons gaining over-limit-payments-unproven in two views; no figure or trust word moved.
    // Re-pinned for OD-033 (the Credit rows): a whole-document diff against e4c7b1a3 shows each Credit line gaining
    // stillToPayBack, targetCovered and its deduction's countedOffset / beyondNetted, and the dropdown's card rows reading
    // Still to pay back (display only); the data publication, Credit, Balance After Deductions and Surplus are unchanged.
    // Re-pinned for ChatGPT's #1617 blocker (7120269248): each Credit line adds paidBack (paidToward qualified for display);
    // removing paidBack from the output reproduces the previous digest exactly, so nothing else moved.
    // Re-pinned for Dale's removal of the "Already counted above" row (#1617 7121410691): main b2a821eb's output with only
    // each view's creditBreakdown.alreadyCounted removed reproduces this digest exactly; the data publication is unchanged.
    // Re-pinned for the Bills account stack card (lead dispatch 2026-11-24): the active view adds stackSummary.billsAccount
    // (display only); removing it reproduces the previous digest exactly.
    // Future covered counts use the due minimum's trust while payment coverage is unknown. Resetting only
    // totals.minimumsCoveredTrust on four future payPeriodViews to unavailable reproduces the d2d9e062 digest.
    // Re-pinned for the HELOC's paying-side Paid back (Dale, #821 7161929211): these invented cases have no HELOC account, so
    // only each HELOC line's minimumCovered.reasons change (from not-a-spend-card to its paid figure's reasons; the value stays
    // unknown). Restoring those reasons on every HELOC line reproduces the previous digest exactly; no amount or trust moved.
    // Re-pinned for Dale's Bills account transactions decision (#821; lead brief #1620 7181064255): stackSummary.billsAccount
    // retires comingIn/comingOut/householdToMove/alreadyOut and publishes transactions (the Bills account's own current-period
    // ledger rows); stripping stackSummary.billsAccount reproduces main 5f8d00aa byte for byte, and data is unchanged.
    // Re-pinned for BUILD 7 (OD-052, OD-057): each Credit publication's totals add paidBack, target and targetCovered, each
    // creditBreakdown adds basis and stillToPayBack, and completed views now publish a creditBreakdown (basis minimums) where
    // main published null. Stripping exactly those from the output reproduces the pre-BUILD 7 digest (main 55512aea)
    // byte for byte; data is unchanged.
    // Re-pinned for #1837: a whole-document diff against main 08daba2d shows only six coverage reasons lists (stillToPayBack and
    // targetCovered on over-limit cards with unproven payments) gaining over-limit-payments-unproven; no amount, value or trust moved.
    // Removing that one reason from those lists reproduces the previous digest exactly. The data publication is unchanged.
    // Re-pinned for a completed period with no saved close (#1704; Dale 2026-12-01), over main 87e2f894: a whole-document diff
    // shows only stackSummary.surplus differing, on the completed (lookback) periods' views, now the period's recorded snapshot or
    // unavailable. Restoring main's surplus objects on those views reproduces main's digest exactly; data is unchanged.
    // Re-pinned for D3c (owner, Dale, 2026-12-03): each Credit line adds minimumPaid and each Credit totals adds
    // minimumsPaidCapped; stripping exactly those two fields reproduces the previous digest exactly, so no
    // other figure moved. The data publication is unchanged.
    // Re-pinned on the #2151 catch-up to main 87d80927 (2026-12-04): stripping the same two fields from the
    // combined output reproduces main's pin for this case exactly, so the combination moves nothing else.
    // Re-pinned for #2093 (upcoming annual bills): the recommendation gains one top-level field, upcomingAnnualBills
    // (status ready, no items in this invented case). Removing exactly that field from the output reproduces the previous
    // digest byte for byte; the data publication is unchanged and no figure, total or trust moved.
    // Re-pinned for D10 (#2208): each card's period figures add one `activity` object (its qualified charges and attributed
    // payments, listed for the card sheet). Removing exactly the `activity` keys from the output reproduces the previous digest
    // byte for byte (checked on all three cases against main b29c2553, which has no such key); the data publication is unchanged
    // and no amount, total or trust moved.
    // #2280: removing only Other spending details from the preceding output gives these pins.
    priorForecast: '5366070a78f9bab1441cc694cdb471f65f0bd8f2f708634a283ea792bb72829f',
    // Credit row layout (owner, 2026-12-10): the no-feed marker (noFeed) is also stripped for this comparison.
    // #2281 (a): Credit totals add currentSpent and currentRepaid (cards' period spending and proved repayment, withheld whole
    // when any card is incomplete). Stripping exactly those two fields (with currentPurchaseRepayment) reproduces the previous
    // chain of pins; data is unchanged and no printed figure moved.
    // Re-pinned for the Credit row layout (owner, 2026-12-10): each no-feed card's Credit line carries the publication's own
    // manualStatement flag as noFeed (a pass-through); the combined totals change membership (no-feed cards leave the roster). A whole-
    // document diff against the previous pin shows only that field and the totals, with every other figure unchanged.
    // Re-pinned for the card sheet's current-purchase remainder (Dot, #2307 7589486562): each non-HELOC Credit line publishes
    // currentPurchaseRemainder (Spent minus current-purchase Paid back, a pass-through of two published fields). Stripping exactly that field
    // (withoutPurchaseRepayment) still reproduces the preceding chain of pins (priorForecast, unchanged), so no other figure moved.
    // Re-pinned for the partial Credit head's display-only subtotal (totals.currentSubtotal, Dot's FINISH #2307 7636657465): stripping exactly that
    // field (withoutPurchaseRepayment) still reproduces priorForecast, so no other figure moved. The same re-pin applies to the cards and history cases.
    forecast: 'ba9bad6a006590114f330149b7cd20ee2156c274cf6ee4e254f4742e860953e6',
  },
  cards: {
    data: '84d4da00e29679bfcd4779c5a9357d323871052787d73febb211cbc838bfc5ab',
    // Re-pinned for desk ruling (E) (#1573): each view adds stackSummary.credit / creditBreakdown and the options carry the
    // card publication's evidence; a whole-document diff against main shows only those additions (no figure moved).
    // Re-pinned for OD-033 (the Credit rows): a whole-document diff against e4c7b1a3 shows each Credit line gaining
    // stillToPayBack, targetCovered and its deduction's countedOffset / beyondNetted, and the dropdown's card rows reading
    // Still to pay back (display only); the data publication, Credit, Balance After Deductions and Surplus are unchanged.
    // Re-pinned for ChatGPT's #1617 blocker (7120269248): each Credit line adds paidBack (paidToward qualified for display);
    // removing paidBack from the output reproduces the previous digest exactly, so nothing else moved.
    // Re-pinned for Dale's removal of the "Already counted above" row (#1617 7121410691): main b2a821eb's output with only
    // each view's creditBreakdown.alreadyCounted removed reproduces this digest exactly; the data publication is unchanged.
    // Re-pinned for the Bills account stack card (lead dispatch 2026-11-24): the active view adds stackSummary.billsAccount
    // (display only); removing it reproduces the previous digest exactly.
    // Re-pinned for the HELOC's paying-side Paid back (Dale, #821 7161929211): these invented cases have no HELOC account, so
    // only each HELOC line's minimumCovered.reasons change (from not-a-spend-card to its paid figure's reasons; the value stays
    // unknown). Restoring those reasons on every HELOC line reproduces the previous digest exactly; no amount or trust moved.
    // Re-pinned for Dale's Bills account transactions decision (#821; lead brief #1620 7181064255): stackSummary.billsAccount
    // retires comingIn/comingOut/householdToMove/alreadyOut and publishes transactions; stripping stackSummary.billsAccount
    // reproduces main 5f8d00aa byte for byte, and data is unchanged.
    // Re-pinned for BUILD 7 (OD-052, OD-057): each Credit publication's totals add paidBack, target and targetCovered, each
    // creditBreakdown adds basis and stillToPayBack, and completed views now publish a creditBreakdown (basis minimums) where
    // main published null. Stripping exactly those from the output reproduces the pre-BUILD 7 digest (main 55512aea)
    // byte for byte; data is unchanged.
    // Re-pinned for #1980: under an unmatched card purchase the active and future views publish stackSummary.surplus as
    // unavailable (amount null, trust unavailable, a reason; terms kept). Restoring those three fields reproduces the previous
    // digest exactly; lookback views and the data publication are unchanged.
    // Re-pinned for a completed period with no saved close (#1704; Dale 2026-12-01), over main 87e2f894: a whole-document diff
    // shows only stackSummary.surplus differing, on the completed (lookback) periods' views, now the period's recorded snapshot or
    // unavailable. Restoring main's surplus objects on those views reproduces main's digest exactly; data is unchanged.
    // Re-pinned for D3c (owner, Dale, 2026-12-03): each Credit line adds minimumPaid and each Credit totals adds
    // minimumsPaidCapped; stripping exactly those two fields reproduces the previous digest exactly, so no
    // other figure moved. The data publication is unchanged.
    // Re-pinned on the #2151 catch-up to main 87d80927 (2026-12-04): stripping the same two fields from the
    // combined output reproduces main's pin for this case exactly, so the combination moves nothing else.
    // Re-pinned for #2093 (upcoming annual bills): the recommendation gains one top-level field, upcomingAnnualBills
    // (status ready, no items in this invented case). Removing exactly that field from the output reproduces the previous
    // digest byte for byte; the data publication is unchanged and no figure, total or trust moved.
    // Re-pinned for D10 (#2208): each card's period figures add one `activity` object (its qualified charges and attributed
    // payments, listed for the card sheet). Removing exactly the `activity` keys from the output reproduces the previous digest
    // byte for byte (checked on all three cases against main b29c2553, which has no such key); the data publication is unchanged
    // and no amount, total or trust moved.
    priorForecast: '278c3544f562a9780c6a397ad2eb57c577f159bf18577c35938354ae82de34c6',
    // #2281 (a): Credit totals add currentSpent and currentRepaid (cards' period spending and proved repayment, withheld whole
    // when any card is incomplete). Stripping exactly those two fields (with currentPurchaseRepayment) reproduces the previous
    // chain of pins; data is unchanged and no printed figure moved.
    forecast: 'b998b005ec3772f40f4f747515dc5b7d827080cd236f8604425b10637a221324',
  },
  history: {
    data: '00a5099f6c978e17ac0cf91b399f0d730b555cfee0f81674fe166d6d23792e67',
    // Re-pinned for desk ruling (E) (#1573): each view adds stackSummary.credit / creditBreakdown and the options carry the
    // card publication's evidence; a whole-document diff against main shows only those additions (no figure moved).
    // Re-pinned for OD-033 (the Credit rows): a whole-document diff against e4c7b1a3 shows each Credit line gaining
    // stillToPayBack, targetCovered and its deduction's countedOffset / beyondNetted, and the dropdown's card rows reading
    // Still to pay back (display only); the data publication, Credit, Balance After Deductions and Surplus are unchanged.
    // Re-pinned for ChatGPT's #1617 blocker (7120269248): each Credit line adds paidBack (paidToward qualified for display);
    // removing paidBack from the output reproduces the previous digest exactly, so nothing else moved.
    // Re-pinned for Dale's removal of the "Already counted above" row (#1617 7121410691): main b2a821eb's output with only
    // each view's creditBreakdown.alreadyCounted removed reproduces this digest exactly; the data publication is unchanged.
    // Re-pinned for the Bills account stack card (lead dispatch 2026-11-24): the active view adds stackSummary.billsAccount
    // (display only); removing it reproduces the previous digest exactly.
    // Re-pinned for the HELOC's paying-side Paid back (Dale, #821 7161929211): these invented cases have no HELOC account, so
    // only each HELOC line's minimumCovered.reasons change (from not-a-spend-card to its paid figure's reasons; the value stays
    // unknown). Restoring those reasons on every HELOC line reproduces the previous digest exactly; no amount or trust moved.
    // Re-pinned for Dale's Bills account transactions decision (#821; lead brief #1620 7181064255): stackSummary.billsAccount
    // retires comingIn/comingOut/householdToMove/alreadyOut and publishes transactions; stripping stackSummary.billsAccount
    // reproduces main 5f8d00aa byte for byte, and data is unchanged.
    // Re-pinned for BUILD 7 (OD-052, OD-057): each Credit publication's totals add paidBack, target and targetCovered, each
    // creditBreakdown adds basis and stillToPayBack, and completed views now publish a creditBreakdown (basis minimums) where
    // main published null. Stripping exactly those from the output reproduces the pre-BUILD 7 digest (main 55512aea)
    // byte for byte; data is unchanged.
    // Re-pinned for #1980: under an unmatched card purchase the active and future views publish stackSummary.surplus as
    // unavailable (amount null, trust unavailable, a reason; terms kept). Restoring those three fields reproduces the previous
    // digest exactly; lookback views and the data publication are unchanged.
    // Re-pinned for a completed period with no saved close (#1704; Dale 2026-12-01), over main 87e2f894: a whole-document diff
    // shows only stackSummary.surplus differing, on the completed (lookback) periods' views, now the period's recorded snapshot or
    // unavailable. Restoring main's surplus objects on those views reproduces main's digest exactly; data is unchanged.
    // Re-pinned for D3c (owner, Dale, 2026-12-03): each Credit line adds minimumPaid and each Credit totals adds
    // minimumsPaidCapped; stripping exactly those two fields reproduces the previous digest exactly, so no
    // other figure moved. The data publication is unchanged.
    // Re-pinned on the #2151 catch-up to main 87d80927 (2026-12-04): stripping the same two fields from the
    // combined output reproduces main's pin for this case exactly, so the combination moves nothing else.
    // Re-pinned for #2093 (upcoming annual bills): the recommendation gains one top-level field, upcomingAnnualBills
    // (status ready, no items in this invented case). Removing exactly that field from the output reproduces the previous
    // digest byte for byte; the data publication is unchanged and no figure, total or trust moved.
    // Re-pinned for D10 (#2208): each card's period figures add one `activity` object (its qualified charges and attributed
    // payments, listed for the card sheet). Removing exactly the `activity` keys from the output reproduces the previous digest
    // byte for byte (checked on all three cases against main b29c2553, which has no such key); the data publication is unchanged
    // and no amount, total or trust moved.
    priorForecast: 'fec37f022bdb0bab8a811eb7da845b0976b8434496a0a52005a3f2dc7f6d417e',
    // #2281 (a): Credit totals add currentSpent and currentRepaid (cards' period spending and proved repayment, withheld whole
    // when any card is incomplete). Stripping exactly those two fields (with currentPurchaseRepayment) reproduces the previous
    // chain of pins; data is unchanged and no printed figure moved.
    forecast: '30ac12ffb34cadd053fc3788d4bc0e36629af94235eaf7efc2127670cc33eca7',
  },
};
const digest = value => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
// Retain BOTH existing byte-level baselines. Only the selected cash
// assessment is new, verified independently in selected-period-cash.
const withCash = {
  budget: 'f4f104b23a89a12fe88fa188a02c0c68ec1794cec69d4300e3870af44a9248a9',
  cards: '312c3356951c0bb14e57602c59b1ac7c08ef38716b24dead9921386f421d5f02',
  history: '90646f5fc8d83733e74ceae4cc6f23baea436f7a4c41c030c77473ec9d80c0a0',
};

// Compare each entire new publication before restoring the preceding
// shape. Only the minimum remainder and one hold explanation changed
// in these invented readings. Every earlier amount and pin still applies.
const withCardProgress = {
  budget: '50debde6811bbc119ff1d12e0da34776b989283beb552a4e939fdb71df638ca9',
  cards: 'c166d27ebdcf5d1c0c7d1b01e39914c95c51713675c83864f4bf6e26ae7b0cd0',
  history: '4a50c976a494ad09d76653b1c577c84d81a31e20aa701ac6915fa5edebf33e53',
};

function previousCardPresentation(forecast) {
  const copy = JSON.parse(JSON.stringify(forecast));
  for (const views of [copy.defaultView?.calendarPeriods, copy.pastPeriodViews, copy.payPeriodViews]) {
    for (const view of views || []) {
      const summary = view.stackSummary;
      for (const line of summary?.credit?.lines || []) delete line.minimumRemainder;
      if (summary?.surplus?.reason === 'The Bills balance cannot confirm card coverage.') {
        summary.surplus.reason = 'Surplus after deductions is unavailable: a card purchase is not yet matched and no earlier reliable picture is saved.';
      }
    }
  }
  return copy;
}

// #2281 B slice 1: keep the previous pins as an independent assertion.
// Strip exactly the new fields from the three published Credit locations (lines and totals).
function withoutPurchaseRepayment(forecast) {
  const value = JSON.parse(JSON.stringify(forecast));
  for (const views of [value.defaultView?.calendarPeriods, value.pastPeriodViews, value.payPeriodViews]) {
    for (const view of views || []) {
      // The card sheet's sheet-only current-purchase remainder (Spent minus current-purchase Paid back) is a pass-through of two published fields; it is stripped here like currentPurchaseRepayment so the earlier pins still hold.
      for (const line of view.stackSummary?.credit?.lines || []) { delete line.currentPurchaseRepayment; delete line.currentPurchaseRemainder; delete line.noFeed; }
      // #2281 (a): the Credit head's two new totals (cards' current spending and proved repayment); nothing else changed.
      delete view.stackSummary?.credit?.totals?.currentSpent;
      delete view.stackSummary?.credit?.totals?.currentRepaid;
      // The partial Credit head's display-only subtotal (Dot's FINISH #2307 7636657465; null unless a result is partial): a new published field only.
      delete view.stackSummary?.credit?.totals?.currentSubtotal;
      // Other income's receipt list (Other income opens to the receipts it counts): display only, built from the rows and
      // per-row contribution the line already sums. Stripping it as well reproduces the preceding chain of pins.
      if (view.stackSummary?.income?.other) delete view.stackSummary.income.other.items;
    }
  }
  return value;
}

// Only the known plan names have been added to these three readings.
// Keep the old full digest as well, including any receipt-only metadata.
const withIncomeNames = {
  budget: 'cf42db78cc90729153699caa0df195bb107ae4d8a303029cac5d96d856c47da9',
  cards: 'a9d547c83181dd1752894baf6e0796d61e958c74cd02ba5f52e31ace67d06df0',
  history: '672e2606d02c48ac894c54fdfff94583b22cc1325a7ec15c02751add6669e5c0',
};
async function main() {
  assert.deepStrictEqual(CASE_NAMES.slice().sort(), Object.keys(snapshots).sort());
  for (const name of CASE_NAMES) {
    const { data, forecast: current } = await runCase(name);
    assert.equal(digest(data), snapshots[name].data, name + ' full refresh publication changed');
    assert.equal(digest(current), withIncomeNames[name], name + ' full named-income publication changed');
    for (const views of [current.defaultView?.calendarPeriods, current.pastPeriodViews, current.payPeriodViews]) {
      for (const view of views || []) {
        const names = new Set((view.income || []).filter(row => row.incomeClass === 'named' && !row.otherIncome).map(r => r.label));
        for (const item of view.stackSummary?.income?.other?.items || []) {
          if (names.has(item.name)) delete item.name;
        }
      }
    }
    assert.equal(digest(current), withCardProgress[name], name + ' full card progress publication changed');
    const forecast = previousCardPresentation(current);
    assert.equal(digest(forecast), withCash[name], name + ' full Forecast recommendation changed');
    for (const views of [forecast.defaultView?.calendarPeriods, forecast.payPeriodViews]) {
      for (const view of views || []) delete view.stackSummary?.cashAssessment;
    }
    assert.equal(digest(forecast), snapshots[name].forecast, name + ' changed outside the projected cash panel');
    assert.equal(digest(withoutPurchaseRepayment(forecast)), snapshots[name].priorForecast,
      name + ' only current purchase repayment may differ from the preceding recommendation');
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
