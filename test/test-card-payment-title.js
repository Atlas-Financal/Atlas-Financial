'use strict';
/* Card-side payment credits are titled "Payment - thank you" wherever a card's rows are listed (owner decision, Dale,
 * 2026-11-29: every card, every place). Display only.
 *
 * Before: the observer keeps no name on a non-spend row (scripts/provider-observe.js, the redaction of displayedPayee /
 * originalMerchant / displayedNote), so Forecast's card publication (public/forecast-card-period.js) publishes such a row
 * under its generic "Card transaction" payee, and both card renderers printed that. Forecast's publication is unchanged here:
 * which rows are payments, every amount and every total stay Forecast's. Only the two renderers title a row Forecast already
 * published as a payment on a card:
 *   - the Stack Credit sheet (public/stack-credit.js, transactions[].payment === true), and
 *   - the Budget page's Credit cards strip (public/budget-card-movements.js, a non-HELOC card's kind === 'payment').
 * The title is the one constant DisplayName.CARD_PAYMENT_TITLE (public/display-name.js).
 *
 * The whole path, no stub, on two cards (Travel and Emerald): invented provider payload -> the real observer
 * (Live.fromObservation) -> Forecast.recommend / Forecast.cardPeriodMovements -> each renderer. The proof that nothing else
 * moved is independent of the new code: the same publication rendered by the same renderer without the display constant (the
 * previous output) differs from the new output in exactly the title of each payment row, so every printed amount, subtitle
 * and other row is byte-for-byte what it was.
 *
 * Invented data and amounts only.  `node test/test-card-payment-title.js`
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const F = require('../public/forecast');
const Live = require('../scripts/live-plan');
const DisplayName = require('../public/display-name');
const BudgetCardMovements = require('../public/budget-card-movements');
const { world } = require('./fixtures/card-coverage-aggregate-world');

const ROOT = path.join(__dirname, '..');
const read = rel => fs.readFileSync(path.join(ROOT, rel), 'utf8');
let checks = 0;
const ok = (cond, label, detail = '') => { assert.ok(cond, label + (detail ? ' - ' + detail : '')); checks++; console.log('  PASS  ' + label); };

const TITLE = 'Payment - thank you';
const OLD = 'Card transaction';
const SUBTITLE = 'Card-side receipt · Excluded from Paid back';

// --- Invented world: one card purchase, one interest charge, and the issuer's receipt paired with a Bills "TFR-TO C/C" debit.
const transfer = { category_name: 'Transfer' };
const purchase = ['card', 80, null, 'purchase'];
const interest = ['card', 9, null, 'purchase', { payee: 'INTEREST CHARGES', category_name: 'Interest' }];
const receipt = ['card', -105, null, 'credit', { payee: 'PAYMENT - THANK YOU', original_name: 'PAYMENT - THANK YOU', ...transfer }];
const payerDebit = ['bills', 105, null, 'cash', { payee: 'AB123 TFR-TO C/C', original_name: 'AB123 TFR-TO C/C', ...transfer }];
const synced = x => { x.payload.accounts[3].last_fetch = x.asOf + 'T17:00:00Z'; x.payload.accounts[3].plaid_last_successful_update = x.asOf + 'T17:00:00Z'; };
function observe(card) {
  const x = world([purchase, interest, receipt, payerDebit], { edit: synced, ...(card === 'travelvisa' ? {} : { card }) });
  const o = Live.fromObservation(x);
  const ov = o.data.liveOverlay;
  const advice = F.recommend(o.data.plan, x.asOf, { debts: o.data.debts, currentPeriodActuals: ov.currentPeriodActuals,
    cardPeriodBalanceEvidence: ov.cardPeriodBalanceEvidence, cardLiveOverlay: { applied: true, overlays: ov.overlays } });
  const view = advice.payPeriodViews.find(p => p.role === 'active');
  const pub = F.cardPeriodMovements(o.data.plan, o.data.debts, x.asOf, { start: view.start, end: view.end },
    { currentPeriodActuals: ov.currentPeriodActuals, cardPeriodBalanceEvidence: ov.cardPeriodBalanceEvidence,
      liveOverlay: { ...ov, applied: true } });
  return { x, ov, view, pub };
}

// --- The Stack Credit sheet, loaded as the page loads it (stack-shell.js, then stack-credit.js), with and without the
// display constant (display-name.js is loaded before stack-credit.js in public/index.html).
function stackCredit(withDisplayName) {
  const ctx = { console, URLSearchParams, Intl, Map, WeakMap, Number, String, Object, Array, JSON, Math, Date,
    location: { search: '?view=classic' }, document: { addEventListener: () => {}, getElementById: () => null } };
  ctx.window = ctx;
  vm.createContext(ctx);
  if (withDisplayName) vm.runInContext(read('public/display-name.js'), ctx);
  vm.runInContext(read('public/stack-shell.js'), ctx);
  vm.runInContext(read('public/stack-credit.js'), ctx);
  return ctx.StackCredit;
}
const NEW_STACK = stackCredit(true), OLD_STACK = stackCredit(false);
const esc = v => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const h = { esc, money: v => '$' + Number(v).toFixed(0), txMoney: v => (v < 0 ? '−' : '') + '$' + Math.abs(v).toFixed(2),
  date: v => String(v), head: (a, b) => `<h3>${esc(a)} ${esc(b)}</h3>` };
const items = html => (html.match(/<li[^>]*>[\s\S]*?<\/li>/g) || []);
const titleOf = li => { const m = li.match(/<span class="stack-sheet-txl">(?:<span class="stack-sheet-txp"[^>]*><\/span>)?([^<]*)/); return m ? m[1] : null; };

// --- The Budget page's Credit cards strip: the module as Node loads it (with display-name.js), and the same file in a bare
// context without it (the previous output).
function oldBudgetStrip() {
  const ctx = { console };
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  vm.runInContext(read('public/budget-card-movements.js'), ctx);
  return ctx.BudgetCardMovements;
}
const OLD_STRIP = oldBudgetStrip();
const fmt = { money: v => '$' + v.toFixed(2), date: v => v };
const rowsOf = html => (html.match(/<div class="card-movement-row"[\s\S]*?<\/div>/g) || []);

console.log('0. One constant');
ok(DisplayName.CARD_PAYMENT_TITLE === TITLE, 'DisplayName.CARD_PAYMENT_TITLE is exactly "Payment - thank you"');
{
  const index = read('public/index.html');
  const at = src => index.indexOf(`<script src="/${src}"></script>`);
  ok(at('display-name.js') > -1 && at('display-name.js') < at('budget-card-movements.js') && at('display-name.js') < at('stack-credit.js'),
    'the page loads display-name.js before both card renderers');
}

for (const [card, name] of [['travelvisa', 'Travel'], ['tdcc', 'Emerald']]) {
  const { view, pub } = observe(card);
  console.log(`\n1. ${name}: Forecast's publication is unchanged (the receipt is a payment under the generic payee)`);
  const line = view.stackSummary.credit.lines.find(l => l.id === card);
  ok(line && Array.isArray(line.transactions), `${name}: the Credit line is published`);
  const pay = line.transactions.filter(t => t.payment === true);
  ok(pay.length === 1 && pay[0].kind === 'payment' && pay[0].name === OLD && pay[0].amount === -105,
    `${name}: exactly one published payment row, still named "${OLD}" by Forecast`, JSON.stringify(line.transactions));
  const pubCard = pub.cards.find(c => c.id === card);
  const pubPay = pubCard.posted.filter(t => t.kind === 'payment');
  ok(pubPay.length === 1 && pubPay[0].payee === OLD, `${name}: the Budget publication's payment row keeps payee "${OLD}"`);

  console.log(`2. ${name}: the Stack Credit sheet`);
  const lineBefore = JSON.stringify(line);
  const now = NEW_STACK.sheetHtml(line, h, view), before = OLD_STACK.sheetHtml(line, h, view);
  ok(JSON.stringify(line) === lineBefore, `${name}: rendering writes nothing back to the published line`);
  const liNow = items(now), liBefore = items(before);
  const payLi = liNow.filter(li => li.includes('class="is-pay'));
  ok(payLi.length === 1 && titleOf(payLi[0]) === TITLE, `${name}: the payment row is titled "${TITLE}"`, payLi.join(' | '));
  ok(payLi[0].includes(`<small>${SUBTITLE}</small>`), `${name}: its subtitle is unchanged: "${SUBTITLE}"`);
  ok(liBefore.filter(li => li.includes('class="is-pay')).map(titleOf).join() === OLD, `${name}: before, the same row printed "${OLD}"`);
  // The interest charge is also published under the generic payee (the observer keeps no name on it either); it is not a
  // payment, so it keeps exactly what Forecast published.
  ok(liNow.map(titleOf).join('|') === ['Invented grocer', OLD, TITLE].join('|'),
    `${name}: ordinary card rows keep their published names (purchase, and the interest charge's generic one)`, liNow.map(titleOf).join('|'));
  ok(liNow.length === liBefore.length && liNow.every((li, i) => li === (li.includes('class="is-pay')
    ? liBefore[i].replace(`stack-sheet-txl">${OLD}<br>`, `stack-sheet-txl">${TITLE}<br>`) : liBefore[i]))
    && now.replace(/<li[\s\S]*<\/li>/, '') === before.replace(/<li[\s\S]*<\/li>/, ''),
    `${name}: the sheet differs from before only in that one title: every amount, subtitle, figure and other row is unchanged`);

  console.log(`3. ${name}: the Budget page Credit cards strip`);
  const pubBefore = JSON.stringify(pub);
  const stripNow = BudgetCardMovements.html(pub, fmt), stripBefore = OLD_STRIP.html(pub, fmt);
  ok(JSON.stringify(pub) === pubBefore, `${name}: rendering writes nothing back to the publication`);
  const panelOf = html => html.split('<section class="card-movement-panel"').find(p => p.includes(`data-budget-card-panel="${card}"`)) || '';
  const payRows = rowsOf(panelOf(stripNow)).filter(r => r.includes('data-card-movement-kind="payment"'));
  ok(payRows.length === 1 && payRows[0].includes(`<b>${TITLE}</b>`), `${name}: the payment row is titled "${TITLE}"`, payRows.join(' | '));
  const beforeRows = rowsOf(panelOf(stripBefore)), nowRows = rowsOf(panelOf(stripNow));
  ok(beforeRows.filter(r => r.includes('data-card-movement-kind="payment"')).every(r => r.includes(`<b>${OLD}</b>`)),
    `${name}: before, the same row printed "${OLD}"`);
  ok(nowRows.some(r => r.includes('<b>Invented grocer</b>')) && nowRows.filter(r => !r.includes('data-card-movement-kind="payment"')).every(r => !r.includes(TITLE)),
    `${name}: ordinary card rows keep their published names`);
  const swap = r => r.includes('data-card-movement-kind="payment"') ? r.replace(`<b>${OLD}</b>`, `<b>${TITLE}</b>`) : r;
  ok(stripNow === rowsOf(stripBefore).reduce((html, r) => html.replace(r, swap(r)), stripBefore),
    `${name}: the strip differs from before only in that one title: every amount, figure and other row is unchanged`);
}

console.log('\n4. Every published payment row on a card, and nothing else (hand-written publications)');
{
  const line = { id: 'cashback', label: 'Cash Back', paid: { amount: 50, trust: 'calculated' }, spent: { amount: 20, trust: 'calculated' },
    minimum: { amount: 10, trust: 'calculated' }, paidBack: { amount: 50, trust: 'calculated' }, target: { amount: 20, trust: 'calculated' },
    transactions: [
      { date: '2031-03-02', name: 'Invented shop', amount: 20, kind: 'charge', payment: false, pending: false },
      { date: '2031-03-03', name: 'Invented named payment', amount: -30, kind: 'payment', payment: true, pending: false },
      { date: '2031-03-04', name: OLD, amount: -20, kind: 'payment', payment: true, pending: true },
      { date: '2031-03-05', name: OLD, amount: -7, kind: 'credit-unconfirmed', payment: false, pending: false }] };
  const li = items(NEW_STACK.sheetHtml(line, h, null));
  ok(titleOf(li[0]) === 'Invented shop', 'a charge keeps its name');
  ok(titleOf(li[1]) === TITLE && li[1].includes(`<small>${SUBTITLE}</small>`), 'a payment with a ledger name is titled too; subtitle unchanged');
  ok(titleOf(li[2]) === TITLE && li[2].includes('<small>Card-side entry · Excluded from Paid back</small>'),
    'a pending payment is titled too; its subtitle unchanged');
  ok(titleOf(li[3]) === OLD, 'a credit Forecast did not publish as a payment is not renamed (the renderer infers nothing)');
}
{
  const { pub } = observe('travelvisa');
  const helocPub = JSON.parse(JSON.stringify(pub));
  const travel = helocPub.cards.find(c => c.id === 'travelvisa');
  travel.id = 'heloc'; travel.label = 'HELOC';
  const html = BudgetCardMovements.html(helocPub, fmt);
  ok(html.includes(`<b>${OLD}</b>`) && !html.includes(TITLE), 'the HELOC (not a card) keeps its published payee');
}

console.log(`\n${checks} checks passed`);
