'use strict';
// What the record of a finished pay period keeps beside its figures (`closeDetails`, closing records only): who earned what, the
// Credit line, what each card was used for and paid back, the Savings balance and the Budget target, as they stood at the close.
//
// Forecast published every one of them; nothing is worked out here. Pay, the Credit line and the cards come from the reading that
// closes the period. The Savings balance and the Budget target are published only while a period is open, so they come from its last
// open reading (openReading, kept with the last good picture), and only where the closing reading shows nothing moved since.
// What was not known is kept as unknown with one fixed word saying why. It never stops a close from being saved.
//
// A figure is { amount, trust } or { amount: null, reason }. The shape is closed: any other key, word or value is refused.
const crypto = require('node:crypto');
const Forecast = require('../public/forecast');

const VERSION = 1;
const REASONS = Object.freeze([
  'not-published', // Forecast published no such figure for the period
  'pay-not-seen', // planned pay the bank had not shown by the close
  'no-open-reading', // no reading from while the period was open was kept
  'reading-not-proved', // something moved after that reading, or it cannot be ruled out
  'not-a-spend-card', // the line of credit: nothing is bought on it
]);
const TRUST = ['calculated', 'estimated'];
const PAY = Object.freeze({ main: 'dale', second: 'amanda', other: 'other' });
const isDay = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value);
const finite = value => typeof value === 'number' && Number.isFinite(value);
const keysOf = value => (value && typeof value === 'object' && !Array.isArray(value) ? Object.keys(value).sort().join(',') : null);
const mark = value => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 16);
const unknown = reason => ({ amount: null, reason });
// To the cent, without the binary tail a sum can carry.
const figure = (amount, trust, reason = 'not-published') => (finite(amount) && TRUST.includes(trust)
  ? { amount: Math.round(amount * 100) / 100, trust } : unknown(reason));

// ------------------------------------------------------------------ while the period is open
// Posted rows of one savings account up to a day, as one mark: a later reading with the same mark has the same rows.
const movesOf = (data, period, account, through) => mark((data.liveOverlay?.currentPeriodActuals?.transactions || [])
  .filter(row => row?.atlasAccountId === account && row.savingsPostingEvidence !== 'pending' && row.date >= period.start && row.date <= through)
  .map(row => [row.date, row.amount]).sort((a, b) => (a[0] === b[0] ? a[1] - b[1] : a[0] < b[0] ? -1 : 1)));
const planMark = data => mark((data.plan?.budget?.categories || [])
  .map(row => [row.id, row.plannedPayday ?? null, row.plannedWeekly ?? null, row.monthly ?? null, row.planned ?? null]));

// Three figures of the open period as the page prints them after this reading, for the close to come. Null when the reading is not of
// the period it is dated in (payday morning, before the bank's own date moves on). A figure this reading does not have is left out.
// Never throws: a refresh does not wait on it.
function openReading(data, advice) { try { return readingOf(data, advice); } catch (_) { return null; } }
function readingOf(data, advice) {
  const view = (advice?.payPeriodViews || []).find(row => row.role === 'active' && !row.capturedClose), asOf = Forecast.budgetAsOf(data);
  if (!view || !isDay(asOf) || asOf < view.start || asOf > view.end) return null;
  const { start, end } = view, summary = view.stackSummary || {}, at = data.liveOverlay?.fetchedAt || null;
  const stock = advice.savingsFunding?.stock?.reportedStock, target = view.budgetProgress?.household?.planned;
  const balance = (summary.savingsAtBalance || summary.savings)?.totals?.balance, days = stock?.balanceDates || [];
  const accounts = days.map(({ accountId, date }) => [accountId, date, movesOf(data, { start, end }, accountId, date)]);
  const out = { start, end };
  if (finite(balance) && days.length && days.every(row => isDay(row.date) && row.date <= end)) {
    out.savings = { amount: balance, trust: stock.freshness === 'current' ? 'calculated' : 'estimated', at, asOf, accounts };
  }
  if (finite(target?.amount) && target.completeness === 'complete') out.target = { amount: target.amount, trust: target.trust, at, asOf, plan: planMark(data) };
  if (finite(summary.surplus?.terms?.credit)) out.credit = { amount: summary.surplus.terms.credit, trust: 'estimated', at, asOf };
  return out;
}
// The newest of each figure among the kept readings of one period, whichever server made them.
function lastOpen(readings, period) {
  const out = {};
  for (const row of Array.isArray(readings) ? readings : []) if (row?.start === period.start && row.end === period.end) {
    for (const name of ['savings', 'target', 'credit']) if (row[name] && !(Date.parse(out[name]?.at) >= Date.parse(row[name].at))) out[name] = row[name];
  }
  return out;
}

// ------------------------------------------------------------------ at the close
function detailsFor({ period, data, advice, payload, readings }) {
  const attempt = (work, reason = 'not-published') => { try { return work(); } catch (_) { return unknown(reason); } };
  const view = (advice?.payPeriodViews || []).find(row => row.start === period.start && row.end === period.end), summary = view?.stackSummary || {};
  const open = lastOpen(readings, period);
  const pay = line => attempt(() => {
    const rows = (view.income || []).filter(row => (row.incomeClass === 'named' ? 'other' : row.incomeClass) === line);
    // A pay day that came and went without its deposit is still counted at its planned amount. That is a plan, not what was earned.
    return rows.some(row => row.actual == null && row.amount !== 0) ? unknown('pay-not-seen') : figure(summary.income[line].amount, summary.income[line].trust);
  });
  const credit = () => {
    const { terms, deductions, basis, trust } = summary.surplus;
    const own = terms ? figure(terms.credit, trust) : basis === 'posted-payday-transfer' ? figure(deductions?.credit, deductions?.creditTrust) : unknown('not-published');
    // Where the close's own sum does not stand (a pay never came), what the page took off on the period's last day.
    return own.amount === null && open.credit?.asOf === period.end ? figure(open.credit.amount, 'estimated') : own;
  };
  const cards = () => {
    const activity = Forecast.cardActivityForDisplay(data, advice);
    const read = require('./previous-budget-evidence').finished(data, activity, payload).find(row => row.start === period.start && row.end === period.end)?.read.credit;
    return { paidBack: figure(read?.paid, 'estimated'), rows: (read?.rows || []).map(([card, paid, bought]) => ({ card,
      spent: card === 'heloc' ? unknown('not-a-spend-card') : figure(bought, 'estimated'), paidBack: figure(paid, 'estimated') })) };
  };
  const savings = () => {
    const kept = open.savings, packet = data.liveOverlay?.currentPeriodActuals;
    if (!kept) return unknown('no-open-reading');
    const covered = packet?.transactionWindow?.complete === true && packet.transactionWindow.startDate <= period.start && packet.transactionCoverage === 'complete';
    const still = kept.accounts.every(([account, day, moves]) => movesOf(data, period, account, day) === moves && movesOf(data, period, account, period.end) === moves);
    return covered && still ? figure(kept.amount, kept.trust) : unknown('reading-not-proved');
  };
  const budgetTarget = () => {
    const kept = open.target;
    if (!kept) return unknown('no-open-reading');
    return kept.asOf === period.end || kept.plan === planMark(data) ? figure(kept.amount, kept.trust) : unknown('reading-not-proved');
  };
  const no = unknown('not-published'), none = { paidBack: no, rows: [] };
  const block = { version: VERSION, income: { main: pay(PAY.main), second: pay(PAY.second), other: pay(PAY.other) }, credit: attempt(credit),
    cards: (kept => (kept.rows ? kept : none))(attempt(cards)), savings: attempt(savings), budgetTarget: attempt(budgetTarget) };
  // A block the archive would refuse is left out as unknown, so that the period itself is still saved.
  const fits = value => valid({ kind: 'closing', closeDetails: value });
  return [block, { ...block, cards: none }].find(fits) || { version: VERSION, income: { main: no, second: no, other: no }, credit: no, cards: none, savings: no, budgetTarget: no };
}

// ------------------------------------------------------------------ the saved block
function validFigure(value) {
  if (keysOf(value) === 'amount,trust') return finite(value.amount) && Math.abs(value.amount) < 1e12
    && Math.round(value.amount * 100) / 100 === value.amount && TRUST.includes(value.trust);
  return keysOf(value) === 'amount,reason' && value.amount === null && REASONS.includes(value.reason);
}
function valid(content) {
  const d = content.closeDetails;
  return content.kind === 'closing' && keysOf(d) === 'budgetTarget,cards,credit,income,savings,version' && d.version === VERSION
    && keysOf(d.income) === 'main,other,second' && [d.income.main, d.income.second, d.income.other, d.credit, d.savings, d.budgetTarget].every(validFigure)
    && keysOf(d.cards) === 'paidBack,rows' && validFigure(d.cards.paidBack) && Array.isArray(d.cards.rows) && d.cards.rows.length <= 50
    && d.cards.rows.every(row => keysOf(row) === 'card,paidBack,spent' && typeof row.card === 'string' && /^[A-Za-z0-9_-]{1,60}$/.test(row.card)
      && validFigure(row.spent) && validFigure(row.paidBack)) && new Set(d.cards.rows.map(row => row.card)).size === d.cards.rows.length;
}
// The block rebuilt field by field, never passed on by reference. `cap`: no figure stronger than estimated (a provisional close).
function copy(d, cap = false) {
  const one = ({ amount, trust, reason }) => (amount === null ? { amount, reason } : { amount, trust: cap ? 'estimated' : trust });
  return { version: d.version, income: { main: one(d.income.main), second: one(d.income.second), other: one(d.income.other) }, credit: one(d.credit),
    cards: { paidBack: one(d.cards.paidBack), rows: d.cards.rows.map(row => ({ card: row.card, spent: one(row.spent), paidBack: one(row.paidBack) })) },
    savings: one(d.savings), budgetTarget: one(d.budgetTarget) };
}

module.exports = { REASONS, openReading, detailsFor, valid, copy };
