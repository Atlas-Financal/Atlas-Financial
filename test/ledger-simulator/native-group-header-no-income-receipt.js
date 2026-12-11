'use strict';

// #2461 (Dot's FINISH, #2307 7614230579; desk ruling 7616157199). A native Lunch Money group header (the parent row of a transaction
// group: is_group_parent or is_group, which the observer reads as isGroup together with isLedgerGroup) cannot itself prove that income
// arrived. It is checked at five settlement points; each has its own isolating case, through the real observer, Live.fromObservation and
// Forecast.recommend, read from the served income rows:
//   S1 scheduled benefit, ordinary pairing (overlayChildBenefitMatches)         no identity rule
//   S2 one-off planned income, unflagged exact amount (isExpectedIncomeSettlementCredit)   planned date later than the credit
//   S3 one-off planned income, same-date exact (exactFor)                        income-flagged credit on the planned date
//   S4 one-off planned income, configured identity (identity-qualified receipt)  a named-category credit, so S2 and S3 refuse it; ISOLATED check (opening entry stripped)
//   S5 shared identity receipt (singleIdentityIncomeReceipt), current period (ISOLATED, opening entry stripped) and completed window
// The veto is additive: a legacy split parent (has_children alone), a split parent whose child is present, a pending credit, an ambiguous
// pair and a transfer keep exactly their incumbent outcome. A genuine member or standalone credit still settles once.
// Invented household from test/acceptance/harness.js. Observation 2026-10-16 unless a case says otherwise; payday cycle 2026-10-09..22.
//
// SCOPE (desk ruling #2307 7617093124 and 7617140831): S1 to S5 prove the five Forecast checks IN ISOLATION. S4 and S5 remove the occurrence's
// opening-cash entry ("strip") so that only the Forecast check under test can settle the row. They do NOT prove the full served route is fixed.
// CLOSED by #2466: the observer's identity-hit loop no longer turns a posted native header into an income candidate (and the salary receipt and
// paired transfer route rejects a header in each of its evidence rows), so nothing is promoted into the opening cash's represented events. The
// "no-strip" blocks below now assert the unstripped header reads exactly as the world with no credit at all. Because the observer emits no
// identity link for a header, the stripped blocks can no longer reach the five Forecast checks through the observer: they assert the link is
// absent, and the Forecast checks themselves stay covered by test/test-native-group-header-no-income-receipt.js.
// A genuinely cash-backed standalone receipt (a real linked credit that the opening cash includes) is a separate control and stays settled.
const assert = require('node:assert/strict');
const H = require('../acceptance/harness');
const Live = require('../../scripts/live-plan');
const Forecast = require('../../public/forecast');

const BENEFIT = 219.45;
const ONE_OFF = 175;
const benefit = day => ({ id: 'childBenefit', label: 'Child benefit', frequency: 'monthly', day, amount: BENEFIT, confidence: 'confirmed' });
const planned = date => ({ id: 'planned-refund', label: 'Planned refund', frequency: 'once', date, amount: ONE_OFF, confidence: 'estimated', incomeClass: 'other' });
const identityRule = (eventId, payee) => ({ eventId, payeePattern: payee, atlasAccountId: 'chequing-b', direction: 'credit' });
const BENEFIT_PAYER = 'Invented benefit payer';
const REFUND_PAYER = 'Invented refund payer';

// Raw native-header shapes. Both flag spellings are read by the observer as the same native header.
const NATIVE = { parent: { is_group_parent: true, children: [] }, plainFlag: { is_group: true, children: [] } };
const refs = (id, member = 7900 + id) => ({ is_group_parent: true, children: [{ id: member, plaid_account_id: 9002, group_parent_id: id }] });

function serve(stream, build, { identity = [], asOf = '2026-10-16', strip = false } = {}) {
  const w = H.baseWorld(asOf);
  w.income = w.income.concat([stream]);
  w.identityRules = (w.identityRules || []).concat(identity);
  w.transactions = [H.lm({ id: 659999, date: '2026-10-09', amount: -1400, category: 'Payroll', account: 'chequing-a', payee: 'Invented employer' })];
  H.productionOpening(w);
  const credit = (id, amount, { date = asOf, category = 'Uncategorised', payee = 'Invented payer', pending = false, raw = {} } = {}) => ({
    ...H.lm({ id, date, amount: -amount, category, account: 'chequing-b', payee, pending }), original_name: payee.toUpperCase(), ...raw });
  const payload = H.rawPayload(w);
  payload.transactions.push(...build(credit));
  const out = Live.fromObservation({ data: H.canonicalOf(w, H.planOf(w)), payload, accountMap: H.accountMapOf(w), identity: H.identityOf(w) });
  assert.equal(out.error, undefined, 'the invented observation qualifies');
  const link = (out.data.liveOverlay.currentPeriodActuals.representedActuals || []).filter(r => r.id === stream.id).length;
  if (strip) out.data.plan.opening.representedEvents = (out.data.plan.opening.representedEvents || []).filter(r => r.id !== stream.id);
  const advice = Forecast.recommend(out.data.plan, Forecast.budgetAsOf(out.data), Forecast.budgetRecommendInputs(out.data, {}));
  const periods = advice.defaultView.calendarPeriods;
  const current = periods.find(p => p.id === 'this-pay-period');
  const rows = [];
  for (const view of advice.payPeriodViews) for (const row of (view.income || [])) if (row.id === stream.id) rows.push({ role: view.timelineRole, ...row });
  const item = ((current.otherIncome && current.otherIncome.items) || []).find(r => r.id === stream.id);
  return { link, total: current.incomeTotal, benefitRow: (current.income || []).find(r => r.id === stream.id), item, rows };
}

const settled = row => !!row && row.status === 'received' && row.settlement === 'represented';
const state = row => row ? [row.status, row.settlement, row.reconciledFrom || null, row.alreadyInCash === true] : null;

async function proveNativeGroupHeaderNoIncomeReceipt() {
  // ---- S1 scheduled benefit, ordinary pairing (day 17 posts the Friday before; credit on 2026-10-16; no identity rule) ----
  const s1 = (build, opts) => serve(benefit(17), build, opts);
  const solo = s1(c => [c(7101, BENEFIT)]);
  assert.ok(settled(solo.benefitRow), 'S1 control: a standalone exact credit settles the benefit');
  for (const [label, build] of [
    ['a parent-only native header (is_group_parent)', c => [c(7001, BENEFIT, { raw: NATIVE.parent })]],
    ['a parent-only native header (is_group)', c => [c(7001, BENEFIT, { raw: NATIVE.plainFlag })]],
    ['a native header carrying income metadata', c => [c(7001, BENEFIT, { category: 'Payroll', raw: NATIVE.parent })]],
    ['a native header declaring a child it does not emit', c => [c(7001, BENEFIT, { raw: refs(7001) })]],
    ['a native header with an emitted member that does not qualify', c => [c(7001, BENEFIT, { raw: refs(7001) }), c(7901, 100, { raw: { group_parent_id: 7001 } })]],
  ]) {
    const got = s1(build);
    assert.equal(got.benefitRow.status, 'arriving', 'S1: ' + label + ' cannot mark the benefit received');
    assert.notEqual(got.benefitRow.settlement, 'represented', 'S1: ' + label + ' represents nothing');
  }
  const withMember = s1(c => [c(7001, BENEFIT, { raw: refs(7001) }), c(7901, BENEFIT, { raw: { group_parent_id: 7001 } })]);
  assert.ok(settled(withMember.benefitRow), 'S1: a qualifying posted member still settles the benefit');
  assert.equal(withMember.total, solo.total, 'S1: header plus qualifying member counts once, the standalone total');
  // legacy split parents (has_children alone, no group fields): the incumbent outcome, with and without an emitted child.
  const legacyAlone = s1(c => [c(7003, BENEFIT, { raw: { has_children: true } })]);
  const legacyKid = s1(c => [c(7003, BENEFIT, { raw: { has_children: true } }), c(7903, 40, { payee: 'Invented other', raw: { parent_id: 7003 } })]);
  assert.deepEqual([legacyAlone.benefitRow.status, legacyAlone.benefitRow.settlement], [solo.benefitRow.status, solo.benefitRow.settlement], 'S1: a legacy parent-only split is read as before');
  assert.equal(legacyKid.benefitRow.status, 'arriving', 'S1: a legacy split parent whose child is present stays skipped');

  // ---- S2 one-off, unflagged exact amount inside the window (planned 10-20, credit 10-16; no identity, not same-date) ----
  const s2 = (build, opts) => serve(planned('2026-10-20'), build, opts);
  const soloOne = s2(c => [c(7201, ONE_OFF)]);
  assert.deepEqual(state(soloOne.item), ['received', 'represented', 'unique-exact-amount-credit', true], 'S2 control: a standalone unflagged exact credit settles the one-off');
  for (const [label, build] of [
    ['a parent-only native header', c => [c(7002, ONE_OFF, { raw: NATIVE.parent })]],
    ['a native header declaring a child it does not emit', c => [c(7002, ONE_OFF, { raw: refs(7002) })]],
  ]) {
    const got = s2(build);
    assert.equal(got.item.status, 'arriving', 'S2: ' + label + ' cannot settle the one-off');
    assert.equal(got.item.reconciledFrom ?? null, null, 'S2: ' + label + ' reconciles nothing');
  }
  const memberOne = s2(c => [c(7002, ONE_OFF, { raw: refs(7002) }), c(7902, ONE_OFF, { raw: { group_parent_id: 7002 } })]);
  assert.deepEqual(state(memberOne.item), state(soloOne.item), 'S2: a real member settles it once, as a standalone does');
  assert.equal(memberOne.total, soloOne.total);
  // incumbent paths: pending, ambiguous pair and transfer stay unsettled; a legacy split parent alone is read as before.
  assert.equal(s2(c => [c(7201, ONE_OFF, { pending: true })]).item.status, 'arriving', 'S2: a pending credit does not settle');
  assert.equal(s2(c => [c(7201, ONE_OFF), c(7202, ONE_OFF, { payee: 'Invented second payer' })]).item.status, 'arriving', 'S2: two equal credits are ambiguous');
  assert.equal(s2(c => [c(7203, ONE_OFF, { category: 'Transfer' })]).item.status, 'arriving', 'S2: a transfer does not settle');
  assert.deepEqual(state(s2(c => [c(7003, ONE_OFF, { raw: { has_children: true } })]).item), state(soloOne.item), 'S2: a legacy parent-only split is read as before');
  assert.equal(s2(c => [c(7003, ONE_OFF, { raw: { has_children: true } }), c(7903, 40, { payee: 'Invented other', raw: { parent_id: 7003 } })]).item.status, 'arriving',
    'S2: a legacy split parent whose child is present stays skipped');

  // ---- S3 one-off, same-date exact (planned 10-15, income-flagged credit on 10-15, no identity) ----
  const s3 = build => serve(planned('2026-10-15'), build);
  const inc = { category: 'Payroll', date: '2026-10-15' };
  const soloSame = s3(c => [c(7201, ONE_OFF, inc)]);
  assert.equal(soloSame.item.reconciledFrom, 'unique-unmatched-same-date', 'S3 control: a standalone income credit on the planned date settles it');
  for (const [label, raw] of [['a native header with income metadata', NATIVE.parent], ['a native header declaring a child it does not emit', refs(7002)]]) {
    const got = s3(c => [c(7002, ONE_OFF, { ...inc, raw })]);
    assert.notEqual(got.item.reconciledFrom, 'unique-unmatched-same-date', 'S3: ' + label + ' cannot settle by date and amount');
    assert.notEqual(got.item.status, 'received', 'S3: ' + label + ' leaves the planned row unreceived');
    assert.equal(got.item.alreadyInCash === true, false);
  }
  const memberSame = s3(c => [c(7002, ONE_OFF, { ...inc, raw: refs(7002) }), c(7902, ONE_OFF, { ...inc, raw: { group_parent_id: 7002 } })]);
  assert.equal(memberSame.item.reconciledFrom, 'unique-unmatched-same-date', 'S3: a real member on the planned date still settles it');

  assert.equal(s3(c => [c(7003, ONE_OFF, { ...inc, raw: { has_children: true } })]).item.reconciledFrom, soloSame.item.reconciledFrom, 'S3: a legacy parent-only split is read as before');
  assert.notEqual(s3(c => [c(7003, ONE_OFF, { ...inc, raw: { has_children: true } }), c(7903, 40, { payee: 'Invented other', raw: { parent_id: 7003 } })]).item.reconciledFrom, 'unique-unmatched-same-date',
    'S3: a legacy split parent whose child is present stays skipped');

  // ---- S4 one-off, configured identity: the identity-qualified receipt check IN ISOLATION. A named-category credit (never an income
  // settlement) on the planned date, so S2 and S3 refuse it and only the identity link can settle the row; the opening entry is stripped. ----
  const s4 = (build, strip = true) => serve(planned('2026-10-15'), build, { identity: [identityRule('planned-refund', REFUND_PAYER)], strip });
  const named = { payee: REFUND_PAYER, category: 'Groceries', date: '2026-10-15' };
  const soloLink = s4(c => [c(7201, ONE_OFF, named)]);
  assert.equal(soloLink.link, 1, 'S4: the observer links the standalone credit to the occurrence');
  assert.deepEqual(state(soloLink.item), ['received', 'represented', 'identity-qualified-receipt', true], 'S4 control: a linked standalone credit settles it');
  for (const [label, raw] of [['a linked parent-only native header', NATIVE.parent], ['a linked native header declaring a child it does not emit', refs(7002)]]) {
    const got = s4(c => [c(7002, ONE_OFF, { ...named, raw })]);
    // #2466: the observer no longer links a native header to the occurrence at all (it is not a receipt), so there is no packet link to isolate.
    assert.equal(got.link, 0, 'S4: the observer emits no identity link for the header (' + label + ')');
    assert.equal(got.item.status, 'arriving', 'S4: ' + label + ' cannot settle the one-off');
    assert.equal(got.item.reconciledFrom ?? null, null);
  }
  // Genuinely cash-backed control (no strip): a real standalone linked credit that the opening cash includes stays settled.
  assert.deepEqual(state(s4(c => [c(7201, ONE_OFF, named)], false).item), ['received', 'represented', null, true], 'S4 control: a cash-backed standalone receipt stays settled');
  // #2466 (closed): with the opening entry left in place (no strip), the header's identity candidate is no longer promoted into opening cash,
  // so each header reads exactly as the world with no credit at all (same opening cash), never received, represented or in cash.
  const noCredit4 = state(s4(c => [], false).item);
  assert.notDeepEqual(noCredit4.slice(0, 2), ['received', 'represented'], 'S4 control: with no credit the one-off is unreceived');
  for (const [label, raw] of [['is_group_parent', NATIVE.parent], ['is_group', NATIVE.plainFlag], ['child declared, not emitted', refs(7002)]]) {
    assert.deepEqual(state(s4(c => [c(7002, ONE_OFF, { ...named, raw })], false).item), noCredit4, '#2466 (' + label + '): the unstripped header equals the no-credit world');
  }
  assert.deepEqual(state(s4(c => [c(7003, ONE_OFF, { ...named, raw: { has_children: true } })]).item), state(soloLink.item), 'S4: a linked legacy parent-only split is read as before');
  assert.equal(s4(c => [c(7003, ONE_OFF, { ...named, raw: { has_children: true } }), c(7903, 40, { payee: 'Invented other', raw: { parent_id: 7003 } })]).item.status, 'arriving',
    'S4: a linked legacy split parent with an emitted child stays skipped (the incumbent split filter)');

  // ---- S5 shared identity receipt: current period and completed window, scheduled benefit with a configured identity rule ----
  const s5 = (day, date, raw, strip) => serve(benefit(day), c => [c(7301, BENEFIT, { payee: BENEFIT_PAYER, date, raw })],
    { identity: [identityRule('childBenefit', BENEFIT_PAYER)], strip });
  const curSolo = s5(15, '2026-10-15', {}, true);
  assert.equal(curSolo.link, 1);
  assert.ok(settled(curSolo.benefitRow), 'S5 control: a linked standalone credit settles the current occurrence');
  for (const [label, raw] of [['a parent-only native header', NATIVE.parent], ['a native header declaring a child it does not emit', refs(7301)]]) {
    const got = s5(15, '2026-10-15', raw, true);
    assert.equal(got.link, 0, 'S5: the observer emits no identity link for the header (' + label + ')');
    assert.equal(got.benefitRow.status, 'unresolved', 'S5 current: ' + label + ' cannot mark the occurrence received');
    assert.notEqual(got.benefitRow.settlement, 'represented');
  }
  assert.ok(settled(s5(15, '2026-10-15', {}, false).benefitRow), 'S5 control: a cash-backed standalone receipt stays settled');
  // #2466 (closed): the unstripped header is no longer promoted into opening cash; the occurrence reads as the no-credit world does.
  const noCredit5 = s5(15, '2026-10-15', {}, false);
  assert.ok(settled(noCredit5.benefitRow), 'S5 control: a cash-backed standalone receipt stays settled');
  const none5 = serve(benefit(15), c => [], { identity: [identityRule('childBenefit', BENEFIT_PAYER)], strip: false });
  assert.ok(!settled(none5.benefitRow), 'S5 control: with no credit the occurrence is not settled');
  for (const [label, raw] of [['is_group_parent', NATIVE.parent], ['is_group', NATIVE.plainFlag], ['child declared, not emitted', refs(7301)]]) {
    const got = s5(15, '2026-10-15', raw, false);
    assert.ok(!settled(got.benefitRow), '#2466 (' + label + '): the unstripped header does not settle the occurrence');
    assert.deepEqual([got.benefitRow.status, got.benefitRow.settlement], [none5.benefitRow.status, none5.benefitRow.settlement], '#2466 (' + label + '): equals the no-credit world');
  }
  const past = got => got.rows.find(r => r.role === 'past' && r.date === '2026-10-03');
  assert.deepEqual([past(s5(3, '2026-10-03', {}, false)).status, past(s5(3, '2026-10-03', {}, false)).settlement], ['received', 'opening'], 'S5 control: a linked standalone credit settles the completed window');
  for (const [label, raw] of [['a parent-only native header', NATIVE.parent], ['a native header declaring a child it does not emit', refs(7301)]]) {
    const row = past(s5(3, '2026-10-03', raw, false));
    assert.equal(row.status, 'planned', 'S5 window: ' + label + ' cannot settle the completed occurrence');
  }
  assert.deepEqual([past(s5(3, '2026-10-03', { has_children: true }, false)).status], ['received'], 'S5 window: a linked legacy parent-only split is read as before');
}

module.exports = { proveNativeGroupHeaderNoIncomeReceipt };

if (require.main === module) {
  proveNativeGroupHeaderNoIncomeReceipt().then(() => console.log('PASS simulator native group header no income receipt'), error => {
    console.error(error);
    process.exitCode = 1;
  });
}
