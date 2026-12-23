'use strict';
// A19: an invalid pending amount (or an undated pending row) never becomes a proven zero.
// Independent invented ledger: one card, posted 400, dated pending 50. The
// complete is_pending query holds one pending row whose amount is 'bad'.
// Expected values are written by hand, not computed by the code under test.
const assert = require('node:assert/strict');
const path = require('node:path');
const root = process.env.ATLAS_TEST_APP_ROOT || path.join(__dirname, '..');
const O = require(path.join(root, 'scripts/provider-observe'));
const Live = require(path.join(root, 'scripts/live-plan'));
const F = require(path.join(root, 'public/forecast'));
const base = require('./fixtures/card-backfill-data');

let checks = 0;
function eq(a, b, why) { assert.deepEqual(a, b, why); checks++; }
function yes(v, why) { assert.ok(v, why); checks++; }

const CARD = 'invented-card';
const DAY = '2026-09-20';
const pendingRow = (id, amount, date = DAY) => ({ id, account_id: 3004, date, amount,
  is_pending: true, payee: 'Invented cafe', status: 'pending', currency: 'cad' });

function world(pendingRows, opts = {}) {
  const x = base(CARD, 'invented-min');
  x.data.meta.asOf = x.data.plan.opening.asOf = opts.openingAsOf || DAY;
  x.data.plan.obligations = [];
  x.data.plan.budget.categories = [];
  x.data.plan.income[0].amount = 0;
  x.data.plan.startingCash.breakdown[0].value = 420;
  x.data.debts[0].pending = 50;
  x.payload.transactions = pendingRows;
  return x;
}

function run(pendingRows, opts) {
  const x = world(pendingRows, opts);
  const before = JSON.stringify(x);
  const report = O.observe({ provider: 'lunchmoney', ...x });
  const live = Live.fromObservation(x);
  eq(JSON.stringify(x), before, 'inputs unchanged');
  return {
    obs: report.observations.find(o => o.fact === 'pending' && o.cardId === CARD),
    recon: report.reconciliation.rows.find(r => r.fact === 'pending' && r.cardId === CARD),
    summary: report.reconciliation.cardSummaries.find(c => c.id === CARD || c.cardId === CARD),
    live,
    debt: live.data.debts.find(d => d.id === CARD),
  };
}

// ── Controls: a valid pending 30 and a proven-empty pending query. ──
{
  const valid = run([pendingRow(7001, 30)]);
  eq([valid.obs.evidenceValue, valid.obs.unknown], [30, false], 'control: valid pending observed as 30');
  eq([valid.debt.pending, valid.debt.pendingUnknown], [30, false], 'control: live pending is 30, known');
  const empty = run([]);
  eq([empty.obs.evidenceValue, empty.obs.unknown], [0, false], 'control: complete empty query proves 0');
  eq([empty.debt.pending, empty.debt.pendingUnknown], [0, false], 'control: proven zero stays a proven zero');
}

// ── The defect class: unusable amounts, alone or beside a valid row. ──
for (const [label, rows] of [
  ['bad string', [pendingRow(7001, 'bad')]],
  ['null amount', [pendingRow(7001, null)]],
  ['empty amount', [pendingRow(7001, '')]],
  ['valid 30 beside bad', [pendingRow(7001, 30), pendingRow(7002, 'bad')]],
  ['undated bad', [pendingRow(7001, 'bad', null)]],
  ['undated valid 30', [pendingRow(7001, 30, null)]],
  ['valid 30 beside undated 20', [pendingRow(7001, 30), pendingRow(7002, 20, null)]],
]) {
  const r = run(rows);
  eq(r.obs.unknown, true, label + ': observer marks pending unknown');
  eq(r.obs.evidenceValue, null, label + ': observer carries no pending value (never 0, never 30)');
  eq(r.obs.unknownReason, 'invalid-pending-row', label + ': reason is the unusable pending row');
  eq([r.recon.status, r.recon.unknown, r.recon.evidenceValue], ['MISSING', true, null],
    label + ': reconciliation keeps it unknown');
  eq(r.summary.pendingUnknown, true, label + ': card summary pending is unknown');
  eq(r.summary.exposureUnknown, true, label + ': card summary exposure is unknown');
  eq(r.live.overlays.some(o => o.locator === 'debts:' + CARD + '#pending'), false,
    label + ': no pending overlay is proposed');
  eq(r.debt.pendingUnknown, true, label + ': live plan marks pending unknown');
  yes(r.debt.pending !== 0, label + ': live pending is not a zero');
  eq(r.live.data.refreshTrust.remainingClaim === 'precise', false,
    label + ': refresh trust never claims a precise remaining figure');
  eq(r.live.data.refreshTrust.displayState === 'current', false, label + ': not current');
}

// ── An as-of advance with an invalid pending amount fails closed. ──
{
  let threw = null;
  let r = null;
  try { r = run([pendingRow(7001, 'bad')], { openingAsOf: '2026-09-19' }); } catch (e) { threw = e; }
  yes(threw ? /pending-freshness-unproven/.test(threw.message) : r.debt.pendingUnknown === true,
    'advance: invalid pending never becomes the advanced pending figure');
}

// ── Rows a collapse would replace still count. A pending copy whose provider
// id also arrives as posted (pending-to-posted) is dropped by the provider-id
// collapse; an unusable pending copy must still keep pending unknown, both
// when it would leave zero and when a valid row would leave a partial sum. ──
const postedRow = (id, amount) => ({ id, account_id: 3004, date: DAY, amount,
  is_pending: false, payee: 'Invented cafe', status: 'cleared', currency: 'cad' });
for (const [label, rows] of [
  ['undated pending beside its posted twin (zero)', [pendingRow(7101, 20, null), postedRow(7101, 20)]],
  ['bad pending beside its posted twin (zero)', [pendingRow(7102, 'bad'), postedRow(7102, 20)]],
  ['undated pending beside its posted twin, plus valid 30 (partial sum)',
    [pendingRow(7101, 20, null), postedRow(7101, 20), pendingRow(7103, 30)]],
]) {
  const r = run(rows);
  eq([r.obs.unknown, r.obs.evidenceValue], [true, null], label + ': pending unknown, never 0 or 30');
  eq(r.debt.pendingUnknown, true, label + ': live plan marks pending unknown');
}

// ── Day-zero consumer debt reading. Since #951, Forecast publishes consumer debt
// as unknown for any card whose pending is unknown, never a dollar figure. A dated canonical card
// already marked pendingUnknown with no observation still reads unknown (the old Budget page's tile for it retired with
// that page; the reading it printed is Forecast's day-zero mark, asserted here).
// OD-045 (#1727 item 1; lead ruling 7278152521): when today's observation
// turns a pending the dated opening knew (50) unknown, and the posted balance
// has not moved (400), the reading is the last known one, posted 400 +
// pending 50 = 450, and Forecast names the card's pending date. If the
// posted balance moved, nothing carries and the reading is unknown. The
// assistant packet records the unknown card either way. ──
{
  // The day-zero Consumer debt reading Forecast publishes: the walk's own total when known, otherwise the reading from a
  // card's last known pending, which Forecast publishes beside the mark (consumerLastKnown), never on it.
  const page = (d) => {
    const proj = F.projectDebts(d.plan, d.debts, DAY, { extraFacilities: d.revolvingExtra });
    const mark = proj.marks.find(m => m.day === 0) || proj.marks[proj.marks.length - 1];
    page.carried = Array.isArray(proj.carriedPending) ? proj.carriedPending : [];
    if (mark.consumer != null) return mark.consumer;
    return Number.isFinite(mark.consumerLastKnown) ? mark.consumerLastKnown : null;
  };
  // Same card state with no observation: the dated canonical card is already
  // pendingUnknown (main can reach this state without this PR).
  const canonicalUnknown = world([]).data;
  canonicalUnknown.debts[0].pendingUnknown = true;
  const mainTile = page(canonicalUnknown);
  eq(mainTile, null, 'canonical pendingUnknown card: consumer debt reads unknown, never a dollar figure');
  const Packet = require(path.join(root, 'scripts/assistant-packet'));
  for (const [label, rows, unknown] of [
    ['valid 30 (control)', [pendingRow(7001, 30)], false],
    ['bad', [pendingRow(7001, 'bad')], true],
    ['valid 30 beside bad', [pendingRow(7001, 30), pendingRow(7002, 'bad')], true],
  ]) {
    const d = run(rows).live.data;
    const tile = page(d);
    if (unknown) {
      eq(d.debts[0].pendingCarriedAsOf, DAY, label + ': the overlay dates the last known pending (OD-045)');
      eq(tile, 450, label + ': consumer debt reads the last known reading, posted 400 + pending 50 = 450');
      eq(page.carried, [{ id: CARD, asOf: DAY }], label + ': Forecast names the carried card and its pending date');
    } else {
      eq(tile, 430, label + ': consumer debt is posted 400 + pending 30 = 430');
    }
    const packet = Packet.buildPacket({ data: d, periods: [] });
    const pending = packet.current.pending;
    if (unknown) {
      eq(pending.unknownFacilityCount > 0, true, label + ': packet records an unknown card');
    }
  }
  // Something current contradicts the last known pending: the posted balance
  // moved since the opening (a pending may have posted), so nothing carries.
  {
    const x = world([pendingRow(7001, 'bad')]);
    const account = x.payload.accounts.find(a => String(a.id) === '3004');
    account.balance = String(Number(account.balance) + 20);
    const d = Live.fromObservation(x).data;
    eq([d.debts[0].pendingUnknown, d.debts[0].pendingCarriedAsOf], [true, undefined],
      'posted moved: pending unknown, nothing carried');
    eq(page(d), null, 'posted moved: consumer debt reads unknown');
  }
}

// ── A pending row that may already be a posted row the card balance holds
// (a surface twin, or several candidates, with no provider link to say which)
// is neither added to the card's pending exposure nor dropped. Real observer
// -> reconcile -> live plan -> Forecast, on the invented aggregate world.
// Hand-computed expectations (nothing here is read back from the code under
// test). Posted balance = the card's opening balance plus its posted purchases
// (pending rows are never in the posted balance); room = limit - posted -
// known pending; the Stack target balance = posted + known pending. A twin
// counted twice would add its amount again: the card would read over its limit
// and the Stack target would grow by the twin's amount (the defect). ──
{
  const aggregate = require('./fixtures/card-coverage-aggregate-world');
  const LIMIT = 500;
  const POLICY = { policy: 'true-surplus-highest-interest', provenance: 'owner-stated' };
  const pendingOf = (amount, id, extra, account = 'card') => [account, amount, null, 'purchase',
    { is_pending: true, status: 'pending', plaid_metadata: { transaction_id: id }, ...(extra || {}) }];
  const postedOf = (amount, predecessor, postedId = 'tx-post') => ['card', amount, null, 'purchase',
    predecessor ? { plaid_metadata: { transaction_id: postedId, pending_transaction_id: predecessor } } : {}];
  const cafe = { payee: 'Invented cafe' };

  function ledger(rows, opts = {}) {
    const x = aggregate.world(rows, { twoCards: opts.twoCards, edit: xx => {
      // The posted balance never holds a pending row.
      for (const [index, accountId] of [[3, 3004], [4, 3005]]) {
        if (!xx.payload.accounts[index]) continue;
        xx.payload.accounts[index].balance -= xx.payload.transactions
          .filter(t => t.account_id === accountId && t.is_pending).reduce((s, t) => s + t.amount, 0);
      }
      // An advance leaves the canonical opening earlier than the live day.
      if (!opts.advance) xx.data.meta.asOf = xx.data.plan.opening.asOf = xx.asOf;
      xx.data.debts[0].limit = opts.limit || LIMIT;
      xx.data.debts[0].rate = 19.99;
    } });
    const report = O.observe({ provider: 'lunchmoney', ...x });
    const out = aggregate.run(x);
    const debts = out.observed.data.debts;
    const plan = Object.assign({}, out.observed.data.plan, { nextDollar: POLICY });
    const util = F.utilisation(debts, [], plan);
    const pendingFor = id => report.observations.find(o => o.fact === 'pending' && o.cardId === id);
    return {
      obs: pendingFor('travelvisa'),
      obs2: pendingFor('mbna'),
      posted: report.observations.find(o => o.fact === 'posted-balance' && o.cardId === 'travelvisa'),
      debts, card: debts.find(d => d.id === 'travelvisa'), util, row: util.rows.find(r => r.id === 'travelvisa'),
      target: F.debtPriority(plan, debts).target,
      issues: ((out.coverage && out.coverage.issues) || []).map(i => i.code),
      coverage: out.coverage,
    };
  }
  const unknownLane = (r, count, label) => {
    eq([r.obs.unknown, r.obs.evidenceValue, r.obs.unknownReason, r.obs.unresolvedReplacementCount],
      [true, null, 'pending-replacement-unresolved', count], label + ': pending exposure unknown, not a sum');
    eq(r.card.pendingUnknown, true, label + ': live plan marks the card pending unknown');
  };
  const noExactOverage = (r, label) => {
    eq([r.row.available, r.row.overLimit, r.row.overLimitBy, r.row.pendingUnknown], [null, null, null, true],
      label + ': no exact room or overage is published');
    eq(r.util.totalAvailable, null, label + ': credit left is unknown');
    eq([r.target.balance, r.target.pendingUnknown], [460, true],
      label + ': Stack target is the posted balance held as unknown pending, never posted plus the twin');
  };

  // Posted only, and the directed twin counted once, read the same.
  for (const [label, rows] of [
    ['posted only', [postedOf(60)]],
    ['directed twin counted once', [postedOf(60, 'tx-pend'), pendingOf(60, 'tx-pend')]],
  ]) {
    const r = ledger(rows);
    eq([r.obs.unknown, r.obs.evidenceValue], [false, 0], label + ': pending exposure is a known zero');
    eq([r.posted.evidenceValue, r.card.balance, !!r.card.pendingUnknown], [460, 460, false], label + ': posted balance is the opening plus the posted purchase, pending known');
    eq([r.row.available, r.row.overLimit, r.target.balance], [40, false, 460], label + ': room is the limit less posted, not over, target is the posted balance');
    eq(r.coverage.status, 'ready', label + ': card coverage is ready');
  }

  // CORE1 seal 1 re-point (TL ruling 1, s22; owner decision Dec 17, AMENDMENTS-EXPORT.md lines 122 and 134): a posted
  // 60 and a pending 60 with the same card, date, amount and merchant but NO provider link are two purchases, not a
  // replacement. Both count, so the pending exposure is a known 60, never dropped and never merged. By hand on the
  // 500 limit: posted balance 400 + 60 = 460; with the pending 60 the card owes 520, which is 20 over the limit, room 0.
  {
    const r = ledger([postedOf(60), pendingOf(60, 'tx-pend')]);
    eq([r.obs.unknown, r.obs.evidenceValue], [false, 60], 'unlinked twin: the pending 60 is a known second purchase');
    eq(r.posted.evidenceValue, 460, 'unlinked twin: the posted balance is still observed unchanged');
    eq(r.obs.components.length, 1, 'unlinked twin: the pending row is kept, not collapsed');
    eq([r.row.available, r.row.overLimit, r.row.overLimitBy], [0, true, 20],
      'unlinked twin: 460 posted + 60 pending = 520 on a 500 limit: room 0, 20 over (the cautious reading)');
    eq(r.target.balance, 520, 'unlinked twin: the Stack target counts both purchases, 460 + 60');
    // The same twin on a 450 limit: 520 - 450 = 70 over.
    const over = ledger([postedOf(60), pendingOf(60, 'tx-pend')], { limit: 450 });
    eq([over.row.overLimit, over.row.overLimitBy, over.row.available], [true, 70, 0],
      'unlinked twin on a 450 limit: 520 - 450 = 70 over, room 0');
  }

  // Genuinely separate pending is retained and counted: posted + that pending.
  {
    const r = ledger([postedOf(60), pendingOf(35, 'tx-cafe', cafe)]);
    eq([r.obs.unknown, r.obs.evidenceValue, !!r.card.pendingUnknown], [false, 35, false], 'separate pending: counted, known');
    eq([r.row.available, r.row.overLimit, r.target.balance], [5, false, 495], 'separate pending: room is the limit less posted less that pending, target includes it');
    eq(r.obs.components.some(c => c.possibleReplacement), false, 'separate pending: not flagged as a possible replacement');
    eq(r.issues.includes('coverage-replacement-ambiguous'), false, 'separate pending: no replacement ambiguity');
  }

  // CORE1 seal 1 re-point (TL ruling 1, s22; AMENDMENTS-EXPORT.md lines 122 and 134): a known pending 35 beside an
  // UNLINKED same-key twin. The twin is a second purchase, so both pending rows count: 60 + 35 = 95 known. By hand on
  // the 500 limit: 460 posted + 95 pending = 555, 55 over, room 0, Stack target 555. Neither row is flagged.
  {
    const r = ledger([postedOf(60), pendingOf(60, 'tx-pend'), pendingOf(35, 'tx-cafe', cafe)]);
    eq([r.obs.unknown, r.obs.evidenceValue, !!r.card.pendingUnknown], [false, 95, false],
      'known pending beside an unlinked twin: both pending rows count, 60 + 35 = 95, known');
    eq([r.row.available, r.row.overLimit, r.row.overLimitBy, r.target.balance], [0, true, 55, 555],
      'known pending beside an unlinked twin: 460 + 95 = 555 on a 500 limit: room 0, 55 over, target 555');
    const flagged = r.obs.components.filter(c => c.possibleReplacement === true);
    eq([r.obs.components.length, flagged.length], [2, 0],
      'known pending beside an unlinked twin: both rows listed, neither flagged as a replacement');
  }

  // Several candidates: two posted rows both name the one pending, or two
  // pending rows both claim the one posted row. Neither resolves.
  {
    const r = ledger([postedOf(60, 'tx-pend', 'tx-post-1'), postedOf(60, 'tx-pend', 'tx-post-2'), pendingOf(60, 'tx-pend')],
      { limit: 600 });
    unknownLane(r, 1, 'two posted candidates for one pending');
    eq([r.posted.evidenceValue, r.row.available, r.row.overLimit], [520, null, null],
      'two posted candidates for one pending: both posted purchases observed, room unknown (never limit less posted less the pending)');
    const r2 = ledger([postedOf(60, 'tx-pend'), pendingOf(60, 'tx-pend'), pendingOf(60, 'tx-pend')], { limit: 600 });
    unknownLane(r2, 2, 'two pending rows claiming one posted');
    eq([r2.obs.components.length, r2.row.available], [2, null], 'two pending rows claiming one posted: both kept, room unknown');
  }

  // A second same-amount pending the provider says is a different transaction
  // (the posted row's predecessor is the first) is separate and still counted.
  {
    const r = ledger([postedOf(60, 'tx-pend-1'), pendingOf(60, 'tx-pend-1'), pendingOf(60, 'tx-pend-2')], { limit: 600 });
    eq([r.obs.unknown, r.obs.evidenceValue, r.obs.components.length], [false, 60, 1],
      'directed twin counted once, a different-identity pending retained and counted, known');
    eq([r.row.available, r.row.overLimit, r.target.balance], [80, false, 520], 'that pending is counted: room and target include it');
  }

  // The live day is later than the canonical opening (the normal live refresh).
  // The unresolved replacement is fresh and explicitly unknown, so the advance
  // is not refused: posted facts stay current, the card is pending-unknown,
  // and nothing exact is published. An unusable pending row on an advance is
  // still refused (pinned above).
  // CORE1 seal 1 re-point (TL ruling 1, s22): an UNLINKED same-key twin is a second purchase, not an unresolved
  // replacement, so on an advance it is a known pending. By hand on the 600 limit: 460 + 60 = 520, room 80;
  // 460 + 60 + 35 = 555, room 45. The directed shape (two pending rows naming one posted) stays unresolved.
  {
    for (const [label, rows, room] of [
      ['unlinked twin', [postedOf(60), pendingOf(60, 'tx-pend')], 80],
      ['known pending beside an unlinked twin', [postedOf(60), pendingOf(60, 'tx-pend'), pendingOf(35, 'tx-cafe', cafe)], 45],
    ]) {
      const r = ledger(rows, { advance: true, limit: 600 });
      eq([r.obs.unknown, !!r.card.pendingUnknown, r.row.available, r.row.overLimit], [false, false, room, false],
        'advance, ' + label + ': both purchases count, known pending, room ' + room);
      eq(r.posted.evidenceValue, 460, 'advance, ' + label + ': the observed posted balance is current');
    }
    for (const [label, rows, count] of [
      ['two pending rows claiming one posted', [postedOf(60, 'tx-pend'), pendingOf(60, 'tx-pend'), pendingOf(60, 'tx-pend')], 2],
    ]) {
      const r = ledger(rows, { advance: true, limit: 600 });
      unknownLane(r, count, 'advance, ' + label);
      eq([r.row.available, r.row.overLimit, r.row.overLimitBy], [null, null, null], 'advance, ' + label + ': no exact room or overage');
      eq(r.posted.evidenceValue, 460, 'advance, ' + label + ': the observed posted balance is current');
    }
    // Controls on an advance: a posted-only card and a genuinely separate
    // pending are unaffected, and a twin on another card marks only that card.
    const posted = ledger([postedOf(60)], { advance: true });
    eq([posted.obs.unknown, posted.obs.evidenceValue, !!posted.card.pendingUnknown], [false, 0, false], 'advance, posted only: known zero');
    const separate = ledger([postedOf(60), pendingOf(35, 'tx-cafe', cafe)], { advance: true });
    eq([separate.obs.evidenceValue, separate.row.available, separate.target.balance], [35, 5, 495], 'advance, separate pending: counted');
    const two = ledger([postedOf(60), ['card2', 40, null, 'purchase'], pendingOf(40, 'tx-two', {}, 'card2')], { twoCards: true, advance: true });
    // CORE1 seal 1 re-point (TL ruling 1): an unlinked twin on the second card is a known second purchase there too.
    eq([!!two.card.pendingUnknown, !!two.debts.find(d => d.id === 'mbna').pendingUnknown], [false, false], 'advance, unlinked twin on a second card: neither card unknown');
  }

  // The advancing-day exception qualifies the exact card, fact, date and
  // observation reference. Each counterexample below is a crafted copy of a
  // real observer report on an advancing live day; every one must still be
  // refused as stale pending evidence, as on the base.
  {
    const REFUSED = /pending-freshness-unproven: debts:/;
    function advance(rows, mutate, opts = {}) {
      const x = aggregate.world(rows, { twoCards: opts.twoCards, edit: xx => {
        for (const [index, accountId] of [[3, 3004], [4, 3005]]) {
          if (!xx.payload.accounts[index]) continue;
          xx.payload.accounts[index].balance -= xx.payload.transactions
            .filter(t => t.account_id === accountId && t.is_pending).reduce((s, t) => s + t.amount, 0);
        }
        xx.data.debts[0].limit = LIMIT;
      } });
      const report = JSON.parse(JSON.stringify(O.observe({ provider: 'lunchmoney', ...x })));
      const view = {
        row: id => report.reconciliation.rows.find(r => r.fact === 'pending' && r.cardId === id),
        obs: id => report.observations.find(o => o.fact === 'pending' && o.cardId === id),
        report,
      };
      if (mutate) mutate(view);
      try { return { out: Live.overlayLiveState({ data: x.data, report }) }; } catch (error) { return { error: String(error.message) }; }
    }
    // CORE1 seal 1 re-point (TL ruling 1): an unlinked same-key twin is no longer an unresolved replacement, so the
    // exception is exercised on a shape that still is one: two posted rows both naming the one pending row.
    const twin = [postedOf(60, 'tx-pend', 'tx-post-1'), postedOf(60, 'tx-pend', 'tx-post-2'), pendingOf(60, 'tx-pend')];
    const accepted = advance(twin);
    yes(accepted.out && accepted.out.data.debts.find(d => d.id === 'travelvisa').pendingUnknown === true,
      'advance exception: the exact unresolved replacement is accepted and the card is pending-unknown');
    for (const [label, mutate] of [
      ['no observation reference on the row or the observation', v => { delete v.row('travelvisa').observationId; delete v.obs('travelvisa').observationId; }],
      ['empty observation reference', v => { v.row('travelvisa').observationId = ''; v.obs('travelvisa').observationId = ''; }],
      ['row dated before the live day', v => { v.row('travelvisa').evidenceDate = '2026-09-19'; }],
      ['observation dated before the live day', v => { v.obs('travelvisa').evidenceDate = '2026-09-19'; v.obs('travelvisa').observedAsOf = '2026-09-19'; }],
      ['observation without a date', v => { delete v.obs('travelvisa').evidenceDate; delete v.obs('travelvisa').observedAsOf; }],
      ['row status other than MISSING', v => { v.row('travelvisa').status = 'CHANGE'; }],
      ['row carrying a value', v => { v.row('travelvisa').evidenceValue = 5; }],
      ['observation carrying a value', v => { v.obs('travelvisa').evidenceValue = 5; }],
      ['another reason', v => { v.obs('travelvisa').unknownReason = 'invalid-pending-row'; }],
      ['no reason', v => { delete v.obs('travelvisa').unknownReason; }],
      ['observation for another fact', v => { v.obs('travelvisa').fact = 'posted-balance'; }],
      ['observation for another card', v => { v.obs('travelvisa').cardId = 'mbna'; }],
      ['observation targeting another debt', v => { v.obs('travelvisa').canonical = { collection: 'debts', id: 'mbna', field: 'pending' }; }],
      ['a second observation for the card carrying an unusable row', v => {
        v.report.observations.push({ ...v.obs('travelvisa'), unknownReason: 'invalid-pending-row', invalidPendingCount: 1 }); }],
      ['a second same-day pending row for the card', v => {
        v.report.reconciliation.rows.push({ ...v.row('travelvisa'), observationId: 'lm-other-pending' }); }],
      ['incomplete pending coverage', v => {
        v.report.pendingCoverage = { complete: false, hasMore: true, truncated: true, basis: null };
        v.report.observations.forEach(o => { if (o.fact === 'pending') o.pendingCoverage = 'incomplete'; }); }],
    ]) {
      const r = advance(twin, mutate);
      yes(r.error && REFUSED.test(r.error), 'advance exception refused: ' + label + (r.error ? '' : ' (was accepted)'));
    }
    // Another card's pending row cannot borrow the first card's observation.
    const borrowed = advance([...twin, ['card2', 40, null, 'purchase']], v => {
      Object.assign(v.row('mbna'), { unknown: true, status: 'MISSING', evidenceValue: null, observationId: v.obs('travelvisa').observationId });
    }, { twoCards: true });
    yes(borrowed.error && REFUSED.test(borrowed.error) && /mbna/.test(borrowed.error), 'advance exception refused: a second card borrowing the first card\'s observation');
    // Base controls: an unusable pending row and a zero-net unresolved set under
    // incomplete coverage were refused on an advance before this change too.
    const unusable = advance([postedOf(60), ['card', 'bad', null, 'purchase', { is_pending: true, status: 'pending' }]]);
    yes(unusable.error && REFUSED.test(unusable.error), 'base control: an unusable pending row stays refused on an advance');
    // The valid advance and the unaffected lanes are kept: the twin card is
    // pending-unknown while the other card keeps its known pending and both
    // keep the fresh observed posted balances.
    const mixed = advance([...twin, ['card2', 40, null, 'purchase'],
      pendingOf(35, 'tx-two', { payee: 'Invented cafe' }, 'card2')], null, { twoCards: true });
    yes(mixed.out, 'advance, twin on one card and known pending on another: the live day applies');
    const cards = Object.fromEntries(mixed.out.data.debts.map(d => [d.id, d]));
    // Two posted 60s are both observed: 400 + 60 + 60 = 520 (CORE1 seal 1 re-point: the shape above).
    eq([cards.travelvisa.pendingUnknown === true, cards.travelvisa.balance], [true, 520], 'advance: the twin card is pending-unknown with its fresh posted balance, 400 + 60 + 60 = 520');
    eq([cards.mbna.pendingUnknown === true, cards.mbna.pending, cards.mbna.balance], [false, 35, 40], 'advance: the other card keeps its known pending and fresh posted balance');
  }

  // The unknown is the affected card only.
  {
    const r = ledger([postedOf(60), ['card2', 40, null, 'purchase'], pendingOf(40, 'tx-two', {}, 'card2')], { twoCards: true });
    eq([r.obs.unknown, r.obs.evidenceValue, !!r.card.pendingUnknown], [false, 0, false], 'other card: its own pending stays a known zero');
    // CORE1 seal 1 re-point (TL ruling 1): the unlinked twin on the second card is a known second purchase of 40.
    // "Only the affected card is unknown" is pinned by the mixed advance above (directed ambiguous shape on card 1).
    eq([r.obs2.unknown, r.obs2.evidenceValue, r.obs2.unknownReason ?? null], [false, 40, null],
      'unlinked twin on the second card: a known pending 40, both purchases count');
    eq(!!r.debts.find(d => d.id === 'mbna').pendingUnknown, false, 'the second card is not marked unknown in the live plan');
  }
}

// ── A stale dated canonical pending amount is never a known exposure, and an
// unknown card pending never publishes an exact overage or a covered flag.
// Invented ledgers, hand-computed. Posted balance = opening plus the posted
// purchases (a pending twin is never in it). The canonical pending left from an
// earlier refresh is nonzero: it must not be added to any published balance.
// Posted alone is the true floor. ──
async function proveStaleAndLimitCases() {
  // Checks the product does not meet yet: a known fault, to be cured after the switch (tech lead, 2026-12-22). A card with an unresolved
  // pending row loses its Spent, and its total falls back to the minimum or $0. They run last so every other check runs first, and any that
  // fails still fails the file.
  const last = [];
  const aggregate = require('./fixtures/card-coverage-aggregate-world');
  const { loadStackPage } = require('./lib/budget-page-harness');
  const POLICY = { policy: 'true-surplus-highest-interest', provenance: 'owner-stated' };
  const purchase = (extra = {}) => ['card', 37, null, 'purchase', { payee: 'Invented merchant', category_name: null, ...extra }];
  const twinRow = () => purchase({ is_pending: true, status: 'pending', plaid_metadata: { transaction_id: 'tx-twin' } });
  // CORE1 seal 1 re-point (TL ruling 1, as in the lane checks above): an UNLINKED same-key twin is a known second purchase.
  // The shape that still leaves pending unknown is two posted rows both naming the one pending row (as in the advance checks
  // above). The posted purchases stay 117: 80 + 37 becomes 43 + 37 + 37, so the balance is 400 + 117 = 517 as before.
  const namesTwin = id => purchase({ plaid_metadata: { transaction_id: id, pending_transaction_id: 'tx-twin' } });
  const unresolvedPair = () => [namesTwin('tx-posted-1'), namesTwin('tx-posted-2'), twinRow()];
  const settle = (xx, limit, canonicalPending) => {
    xx.payload.accounts[3].balance -= xx.payload.transactions
      .filter(t => t.account_id === 3004 && t.is_pending).reduce((s, t) => s + t.amount, 0);
    xx.data.debts[0].limit = limit; xx.payload.accounts[3].credit_limit = limit;
    xx.data.debts[0].pending = canonicalPending;
  };
  async function stack(rows, { limit, pay, canonicalPending, first = 80 }) {
    const x = aggregate.world([['card', first, null, 'purchase'], ...rows,
      ['bills', pay, null, 'cash', { notes: 'card payment: Travel Visa' }]], { edit(xx) {
      xx.data.plan.budget.excluded = [{ from: 'Invented business' }];
      for (const a of xx.payload.accounts) a.last_fetch = xx.asOf + 'T17:00:00Z';
      settle(xx, limit, canonicalPending);
      xx.data.meta.asOf = xx.data.plan.opening.asOf = xx.asOf;
    } });
    const { data } = Live.fromObservation(x);
    const page = await loadStackPage({ data });
    const ctx = page.context();
    const view = ctx.recommendation.payPeriodViews.find(v => v.start === page.selectedKey());
    const waterfall = page.sandbox.StackWaterfall.html(ctx, { creditOpen: true })
      .match(/<li[^>]*data-debt-id="travelvisa"[\s\S]*?<\/li>/)?.[0] || '';
    return { card: data.debts.find(d => d.id === 'travelvisa'), line: view.stackSummary.credit.lines.find(l => l.id === 'travelvisa'),
      breakdown: view.stackSummary.creditBreakdown.rows.find(row => row.debtId === 'travelvisa'), waterfall };
  }
  const printed = html => html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
  // The row and the head's remainder say one thing. A card row reads "paid / total" and nothing else, so the dropdown prints no remainder:
  // with purchases the ledger cannot place, its total is the known purchases as an estimate, never the minimum alone and never $0 (tech
  // lead ruling, 2026-12-22; a blank only when none is known). By hand 43 + 37 + 37 = 117 is known, so 130 paid reads $130 / $117.
  const coherent = (r, why) => {
    eq(r.breakdown.amount, r.line.stillToPayBack.amount, why + ': the breakdown row carries the line remainder');
    if (r.line.stillToPayBack.amount === null) last.push(() => eq(printed(r.waterfall), `Invented travelvisa $${r.line.paidBack.amount} / $117`, why + ': the dropdown row shows the known purchases, 117'));
  };
  const unknownLowerBound = (r, why) => {
    eq([r.card.pendingUnknown, r.card.balance], [true, 517], why + ': pending unknown, posted balance observed');
    eq([r.line.target.trust, r.line.target.overLimitBy], ['estimated', null], why + ': the target is estimated, with no exact overage');
    last.push(() => eq(r.line.target.amount, 117, why + ': the target is the lower bound, the 117 of posted purchases'));
    yes(r.line.target.reasons.includes('over-limit-unknown'), why + ': the target says the over-limit is unknown');
  };

  // Control: nothing unknown, so the exact overage and the covered flag stand.
  const control = await stack([purchase()], { limit: 400, pay: 25, canonicalPending: 0 });
  eq([!!control.card.pendingUnknown, control.line.target.overLimitBy, control.line.target.reasons.includes('over-limit-unknown')],
    [false, 117, false], 'control: a known card publishes its exact posted overage');
  eq([control.line.targetCovered.value, control.line.stillToPayBack.amount], [false, 92], 'control: not covered, the unpaid remainder is known');

  // Posted alone is already over the limit: the overage is only a lower bound.
  const above = await stack(unresolvedPair(), { first: 43, limit: 400, pay: 25, canonicalPending: 15 });
  unknownLowerBound(above, 'over the limit on posted alone');
  eq([above.line.stillToPayBack.amount, above.line.paidBack.amount], [92, 25], 'over the limit on posted alone: 117 - 25 = 92 is still owed');
  last.push(() => eq(above.line.targetCovered.value, false,
    'over the limit on posted alone: paid is below the lower bound, so not covered is still known'));
  // Past the bound the remainder is unknown: 130 pays the posted 117, but with the pending 37 the card owes 154 and 24 is left.
  // A blank stays a blank, never 0 (Amendment 3.6), so it is withheld, not $0.
  const aboveCovered = await stack(unresolvedPair(), { first: 43, limit: 400, pay: 130, canonicalPending: 15 });
  unknownLowerBound(aboveCovered, 'over the limit on posted alone, paid past the lower bound');
  eq([aboveCovered.line.targetCovered.value, aboveCovered.line.targetCovered.trust, aboveCovered.line.stillToPayBack.amount, aboveCovered.line.paidBack.amount,
    aboveCovered.line.minimumCovered.value], ['unknown', 'unavailable', null, 130, true],
    'paid past the lower bound is never published as covered, nor its remainder as $0; the payer and minimum facts stay');
  coherent(aboveCovered, 'over the limit on posted alone, paid past the lower bound');

  // Posted is under the limit but the unknown pending could push it over.
  const below = await stack(unresolvedPair(), { first: 43, limit: 550, pay: 130, canonicalPending: 15 });
  unknownLowerBound(below, 'under the limit on posted alone');
  eq([below.line.targetCovered.value, below.line.stillToPayBack.amount, below.line.paidBack.amount], ['unknown', null, 130],
    'under the limit on posted alone: paid past the lower bound is not published as covered, nor its remainder as $0');
  coherent(below, 'under the limit on posted alone, paid past the lower bound');
  coherent(above, 'over the limit on posted alone, paid short');
  const belowShort = await stack(unresolvedPair(), { first: 43, limit: 550, pay: 25, canonicalPending: 15 });
  last.push(() => eq([belowShort.line.targetCovered.value, belowShort.line.stillToPayBack.amount], [false, 92],
    'under the limit on posted alone: paid below the lower bound is still known to be uncovered'));

  // The unlinked twin itself, by hand: 80 + 37 posted and 37 pending are three purchases, 154. The balance is 517 posted
  // + 37 pending = 554, so 154 over a 400 limit and 4 over a 550 limit; 154 - 25 = 129 and 154 - 130 = 24 left. All known.
  for (const [limit, pay, over, left] of [[400, 25, 154, 129], [400, 130, 154, 24], [550, 130, 4, 24], [550, 25, 4, 129]]) {
    const twin = await stack([purchase(), twinRow()], { limit, pay, canonicalPending: 15 });
    const why = `an unlinked twin on a ${limit} limit, ${pay} paid`;
    eq([twin.card.pendingUnknown, twin.card.pending, twin.card.balance], [false, 37, 517], why + ': the second purchase is a known pending 37');
    eq([twin.line.target.amount, twin.line.target.trust, twin.line.target.overLimitBy, twin.line.target.reasons.includes('over-limit-unknown')],
      [154, 'estimated', over, false], why + ': all three purchases count, with the exact overage');
    eq([twin.line.targetCovered.value, twin.line.stillToPayBack.amount, twin.line.paidBack.amount], [false, left, pay],
      why + ': not covered, and the remainder is known');
    coherent(twin, why);
  }

  // A genuinely separate pending is known and counted, so the exact overage is published.
  const separate = await stack([purchase(), ['card', 35, null, 'purchase', { is_pending: true, status: 'pending', payee: 'Invented cafe',
    plaid_metadata: { transaction_id: 'tx-cafe' } }]], { limit: 550, pay: 25, canonicalPending: 0 });
  eq([!!separate.card.pendingUnknown, separate.card.pending, separate.line.target.reasons.includes('over-limit-unknown')], [false, 35, false],
    'a separate pending stays known and counted');
  eq(separate.line.target.overLimitBy, 2, 'its exact overage is still published');


  // The earlier-period pair can push a card over its limit even when this
  // period has neither new charges nor a minimum on that card.
  async function zeroFloor({ twin, sibling }) {
    const old = '2026-09-10';
    // The unresolved shape (see unresolvedPair above): the posted 73 is two rows of 36.50 that both name one pending 36.50.
    const rows = twin ? ['tx-zero-floor-1', 'tx-zero-floor-2'].map(id => ['card', 36.5, old, 'purchase', { payee: 'Invented old charge',
      plaid_metadata: { transaction_id: id, pending_transaction_id: 'tx-zero-floor-twin' } }])
      : [['card', 73, old, 'purchase', { payee: 'Invented old charge' }]];
    if (twin) rows.push(['card', 36.5, old, 'purchase', {
      payee: 'Invented old charge', is_pending: true, status: 'pending',
      plaid_metadata: { transaction_id: 'tx-zero-floor-twin' },
    }]);
    if (sibling) rows.push(
      ['card2', 70, null, 'purchase'],
      ['bills', 70, null, 'cash', { notes: 'card payment: MBNA' }]
    );
    const x = aggregate.world(rows, { twoCards: sibling, windowStart: '2026-09-01', edit(xx) {
      settle(xx, 500, twin ? 85 : 0);
      xx.data.plan.obligations = sibling ? [{
        ...xx.data.plan.obligations[0], id: 'invented-other-minimum', debtId: 'mbna',
      }] : [];
      for (const account of xx.payload.accounts) account.last_fetch = xx.asOf + 'T17:00:00Z';
    } });
    const { data } = Live.fromObservation(x);
    const page = await loadStackPage({ data });
    const ctx = page.context();
    const view = ctx.recommendation.payPeriodViews.find(v => v.start === page.selectedKey());
    const { credit, creditBreakdown, surplus } = view.stackSummary;
    const waterfall = page.sandbox.StackWaterfall.html(ctx, { creditOpen: true });
    const dropdown = waterfall.match(/<li[^>]*data-debt-id="travelvisa"[\s\S]*?<\/li>/)?.[0] || '';
    const header = page.blockHtml('credit').match(/<button class="stack-credit-head"[\s\S]*?<\/button>/)?.[0] || '';
    return { credit, creditBreakdown, surplus, dropdown, header,
      card: data.debts.find(debt => debt.id === 'travelvisa') };
  }

  for (const sibling of [false, true]) {
    const why = sibling ? 'zero floor beside a covered card' : 'zero floor on the only card';
    const unresolved = await zeroFloor({ twin: true, sibling });
    const quiet = await zeroFloor({ twin: false, sibling });
    const line = unresolved.credit.lines.find(card => card.id === 'travelvisa');
    eq([unresolved.card.pendingUnknown, unresolved.card.balance, line.target.minimum], [true, 473, 0],
      why + ': the earlier pending exposure is unknown, the posted balance observed, no minimum due');
    last.push(() => eq(line.spent.amount, 0, why + ': no purchase is dated this period, so Spent is a known 0'));
    // By hand on the 500 limit: 473 posted is under it, 473 + the possible 36.50 = 509.50 is 9.50 over. What is left to pay is
    // between 0 and 9.50, so it is unknown: a blank stays a blank, never 0 (Amendment 3.6).
    eq([line.target.amount, line.target.overLimitBy, line.stillToPayBack.amount, line.stillToPayBack.trust, line.targetCovered.value],
      [0, null, null, 'unavailable', 'unknown'], why + ': the card withholds its coverage and its remainder, never an exact $0');
    yes(line.stillToPayBack.reasons.includes('over-limit-unknown'), why + ': the withheld remainder says the over-limit is unknown');
    const coverage = unresolved.credit.totals.targetCovered;
    eq([coverage.value, coverage.trust, coverage.reasons.includes('over-limit-unknown')], ['unknown', 'unavailable', true],
      why + ': the credit head cannot claim the zero lower bound is covered');
    last.push(() => eq([...coverage.reasons], ['over-limit-unknown'], why + ': the over-limit is the only thing the head does not know'));
    const remainder = unresolved.creditBreakdown.stillToPayBack;
    eq([remainder.amount, remainder.trust], [null, 'unavailable'], why + ': the waterfall withholds the remainder too');
    const row = unresolved.creditBreakdown.rows.find(row => row.debtId === 'travelvisa');
    eq([!!row, row?.amount, row?.trust], [true, null, 'unavailable'], why + ': the dropdown includes the unknown card, its remainder withheld');
    // A card row reads "paid / total" and nothing else (tech lead ruling). Nothing was bought or paid on this card this period
    // and no minimum is due, so both sides are a known $0 (Amendment 3.6).
    eq(unresolved.dropdown.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim(), 'Invented travelvisa $0 / $0',
      why + ': the real waterfall reads $0 paid of $0 on the card with no activity and no minimum due');
    yes(unresolved.header.includes('data-stack-credit-total') && !unresolved.header.includes('stack-credit-x is-good'),
      why + ': the real Credit head never draws a covered total');
    // #2281 (b): the head is green only when the published current-spending totals show repaid reached spent. In this invented world the backed
    // sibling's payment is not proved against a purchase, so Forecast withholds both totals and the head is never green (it was green for the sibling
    // when it read the published targetCovered, which the next check still asserts as the published figure).
    eq(quiet.header.includes('stack-credit-x is-good'), false,
      why + ': the head draws no green total without proved current-spending repayment, whatever the sibling');
    eq([quiet.credit.totals.currentRepaid.amount, quiet.credit.totals.currentSpent.amount], [null, null],
      why + ': Forecast withholds both current-spending totals');
    eq(quiet.credit.totals.targetCovered.value, sibling, why + ': a genuine zero still leaves coverage to active cards');
    eq(quiet.creditBreakdown.stillToPayBack.amount, 0, why + ': the known zero control has no remaining payment');
    yes(!quiet.creditBreakdown.rows.some(row => row.debtId === 'travelvisa'),
      why + ': a truly quiet card adds no dropdown row');
    last.push(() => eq(unresolved.credit.totals.paidBack.amount, quiet.credit.totals.paidBack.amount,
      why + ': independently qualified payer amounts stay unchanged'));
    eq(unresolved.surplus.terms?.credit, quiet.surplus.terms?.credit,
      why + ': cash deduction is unaffected by display membership');
  }

  // Payoff and extra-debt targets read posted alone, never posted plus a stale amount.
  const ready = async (twin, canonicalPending) => {
    const old = '2026-09-10';
    // The unresolved shape again: the posted 60 is two rows of 30 that both name one pending 30.
    const naming = id => ['card', 30, old, 'purchase', { plaid_metadata: { transaction_id: id, pending_transaction_id: 'tx-old-twin' } }];
    const x = aggregate.world(!twin ? [['card', 60, old, 'purchase']] : [naming('tx-old-1'), naming('tx-old-2'),
      ['card', 30, old, 'purchase', { is_pending: true, status: 'pending', plaid_metadata: { transaction_id: 'tx-old-twin' } }]],
    { windowStart: '2026-09-01', edit(xx) {
      settle(xx, 1000, canonicalPending);
      xx.data.debts[0].rate = 19.99;
      xx.data.plan.nextDollar = POLICY;
    } });
    const out = aggregate.run(x);
    const debts = out.observed.data.debts;
    return { debt: debts.find(d => d.id === 'travelvisa'), coverage: out.coverage.status,
      priority: F.debtPriority(Object.assign({}, out.observed.data.plan, { nextDollar: POLICY }), debts),
      extra: out.advice.paydayAllocation.extraDebt };
  };
  const clean = await ready(false, 0), unresolved = await ready(true, 15);
  eq([clean.debt.pendingUnknown === true, clean.priority.target.balance, clean.extra.absorbable], [false, 460, 435],
    'control: payoff balance is posted 460; room for extra debt is 460 - the 25 minimum already held = 435 (Amendment 3.8, one card one hold)');
  eq([unresolved.debt.pendingUnknown, unresolved.debt.pending, unresolved.coverage], [true, 15, 'ready'],
    'an earlier-period unresolved pair leaves pending unknown with the stale amount stored and card coverage ready');
  eq([unresolved.priority.target.balance, unresolved.priority.target.pendingUnknown, unresolved.extra.status, unresolved.extra.absorbable, unresolved.extra.target.balance],
    [460, true, 'ready', 435, 460],
    'payoff target reads posted alone, 460, and absorbable 460 - the held 25 minimum = 435 (3.8), never posted plus the stale amount');
  // Known pending is still added: a facility with a known pending reads posted plus pending.
  const knownDebt = [{ id: 'k', label: 'Invented card', balance: 460, pending: 35, rate: 19.99, secured: false, structure: 'Revolving', limit: 1000 }];
  eq(F.debtPriority({ nextDollar: POLICY }, knownDebt).target.balance, 495, 'a known pending is still part of the payoff balance');

  let red = 0;
  for (const check of last) {
    try { check(); } catch (error) {
      if (error.code !== 'ERR_ASSERTION') throw error;
      red++; console.error('FAIL ' + error.message);
    }
  }
  assert.equal(red, 0, red + ' check(s) the product does not meet yet, named above');
}

proveStaleAndLimitCases().then(() => {
console.log('PASS an invalid pending amount keeps card pending unknown through observe -> reconcile -> live plan -> Forecast: '
    + checks + ' independent checks');
}).catch(error => { console.error(error); process.exitCode = 1; });
