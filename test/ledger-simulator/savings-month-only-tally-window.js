'use strict';

// #2410 (Dot FINISH, #2307 7598044297; owner month-end rule #821 7566240924): a goal given a month and no day stays open to the END of that
// month, so tagged spending in its last days counts in Spent, the transaction record and Remaining, and agrees with the card's claim. The tally
// window is the later of the incumbent cutoff (planning day plus 14 days) and the month end for a uniquely resolved COMMITMENT occurrence only;
// it never shortens a window, starts no new 14 days after month end, and stays bounded by the link's effective-through date. Invented figures:
// kite and loom are 251.85 each, Savings holds 261.01, the tagged purchase is 60 on kite (tag 72101).
const assert = require('node:assert/strict');
const Memory = require('../../scripts/server-observation-memory');
const { update } = require('./savings-item-remaining');
const { build } = require('./habits');
const { providerId, date } = require('./household');
const { loadStackPage } = require('../lib/budget-page-harness');
const { walk } = require('../lib/served-visibility');

const dayNumber = iso => Math.round((Date.parse(iso + 'T00:00:00Z') - Date.parse(date(0) + 'T00:00:00Z')) / 864e5);
const reportedAt = (day, value) => input => {
  const pool = input.payload.plaid_accounts.find(row => row.id === providerId('pool'));
  pool.balance = value.toFixed(2);
  for (const row of input.data.plan.savingsPoolObservation.accounts) row.value = row.accountId === 'savings' ? value : 0;
  input.data.plan.savingsPoolObservation.asOf = date(day);
  for (const key of ['balance_last_update', 'last_update', 'balance_as_of']) if (pool[key] !== undefined) pool[key] = date(day) + 'T12:00:00Z';
};
function purchase(day, cents, tag) {
  const event = build(37, 'savings-card', day), ids = new Set(event.purchases[0].ids);
  for (const row of event.rows) if (ids.has(row.id)) Object.assign(row, { key: 'pool', cents, tags: [tag] });
  event.entries = event.entries.map(entry => ids.has(entry.id) ? { ...entry, key: 'pool', cents } : entry);
  event.purchases = event.purchases.map(row => ({ ...row, key: 'pool', versions: row.versions.map(v => ({ ...v, cents })) }));
  return event;
}
const kiteLinks = input => input.accountMap.savingsLinks.links.filter(link => (link.goalRef || {}).id === 'kite' || (link.goalRef || {}).id === 'invented-project');
// `when` is month wording with no day (the goal's own date is removed); `occurrence` is its planning day (the 15th).
async function show({ when, occurrence, bought, read, pooled = true, edits = [] }) {
  const data = await update(Memory.create(), purchase(dayNumber(bought), 6000, 72101), dayNumber(read), 29000, Math.max(120, dayNumber(read) + 40), input => {
    const kite = input.data.plan.commitments.find(item => item.id === 'kite');
    if (when) { delete kite.date; kite.when = when; }
    if (occurrence) for (const link of kiteLinks(input)) link.occurrenceDate = occurrence;
    if (!pooled) {
      const pool = input.data.plan.savingsEarmarks.pools[0];
      pool.goalRefs = pool.goalRefs.filter(ref => ref.id !== 'kite');
    }
    reportedAt(dayNumber(read), 261.01)(input);
    edits.forEach(edit => edit(input));
  });
  const page = await loadStackPage({ data });
  const view = page.context().recommendation.payPeriodViews.find(period => period.timelineRole === 'current');
  const savings = view.stackSummary.savings;
  const detail = (savings.details || []).find(item => /kite|group/.test(item.key));
  const item = savings.items.find(row => /kite|group/.test(row.id));
  const text = detail ? walk(page.sandbox.StackSheet.html(page.context(), 'savings:' + detail.key)).text.replace(/\s+/g, ' ') : null;
  const term = name => text && (text.match(new RegExp(name + ' \\| ([^|]+?)(?= \\||$)')) || [])[1];
  return { claim: item && [item.saved, item.needed], unallocated: savings.totals.unallocated, present: !!detail, text,
    spent: term('Spent'), remaining: term('Remaining'), goal: term('Goal'), listed: text ? /PAYPAL \*INVENTED WORKSHOP/.test(text) : false };
}
const OCT = { when: 'October 2026', occurrence: '2026-10-15' };
const NOV = { when: 'November 2026', occurrence: '2026-11-15' };
const setExact = day => input => {
  const kite = input.data.plan.commitments.find(item => item.id === 'kite');
  kite.date = day;
  for (const link of kiteLinks(input)) link.occurrenceDate = day;
};

// Focused production-seam proof (Haiku 1 blocker 2): the month-only helper is evaluated straight from the production source text with its
// two dependencies stubbed, so a mutation of the production line changes what this runs. The served harness cannot reach the provenance
// clause (a link only resolves where the commitment's own reading of its date equals the link's date), so it is proved here at its seam.
const fs = require('node:fs');
const path = require('node:path');
function monthOnlyFinishFromSource() {
  const source = fs.readFileSync(path.join(__dirname, '../../public/forecast-savings.js'), 'utf8');
  const start = source.indexOf('  function savingsMonthOnlyFinish(');
  assert.ok(start >= 0, 'the production helper is present');
  const end = source.indexOf('\n  }\n', start);
  assert.ok(end > start, 'the production helper ends');
  const text = source.slice(start, end + 5);
  const realDate = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value + 'T00:00:00Z'))
    && new Date(value + 'T00:00:00Z').toISOString().slice(0, 10) === value;
  const stubbedState = commitment => ({ date: commitment.reading });
  return new Function('savingsDate', 'scheduledInputState', text + '; return savingsMonthOnlyFinish;')(realDate, stubbedState);
}
function proveSavingsMonthOnlyFinishSeam() {
  const finish = monthOnlyFinishFromSource();
  // Month wording: the commitment has no exact date of its own and its own reading of the date is the occurrence.
  assert.equal(finish({ reading: '2026-10-15' }, '2026-10-15'), '2026-10-31', 'a 31-day month ends on the 31st');
  assert.equal(finish({ reading: '2026-11-15' }, '2026-11-15'), '2026-11-30', 'a 30-day month ends on the 30th');
  assert.equal(finish({ reading: '2027-02-15' }, '2027-02-15'), '2027-02-28', 'a common-year February ends on the 28th');
  assert.equal(finish({ reading: '2028-02-15' }, '2028-02-15'), '2028-02-29', 'a leap-year February ends on the 29th');
  // Provenance: the occurrence must be the commitment's OWN reading of its date. A day-15 occurrence in another month is not.
  assert.equal(finish({ reading: '2026-10-15' }, '2026-11-15'), null, 'a day-15 occurrence in a different month from the commitment reading is not month-only');
  assert.equal(finish({ reading: '2026-11-15' }, '2026-10-15'), null, 'and the other way round');
  assert.equal(finish({ reading: null }, '2026-10-15'), null, 'a commitment with no reading of its date is not month-only');
  // An exact date of its own, or a date that is not a planning day, is never month-only.
  assert.equal(finish({ date: '2026-10-15', reading: '2026-10-15' }, '2026-10-15'), null, 'an exact day-15 date is not month-only');
  assert.equal(finish({ reading: '2026-10-16' }, '2026-10-16'), null, 'a date that is not a 15th is not month-only');
  assert.equal(finish(null, '2026-10-15'), null, 'no commitment is not month-only');
}
// #2410 group follow-up (Dot FINISH, #2307 7609894018): the per-link month end, evaluated from the production source with the month-only
// helper above as its one dependency. Only a commitment link, or a group link whose resolver found exactly one eligible commitment, reaches
// the month-only check; every other link keeps the incumbent window (null).
function monthOnlyLinkFinishFromSource() {
  const source = fs.readFileSync(path.join(__dirname, '../../public/forecast-savings.js'), 'utf8');
  const start = source.indexOf('  function savingsMonthOnlyLinkFinish(');
  assert.ok(start >= 0, 'the production link helper is present');
  const end = source.indexOf('\n  }\n', start);
  assert.ok(end > start, 'the production link helper ends');
  return new Function('savingsMonthOnlyFinish', source.slice(start, end + 5) + '; return savingsMonthOnlyLinkFinish;')(monthOnlyFinishFromSource());
}
function proveSavingsMonthOnlyLinkFinishSeam() {
  const link = monthOnlyLinkFinishFromSource();
  const plan = { commitments: [{ id: 'kite', reading: '2026-10-15' }, { id: 'loom', reading: '2026-10-15' },
    { id: 'exact', date: '2026-10-15', reading: '2026-10-15' }] };
  assert.equal(link(plan, 'commitment', ['kite'], '2026-10-15'), '2026-10-31', 'a month-only commitment link reaches month end');
  assert.equal(link(plan, 'group', ['kite'], '2026-10-15'), '2026-10-31', 'a group link with exactly one month-only commitment reaches month end');
  assert.equal(link(plan, 'group', ['exact'], '2026-10-15'), null, 'a group link whose one commitment has an exact day keeps the incumbent window');
  assert.equal(link(plan, 'group', ['kite', 'loom'], '2026-10-15'), null, 'a group link with two matches (ambiguous) keeps the incumbent window');
  assert.equal(link(plan, 'group', [], '2026-10-15'), null, 'an unresolved group link keeps the incumbent window');
  assert.equal(link(plan, 'group', ['missing'], '2026-10-15'), null, 'a group id that is not a plan commitment keeps the incumbent window');
  assert.equal(link(plan, 'yearly-bill', ['kite'], '2026-10-15'), null, 'a yearly-bill link keeps the incumbent window');
  assert.equal(link(plan, 'budget-reserve', ['kite'], '2026-10-15'), null, 'a budget-reserve link keeps the incumbent window');
}

async function proveSavingsMonthOnlyTallyWindow() {
  proveSavingsMonthOnlyFinishSeam();
  proveSavingsMonthOnlyLinkFinishSeam();
  // 31-day month, open on its last full day: the purchase on day 30 is inside the month, outside the old planning-day window (through the 29th).
  for (const pooled of [true, false]) {
    const label = pooled ? 'pooled' : 'unpooled';
    const open = await show({ ...OCT, bought: '2026-10-30', read: '2026-10-31', pooled });
    assert.deepEqual([open.spent, open.remaining, open.listed], ['$60', '$191.85', true], `31-day ${label}: Spent, Remaining and the record include the last days`);
    assert.deepEqual(open.claim, [191.85, 191.85], `31-day ${label}: the card claim agrees with Spent and Remaining (goal less the same spending)`);
    // The last day itself: the purchase is read the next morning, when the month-only goal has finished; its dated Spent and record stay readable.
    const last = await show({ ...OCT, bought: '2026-10-31', read: '2026-11-01', pooled });
    assert.deepEqual([last.spent, last.listed], ['$60', true], `31-day ${label}: a purchase on the last day is in Spent and the record`);
    // 30-day month: the last day is the 30th.
    const thirty = await show({ ...NOV, bought: '2026-11-30', read: '2026-12-01', pooled });
    assert.deepEqual([thirty.spent, thirty.listed], ['$60', true], `30-day ${label}: a purchase on the last day is in Spent and the record`);
  }

  // Control: a purchase inside the incumbent window (the 29th) counts exactly as before.
  const inside = await show({ ...NOV, bought: '2026-11-29', read: '2026-11-30' });
  assert.deepEqual([inside.spent, inside.remaining, inside.claim], ['$60', '$191.85', [191.85, 191.85]], 'inside the incumbent window: unchanged');

  // Control: no new 14 days after month end. A purchase on the 2nd of the next month, read the 3rd, is not counted.
  const post = await show({ ...OCT, bought: '2026-11-02', read: '2026-11-03' });
  assert.deepEqual([post.spent, post.listed], ['$0', false], 'a post-month day is still outside the window');

  // Control: an earlier configured effective-through date still bounds the window (here the 29th): the 30th is not counted.
  const capped = await show({ ...OCT, bought: '2026-10-30', read: '2026-10-31',
    edits: [input => { for (const link of kiteLinks(input)) link.effectiveThrough = '2026-10-29'; }] });
  assert.deepEqual([capped.spent, capped.listed, capped.claim], ['$0', false, [251.85, 251.85]], 'the configured effective-through date still bounds it');

  // Control: an exact-date goal (including a real day-15 date) keeps its window: the 28th counts, and after the 29th the item has left the card.
  const exactIn = await show({ bought: '2026-10-28', read: '2026-10-29', edits: [setExact('2026-10-15')] });
  assert.deepEqual([exactIn.spent, exactIn.listed], ['$60', true], 'an exact-date goal on a day-15 date: inside its window, unchanged');
  const exactOut = await show({ bought: '2026-10-30', read: '2026-10-31', edits: [setExact('2026-10-15')] });
  assert.equal(exactOut.present, false, 'an exact-date goal on a day-15 date is not given month-end treatment: it has left the card');

  // Control (Haiku 1 blocker 1): February never shortens the incumbent window. The planning day plus 14 days falls on 1 March in a common year,
  // so a purchase on 1 March is counted exactly as before, while 2 March (beyond both the incumbent window and the month end) is not.
  const feb = { when: 'February 2027', occurrence: '2027-02-15' };
  const marchFirst = await show({ ...feb, bought: '2027-03-01', read: '2027-03-02' });
  assert.deepEqual([marchFirst.spent, marchFirst.listed], ['$60', true], 'common-year February: a 1 March purchase is inside the incumbent window and still counts');
  const marchThird = await show({ ...feb, bought: '2027-03-02', read: '2027-03-03' });
  assert.deepEqual([marchThird.spent, marchThird.listed], ['$0', false], 'common-year February: a 2 March purchase is beyond the incumbent window and does not count');
  // A leap-year February: the planning day plus 14 days is the 29th, which is also the month end, so the window ends on the 29th.
  const leap = { when: 'February 2028', occurrence: '2028-02-15',
    edits: [input => { for (const link of kiteLinks(input)) link.effectiveThrough = '2028-12-31'; }] };
  const leapLast = await show({ ...leap, bought: '2028-02-29', read: '2028-03-01' });
  assert.deepEqual([leapLast.spent, leapLast.listed], ['$60', true], 'leap-year February: the 29th is inside the window and counts');
  const leapAfter = await show({ ...leap, bought: '2028-03-01', read: '2028-03-02' });
  assert.deepEqual([leapAfter.spent, leapAfter.listed], ['$0', false], 'leap-year February: 1 March is beyond the window and does not count');

  // Control (Haiku 1 blocker 2): a link whose occurrence is a day-15 date in a DIFFERENT month from the goal's month wording is not a resolved
  // occurrence of that goal (a tag link resolves only where the commitment's own reading of its date equals the link's occurrence date), so
  // the month-end extension is never reached and nothing is counted: Spent, Goal and Remaining stay dashes and the claim is withheld.
  for (const mismatch of [{ when: 'October 2026', occurrence: '2026-11-15' }, { when: 'November 2026', occurrence: '2026-10-15' }]) {
    const other = await show({ ...mismatch, bought: '2026-10-30', read: '2026-10-31' });
    // RP-SAVINGS re-point (owner decision: a missing source shows the last known or planned value, Atlas must not go blank; 3.1-2 plan is
    // separate from cash): the Goal is the plan's own 251.85 and stays shown; the unresolved tally keeps Spent, Remaining and the claim withheld (3.1-1).
    assert.deepEqual([other.spent, other.goal, other.remaining, other.listed, other.claim], ['\u2014', '$251.85', '\u2014', false, [null, null]],
      'an occurrence in a different month from the goal wording is unresolved: no month-end window');
  }

  // #2410 group follow-up (Dot FINISH, #2307 7609894018): a tag link that resolves through a GROUP whose resolver finds exactly one eligible,
  // genuinely month-only commitment occurrence on the link date reaches month end too. Red on main (Spent $0, not listed). Late-month Spent,
  // the transaction record, Remaining and the card claim agree, as for a direct link.
  const inGroup = (...more) => [input => {
    const plan = input.data.plan;
    plan.groups = [{ id: 'invented-project', label: 'Invented project' }];
    plan.commitments.find(item => item.id === 'kite').group = 'invented-project';
    for (const link of kiteLinks(input)) link.goalRef = { kind: 'group', id: 'invented-project' };
  }, ...more];
  const viaGroup = await show({ ...OCT, bought: '2026-10-30', read: '2026-10-31', edits: inGroup() });
  assert.deepEqual([viaGroup.spent, viaGroup.goal, viaGroup.remaining, viaGroup.listed, viaGroup.claim],
    ['$60', '$251.85', '$191.85', true, [191.85, 191.85]], 'a group link with one month-only commitment: late-month Spent, record, Remaining and claim agree');
  const groupLast = await show({ ...NOV, bought: '2026-11-30', read: '2026-12-01', edits: inGroup() });
  assert.deepEqual([groupLast.spent, groupLast.listed], ['$60', true], 'a group link: a purchase on the last day of a 30-day month is in Spent and the record');
  const groupInside = await show({ ...OCT, bought: '2026-10-28', read: '2026-10-29', edits: inGroup() });
  assert.deepEqual([groupInside.spent, groupInside.remaining, groupInside.claim], ['$60', '$191.85', [191.85, 191.85]], 'a group link inside the incumbent window: unchanged');
  const groupPost = await show({ ...OCT, bought: '2026-11-02', read: '2026-11-03', edits: inGroup() });
  assert.deepEqual([groupPost.spent, groupPost.listed], ['$0', false], 'a group link: no new 14 days after month end');
  const groupCapped = await show({ ...OCT, bought: '2026-10-30', read: '2026-10-31', edits: inGroup(input => {
    for (const link of kiteLinks(input)) link.effectiveThrough = '2026-10-29';
  }) });
  assert.deepEqual([groupCapped.spent, groupCapped.listed], ['$0', false], 'a group link: the configured effective-through date still bounds it');

  // Negative controls (unchanged from main): a group whose one commitment has an exact day-15 date keeps the incumbent window; a group
  // occurrence in a different month from the goal wording stays unresolved; a group with two month-only commitments on the link date is
  // ambiguous and stays unresolved. Yearly-bill and budget-reserve links are covered at the seam above.
  const groupExact = await show({ bought: '2026-10-30', read: '2026-10-31', edits: inGroup(setExact('2026-10-15')) });
  assert.equal(groupExact.present, false, 'a group link to an exact-date day-15 commitment gets no month-end window: it has left the card, as on main');
  const groupOther = await show({ when: 'October 2026', occurrence: '2026-11-15', bought: '2026-10-30', read: '2026-10-31', edits: inGroup() });
  assert.deepEqual([groupOther.spent, groupOther.listed, groupOther.claim], ['\u2014', false, [null, null]], 'a group link in a different month: unresolved, as on main');
  const groupTwo = await show({ ...OCT, bought: '2026-10-30', read: '2026-10-31', edits: inGroup(input => {
    const loom = input.data.plan.commitments.find(item => item.id === 'loom');
    delete loom.date; loom.when = 'October 2026'; loom.group = 'invented-project';
  }) });
  assert.deepEqual([groupTwo.spent, groupTwo.listed, groupTwo.claim], ['\u2014', false, [null, null]], 'a group with two month-only commitments on the link date is ambiguous: unresolved, as on main');
}

module.exports = { proveSavingsMonthOnlyTallyWindow };
if (require.main === module) proveSavingsMonthOnlyTallyWindow().then(() => console.log('ok'), error => { console.error(error); process.exitCode = 1; });
