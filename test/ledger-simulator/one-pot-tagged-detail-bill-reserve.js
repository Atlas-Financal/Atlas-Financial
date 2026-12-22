'use strict';

// #1798 (Dot's revised FINISH, #2307 7620471387): under the one-pot rule, a native yearly-bill or budget-reserve Savings item shows the
// existing qualified tag tally in its detail: tagged Spent, the transactions it counts, and Remaining = max(0, planned cost - tagged Spent).
// The tally was already qualified without any anchor (observer link report codes are diagnostics), but no item detail read it for these two
// kinds, so Spent and Remaining were dashes. Invented world, hand arithmetic: planned cost 120, Savings stock 1,000 (so the item is fully
// funded at 120 and 280 stays unallocated after the 600 gift), tagged purchases of 60, 30 and 150, a 20 refund inside a native group.
// Funded, the allocation, Unallocated and the Goal are the same with and without any tagged purchase; only Spent, Remaining and the listed
// transactions are new. Every other shape (no/duplicate/wrong link, adjacent occurrence, incomplete coverage, inactive policy, colliding
// identity) keeps its dashes, as on main.
const assert = require('node:assert/strict');
const F = require('../../public/forecast');
const H = require('../acceptance/harness');
const { loadStackPage } = require('../lib/budget-page-harness');
const { walk } = require('../lib/served-visibility');
const { nativeRefundGroup } = require('./savings-refund-posting');
const Packet = require('../../scripts/assistant-packet');

const TAG = 7721, OTHER = 7722, COST = 120;
const KINDS = { 'yearly-bill': 'annual', 'budget-reserve': 'tax-cost' };

function world(kind, { history = true, tx = [], links, confidence = 'confirmed', patch, schedule } = {}) {
  const w = H.baseWorld();
  w.savingsPool = {};
  w.accounts.find(a => a.id === 'savings').value = 1000;
  w.commitments = [{ id: 'gift', label: 'Invented gift', date: '2026-12-10', amount: 600, confidence: 'confirmed', sinkingFund: true }];
  w.tags = [{ id: TAG, name: 'Invented pot tag' }, { id: OTHER, name: 'Invented other tag' }];
  const id = KINDS[kind];
  if (kind === 'yearly-bill') {
    w.bills = [...w.bills, { id, label: 'Invented annual premium', amount: COST, frequency: 'yearly', month: 10, day: 25, firstDue: '2026-10-25',
      payingAccount: 'chequing-a', jointCash: false, confidence, ...(schedule ? { amountSchedule: schedule } : {}) }];
  } else {
    w.budget = [...w.budget, { id, label: 'Invented tax cost', class: 'reserve', plannedAmount: COST, planningDate: '2026-10-25', confidence }];
  }
  w.links = links || [link(kind)];
  w.transactions = [H.lm({ date: '2026-10-09', amount: -1400, category: 'Payroll', account: 'chequing-a' }), ...tx];
  if (!history) w.planPatch = plan => { plan.savingsEarmarks.history = []; };
  if (patch) patch(w);
  return { w, key: kind + ':' + id };
}
const link = (kind, extra = {}) => ({ tagId: TAG, goalRef: { kind, id: KINDS[kind] }, occurrenceDate: '2026-10-25',
  effectiveFrom: '2026-09-01', effectiveThrough: '2026-12-31', ...extra });
const buy = (day, amount, extra = {}) => H.lm({ date: day, amount, category: 'Shopping', account: 'savings', payee: 'Invented store', tagIds: [TAG], ...extra });

async function serve(kind, opts) {
  const { w, key } = world(kind, opts);
  const { data, error } = H.dataOf(w);
  assert.equal(error, null);
  const page = await loadStackPage({ data });
  assert.equal(page.status(), 'rendered');
  const current = page.context().recommendation.payPeriodViews.find(view => view.timelineRole === 'current');
  const savings = current.stackSummary.savings;
  const detail = (savings.details || []).find(row => row.key === key), item = savings.items.find(row => row.id === key);
  const text = detail ? walk(page.sandbox.StackSheet.html(page.context(), 'savings:' + key)).text.replace(/\s+/g, ' ') : null;
  const term = name => text && (text.match(new RegExp(name + ' \\| ([^|]+?)(?= \\||$)')) || [])[1];
  return { data, key, item, detail, unallocated: savings.totals.unallocated, text,
    spent: term('Spent'), remaining: term('Remaining'), funded: term('Funded'), goal: term('Goal'),
    stores: text ? (text.match(/INVENTED STORE/gi) || []).length : 0,
    spend: detail?.commitmentCost?.taggedSpend, remainingFact: detail?.itemFunding?.remaining };
}
// Funded, the allocation and the Goal never move with the tagged purchases (main prints exactly these on every shape below).
const SAME = r => { assert.deepEqual([r.item.saved, r.item.needed], [COST, COST]); assert.equal(r.unallocated, 280);
  assert.equal(r.funded, '$120'); assert.equal(r.goal, '$120'); };
const DASHES = r => { SAME(r); assert.equal(r.spent, '—'); assert.equal(r.remaining, '—'); assert.equal(r.stores, 0);
  assert.ok(!r.spend || r.spend.status !== 'known', 'no confident Spent'); };

async function proveOnePotTaggedDetailBillReserve() {
  for (const kind of Object.keys(KINDS)) for (const history of [true, false]) {
    const at = name => `${kind} ${history ? 'with' : 'without'} anchor history: ${name}`;
    const run = (name, opts) => serve(kind, { history, ...opts });
    const known = (r, name, spent, remaining, stores) => {
      SAME(r);
      assert.equal(r.spent, '$' + spent, at(name) + ': Spent');
      assert.equal(r.remaining, '$' + remaining, at(name) + ': Remaining is max(0, cost - Spent)');
      assert.equal(r.stores, stores, at(name) + ': each counted transaction listed once');
      assert.equal(r.spend.status, 'known', at(name));
      assert.equal(r.remainingFact.trust, 'calculated', at(name) + ': a confirmed cost and a qualified posted tally are calculated');
    };
    known(await run('posted', { tx: [buy('2026-10-12', 60)] }), 'posted purchase', 60, 60, 1);
    known(await run('two', { tx: [buy('2026-10-12', 60), buy('2026-10-13', 30)] }), 'two purchases', 90, 30, 2);
    known(await run('empty', { tx: [] }), 'complete empty window', 0, 120, 0);
    known(await run('other tag', { tx: [buy('2026-10-12', 60, { tagIds: [OTHER] })] }), 'a different tag is not counted', 0, 120, 0);
    known(await run('overspent', { tx: [buy('2026-10-12', 150)] }), 'overspent', 150, 0, 1);
    const refunded = [buy('2026-10-12', 60), buy('2026-10-13', -20)];
    known(await run('refund', { tx: [...refunded, nativeRefundGroup(refunded)] }), 'native refund group nets once', 40, 80, 1);
    // Estimated cost: Remaining is no stronger than its cost.
    const loose = await run('estimated', { tx: [buy('2026-10-12', 60)], confidence: 'estimated' });
    assert.equal(loose.spent, '$60', at('estimated cost') + ': Spent is still the qualified tally');
    assert.equal(loose.remainingFact.trust, 'estimated', at('estimated cost') + ': Remaining inherits the weaker proof');
    // Pending: the incumbent pending treatment, and Remaining is an estimate while any part is unsettled. It reconciles once when it posts.
    const pending = await run('pending', { tx: [buy('2026-10-12', 60, { pending: true })] });
    assert.equal(pending.spend.pendingAmount, 60, at('pending') + ': listed as pending');
    assert.equal(pending.remainingFact.trust, 'estimated', at('pending') + ': a confirmed cost with pending spend is an estimate, not calculated');
    const pendingRefund = await run('pending refund', { tx: [buy('2026-10-12', 60), buy('2026-10-13', -20, { pending: true })] });
    assert.ok(pendingRefund.spend.pendingRefundAmount > 0 || pendingRefund.spend.pendingAmount > 0, at('pending refund') + ': pending activity is listed');
    assert.equal(pendingRefund.remainingFact.trust, 'estimated', at('pending refund') + ': offsetting pending activity is an estimate');
    const posted = await run('posted-after', { tx: [buy('2026-10-12', 60)] });
    assert.equal(posted.spend.pendingAmount, undefined, at('posted') + ': no pending part once posted');
    assert.equal(posted.spend.amount, 60, at('posted') + ': counted once');

    // Occurrence trust (yearly bill): the cost is the SELECTED occurrence's price, so an estimated amount term on a confirmed bill makes
    // that occurrence's cost an estimate and a confirmed term stays calculated. Pinned on the exact function the page reads for the item's
    // Goal trust, over the same `<id>@<date>` member key the item carries. (The invented served world cannot publish a pour for a bill that
    // has an amount schedule, with or without this change, so the estimate bill-confidence case above is the served path.)
    if (kind === 'yearly-bill') {
      const bill = extra => ({ id: 'annual', label: 'Invented annual premium', frequency: 'yearly', month: 10, day: 25, firstDue: '2026-10-25', amount: COST,
        jointCash: false, confidence: 'confirmed', ...extra });
      const trustFor = (plan, date) => F.savingsLinkTarget.goalTrust(plan, ['annual@' + date]);
      const term = confidence => [{ from: '2026-10-01', until: '2026-11-01', amount: COST, ...(confidence ? { confidence } : {}) }];
      assert.equal(trustFor({ bills: [bill({ amountSchedule: term('estimated') })] }, '2026-10-25'), 'estimated',
        at('estimated term') + ': the selected occurrence is an estimate even on a confirmed bill');
      assert.equal(trustFor({ bills: [bill({ amountSchedule: term(null) })] }, '2026-10-25'), 'calculated',
        at('confirmed term') + ': a confirmed term on a confirmed bill is calculated');
      assert.equal(trustFor({ bills: [bill({ amountSchedule: term('estimated') })] }, '2027-10-25'), 'calculated',
        at('another occurrence') + ': an estimated term belongs only to its own occurrence');
      assert.equal(trustFor({ bills: [bill({ confidence: 'estimated' })] }, '2026-10-25'), 'estimated', at('estimated bill'));
      assert.equal(trustFor({ bills: [bill()] }, '2026-10-25'), 'calculated', at('confirmed bill'));
    }

    // Negative controls: the dashes of main, the same Funded, Goal and Unallocated, and no leaked detail.
    const wrong = [
      ['no link', { tx: [buy('2026-10-12', 60)], links: [] }],
      ['duplicate link', { tx: [buy('2026-10-12', 60)], links: [link(kind), link(kind)] }],
      ['two tags on one purchase', { tx: [buy('2026-10-12', 60, { tagIds: [TAG, OTHER] })], links: [link(kind), link(kind, { tagId: OTHER })] }],
      ['adjacent occurrence', { tx: [buy('2026-10-12', 60)], links: [link(kind, { occurrenceDate: '2026-11-25' })] }],
      ['wrong goal kind', { tx: [buy('2026-10-12', 60)], links: [link(kind, { goalRef: { kind: 'commitment', id: KINDS[kind] } })] }],
      ['unknown goal id', { tx: [buy('2026-10-12', 60)], links: [link(kind, { goalRef: { kind, id: 'nope' } })] }],
      ['incomplete fetch', { tx: [buy('2026-10-12', 60)], patch: w => { w.coverage = { complete: false, hasMore: true }; } }],
      ['window starts after the link', { tx: [buy('2026-10-12', 60)], patch: w => { w.windowStart = '2026-10-05'; } }],
      ['pending coverage incomplete', { tx: [buy('2026-10-12', 60)], patch: w => { w.pendingCoverage = { complete: false }; } }],
    ];
    for (const [name, opts] of wrong) DASHES(await run(name, opts));
    // A colliding native identity (a commitment sharing the id) makes the goal unresolved: no confident figure, nothing listed.
    const clash = await run('colliding id', { tx: [buy('2026-10-12', 60)],
      patch: w => { w.commitments.push({ id: KINDS[kind], label: 'Invented clash', date: '2026-11-30', amount: 50, confidence: 'confirmed', sinkingFund: false }); } });
    assert.ok(!clash.spend || clash.spend.status !== 'known', at('colliding id') + ': no confident Spent');
    assert.equal(clash.stores, 0, at('colliding id') + ': no transaction leaks');
    // An inactive policy publishes no item at all, so no detail can leak.
    const inactive = await serve(kind, { history, tx: [buy('2026-10-12', 60)], patch: w => {
      const prior = w.planPatch;
      w.planPatch = plan => { if (prior) prior(plan); plan.savingsEarmarks.allocationPolicy = { order: 'due-date-first-combined-pool', effectiveFrom: '2027-01-01', source: 'Invented' }; };
    } });
    assert.equal(inactive.item, undefined, at('policy not yet effective') + ': no item');
    assert.equal(inactive.detail, undefined, at('policy not yet effective') + ': no detail');

    // The assistant keeps main's projection for these two item types (Atlas's scope ruling, #2307 7621519937): the new Spent, Remaining and
    // funding basis stay on the authenticated sheet. The full item row below is main's exact output for the same invented inputs (captured on
    // main), posted, pending and with no tagged purchase, while the sheet beside it shows the new figures. Commitments are unchanged.
    const MAIN = label => ({ label, fundedAmount: COST, fundedTrust: 'calculated', fundingBasis: null, spent: { status: 'unpublished', amount: null },
      remaining: { status: 'unpublished', amount: null, trust: null }, completed: null });
    const labelOf = kind === 'yearly-bill' ? 'Invented annual premium' : 'Invented tax cost';
    for (const [state, tx] of [['posted', [buy('2026-10-12', 60)]], ['pending', [buy('2026-10-12', 60, { pending: true })]], ['no purchase', []]]) {
      const served = await run('assistant ' + state, { tx });
      const packet = Packet.buildPacket({ data: served.data, periods: null, env: {}, questionsMarkdown: '' });
      const item = packet.forecast.savingsItems.items.find(entry => entry.id === served.key);
      assert.equal(JSON.stringify(item), JSON.stringify({ id: served.key, ...MAIN(labelOf) }), at('assistant ' + state) + ': main\'s full item projection');
      const gift = packet.forecast.savingsItems.items.find(entry => entry.id === 'commitment:gift');
      assert.equal(JSON.stringify(gift), JSON.stringify({ id: 'commitment:gift', label: 'Invented gift', fundedAmount: 600, fundedTrust: 'calculated',
        fundingBasis: { plannedCost: 600, funded: null }, spent: { status: 'unpublished', amount: null }, remaining: { status: 'unpublished', amount: null, trust: null }, completed: null }),
      at('assistant ' + state) + ': the commitment item is unchanged beside the Goal its sheet prints');
      assert.ok(!JSON.stringify(packet).includes('sheetOnly'), at('assistant ' + state) + ': the sheet-only marker never reaches the packet');
      if (state === 'posted') assert.equal(served.spent, '$60', at('assistant posted') + ': while the sheet shows the new Spent');
    }

    // Both surfaces and both reads agree: the retained display row and the served sheet carry the same figure, cold or repeated.
    const first = await run('agree', { tx: [buy('2026-10-12', 60)] }), again = await run('agree', { tx: [buy('2026-10-12', 60)] });
    assert.equal(first.spent, again.spent, at('a repeated read agrees'));
    const advice = F.recommend(first.data.plan, F.budgetAsOf(first.data), F.budgetRecommendInputs(first.data));
    const display = F.savingsLinkTarget.taggedDisplay(first.data, advice);
    const row = display?.rows.find(entry => entry.key === first.key);
    assert.equal(row?.spend?.amount, 60, at('the retained display row') + ': same Spent as the sheet');
    const ids = rows => rows.map(r => [r.id, r.date, r.amount]);
    assert.equal(JSON.stringify(ids(row.spend.recon)), JSON.stringify(ids(first.spend.recon)), at('the retained display') + ': the same counted transactions');
    assert.ok(row.spend.recon.every(r => Object.keys(r).every(k => Object.hasOwn(first.spend.recon[0], k))), at('the retained display') + ': no wider shape than the sheet row');
  }
}

module.exports = { proveOnePotTaggedDetailBillReserve };

if (require.main === module) proveOnePotTaggedDetailBillReserve().then(
  () => console.log('PASS #1798 bill and reserve Savings items show their tagged Spent and Remaining'),
  error => { console.error(error); process.exitCode = 1; },
);
