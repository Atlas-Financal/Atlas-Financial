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
const VERSION = 1;
const REASONS = Object.freeze([
  'not-published', // Forecast published no such figure for the period
  'pay-not-seen', // planned pay the bank had not shown by the close
  'no-open-reading', // no reading from while the period was open was kept
  'reading-not-proved', // something moved after that reading, or it cannot be ruled out
  'not-a-spend-card', // the line of credit: nothing is bought on it
]);
const TRUST = ['calculated', 'estimated'];
const finite = value => typeof value === 'number' && Number.isFinite(value);
const keysOf = value => (value && typeof value === 'object' && !Array.isArray(value) ? Object.keys(value).sort().join(',') : null);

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

module.exports = { REASONS, valid, copy };
