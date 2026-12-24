'use strict';
// One quiet invented household (two incomes, bills, mortgage, five cards, a line of credit) plus the rows a case adds.
// A case: { rows(at), reads: [[date, hour, provider mode, 'restart', bank sync [date, hour]]], drop(event), capture }.
const H = require('./house'), G = require('./gen'), Cards = require('../../../public/forecast-card-period');
const at = (date, hour) => G.at(H.day(date), hour);
function rowsFor(sc) {
  const events = G.generate(1, { mode: 'clean', buys: 0, evidence: 'note' }).events
    .filter(e => !['save', 'topup', 'goalbuy'].includes(e.kind) && !(sc.drop && sc.drop(e)));
  return events.flatMap(e => e.rows).concat(sc.rows(at)
    .map((r, i) => ({ id: 9000 + i, cat: 'Groceries', payee: 'Invented Grocer', ...r })));
}
// A "bill paid:" note names the bill; a mortgage note names the obligation.
const identity = structuredClone(H.identity);
for (const rule of identity.rules) {
  const bill = H.BILLS.find(b => b[0] === rule.eventId);
  if (bill) rule.lunchMoneyItemNames = [bill[1]];
  if (rule.eventId === 'mortgage-pay') rule.lunchMoneyItemNames = ['Invented mortgage'];
}
const dollars = x => (typeof x === 'number' && Number.isFinite(x) ? Math.round(x * 100) / 100 : null);
// What the cards of a period say: each card's printed pair, each minimum's row, and the Bills load.
const cardsOf = v => {
  const credit = Cards.creditDisplayView(v)?.stackSummary?.credit;
  return { load: dollars(v.periodBillLoad), cards: Object.fromEntries((credit?.lines || []).map(l => [l.id, l.creditRow ? [dollars(l.creditRow.paid), dollars(l.creditRow.total)] : [dollars(l.paidBack?.amount), null]])),
    minimums: Object.fromEntries((v.bills || []).filter(b => b.kind === 'obligation').map(b => [b.id, [b.status, dollars(b.remaining)]])) };
};
const view = (advice, start) => {
  const v = advice.payPeriodViews.find(x => (start ? x.start === start : x.role === 'active'));
  if (!v) return null;
  return { start: v.start, surplus: dollars(v.stackSummary?.surplus?.amount), basis: v.stackSummary?.surplus?.basis || null,
    trust: v.stackSummary?.surplus?.trust, asOf: v.stackSummary?.surplus?.asOf, income: dollars(v.stackSummary?.income?.total?.amount), terms: v.stackSummary?.surplus?.terms || null,
    spent: dollars((v.householdBudget || []).reduce((s, b) => s + (b.spent || 0), 0)), saved: !!v.capturedClose,
    bills: Object.fromEntries((v.bills || []).map(b => [b.id, b.stackBillPaid === true || /paid/i.test(b.status || '') ? 'paid' : 'due'])) };
};
function reading(data, advice) {
  const live = data.liveOverlay || {}, now = view(advice);
  return { ...now, kept: live.retainedRefresh ? live.retainedRefresh.observedAt.slice(0, 10) : null,
    blank: live.applied === true ? null : live.reason || 'blank', period: start => view(advice, start),
    money: start => cardsOf(advice.payPeriodViews.find(x => x.start === start)) };
}
async function play(driver, sc) {
  const rows = rowsFor(sc), session = driver.session(), out = [];
  for (const [date, hour, mode, restart, sync] of sc.reads) {
    const t = at(date, hour), synced = sync ? at(...sync) : t - 600000;
    if (restart === 'restart') session.restart();
    const r = await session.refresh(H.canonical(), H.iso(t), H.snapshot(rows, synced), mode || 'ok', sc.capture !== false);
    out.push({ ...reading(r.data, driver.advise(r.data)), at: date + ' ' + hour, close: r.cap.map(c => c.closing).join() });
  }
  return out;
}
module.exports = { H, G, at, rowsFor, identity, reading, play, cardsOf };
