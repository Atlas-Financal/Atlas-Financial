'use strict';
/* SWITCH2: shared helpers for the switch guard set (SWITCH-PATH section 4). Not a case: it has no registration.
 *
 * Every guard is an invented-data simulator case. The expected figures are written by hand in the case from the invented
 * inputs; nothing here computes an expectation from Atlas code. A case reads the served page: it builds the document the way
 * production serves it (acceptance harness: raw Lunch Money payload -> scripts/live-plan -> served data), loads the real
 * public/stack-*.js scripts over it with test/lib/budget-page-harness, and reads back what the blocks print.
 *
 * The invented household (acceptance harness): payroll 1,400 biweekly, anchored Fri 2026-10-09, so the pay period holding the
 * as-of of 2026-10-14 is Oct 9 - Oct 22. Budget targets Groceries 300 + Restaurants 100 = 400 a period. No card, no savings
 * pool. Five zero-balance invented cards (test/lib/invented-card-evidence.js) give the Credit deduction a known 0, so a
 * Surplus identity can be read; the cards owe and spend nothing.
 */
const assert = require('node:assert/strict');
const H = require('../acceptance/harness');
const { loadStackPage, stripMarkup } = require('../lib/budget-page-harness');
const { withInventedCards } = require('../lib/invented-card-evidence');

const AS_OF = '2026-10-14';
const CURRENT = '2026-10-09';

const payroll = (date = '2026-10-09') => H.lm({ date, amount: -1400, category: 'Payroll', account: 'chequing-a', payee: 'Invented employer' });

// A bill the ledger recognises by its own category (the power-bill pattern of the existing proofs).
const BILL_IDS = { power: [104, 'Utilities', 'Invented power company'], net: [105, 'Internet', 'Invented net company'] };
function bill(id, amount, day, extra = {}) {
  const [, category] = BILL_IDS[id] || [0, 'Utilities'];
  const catId = (BILL_IDS[id] || [104])[0];
  return { id, label: 'Invented ' + id, payee: (BILL_IDS[id] || [0, 0, 'Invented ' + id + ' company'])[2], amount, frequency: 'monthly', day,
    confidence: 'confirmed', rule: { lunchMoneyItemNames: ['Invented ' + id], lunchMoneyCategoryIds: [{ id: catId, name: category }] }, ...extra };
}
const debit = (id, amount, date, extra = {}) => H.lm({ date, amount, category: BILL_IDS[id][1], account: 'chequing-a', payee: BILL_IDS[id][2], ...extra });

function world({ asOf = AS_OF, bills = [], txs = [], withPayroll = true, edit } = {}) {
  const w = H.baseWorld(asOf);
  w.debts = withInventedCards(w.asOf, []);
  w.bills = bills;
  w.transactions = [...(withPayroll ? [payroll()] : []), ...txs];
  if (edit) edit(w);
  return w;
}

async function serve(w) {
  H.resetCaptures();
  const { data, packet, error } = H.dataOf(w);
  assert.equal(error, null, 'the invented observation is accepted');
  const page = await loadStackPage({ data });
  assert.equal(page.status(), 'rendered', 'the Stack page renders the invented household');
  return { page, data, packet };
}

// "$1,234.50", "+$910", "-$20" or "\u2212$20" -> number; "\u2014" (a dash) or no figure -> null.
function money(token) {
  if (token == null) return null;
  const t = String(token).trim();
  if (/^\u2014$|^to confirm$/i.test(t)) return null;
  const m = /^([+\u2212-]?)\$([\d,]+(?:\.\d+)?)$/.exec(t);
  if (!m) return NaN;
  const n = Number(m[2].replace(/,/g, ''));
  return Math.round((m[1] === '-' || m[1] === '\u2212' ? -n : n) * 100) / 100;
}

const text = html => stripMarkup(html);

// The waterfall's printed equation for the selected period: every word is what the page prints.
function waterfallRows(page, key) {
  if (key) assert.equal(page.selectPeriod(key), key, 'the period chip ' + key + ' is offered and pressed');
  const t = text(page.blockHtml('waterfall'));
  const grab = re => { const m = re.exec(t); return m ? m[1] : undefined; };
  return {
    text: t,
    income: grab(/Total income (\S+)/), bills: grab(/Bills (\S+)/), budget: grab(/Budget (\S+)/),
    mortgage: grab(/Mortgage (\S+)/), credit: grab(/Credit (\S+)/), surplus: grab(/(?:Surplus|Deficit) after deductions (\S+)/),
  };
}

// The chips: { 'YYYY-MM-DD': printed text }, read from the timeline block in the order the page prints them.
function chips(page) {
  const out = {};
  const html = page.blockHtml('timeline');
  const re = /data-stack-period="(\d{4}-\d{2}-\d{2})"[\s\S]*?data-stack-chip-amount[^>]*>([^<]*)</g;
  let m;
  while ((m = re.exec(html))) out[m[1]] = m[2].trim();
  return out;
}

// The vocabulary of the served Stack page for the invented household (labels the page prints around figures). TL ruling 2026-12-18: the
// standard is the page the owner walks, and the candidate is pinned at WIP-31, so this is the pinned page's own vocabulary, frozen as it is
// (checked against WIP-31 in REPORT-SWITCH2f). A new word on the page fails the case until a person adds it here.
// #2806 line 12 (word list approved December 30, 2026): "Unknown payment" stands where "Transaction" and "Unassigned cash debit" stood.
const ALLOWED_WORDS = new Set(('a account after amanda\u2019s amazon aug back bank bills budget cash credit d dale\u2019s dec deductions eating '
  + 'due emerald groceries heloc income jul mastercard mortgage nov now oct other out paid pay payment period power reading salary sep spending '
  + 'spent surplus this total travel triangle transfer unknown').split(' '));

const cents = n => Math.round(n * 100);

module.exports = { ALLOWED_WORDS, assert, H, AS_OF, CURRENT, payroll, bill, debit, world, serve, money, text, waterfallRows, chips, cents,
  loadStackPage, stripMarkup, withInventedCards };
