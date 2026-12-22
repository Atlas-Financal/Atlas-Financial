'use strict';

// Dale (#821 7563782364, with the late-tag clarification 7563806796) and Dot's FINISH (#2307 7563892628): a goal whose own date
// has passed is finished from the day after its date: it claims nothing, takes no share and leaves the card's needed total,
// its tagged transactions kept only as its record; an open goal claims max(0, goal less tagged Spent); the observed Savings
// balance then pours due-date-first into the goals that remain. A transaction tagged after a goal finished changes only that
// goal's record. Read through the observer, Forecast and the served Stack savings card; invented data only.
// Hand figures from the invented seed: kite 251.85 due Oct 21, loom 251.85 due Dec 11, balance 261.01 after the loom card
// purchase 28.99 (loom's claim is then 222.86); Oct 21 is day 12 (kite due today), Oct 22 is day 13.
const assert = require('node:assert/strict');
const Memory = require('../../scripts/server-observation-memory');
const { update } = require('./savings-item-remaining');
const { build } = require('./habits');
const { cardPurchase } = require('./savings-item-remaining-fixture');
const { loadStackPage } = require('../lib/budget-page-harness');
const { walk } = require('../lib/served-visibility');

const KITE_TAG = 72101;
const tagged = (id, tag, cents, date) => input => {
  const template = input.payload.transactions.find(tx => Number(tx.amount) === 28.99) || input.payload.transactions[0];
  input.payload.transactions.push({ ...template, id, tag_ids: [tag], amount: (cents / 100).toFixed(2), date, is_pending: false,
    status: 'reviewed', payee: 'Invented kite supplier', original_name: 'INVENTED KITE SUPPLIER ' + id });
};
async function read(day, ...edits) {
  const event = edits.length && edits[edits.length - 1]?.event ? edits.pop().event : cardPurchase();
  const data = await update(Memory.create(), event, day, 29000, 120, input => edits.forEach(edit => edit && edit(input)));
  const page = await loadStackPage({ data });
  assert.equal(page.status(), 'rendered');
  const view = page.context().recommendation.payPeriodViews.find(period => period.timelineRole === 'current');
  const savings = view.stackSummary.savings;
  const share = id => { const item = savings.items.find(row => row.id === 'commitment:' + id); return item ? [item.saved, item.needed] : null; };
  const sheet = id => { try { return walk(page.sandbox.StackSheet.html(page.context(), 'savings:commitment:' + id)).text; } catch (error) { return null; } };
  return { kite: share('kite'), loom: share('loom'), kiteSheet: sheet('kite'), totals: { needed: savings.totals.needed, saved: savings.totals.saved,
    unallocated: savings.totals.unallocated }, details: savings.details || [] };
}

async function proveFinishedGoalReleasesSavings() {
  const today = await read(12);
  assert.deepEqual(today.kite, [251.85, 251.85], 'a goal dated today is still open and claims its full amount');
  assert.equal(today.totals.needed, 474.71);

  const after = await read(13);
  assert.deepEqual(after.kite, [null, null], 'the day after its date the goal is finished: display-only, no claim, no share, no figure');
  assert.deepEqual(after.loom, [222.86, 222.86], 'the later goal receives the released balance, to its own claim');
  assert.equal(after.totals.needed, 222.86, 'the finished goal leaves the needed total');
  assert.equal(after.totals.unallocated, 38.15, 'the rest of the observed balance stays unallocated');

  // A transaction tagged to the goal after it finished is only its record: nothing else moves.
  const late = await read(13, tagged(990001, KITE_TAG, 10000, '2026-10-22'));
  assert.deepEqual([late.kite, late.loom, late.totals], [after.kite, after.loom, after.totals],
    'a late tag never reopens the goal, never changes its claim and never changes another goal’s funding');

  // The finished goal's sheet still lists its Spent and tagged transactions as its record (no new label).
  assert.match(late.kiteSheet, /Spent[^$]*\$100/, 'the finished goal\u2019s sheet shows its tagged Spent');
  assert.match(late.kiteSheet, /Invented kite supplier/, 'and lists the tagged transaction');

  // In the next pay period the finished goal is still its record only (OD-062: listed with its tally, no figures, outside the
  // totals) until two weeks after its date; the goals that remain are unaffected.
  // Completed (owner, #2307 7572227547): in the pay period where the goal finished (first day after its date, Oct 22, inside Oct 9-22),
  // the card row is the Completed badge with its tagged Spent of the published Goal; the next pay period shows no badge.
  const doneRow = async day => {
    const data = await update(Memory.create(), cardPurchase(), day, 29000, 120, tagged(990001, KITE_TAG, 10000, '2026-10-22'));
    const page = await loadStackPage({ data });
    const row = page.blockHtml('cards').match(/<li[^>]*savings:commitment:kite[\s\S]*?<\/li>/)?.[0] || '';
    return { text: walk(row).text, badge: /sc-badge/.test(row) };
  };
  const doneNow = await doneRow(13);
  assert.equal(doneNow.text, 'Invented kite | ✓ | Completed | $100 spent of $251.85', 'a goal finished this pay period shows Completed with Spent of Goal');
  assert.ok(doneNow.badge);
  const doneLater = await doneRow(15);
  assert.ok(!doneLater.badge && !/Completed/.test(doneLater.text), 'the next pay period carries no Completed badge: ' + doneLater.text);
  const next = await read(15);
  assert.deepEqual(next.kite, [null, null], 'next pay period: the finished goal is a figure-less record');
  assert.deepEqual(next.loom, [222.86, 222.86]);
  assert.equal(next.totals.needed, 222.86);

  // Open goal part-spent: its claim is the goal less the tagged Spent, so the released cash reaches the later goal.
  const part = await read(1, tagged(990002, KITE_TAG, 10000, '2026-10-10'));
  assert.deepEqual(part.kite, [151.85, 151.85], 'part-spent open goal: claim 251.85 less 100.00');
  const over = await read(1, tagged(990003, KITE_TAG, 30000, '2026-10-10'));
  assert.deepEqual(over.kite, [0, 0], 'overspent open goal: claim zero, never negative');
  await proveSurfacesAgreeOnTheCurrentShare();
  await proveLatePhysicalSavingsDebit();
}

// Astra's red-team findings 1 and 2 (#1611 7565844966), Dot (#2307 7566070356): the card, the opened sheet and the assistant read the
// same Funded. For an open goal it is the current share plus what was spent, at most the goal (SR2, 2026-12-16). A finished goal keeps
// what had been set aside for it when an earlier reading proved that; without one it is a dash. Invented figures only.
async function readAll(memory, event, day, edit) {
  const data = await update(memory, event, day, 29000, 120, edit);
  const page = await loadStackPage({ data });
  assert.equal(page.status(), 'rendered');
  const view = page.context().recommendation.payPeriodViews.find(period => period.timelineRole === 'current');
  const savings = view.stackSummary.savings;
  const { forecast } = require('../../scripts/assistant-packet').buildPacket({ data, periods: null, env: {}, questionsMarkdown: '' });
  const out = {};
  for (const id of ['kite', 'loom']) {
    const row = savings.items.find(item => item.id === 'commitment:' + id);
    const terms = new Map([...walk(page.sandbox.StackSheet.html(page.context(), 'savings:commitment:' + id)).text.matchAll(/(Goal|Funded|Spent|Remaining) \| ([^|]+?)(?= \||$)/g)].map(([, k, v]) => [k, v.trim()]));
    const item = forecast.savingsItems.items.find(entry => entry.id === 'commitment:' + id);
    out[id] = { card: row ? [row.saved, row.needed] : null, funded: terms.get('Funded'), spent: terms.get('Spent'), assistant: item ? item.fundedAmount : undefined,
      badge: item?.fundingBasis?.funded ?? null };
  }
  return out;
}
const money = amount => amount == null ? '—' : '$' + amount.toFixed(2).replace(/\.00$/, '');
async function proveSurfacesAgreeOnTheCurrentShare() {
  // A purchase tagged to the EARLIER goal (kite); kite finishes the day after day 12.
  const event = cardPurchase();
  for (const row of event.rows) if (row.tags?.length) row.tags = [KITE_TAG];
  for (const cold of [false, true]) {
    const memory = Memory.create();
    if (!cold) { await readAll(memory, event, 0); await readAll(memory, event, 1); }
    const finished = await readAll(memory, event, 13);
    assert.deepEqual(finished.kite.card, [null, null], 'the finished goal is released on the card');
    // By hand: 251.85 was set aside, 28.99 of it is spent, so Funded = (251.85 - 28.99) + 28.99 = 251.85. A cold reading never saw the share.
    assert.equal(finished.kite.funded, cold ? '—' : '$251.85', 'its sheet shows what had been set aside, a dash when that was never read');
    assert.equal(finished.kite.assistant, cold ? null : 251.85, 'and the assistant packet shows the same');
    assert.equal(finished.kite.spent, '$28.99', 'its dated Spent stays readable');
    assert.equal(finished.loom.funded, money(finished.loom.card[0]), 'the later goal reads its card share on the sheet');
    assert.equal(finished.loom.assistant, finished.loom.card[0], 'and in the assistant packet');
  }
  // A purchase tagged to the LATER goal (loom), warm: before and after Savings pays the card, the sheet and the assistant follow the card.
  const later = cardPurchase();
  for (const row of later.rows) if (row.tags?.length) row.tags = [72102];
  const memory = Memory.create();
  // By hand, Funded = share + spent (SR2). Loom: day 0 290 - 251.85 = 38.15; days 1 and 5 the share is 9.16, and 9.16 + 28.99 = 38.15; day 13
  // the finished kite leaves the pot to loom, 222.86 + 28.99 = 251.85. Kite: 251.85, nothing spent, and on day 13 no share is read for it.
  for (const [day, kiteFunded, loomFunded, loomShare] of [[0, 251.85, 38.15, 38.15], [1, 251.85, 38.15, 9.16], [5, 251.85, 38.15, 9.16], [13, null, 251.85, 222.86]]) {
    const read = await readAll(memory, later, day);
    assert.deepEqual([read.kite.card?.[0] ?? null, read.loom.card[0]], [kiteFunded, loomShare], 'day ' + day + ': the card shares');
    for (const [id, funded] of [['kite', kiteFunded], ['loom', loomFunded]]) {
      assert.equal(read[id].funded, money(funded), id + ' day ' + day + ': the sheet shows the share and what was spent');
      assert.equal(read[id].assistant, funded, id + ' day ' + day + ': the assistant shows the same');
    }
  }
  // An early OWNER close finishes the goal the same way a date does (Dot, #2307 7566070356, finding 6): it supplies no Funded on any
  // surface, a late tagged debit only changes its own record, and the other goal's share is the same with or without that debit.
  const close = input => { input.data.plan.commitments.find(goal => goal.id === 'kite').settledOn = '2026-10-15'; };
  const lateDebit = input => { close(input); tagged(990004, KITE_TAG, 10000, '2026-10-16')(input); };
  const closed = await readAll(Memory.create(), cardPurchase(), 8, close);
  const closedLate = await readAll(Memory.create(), cardPurchase(), 8, lateDebit);
  for (const result of [closed, closedLate]) {
    assert.equal(result.kite.funded === '—' || result.kite.funded === undefined, true, 'an owner-closed goal shows no current Funded on its sheet');
    assert.ok(result.kite.assistant == null, 'nor in the assistant packet');
  }
  assert.deepEqual(closedLate.loom.card, closed.loom.card, 'a late tagged debit on the closed goal never changes the other goal\u2019s card share');
  assert.equal(closedLate.loom.assistant, closed.loom.assistant);
  const afterPayment = await readAll(Memory.create(), later, 5);
  assert.deepEqual(afterPayment.loom.card, [9.16, 222.86], 'the later share falls with the observed balance once the card is paid');
  assert.equal(afterPayment.loom.badge, false, 'and its badge compares that share with the reduced claim: 9.16 of 222.86 is not funded');
  const covered = await readAll(Memory.create(), later, 13);
  assert.equal(covered.loom.badge, true, 'once the earlier goal finishes the same balance covers the reduced claim: funded');
}

// Dot (#2307 7566581979, seam 3): a late PHYSICAL Savings debit (not only a late tag) posted on the finished goal's date and read the day
// after changes the other goal's share exactly once, and a date finish and an owner close give the same result on the same bank evidence.
// A debit read on its own posting day is the held same-day case (savings-pending-counts, savings-item-funding-isolation).
function savingsDebit(start, tag, cents) {
  const event = build(37, 'savings-card', start);
  const ids = new Set(event.purchases[0].ids);
  for (const row of event.rows) if (ids.has(row.id)) Object.assign(row, { key: 'pool', cents, tags: [tag] });
  event.entries = event.entries.map(entry => (ids.has(entry.id) ? { ...entry, key: 'pool', cents } : entry));
  event.purchases = event.purchases.map(row => ({ ...row, key: 'pool', versions: row.versions.map(version => ({ ...version, cents })) }));
  return event;
}
async function proveLatePhysicalSavingsDebit() {
  const close = input => { input.data.plan.commitments.find(goal => goal.id === 'kite').settledOn = '2026-10-21'; };
  const shareOf = async (event, edit) => (await read(13, edit, { event })).loom;
  const earlier = cardPurchase();
  for (const row of earlier.rows) if (row.tags?.length) row.tags = [KITE_TAG];
  const none = await shareOf(earlier, null);
  const dated = await shareOf(savingsDebit(12, KITE_TAG, 8000), null);
  const closed = await shareOf(savingsDebit(12, KITE_TAG, 8000), close);
  assert.deepEqual(none, [251.85, 251.85], 'control: no debit');
  assert.deepEqual(dated, [210, 251.85], 'an $80 Savings debit after the finished goal\u2019s date lowers the observed balance once; the later goal gets 210');
  assert.deepEqual(closed, dated, 'an owner close and a date finish give the same result on the same bank evidence');
}

module.exports = { proveFinishedGoalReleasesSavings, proveSurfacesAgreeOnTheCurrentShare, proveLatePhysicalSavingsDebit };
if (require.main === module) proveFinishedGoalReleasesSavings().then(() => console.log('PASS finished goals release Savings and open goals claim goal less Spent'), error => {
  console.error(error);
  process.exitCode = 1;
});
