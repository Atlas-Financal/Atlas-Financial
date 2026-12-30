'use strict';
// #1767 part 1: every item on the Stack Savings card opens when tapped, the same
// way the tagged ones always have. Before this, Forecast published an item's
// open sheet only when the item had a live tag pair (a tagged tally), so an
// untagged item had no open control and nothing to show (owner name N1, #821
// 7230308076: tapping an item shows its transactions).
//
// Now a visible item opens whether or not it is tagged. A tagged item with rows
// lists them; a tagged item with none shows the existing empty state (Spent $0,
// no list); an untagged item shows its Funded figure and no tagged-spending
// lines. Display only: no figure, word or label changes, and nothing else on
// the card changes except the untagged row's open control.
//
// Path: invented provider over a loopback GET fake -> the real server entry
// (server-live-refresh serve) -> the served document -> the real Stack page
// scripts, and the sheet's own renderer (StackSheet.html) for each item.
// Invented household only. `node test/test-every-savings-item-opens.js`
const assert = require('node:assert/strict');
const F = require('../public/forecast');
const O = require('../scripts/provider-observe');
const Refresh = require('../scripts/server-live-refresh');
const H = require('./acceptance/harness');
const Mock = require('./test-server-observation-memory');
const { loadStackPage } = require('./lib/budget-page-harness');

const DAY = '2026-10-14';
const TAG = 731, QUIET_TAG = 732;
const ITEMS = [
  { id: 'tagged', label: 'Invented tagged goal', date: '2026-11-12', amount: 100, tag: TAG },
  { id: 'tagged-empty', label: 'Invented quiet goal', date: '2026-11-13', amount: 60, tag: QUIET_TAG },
  { id: 'untagged', label: 'Invented untagged goal', date: '2026-11-14', amount: 80 },
];
let checks = 0;
const ok = (value, label) => { assert.ok(value, label); checks++; console.log('  PASS  ' + label); };
const eq = (actual, expected, label) => { assert.deepStrictEqual(actual, expected, label); checks++; console.log('  PASS  ' + label); };
const quiet = async fn => { const e = console.error, l = console.log; console.error = console.log = () => {};
  try { return await fn(); } finally { console.error = e; console.log = l; } };
const text = h => (h || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
const sheetText = text;
const savingsCard = cards => {
  const at = cards.lastIndexOf('<details', cards.indexOf('data-stack-card="savings"'));
  return cards.slice(at, cards.indexOf('</details>', at) + '</details>'.length);
};
const rowOf = (card, label) => (card.match(/<li class="sc-row[^"]*"[^>]*>[\s\S]*?<\/li>/g) || [])
  .find(li => li.includes('>' + label + '<'));
// The card as the old rule drew it: Forecast published an item's open sheet only with a tagged tally.
const oldRule = {
  ...F,
  recommend(...args) {
    const advice = F.recommend(...args);
    for (const view of advice.payPeriodViews || []) {
      const sv = view && view.stackSummary && view.stackSummary.savings;
      if (sv && Array.isArray(sv.details)) {
        // Isolate the former open-control rule, not the new independent due-date publication.
        sv.rowDetails = sv.details.filter(d => !d.commitmentCost?.taggedSpend && !d.memberDetails?.length)
          .map(({ key, dueOn }) => ({ key, ...(dueOn ? { dueOn } : {}) }));
        sv.details = sv.details.filter(d => d.commitmentCost?.taggedSpend || d.memberDetails?.length);
        if (!sv.details.length) delete sv.details;
      }
    }
    return advice;
  },
};

(async () => {
  const realNow = Date.now;
  const instant = DAY + 'T18:00:00.000Z';
  Date.now = () => Date.parse(instant);
  const mock = await Mock.provider({ accountId: 8951 });
  try {
    const w = H.baseWorld(DAY);
    w.savingsPool = true;
    w.commitments = ITEMS.map(({ id, label, date, amount }) =>
      ({ id, label, date, amount, confidence: 'confirmed', flexibility: 'required', sinkingFund: true }));
    w.tags = [{ id: TAG, name: 'Invented tag one' }, { id: QUIET_TAG, name: 'Invented tag two' }];
    w.links = ITEMS.filter(i => i.tag).map(i => ({ goalRef: { kind: 'commitment', id: i.id }, tagId: String(i.tag),
      occurrenceDate: i.date, effectiveFrom: '2026-10-01', effectiveThrough: '2026-11-15' }));
    w.transactions = [
      H.lm({ date: '2026-10-09', amount: -1400, category: 'Payroll', account: 'chequing-a', payee: 'Invented employer' }),
      H.lm({ date: '2026-10-12', amount: 35, payee: 'Invented merchant', tags: [TAG] }),
      // An untagged purchase is never listed under any item (Atlas builds no matching, rule 17).
      H.lm({ date: '2026-10-13', amount: 20, category: 'Groceries', payee: 'Invented corner shop' }),
    ];
    H.productionOpening(w);
    const canonical = H.canonicalOf(w, H.planOf(w));
    const span = O.postedHistoryDaysForCarriedSettlement({ now: instant, plan: canonical.plan, debts: canonical.debts,
      identity: { rules: [] } });
    for (const l of w.links) l.effectiveFrom = F.addDays(DAY, -span);
    const p = H.rawPayload(w);
    mock.payload({ ...p, accounts: p.plaid_accounts.map(a => ({ ...a, balance_last_update: DAY + 'T12:00:00.000Z' })),
      transactions: w.transactions });
    const data = await quiet(() => Refresh.serve(canonical, { ...Mock.environment(mock.base), ATLAS_LIVE_OVERLAY_NOW: instant,
      ATLAS_PROVIDER_ACCOUNT_MAP_JSON: JSON.stringify({ ...H.accountMapOf(w), scope: 'live' }) }, { forceRefresh: true }));
    eq(data.liveOverlay.operatingPlan, 'live', 'control: the invented refresh is current');

    const page = await loadStackPage({ data });
    eq(page.status(), 'rendered', 'the Stack page renders the served document');
    const card = savingsCard(page.blockHtml('cards'));
    const sheet = id => page.sandbox.window.StackSheet.html(page.context(), 'savings:commitment:' + id);

    console.log('1. Every savings item opens');
    for (const item of ITEMS) {
      ok(rowOf(card, item.label)?.includes('data-stack-sheet="savings:commitment:' + item.id + '" role="button"'),
        item.label + ': the row is an open control');
      ok(typeof sheet(item.id) === 'string' && sheet(item.id).includes('>' + item.label + '</h3>'), item.label + ': its sheet opens');
    }

    console.log('2. What each sheet shows');
    // RE-POINT (RP-SAVINGS; TL ruling 2 Dec 19, R40 Savings by name, owner decision SR2 2026-12-16, amendment 3.5 plain goal tag =
    // paid by Savings; the rule W2f-A applied in savings-row-matches-sheet). Was Funded $65 (net share only). Hand: pool = Savings 1,000;
    //   pour order tagged (Nov 12) -> quiet (Nov 13) -> untagged (Nov 14); the $35 tagged debit is on chequing-b, not a card, so the
    //   tagged-card reserve is 0. tagged: claim = 100 - 35 = 65; net = min(65, 1,000 - 0) = 65; Funded = min(100, 65 + 35) = 100;
    //   Remaining = max(100 - 35, 0) = 65. quiet: claim 60, left 1,000 - 65 = 935, Funded 60. untagged: claim 80, left 875, Funded 80.
    eq(sheetText(sheet('tagged')), 'Savings Invented tagged goal Due Nov 12, 2026 Goal $100 Funded $100 Spent $35 Remaining $65 Oct 12 Invented merchant $35',
      'a tagged item lists its tagged rows');
    eq(sheetText(sheet('tagged-empty')), 'Savings Invented quiet goal Due Nov 13, 2026 Goal $60 Funded $60 Spent $0 Remaining $60',
      'a tagged item with no rows shows the existing empty state');
    eq(sheet('tagged-empty').includes('stack-sheet-tx'), false, 'with no transaction list');
    eq(sheetText(sheet('untagged')), 'Savings Invented untagged goal Due Nov 14, 2026 Goal $80 Funded $80 Spent — Remaining —',
      'an untagged item shows its Funded figure and no tagged-spending lines');
    for (const [label, due] of [['Invented tagged goal', 'Nov 12, 2026'], ['Invented quiet goal', 'Nov 13, 2026'], ['Invented untagged goal', 'Nov 14, 2026']])
      eq(rowOf(card, label)?.match(/<small class="sc-due">([^<]+)<\/small>/)?.[1], 'Due ' + due, label + ': exact due date follows the name');
    for (const id of ['tagged-empty', 'untagged']) {
      eq(/corner shop|Invented merchant/.test(sheet(id)), false, id + ': no other item\'s row and no untagged row is listed');
    }

    console.log('3. Nothing else on the card changes');
    const before = await loadStackPage({ data, Forecast: oldRule });
    eq(before.status(), 'rendered', 'control: the old rule renders the same document');
    const beforeCard = savingsCard(before.blockHtml('cards'));
    eq(before.sandbox.window.StackSheet.html(before.context(), 'savings:commitment:untagged'), null,
      'control: under the old rule the untagged item does not open (the reported fault)');
    const untaggedBefore = rowOf(beforeCard, 'Invented untagged goal');
    const chevron = rowOf(card, 'Invented quiet goal').match(/<svg class="sc-cv"[\s\S]*?<\/svg>/)[0];
    // #2248: this untagged goal is funded, so its row reads funded of goal (no badge, no bar); opening it adds the control and chevron.
    const opened = untaggedBefore
      .replace('<li class="sc-row">',
        '<li class="sc-row sc-go-row" data-stack-sheet="savings:commitment:untagged" role="button" tabindex="0">')
      .replace(/<\/li>$/, chevron + '</li>');
    eq(card, beforeCard.replace(untaggedBefore, opened), 'the card equals the old card plus the untagged row\'s open control');
    eq(text(card), text(beforeCard), 'no figure, word or label on the card changes');
    eq(page.blockHtml('waterfall'), before.blockHtml('waterfall'), 'the waterfall is unchanged');
  } finally {
    Date.now = realNow;
    await mock.close();
  }
  console.log(`\n${checks} checks passed`);
})().catch(error => { console.error(error); process.exit(1); });
