'use strict';
/* Travel Visa annual fee: a bill, not a savings goal.
 *
 * Forecast publishes the fee's yearly-bill funding row (source
 * 'yearly-card-paid-bill', id 'travelvisa-annual-fee-2027') so the reserve
 * protection stands; the saved-close Savings sheet (public/stack-saved-close.js,
 * the drawing the Stack page uses) must not print that row, and prints one
 * neutral note instead. Part 1 asserts what Forecast publishes for the fee
 * (figures, date, source and trust) on a real Forecast run. Part 2 drives the
 * saved-close Savings sheet with hand-built sealed publications in the exact
 * shape Forecast.savingsDailyFunding publishes; every expected figure is read
 * from the fixture itself, never recomputed by the code under test. The
 * renderer must never alter the publication, never invent a figure or date for
 * a duplicated or unresolved identity, and must keep every other row.
 *
 * The previous page's Savings goals tile, the Savings inventory renderer and its
 * Bills section ("Upcoming annual bills") were removed with that page (C1 S7);
 * their assertions went with them. The fee's Bills deduction is asserted in
 * test/test-annual-savings-payperiod.js.
 *
 * `node test/test-travel-visa-annual-fee.js`
 */
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const F = require('../public/forecast');
const travelVisaFixture = require('./fixtures/travel-visa-annual-fee-data');

const stub = () => ({ innerHTML: '', value: '', dataset: {}, style: {}, classList: { add() {}, remove() {}, toggle() {} }, addEventListener() {}, querySelector() { return null; }, querySelectorAll() { return []; }, appendChild() {}, replaceChildren() {} });
const ctx = vm.createContext({ Forecast: F, console, setTimeout, clearTimeout, addEventListener() {}, document: { getElementById: stub, querySelectorAll() { return []; }, addEventListener() {}, documentElement: { dataset: {}, style: {} } }, localStorage: { getItem() { return null; }, setItem() {} }, location: { pathname: '/', search: '' } });
ctx.window = ctx; ctx.matchMedia = () => ({ matches: false, addEventListener() {} });
for (const script of ['app', 'bill-detail', 'stack-boot', 'stack-saved-close']) {
  if (script === 'bill-detail') vm.runInContext('App.boot=()=>{};', ctx);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../public/' + script + '.js'), 'utf8'), ctx);
}
// The previous page selected the Forecast publication and, when Forecast gave none, a fixed unavailable packet. The
// saved-close drawing still accepts both sources, so the selection is reproduced here to drive it.
function dailySavingsFor(src, periodId = null) {
  const asOf = src.asOf || src.advice?.defaultView?.asOf;
  const packet = F.savingsFundingPublication(src.advice?.savingsFunding, { asOf, advice: src.advice, periodId });
  if (packet) return packet;
  return { source: 'Budget.savingsDailyFundingUnavailable', asOf, currency: 'CAD', status: 'unavailable',
    reason: 'The shared Forecast savings publication is unavailable.', rows: [], backing: { status: 'unavailable', items: [] },
    period: { status: 'unavailable', proposal: null, actualSaved: null } };
}

const AS_OF = '2026-10-05', START = '2026-10-02', END = '2026-10-15';
const FEE_ID = 'travelvisa-annual-fee-2027', FEE_KEY = 'yearly-bill:' + FEE_ID;
// Atlas's approved smallest resolution (Slack 1791764127.160729): ONE
// neutral note on every Savings surface in every state — it claims only
// that the fee is treated as a bill and that its funding is unchanged,
// never anything about the Bills destination the current view renders.
const NEUTRAL_NOTE = 'Travel Visa annual fee is treated as a bill; its funding is unchanged.';
const periodView = { id: 'period-current', timelineRole: 'current', start: START, end: END };
const item = fields => ({ scheduledDate: fields.date || null, when: null, group: null, groupLabel: null,
  neededRange: null, saved: null, inactive: false, poolId: 'combined-savings',
  dateBasis: 'cash-planning-date', ...fields });

const feeItem = item({ key: FEE_ID + '@2027-10-06', id: FEE_ID, label: 'Travel Visa annual fee',
  date: '2027-10-06', source: 'yearly-card-paid-bill', needed: 149, saved: 0, trust: 'estimated' });
const homeItem = item({ key: 'home-cost@2026-10-25', id: 'home-cost', label: 'Invented annual home cost',
  date: '2026-10-25', source: 'yearly-card-paid-bill', needed: 24, saved: 24, trust: 'calculated' });
const soloItem = item({ key: 'solo-fee@2026-11-01', id: 'solo-fee', label: 'Solo fee',
  date: '2026-11-01', source: 'commitment', needed: 50, saved: 10, trust: 'calculated' });
const row = fields => ({ poolId: 'combined-savings', remainingThisPeriod: null,
  actualContribution: null, ...fields });

function packet({ fee = 'ready' } = {}) {
  const items = [homeItem, soloItem], unresolved = [], rows = [
    row({ key: 'yearly-bill:home-cost', label: homeItem.label, members: [homeItem.key],
      saved: 24, savedTrust: 'calculated', needed: 24, neededTrust: 'calculated', trust: 'calculated',
      thisPeriod: 0, thisPeriodTrust: 'calculated' }),
    row({ key: 'commitment:solo-fee', label: soloItem.label, members: [soloItem.key],
      saved: 10, savedTrust: 'calculated', needed: 50, neededTrust: 'calculated', trust: 'calculated',
      thisPeriod: 5, thisPeriodTrust: 'calculated' }),
  ];
  if (fee === 'ready') {
    items.push(feeItem);
    rows.push(row({ key: FEE_KEY, label: feeItem.label, members: [feeItem.key],
      saved: 0, savedTrust: 'calculated', needed: 149, neededTrust: 'estimated', trust: 'estimated',
      thisPeriod: 0, thisPeriodTrust: 'estimated' }));
  }
  if (fee === 'unresolved') {
    const held = item({ key: FEE_ID + '@undated', id: FEE_ID, label: feeItem.label, date: null,
      source: 'yearly-card-paid-bill', needed: null, saved: null, trust: 'unknown',
      contribution: null, reason: 'Planning date not established.' });
    unresolved.push(held);
    rows.push(row({ key: FEE_KEY, label: feeItem.label, members: [held.key],
      saved: null, savedTrust: 'unknown', needed: null, neededTrust: 'unknown', trust: 'unknown',
      thisPeriod: null, thisPeriodTrust: 'unknown' }));
  }
  if (fee === 'duplicate') {
    const second = item({ ...feeItem, key: FEE_ID + '@2028-10-06', date: '2028-10-06', scheduledDate: '2028-10-06' });
    items.push(feeItem, second);
    rows.push(row({ key: FEE_KEY, label: feeItem.label, members: [feeItem.key, second.key],
      saved: null, savedTrust: 'unknown', needed: null, neededTrust: 'unknown', trust: 'unknown',
      thisPeriod: null, thisPeriodTrust: 'unknown' }));
  }
  return {
    source: 'Forecast.savingsDailyFunding', asOf: AS_OF, currency: 'CAD',
    actionPermission: 'not-granted', moneyMovementPermission: 'not-granted', status: 'ready',
    allocationDescription: 'Current observed stock allocated chronologically from one combined savings pot.',
    stock: { status: 'ready', amount: 119, trust: 'calculated', asOf: AS_OF },
    backing: { status: 'ready', reason: null, trust: 'calculated',
      pools: [{ id: 'combined-savings', accountId: 'synthetic-reserve', label: 'Synthetic reserve', observedCash: 119, observedAsOf: AS_OF, deficit: 0 }],
      items, unallocated: 0 },
    unresolved, rows,
    period: { status: 'ready', basis: 'operating-surplus-before-proposals', start: START, end: END,
      entitlement: 90, transferred: 0, nativePeriodSurplus: 90, alreadySavedIncome: 0,
      remainingEntitlement: 90, availableNow: 60, proposal: 42, unassigned: 3,
      trust: 'calculated', actualSaved: null, allocations: [], cycleAllocations: [] },
    periodViews: [{ id: periodView.id, start: START, end: END, role: 'current' }],
  };
}

const srcFor = p => ({ plan: {}, debts: [], asOf: AS_OF,
  advice: { savingsFunding: p, payPeriodViews: [periodView] } });

function renderSheet(p, periodId = null, src = srcFor(p)) {
  ctx.src = src;
  const before = JSON.stringify(p);
  ctx.packet = dailySavingsFor(src, periodId);
  const html = vm.runInContext('budgetDailySavingsHtml(packet, "", null, { asOf: src.asOf })', ctx);
  assert.equal(JSON.stringify(p), before, 'sheet renderer does not alter the publication');
  return html;
}
const count = (html, needle) => html.split(needle).length - 1;
const HOOK = 'data-budget-savings-total-goal';
const NOTE_HOOK = 'data-budget-savings-annual-bill-note';

// ---- Forecast: what is published for the fee (real run, invented ledger) ----
{
  const { input } = travelVisaFixture('ready');
  const published = F.savingsDailyFunding(input.plan, [], input.asOf, input.opts);
  assert.equal(published.status, 'ready', 'forecast: the fixture publication is ready');
  const feeRow = published.rows.find(r => r.key === FEE_KEY);
  assert.ok(feeRow, 'forecast: the fee funding row is published (reserve protection intact)');
  assert.equal(feeRow.needed, 149, 'forecast: the fee row publishes the 149 cost');
  assert.equal(feeRow.saved, 0, 'forecast: nothing is backed against the fee yet');
  assert.deepEqual([feeRow.trust, feeRow.neededTrust, feeRow.savedTrust, feeRow.thisPeriodTrust],
    ['estimated', 'estimated', 'estimated', 'estimated'], 'forecast: the fee row keeps its estimated trust');
  const feeItems = [...published.backing.items, ...published.unresolved]
    .filter(i => i.source === 'yearly-card-paid-bill' && i.id === FEE_ID);
  assert.equal(feeItems.length, 1, 'forecast: the fee backing item is published once, by source and id');
  assert.equal(feeItems[0].date, '2027-10-06', 'forecast: the fee date is the planning date');
  assert.equal(feeItems[0].needed, 149);
  assert.equal(feeItems[0].trust, 'estimated', 'forecast: the fee keeps its published trust');
  assert.deepEqual(feeRow.members, [feeItems[0].key], 'forecast: the row is backed by that one item');
  // The control rows are published beside it, unchanged by the fee.
  assert.ok(published.rows.some(r => r.key === 'yearly-bill:home-cost'), 'forecast: the control yearly bill is published');

  const none = travelVisaFixture('no-fee').input;
  const without = F.savingsDailyFunding(none.plan, [], none.asOf, none.opts);
  assert.ok(!without.rows.some(r => r.key === FEE_KEY) && !without.backing.items.some(i => i.id === FEE_ID),
    'forecast: with no fee bill in the plan nothing is published for it');

  // The real publication through the saved-close sheet: the fee is not a Savings row, the note says so, the rest stays.
  const html = renderSheet(published, null, { plan: {}, debts: [], asOf: input.asOf,
    advice: { savingsFunding: published, payPeriodViews: [{ id: 'period-current', timelineRole: 'current',
      start: published.period.start, end: published.period.end }] } });
  assert.equal(count(html, HOOK + '="' + FEE_KEY + '"'), 0, 'real publication: the fee is not printed as a savings goal');
  assert.equal(count(html, HOOK + '="yearly-bill:home-cost"'), 1, 'real publication: the control yearly bill still prints');
  assert.equal(count(html, NOTE_HOOK), 1, 'real publication: exactly one aggregate note');
  assert.ok(!html.includes('149.00'), 'real publication: the fee figure appears nowhere on the Savings sheet');
}

// ---- Savings exclusion: sheet ----
{
  const p = packet();
  const sheet = renderSheet(p);
  assert.equal(count(sheet, `${HOOK}="${FEE_KEY}"`), 0, 'sheet: the fee row is not printed as a savings goal');
  assert.equal(count(sheet, `${HOOK}="yearly-bill:home-cost"`), 1, 'sheet: the control yearly bill still prints');
  assert.equal(count(sheet, `${HOOK}="commitment:solo-fee"`), 1, 'sheet: the control commitment still prints');
  assert.ok(!sheet.includes('149.00'), "sheet: the fee's figures appear nowhere on the Savings surface");
  assert.match(sheet, /24\.00/, 'sheet: control figures are unchanged');
  assert.match(sheet, /50\.00/, 'sheet: control figures are unchanged');
  assert.match(sheet, /data-budget-daily-proposal[^>]*>[\s\S]*?42\.00/, 'sheet: the published period proposal still prints verbatim');
  assert.equal(count(sheet, NOTE_HOOK), 1, 'sheet: exactly one aggregate note');
  assert.ok(sheet.includes(NEUTRAL_NOTE), 'the note is the one neutral note; it prints no total and no saved figure');
  assert.ok(!sheet.includes('shown under Bills as an upcoming annual bill'), 'the note copy does not claim a Bills destination');
  assert.ok(p.rows.some(r => r.key === FEE_KEY) && p.backing.items.some(i => i.id === FEE_ID),
    'the publication itself still carries the fee row and its backing (protection unchanged)');
}

// ---- No fee row published: no exclusion, no note ----
{
  const sheet = renderSheet(packet({ fee: 'none' }));
  assert.ok(!sheet.includes('annual-bill-note'), 'sheet: no note when the fee row was not in the render');
  assert.equal(count(sheet, `${HOOK}="yearly-bill:home-cost"`), 1, 'sheet: control rows still print');
}

// ---- Unknown fee: excluded from Savings, nothing invented ----
{
  const sheet = renderSheet(packet({ fee: 'unresolved' }));
  assert.equal(count(sheet, `${HOOK}="${FEE_KEY}"`), 0, 'unresolved: the fee row is still excluded from Savings');
  assert.equal(count(sheet, NOTE_HOOK), 1, 'unresolved: the note still prints');
  assert.ok(!sheet.includes('149.00') && !sheet.includes('2027-10-06') && !sheet.includes('October 6'),
    'unresolved: no published figure or date is printed');
}

// ---- Duplicate identity: fails closed ----
{
  const sheet = renderSheet(packet({ fee: 'duplicate' }));
  assert.equal(count(sheet, `${HOOK}="${FEE_KEY}"`), 0, 'duplicate: the collapsed row is still excluded from Savings');
  assert.equal(count(sheet, NOTE_HOOK), 1, 'duplicate: the note still prints');
  assert.ok(!sheet.includes('149.00') && !sheet.includes('2027-10-06') && !sheet.includes('2028-10-06') && !sheet.includes('October 6'),
    'duplicate: neither occurrence figure or date is printed');
}

// ---- Unavailable publication: the roster fallback must not resurrect the fee ----
// Systems Review BLOCK 5485506265 (advisory 4243676567): when the shared savings publication is unavailable the
// sheet's rows fall back to the period's plannedCostFunding roster, which names the fee by its bare item id — not
// the published yearly-bill row key. The exclusion must catch both canonical forms, print the aggregate note, and
// leave every other roster goal — including an unrelated goal carrying the same label — untouched.
for (const [name, feeKey] of [['unavailable', FEE_ID], ['unavailable-prefixed', FEE_KEY]]) {
  const roster = [{ id: feeKey, label: feeItem.label }, { id: 'home-cost', label: homeItem.label },
    { id: 'other-annual-fee', label: feeItem.label }];
  const before = JSON.stringify(roster);
  ctx.roster = roster;
  const rows = vm.runInContext('budgetDailySavingsRows(null, null, roster)', ctx);
  assert.equal(JSON.stringify(roster), before, name + ': the funding roster is not altered (funding preserved)');
  const keys = rows.map(r => r.key);
  assert.ok(!keys.includes(FEE_ID) && !keys.includes(FEE_KEY), name + ': the fee is not listed as a Savings goal under either identity');
  assert.ok(keys.includes('home-cost'), name + ': the unrelated annual goal is still listed');
  assert.ok(keys.includes('other-annual-fee'), name + ': an unrelated goal with the same label is still listed (identity, never label, is matched)');
  ctx.listedRows = rows;
  const note = vm.runInContext('budgetSavingsAnnualBillNoteHtml(listedRows)', ctx);
  assert.equal(count(note, NOTE_HOOK), 1, name + ': the one neutral note prints');
  assert.ok(note.includes(NEUTRAL_NOTE), name + ': the note is the neutral sentence');
  assert.ok(!note.includes('published savings funding is unchanged') && !note.includes('Savings evidence is unavailable for this view'),
    name + ': the superseded note copy does not return');
}

// ---- Historical period and own-occurrence period: the period-scoped publication is excluded too ----
for (const [name, view, role] of [
  ['historical', { id: 'period-past', timelineRole: 'past', start: '2026-09-18', end: '2026-10-01' }, 'past'],
  ['own-occurrence', { id: 'period-fee', timelineRole: 'future', start: '2027-10-01', end: '2027-10-14' }, 'future'],
]) {
  const scoped = packet();
  scoped.period = { ...scoped.period, start: view.start, end: view.end };
  scoped.periodViews = [{ id: view.id, start: view.start, end: view.end, role }];
  const outer = packet();
  outer.periodViews = [
    { id: periodView.id, start: START, end: END, role: 'current' },
    { id: view.id, start: view.start, end: view.end, role, packet: scoped },
  ];
  const html = renderSheet(outer, view.id, { plan: {}, debts: [], asOf: AS_OF,
    advice: { savingsFunding: outer, payPeriodViews: [periodView, view] } });
  assert.equal(count(html, `${HOOK}="${FEE_KEY}"`), 0, name + ': the fee row is not printed as a savings goal');
  assert.equal(count(html, `${HOOK}="yearly-bill:home-cost"`), 1, name + ': the control yearly bill still prints');
  assert.equal(count(html, `${HOOK}="commitment:solo-fee"`), 1, name + ': the control commitment still prints');
  assert.equal(count(html, NOTE_HOOK), 1, name + ': the sheet carries its own note');
}

console.log('PASS travel-visa-annual-fee: Forecast publishes the fee row (149, 2027-10-06, estimated) and nothing without the bill; '
  + 'the saved-close Savings sheet excludes it with one neutral note across normal, unavailable-fallback (bare + prefixed), '
  + 'historical and own-occurrence states, publication untouched, unresolved and duplicate identities fail closed');
