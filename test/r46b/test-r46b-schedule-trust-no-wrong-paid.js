'use strict';
// Preserve the printed Budget, Other, bills, Surplus and packet-close comparisons for every world.
// CITATIONS.md:14 and TL-DECISIONS-OPEN.md:25,215 require affirmative identity for a receipt.
const fs = require('fs'), path = require('path');
const { printed: inDollars } = require('../lib/whole-dollars');
const reg = require.resolve('../../docs/connectivity/transaction-identity.json');
const identity = { rules: [], billPaymentPayees: [] };
require.cache[reg] = { id: reg, loaded: true, exports: identity };
const { world } = require('../fixtures/card-coverage-aggregate-world');
const Live = require('../../scripts/live-plan');
const ownerConfirmation = require('../r46/owner-confirmed-fixture');
const { buildPacket } = require('../../scripts/assistant-packet');
const { loadStackPage } = require('../lib/budget-page-harness');

const plain = html => String(html || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
const LABEL = { 'youtube-premium': 'Invented video', spotify: 'Invented music', 'invented-chat-n1': 'Invented chat N1',
  'invented-chat-n2': 'Invented chat N2', 'icloud-storage': 'Invented cloud' };
// Synthetic rules preserve the five independent bill identities and the recurring-link controls.
const RECURRING = { 'youtube-premium': 3709406, spotify: 3709355, 'invented-chat-n1': 901001,
  'invented-chat-n2': 901002, 'icloud-storage': 901003 };
const ruleOf = id => ({
  eventId: id, atlasAccountId: 'chequing-a', direction: 'debit', settlesWhen: 'schedule-trust-on-due',
  lunchMoneyRecurringIds: [String(RECURRING[id])], linkedFrom: '2026-08-01',
});
const billOf = (id, amount = 17.23, day = 19, label) => ({ id, label: label || LABEL[id] || id, amount, frequency: 'monthly', day,
  firstDue: '2026-08-' + String(day).padStart(2, '0'), confidence: 'confirmed', payingAccount: 'chequing-a', householdObligation: true });
const DEBIT = (amount = 17.23, date = '2026-09-19', payee = 'Invented merchant', extra = {}) => ['bills', amount, date, 'purchase',
  { payee, category_name: 'Subscriptions', ...extra }];
const WORLDS = require('./r46b-worlds.js')({ ruleOf, billOf, DEBIT, LABEL });
// HIGH-1 (card payments) and HIGH-2 (a debit that fits another bill): must read as on WIP-45. Everything else: as on WIP-46.
const HIGH = new Set(['card_payment_kind_cash_TFR_TO_CC', 'card_payment_kind_credit_PAYMENT_THANK_YOU', 'card_payment_note_names_card',
  'card_payment_provisional_note', 'equal_other_bill_no_rule', 'equal_other_bill_payee_rule_named', 'equal_other_bill_payee_rule_unrelated',
  'name_only_other_bill_note', 'equal_other_bill_ordinary_with_rule_that_matches_payee_and_same_day']);
const BASE = name => (HIGH.has(name) ? 'wip45' : 'wip46');
// D57 and CITATIONS.md:14: none of these debits proves payment. When the debit is inside
// this Budget period, cash decreases by the debit and unused Budget reserve decreases
// by the same amount. With a 958.38 Bills opening and 25 minimum, close stays 783.38.
const due = { 'Invented video': { printed: 'Due', bound: [] } };
const dueN1N2 = {
  'Invented chat N1': { printed: 'Due', bound: [] },
  'Invented chat N2': { printed: 'Due', bound: [] },
};
const other = (spent = 17, close = 783.38, bills = due) => ({
  close, budget: '$' + spent + ' / $150', other: '$' + spent, bills,
});
const RULE_PINS = {
  // D57: a single 17.23 Other debit. 941.15 - 25 - 132.77 = 783.38.
  'base_youtube_17.23_due19_debit19': other(),
  // CITATIONS.md:14: the two-day proximity is immaterial. The early debit is before the Budget period.
  early_minus2_debit_17: { close: 941.15 - 25 - 150, budget: '$0 / $150', other: null, bills: due },
  // CITATIONS.md:14: the late debit is inside the Budget period and remains 17.23 in Other.
  late_plus2_debit_21_asOf24: other(),
  // D57: these fixture fields supply no bill identity. The 17.23 debit remains in Other.
  transfer_exclude_totals: other(),
  // A posted debit outside the totals counts in the one Budget pot (3.7): 941.15 - (150 - 17.23) - 25 = 783.38, $17 of $150, Other $17.
  exclude_from_totals_raw: { close: 783.38, budget: '$17 / $150', other: '$17' },
  transfer_payee_TFR_TO_SAVINGS_purchase: other(),
  // D57: the visible debit rounds to 17; sub-cent cash and unused reserve round independently.
  'amount_17.225_halfcent': other(17, 783.39),
  // D57: the amount's string representation does not prove identity.
  'amount_string_17.23': other(),
  // D57: before the second debit arrives, the existing debit already belongs in Other.
  one_debit_asOf21: other(),
  // D57: currency only qualifies the debit for spending, never as evidence of bill identity.
  currency_CAD_upper: other(),
  // D57: 930.38 - 25 - 122 = 783.38. Both obligations stay due.
  'chat_n1_28_n2_24.99_debit28': other(28, 783.38, dueN1N2),
  // D57: 933.39 - 25 - 125.01 = 783.38. Other displays the rounded 24.99.
  'chat_n1_28_n2_24.99_debit24.99': other(25, 783.38, dueN1N2),
  // D57: a transfer-looking description supplies no bill identity for this spending row.
  own_account_transfer_payee_only: other(),
  // D57: correct payer alone is insufficient. The weekly-account debit does not change the packet's Bills close.
  debit_on_paying_account_chequing_b_bill_pays_b: { budget: '$17 / $150', other: '$17', bills: due },
  // D24 (TL-DECISIONS-OPEN.md:25): an ordinary name-only first-cycle debit cannot settle.
  // From Bills cash 941.15, hold the 25 minimum, 150 Budget and the 17.23 outstanding ordinary bill: 748.92.
  equal_other_bill_ordinary_with_rule_that_matches_payee_and_same_day: {
    close: 748.92, bills: { ...due, 'Invented other': { printed: 'Due', bound: [] } },
  },
  // D24: one note naming a different bill proves nothing for this bill; 17.23 in Other.
  note_names_other_bill_payee_youtube: other(),
  // D57: two scheduled cycles confer no history by themselves. The September debit remains 17.23 in Other.
  twocycles_monthly_opening_aug18_debit_sep19: other(),
};

// 3.1-1 (keep uncertainty local), 3.3 decision 1 (Surplus is a planning figure and shows a number), 3.7 (one Budget pot):
// as of Sep 24 the invented pay has not arrived, so it counts 0 and Surplus = 0 - bills - Budget 150 - card minimum 25, estimated.
// Bills: 17.23 in the two late worlds; 22.61 + 22.61 with the two invented music and video bills; 22.61 with the one.
const OVERDUE_PAY = {
  'late_plus2_debit_21_asOf24': { print: '−$192.23', amount: -192.23, bills: 17.23 },
  'late_plus3_debit_22_asOf24': { print: '−$192.23', amount: -192.23, bills: 17.23 },
  'spotify_special_claims_debit_youtube_equal': { print: '−$220.22', amount: -220.22, bills: 45.22 },
  'spotify_owner_confirmed_invented': { print: '−$197.61', amount: -197.61, bills: 22.61 },
};
// The recorded text gives the amount to the cent; the page prints it in whole dollars (Dale, 2026-12-29).
const exactOf = text => Number(text.replace('\u2212', '-').replace(/[+$,]/g, ''));
const figureOf = f => f && [f.amount, f.terms?.income, f.terms?.bills, f.terms?.household, f.terms?.mortgage, f.terms?.credit, f.trust, f.incomeBasis];

async function read(rows, { bills, rules, asOf, windowStart, edit2 }) {
  identity.rules = rules;
  const input = world(rows, { identity, asOf, windowStart, edit(w) {
    w.data.plan.bills = (w.data.plan.bills || []).concat(bills);
    w.payload.accounts[0].balance = Math.round((w.payload.accounts[0].balance + 458.38) * 100) / 100;
    for (const a of w.payload.accounts) a.last_fetch = w.asOf + 'T17:00:00Z';
    if (edit2) edit2(w); } });
  const { data } = Live.fromObservation({ ...input, periods: [] });
  const packet = buildPacket({ data, periods: { monthly: [] }, questionsMarkdown: '', env: {}, now: input.asOf + 'T18:00:00Z' });
  const cur = (packet.forecast?.payPeriodTotals?.periods || []).find(p => p.offset === 0);
  const be = cur && cur.billsEndingBalance;
  const page = await loadStackPage({ data });
  const cards = plain(page.blockHtml('cards')), wf = plain(page.blockHtml('waterfall'));
  const reps = (data.liveOverlay.currentPeriodActuals.representedActuals || []);
  const states = {};
  for (const b of bills) { const m = new RegExp(b.label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ' (Paid|Due) ').exec(cards);
    states[b.label] = { printed: m ? m[1] : null, bound: reps.filter(e => e.id === b.id && e.transactionId != null).map(e => e.date + ':' + e.transactionId) }; }
  return { printed: page.status() === 'rendered' && /Budget spent/.test(cards) && /Surplus after deductions/.test(wf),
    close: be && be.status === 'ok' ? be.amount : (be ? 'withheld:' + String(be.reason || '').slice(0, 60) : null),
    budget: /Budget spent \/ budget (\$[\d,.]+ \/ \$[\d,.]+)/.exec(cards)?.[1] ?? null,
    other: /Other spending (\$[\d,.]+)/.exec(cards)?.[1] ?? null,
    surplus: /Surplus after deductions (\S+)/.exec(wf)?.[1] ?? null, bills: states,
    figure: page.context().recommendation.payPeriodViews.find(v => v.role === 'active')?.stackSummary.surplus };
}
async function sigOf(w) { try { return await ownerConfirmation.withOwnerConfirmation(() => read(w.rows, w.opts)); } catch (e) { return { error: String(e && e.message || e).split('\n')[0].slice(0, 120) }; } }

(async () => {
  const emit = process.argv.indexOf('--emit');
  if (emit > 0) {
    const out = {};
    for (const w of WORLDS) { const { figure, ...printed } = await sigOf(w); out[w.name] = printed; }
    fs.writeFileSync(process.argv[emit + 1], JSON.stringify(out, null, 1) + '\n');
    console.log('emitted', Object.keys(out).length); process.exit(0);
  }
  const dir = path.join(__dirname);
  const pins = { wip45: JSON.parse(fs.readFileSync(path.join(dir, 'sig-wip45.json'), 'utf8')), wip46: JSON.parse(fs.readFileSync(path.join(dir, 'sig-wip46.json'), 'utf8')) };
  let failures = 0, checks = 0;
  const ok = (cond, label, detail = '') => { checks++; if (!cond) failures++; console.log(`  ${cond ? 'PASS' : 'FAIL'}  ${label}${detail !== '' ? ' - ' + detail : ''}`); };
  const J = JSON.stringify;
  for (const w of WORLDS) {
    const base = BASE(w.name), prior = pins[base][w.name], got = await sigOf(w);
    const exp = prior && { ...prior, ...RULE_PINS[w.name] };
    console.log(`${HIGH.has(w.name) ? 'HIGH ' : ''}${w.name} (${Object.hasOwn(RULE_PINS, w.name) ? 'rule-derived' : base})`);
    if (!exp) { ok(false, `${w.name}: a baseline exists`); continue; }
    if (exp.error) { ok(got.error === exp.error, `${w.name}: the observer refuses it as on ${base}`, String(got.error)); continue; }
    ok(got.printed === true && J(got.close) === J(exp.close), `${w.name}: packet Bills close ${J(exp.close)}`, J(got.close));
    ok(got.printed === true && got.budget === exp.budget, `${w.name}: Budget prints ${exp.budget}`, String(got.budget));
    ok(got.printed === true && got.other === exp.other, `${w.name}: Other spending ${exp.other === null ? 'not printed' : exp.other}`, String(got.other));
    ok(got.printed === true && J(got.bills) === J(exp.bills), `${w.name}: bills ${J(exp.bills)}`, J(got.bills));
    const late = OVERDUE_PAY[w.name], surplus = late ? late.print : exp.surplus;
    ok(got.printed === true && (surplus && /\$/.test(surplus) ? got.figure?.amount === exactOf(surplus) && got.surplus === inDollars(exactOf(surplus), true) : got.surplus === surplus), `${w.name}: Surplus is ${surplus}, printed in whole dollars`, got.figure?.amount + ' ' + got.surplus);
    if (late) ok(J(figureOf(got.figure)) === J([late.amount, 0, late.bills, 150, 0, 25, 'estimated', 'verified-only']),
      `${w.name}: Surplus is estimated, overdue pay counted as 0`, J(figureOf(got.figure)));
  }
  // D57: an unrelated grocery debit at the bill amount buys no receipt.
  // Cash 941.15 - 25 - (150 - 17.23) = 783.38; 17.23 remains in Groceries, zero in Other.
  const wrong = await read([DEBIT(17.23, '2026-09-19', 'Invented grocer', { category_name: 'Groceries' })], {
    bills: [billOf('youtube-premium')], rules: [ruleOf('youtube-premium')],
  });
  ok(wrong.printed && wrong.close === 783.38, 'wrong debit: packet close 783.38', String(wrong.close));
  ok(wrong.printed && wrong.budget === '$17 / $150', 'wrong debit: 17.23 remains Budget spending', wrong.budget);
  ok(wrong.printed && wrong.other === null, 'wrong debit: classified debit is not in Other');
  ok(wrong.printed && J(wrong.bills) === J(due), 'wrong debit never pays the bill', J(wrong.bills));
  ok(wrong.printed && wrong.figure?.amount === 807.77 && wrong.surplus === '+$808', 'wrong debit: Surplus 807.77, printed +$808', wrong.surplus);
  console.log(`\n${checks - failures}/${checks} passed`);
  process.exit(failures ? 1 : 0);
})().catch(e => { console.error(e); process.exit(2); });
