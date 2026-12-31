'use strict';
/* The assistant packet states what the Stack page prints on its Credit and Savings cards: the same amount, dash or zero.
 * `node test/test-assistant-packet-states-page-figures.js`
 *
 * Two assistants read the packet each morning to check the page. The Credit row prints Forecast's one pair (creditRow) and the
 * Savings row and sheet print itemFunding.funded; the packet had its own rule for both, so it could state charges, a zero, a null
 * or a net share the page does not print. Each world renders the real cards and builds the real packet from the same publication
 * (one Forecast, one edit), and both are compared with a figure worked by hand. Invented data only; the accounts carry bank sync
 * evidence. Credit worlds edit one line's published facts and let Forecast's own rule build the row pair from them.
 */
const assert = require('node:assert/strict');
const Forecast = require('../public/forecast');
const CardPeriod = require('../public/forecast-card-period');
const Packet = require('../scripts/assistant-packet');
const Memory = require('../scripts/server-observation-memory');
const H = require('./acceptance/harness');
const { loadStackPage } = require('./lib/budget-page-harness');
const { walk } = require('./lib/served-visibility');
const { build } = require('./ledger-simulator/habits');
const { providerId, date } = require('./ledger-simulator/household');
const { update, cardPurchase } = require('./ledger-simulator/savings-item-remaining-fixture');

let checks = 0;
const failures = [];
const same = (actual, expected, label) => {
  checks++;
  try { assert.deepEqual(actual, expected); } catch {
    failures.push(label);
    console.log('  FAIL  ' + label + ': ' + JSON.stringify(actual) + ', expected ' + JSON.stringify(expected));
  }
};
const DASH = '\u2014';
// What the page printed, against the packet's number: a dash is null, whole dollars are the packet rounded, cents are exact.
const states = (printed, value) => (printed === DASH ? value === null : Number.isFinite(value)
  && Number(printed.replace(/[$,]/g, '')) === (printed.includes('.') ? value : Math.round(value)));
const current = advice => advice.payPeriodViews.find(view => view.timelineRole === 'current');

// The page and the packet on one publication: both call this Forecast, whose result carries the same edit.
async function world(data, edit = () => {}, periods = null) {
  const original = Forecast.recommend, seen = [];
  Forecast.recommend = (...args) => {
    const advice = original.apply(Forecast, args);
    edit(current(advice).stackSummary);
    seen.push(JSON.stringify([current(advice).stackSummary.credit, current(advice).stackSummary.savings]));
    return advice;
  };
  try {
    const page = await loadStackPage({ data: structuredClone(data), periods, Forecast });
    assert.equal(page.status(), 'rendered');
    const packet = Packet.buildPacket({ data: structuredClone(data), periods, env: {}, questionsMarkdown: '' });
    assert.ok(seen.length >= 2 && seen.every(text => text === seen[0]), 'the page and the packet read the same publication');
    return { page, packet };
  } finally { Forecast.recommend = original; }
}

// ---- Credit ----
const fact = (amount, trust = amount === null ? 'unavailable' : 'calculated', reasons = []) => ({ amount, trust, reasons });
const none = fact(null);
const FACTS = { spent: none, currentPurchaseRepayment: none, paidBack: none, minimum: none, target: none, displaySpent: undefined,
  displayRepayment: undefined, confirmedPaymentTotal: undefined, paymentAboveSpending: undefined, postedPaymentSent: undefined,
  minimumSettledBeforePeriod: undefined, activityObservedAt: undefined, noFeed: undefined };
function setLine(id, facts) {
  return summary => {
    const lines = summary.credit.lines.map(line => {
      if (line.id !== id) return line;
      const next = { ...line, ...FACTS, ...facts };
      delete next.creditDisplay;
      const keys = CardPeriod.creditDisplayKeys(next);
      return keys ? { ...next, creditDisplay: keys } : next;
    });
    summary.credit = CardPeriod.publishCreditRows({ ...summary.credit, lines });
    if (facts.creditRow) summary.credit.lines.find(line => line.id === id).creditRow = facts.creditRow;
  };
}
function creditRow(page, id) {
  const html = page.blockHtml('credit').split(`data-stack-sheet="card:${id}"`)[1].split('</li>')[0].split('stack-credit-fig ')[1];
  const [paid, total] = walk('<span class="' + html).text.split('/').map(side => side.replace(/[\s|]/g, ''));
  return { paid, total };
}
// [world, card, facts, paid, total, packet trust word, packet newChargesUnavailable]
const HELD = { cardActivityHold: true, cardActivityAsOf: '2026-08-17' };
const CREDIT = [
  ['charges known, none repaid', 'cashback', { spent: fact(114.2) }, 0, 114.2, 'unavailable', false],
  ['charges known, part repaid', 'cashback', { spent: fact(114.2), currentPurchaseRepayment: fact(40) }, 40, 114.2, 'calculated', false],
  ['charges unknown, repaid known', 'cashback', { currentPurchaseRepayment: fact(20) }, 20, 0, 'calculated', true],
  ['charges on an unknown trust', 'cashback', { spent: fact(70, 'unknown') }, 0, 70, 'unavailable', true],
  ['nothing known', 'cashback', {}, 0, 0, 'unavailable', true],
  ['published zero', 'cashback', { spent: fact(0), currentPurchaseRepayment: fact(0) }, 0, 0, 'calculated', false],
  ['credit-ignored zero', 'cashback', { displaySpent: fact(0, 'estimated') }, 0, 0, 'unavailable', false],
  ['displaySpent where spent is withheld', 'cashback', { displaySpent: fact(271), minimum: fact(60) }, 0, 271, 'unavailable', false],
  ['minimum above the charges', 'cashback', { spent: fact(30), minimum: fact(60), currentPurchaseRepayment: fact(10) }, 10, 60, 'calculated', false],
  ['paid-off display', 'cashback', { spent: fact(55), displayRepayment: fact(55, 'estimated') }, 55, 55, 'estimated', false],
  ['confirmed payment total', 'cashback', { spent: fact(100), confirmedPaymentTotal: fact(150) }, 150, 100, 'calculated', false],
  ['payment above spending', 'cashback', { spent: fact(100), currentPurchaseRepayment: fact(100), paymentAboveSpending: fact(130.25) }, 130.25, 100, 'calculated', false],
  ['posted payment where the repayment is withheld', 'cashback', { paidBack: fact(105), minimum: fact(25) }, 105, 25, 'calculated', true],
  ['payment noted by amount', 'cashback', { spent: fact(50), paidBack: fact(80, 'estimated', ['card-payment-by-amount']) }, 50, 50, 'estimated', false],
  ['placeholder zero', 'cashback', { spent: fact(90), currentPurchaseRepayment: fact(0, 'estimated', ['paying-account-not-observed']) }, 0, 90, 'estimated', false],
  ['held card, dated figures', 'cashback', { ...HELD, spent: fact(80, 'estimated'), currentPurchaseRepayment: fact(25, 'estimated') }, 25, 80, 'estimated', true],
  ['held card, nothing known', 'cashback', HELD, 0, 0, 'unavailable', true],
  ['HELOC over its minimum', 'heloc', { paidBack: fact(45), minimum: fact(62.5), target: fact(300) }, 45, 62.5, 'calculated', false],
  ['a pair Forecast withholds', 'cashback', { ...HELD, creditRow: { paid: null, total: null, held: true, exact: false } }, null, null, 'unavailable', true],
];
async function credit() {
  const { data } = require('./fixtures/figures-inputs/stack-card-summary.json');
  assert.ok(data.liveOverlay.overlays.some(row => row.locator === 'debts:cashback' && row.evidenceDate === '2026-08-20'), 'bank sync evidence');
  for (const [name, id, facts, paid, total, trust, unavailable] of CREDIT) {
    const { page, packet } = await world(data, setLine(id, facts));
    const lines = packet.current.creditRepayments.lines;
    const shown = creditRow(page, id), line = lines.find(row => row.id === id);
    same([line.paidBack, line.target], [paid, total], name + ': packet pair, by hand');
    same([states(shown.paid, paid), states(shown.total, total)], [true, true], name + ': page prints ' + shown.paid + ' / ' + shown.total);
    same([line.paidBackTrust, line.newChargesUnavailable], [trust, unavailable], name + ': what backs it');
    same([line.status ?? null, line.retainedAsOf ?? null], facts.cardActivityHold ? ['to-confirm', '2026-08-17'] : [null, null], name + ': hold words');
    // Every other card on the same page, untouched by the edit.
    same(lines.filter(row => { const p = creditRow(page, row.id); return !(states(p.paid, row.paidBack) && states(p.total, row.target)); })
      .map(row => row.id), [], name + ': every row as printed');
    const allowed = ['id', 'label', 'paidBack', 'paidBackTrust', 'paidBackIncludesPending', 'target', 'newChargesUnavailable',
      'status', 'confirmedPaymentSent', 'retainedAsOf'];
    same(lines.flatMap(row => Object.keys(row)).filter(key => !allowed.includes(key)), [], name + ': no new field');
  }
}

// ---- Savings ----
const terms = (page, key) => new Map([...page.sandbox.StackSheet.html(page.context(), 'savings:' + key)
  .matchAll(/<dt[^>]*>([^<]+)<\/dt><dd[^>]*>([\s\S]*?)<\/dd>/g)].map(([, label, cell]) => [label, walk(cell).text]));
const rowText = (page, key) => walk((page.blockHtml('cards').match(new RegExp('<li[^>]*data-stack-sheet="savings:' + key + '"[\\s\\S]*?</li>')) || [''])[0]).text;
const item = (packet, key) => packet.forecast.savingsItems.items.find(row => row.id === key);
const LOOM = 'commitment:loom', KITE = 'commitment:kite', GROUP = 'group:invented-project';
const detailOf = (summary, key) => summary.savings.details.find(row => row.key === key);

function savingsRow(name, { page, packet }, key, { funded, remaining, goal }) {
  const row = item(packet, key), sheet = terms(page, key), card = rowText(page, key);
  same([row.fundedAmount, row.remaining.amount, row.fundingBasis?.plannedCost ?? null], [funded, remaining, goal], name + ': packet row, by hand');
  same([states(sheet.get('Funded'), row.fundedAmount), states(sheet.get('Remaining'), row.remaining.amount)], [true, true],
    name + ': sheet prints Funded ' + sheet.get('Funded') + ', Remaining ' + sheet.get('Remaining'));
  if (row.fundingBasis) same(states(sheet.get('Goal'), row.fundingBasis.plannedCost), true, name + ': sheet prints Goal ' + sheet.get('Goal'));
  // The card row prints "$funded of $goal" unless it carries a badge or a dash.
  const pair = card.match(/\| (\$[\d.,]+) \| of (\$[\d.,]+)/);
  if (pair) same([states(pair[1], row.fundedAmount), !row.fundingBasis || states(pair[2], row.fundingBasis.plannedCost)], [true, true], name + ': card row ' + card);
  if (row.fundedAmount !== null && row.remaining.amount !== null && row.spent.status === 'known' && !key.startsWith('group:')) {
    same(Math.max(0, Math.round((row.fundedAmount - row.spent.amount) * 100) / 100), row.remaining.amount, name + ': Funded less Spent is Remaining in one row');
  }
  return card;
}
// One purchase paid from Savings itself, carrying one goal's tag (as in savings-group-open-goal-remaining.js).
function taggedDebit(cents, tag) {
  const event = build(37, 'savings-card', 1), ids = new Set(event.purchases[0].ids);
  for (const row of event.rows) if (ids.has(row.id)) Object.assign(row, { key: 'pool', cents, tags: [tag] });
  event.entries = event.entries.map(entry => (ids.has(entry.id) ? { ...entry, key: 'pool', cents } : entry));
  event.purchases = event.purchases.map(row => ({ ...row, key: 'pool', versions: row.versions.map(v => ({ ...v, cents })) }));
  return event;
}
const grouped = (day, balance) => input => {
  const plan = input.data.plan, pool = input.payload.plaid_accounts.find(row => row.id === providerId('pool'));
  plan.groups = [{ id: 'invented-project', label: 'Invented project' }];
  for (const goal of plan.commitments) if (goal.id === 'kite' || goal.id === 'loom') goal.group = 'invented-project';
  pool.balance = balance.toFixed(2);
  for (const row of plan.savingsPoolObservation.accounts) row.value = row.accountId === 'savings' ? balance : 0;
  plan.savingsPoolObservation.asOf = date(day);
  for (const key of ['balance_last_update', 'last_update', 'balance_as_of']) if (pool[key] !== undefined) pool[key] = date(day) + 'T12:00:00Z';
};
async function savings() {
  const day = n => update(Memory.create(), cardPurchase(), n, 29000);
  // Pot 290.00; kite, due first, takes 251.85.
  savingsRow('net equals gross', await world(await day(0)), LOOM, { funded: 38.15, remaining: 38.15, goal: 251.85 });
  const spent = await day(1); // 28.99 of the pot is spent on loom: share 9.16, Funded 9.16 + 28.99
  const below = await world(spent);
  const card = savingsRow('net below gross', below, LOOM, { funded: 38.15, remaining: 9.16, goal: 251.85 });
  same(/\$38\.15 \| of \$251\.85/.test(card), true, 'net below gross: the card row itself prints the pair');
  savingsRow('net absent', await world(spent, s => { delete detailOf(s, LOOM).itemFunding.fundedNet; }), LOOM, { funded: 38.15, remaining: 9.16, goal: 251.85 });
  savingsRow('Funded withheld beside a known net', await world(spent, s => {
    Object.assign(detailOf(s, LOOM).itemFunding, { funded: { amount: null, trust: 'unknown' }, remaining: { amount: null, trust: 'unknown' } });
  }), LOOM, { funded: null, remaining: null, goal: 251.85 });

  // Next period on the page publishes funded only; the packet keeps to the current period's row.
  const next = below.page.context().recommendation.payPeriodViews.find(view => view.timelineRole === 'next');
  const nextDetail = (next.stackSummary.savings.rowDetails || []).find(row => row.key === LOOM);
  same(Object.keys(nextDetail.itemFunding), ['funded'], 'next period: Forecast publishes funded only');
  below.page.selectPeriod(next.start);
  const nextCard = (rowText(below.page, LOOM) || walk(below.page.blockHtml('cards')).text).match(/Invented loom \| Due [A-Z][a-z]{2} \d{1,2}, 2026 \| (\$[\d.,]+) \| of/);
  same(!!nextCard && states(nextCard[1], nextDetail.itemFunding.funded.amount), true, 'next period: the card prints that figure');
  same(item(below.packet, LOOM).fundedAmount, 38.15, 'next period selected: the packet still states the current row');

  // Kite finished on day 12. The packet follows whichever Funded the sheet prints and carries the Completed fact.
  const done = await world(await day(13));
  same([/Completed/.test(rowText(done.page, KITE)), item(done.packet, KITE).completed], [true, { trust: 'calculated' }], 'completed: the badge and the fact');
  same(states(terms(done.page, KITE).get('Funded'), item(done.packet, KITE).fundedAmount), true, 'completed: Funded ' + terms(done.page, KITE).get('Funded'));

  // A group whose finished member left the Goal: loom alone, 1.00 spent, pot 261.01. Share 250.85, Funded 251.85.
  savingsRow('group with a finished member', await world(await update(Memory.create(), taggedDebit(100, 72102), 14, 29000, 120, grouped(13, 261.01))),
    GROUP, { funded: 251.85, remaining: 250.85, goal: 251.85 });

  // A yearly bill of 120 with 60 tagged and 50 in the pot: share 50, printed 110. Its tally stays on the sheet (#1798).
  const w = H.baseWorld();
  w.savingsPool = {};
  w.accounts.find(row => row.id === 'savings').value = 50;
  w.commitments = [{ id: 'gift', label: 'Invented gift', date: '2026-12-10', amount: 600, confidence: 'confirmed', sinkingFund: true }];
  w.tags = [{ id: 7721, name: 'Invented pot tag' }];
  w.bills = [...w.bills, { id: 'annual', label: 'Invented annual premium', amount: 120, frequency: 'yearly', month: 10, day: 25,
    firstDue: '2026-10-25', payingAccount: 'chequing-a', jointCash: false, confidence: 'confirmed' }];
  w.links = [{ tagId: 7721, goalRef: { kind: 'yearly-bill', id: 'annual' }, occurrenceDate: '2026-10-25', effectiveFrom: '2026-09-01', effectiveThrough: '2026-12-31' }];
  w.transactions = [H.lm({ date: '2026-10-09', amount: -1400, category: 'Payroll', account: 'chequing-a' }),
    H.lm({ date: '2026-10-12', amount: 60, category: 'Shopping', account: 'savings', payee: 'Invented store', tagIds: [7721] })];
  const { data, error } = H.dataOf(w);
  assert.ifError(error);
  const bill = await world(data), key = 'yearly-bill:annual', row = item(bill.packet, key);
  same([row.fundedAmount, terms(bill.page, key).get('Funded')], [110, '$110'], 'yearly bill: Funded as printed');
  same([row.spent, row.remaining, row.fundingBasis], [{ status: 'unpublished', amount: null }, { status: 'unpublished', amount: null, trust: null }, null],
    'yearly bill: the sheet-only tally stays off the packet');
  same([...new Set([...below.packet.forecast.savingsItems.items, ...bill.packet.forecast.savingsItems.items].flatMap(Object.keys))],
    ['id', 'label', 'fundedAmount', 'fundedTrust', 'fundingBasis', 'spent', 'remaining', 'completed'], 'Savings rows: no new field');
}

(async () => {
  await credit();
  await savings();
  console.log(`${checks} checks, ${failures.length} failed`);
  if (failures.length) process.exitCode = 1;
  else console.log('PASS the assistant packet states the Credit and Savings figures the page prints');
})().catch(error => { console.error(error); process.exitCode = 1; });
