'use strict';
/* Fault C (new): Credit line above Surplus in a finished period closed by a payday transfer (invented figures only, 390 px width).
 *   A finished period closed by a payday transfer (`basis === 'posted-payday-transfer'`) must show one amount on
 *   the waterfall Credit line: `stackSummary.credit.totals.deduction.amount` (when it is finite and every card
 *   line's own deduction is known), never the old paid / spent pair. The Credit card below keeps its pair.
 *   Controls: one card's deduction unknown (dash); finished period closed by the formula (unchanged); no cards
 *   at all; running period (unchanged).
 * Real refresh, save, and Stack page publication via test/lib/refresh-household/driver.js. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { H, at, rowsFor, identity } = require('./lib/refresh-household/scenario');
require('../scripts/scoped-card-admission');
const savedEnv = { RENDER: process.env.RENDER, RENDER_GIT_COMMIT: process.env.RENDER_GIT_COMMIT };
const driver = require('./lib/refresh-household/driver')(path.join(__dirname, '..'), { identity });
if (savedEnv.RENDER) process.env.RENDER = savedEnv.RENDER;
if (savedEnv.RENDER_GIT_COMMIT) process.env.RENDER_GIT_COMMIT = savedEnv.RENDER_GIT_COMMIT;
const origExists = fs.existsSync;
const periodsPath = path.resolve(__dirname, '..', 'public', 'periods.json');
fs.existsSync = f => (typeof f === 'string' && path.resolve(f) === periodsPath ? true : origExists.call(fs, f));
const { loadStackPage, stripMarkup } = require('./lib/budget-page-harness');

driver.setMap(H.accountMap);

const P = { start: '2026-09-18', end: '2026-10-01' };
const text = html => stripMarkup(String(html || '')).replace(/\s+/g, ' ').trim();
const row = (acct, date, cents, more = {}) => ({ acct, date, cents, from: at(date, 8), ...more });

function makeCanonical({ travelMin = 43, onlyTravelMin = false } = {}) {
  const data = H.canonical();
  if (onlyTravelMin) {
    data.plan.obligations = data.plan.obligations.filter(o => o.debtId === 'mortgage' || o.debtId === 'travelvisa');
  }
  const tv = data.plan.obligations.find(o => o.debtId === 'travelvisa');
  if (tv) {
    tv.day = 25;
    tv.amount = travelMin;
  }
  return data;
}

function wfCreditRow(wfHtml) {
  const m = wfHtml.match(/<li class="wf-line wf-credit[^"]*" data-row="credit">([\s\S]*?)<\/button>/);
  return m ? text(m[1]) : null;
}

function wfCreditHtml(wfHtml) {
  const m = wfHtml.match(/<li class="wf-line wf-credit[^"]*" data-row="credit">([\s\S]*?)<\/button>/);
  return m ? m[1] : '';
}

function creditHeadText(creditHtml) {
  return text((creditHtml.split('class="stack-credit-sr">paid back / spent this pay period</span>')[1] || '')
    .split('<span class="stack-credit-go">')[0] || '');
}

async function renderPage(data, selectStart = P.start) {
  const page = await loadStackPage({ data, periods: [], globals: { innerWidth: 390 } });
  assert.equal(page.status(), 'rendered', 'page rendered cleanly');
  page.selectPeriod(selectStart);
  const ctx = page.context();
  const view = ctx.recommendation.payPeriodViews.find(v => v.start === selectStart);
  const wfHtml = page.blockHtml('waterfall');
  const creditHtml = page.blockHtml('credit');
  return {
    data, view, page, ctx, wfHtml, creditHtml,
    wfCredit: wfCreditRow(wfHtml),
    wfCreditMarkup: wfCreditHtml(wfHtml),
    creditHead: creditHeadText(creditHtml),
  };
}

// New historical minimum regression: the exact recorded obligation and both native save routes.
async function historicalRoute(route) {
  const allRows = rowsFor({ drop: e => e.kind === 'cardpay', rows: () => [
    row('chequing-a', '2026-09-25', 31700, { cat: 'Transfer', payee: 'TV317 TFR-TO C/C', notes: 'card payment: Travel Visa' }),
    row('travelvisa', '2026-09-26', -31700, { cat: 'Transfer', payee: 'PAYMENT - THANK YOU' }),
    row('chequing-a', '2026-10-02', 78500, { cat: 'Transfer', payee: 'SV901 TFR-TO INVENTED-SAV' }),
    row('savings', '2026-10-02', -78500, { cat: 'Transfer', payee: 'SV901 TFR-FR INVENTED-BILLS' }),
  ] });
  const session = driver.session();
  const old = makeCanonical({ onlyTravelMin: true, travelMin: 43 }), changed = makeCanonical({ onlyTravelMin: true, travelMin: 77 });
  const refresh = (data, day, save) => session.refresh(data, H.iso(at(day, 12)), H.snapshot(allRows, at(day, 11)), 'ok', save);
  await refresh(old, '2026-09-28', false);
  if (route === 'timer') assert.equal(await session.timed(old, H.iso(at('2026-10-02', 12)), H.snapshot(allRows, at('2026-10-02', 11)), P), 'appended', 'timer native close appended');
  else await refresh(old, '2026-10-02', route === 'refresh');
  const before = await renderPage((await refresh(old, '2026-10-05', route !== 'unsaved')).data);
  const archived = session.rows.find(item => {const record = JSON.parse(item.record);return record.content?.kind === 'closing' && record.content.period.start === P.start;});
  if (route === 'unsaved') assert.equal(archived, undefined, 'no close has been saved');
  else assert.ok(archived, route + ' has the archived close');
  const bytes = archived?.record;
  session.restart();
  const after = await renderPage((await refresh(changed, '2026-10-06', route !== 'unsaved')).data);
  assert.equal(archived?.record, bytes, 'archived record bytes unchanged');
  assert.equal(after.view.stackSummary.surplus.basis, 'posted-payday-transfer');
  assert.equal(after.view.stackSummary.surplus.amount, 785);
  assert.equal(after.wfCredit, route === 'unsaved' ? '− Credit —' : '− Credit $43', route + ' reads its own saved minimum or a dash');
  if (route !== 'unsaved') {
    assert.equal(before.wfCredit, '− Credit $43');
    assert.equal(after.view.stackSummary.credit.totals.deduction.amount, 43);
    assert.equal(after.creditHead, before.creditHead, 'the Credit card pair is unchanged');
    assert.equal(after.view.capturedClose?.source, 'period-history');
    assert.ok(session.rows.some(item => item.record === bytes), 'the same archived bytes remain present');
  }
}

const tests = [
  ['Fault C: finished saved period closed by payday transfer shows Credit deduction amount, not pair; Credit card keeps pair', async () => {
    // Card with 97 bought, 43 minimum, 317 paid; payday transfer of 785 on 2026-10-02
    const allRows = rowsFor({
      drop: e => e.kind === 'cardpay',
      rows: () => [
        row('travelvisa', '2026-09-22', 9700, { cat: 'Groceries', payee: 'Invented Grocer' }),
        row('chequing-a', '2026-09-25', 31700, { cat: 'Transfer', payee: 'TV317 TFR-TO C/C', notes: 'card payment: Travel Visa' }),
        row('travelvisa', '2026-09-26', -31700, { cat: 'Transfer', payee: 'PAYMENT - THANK YOU' }),
        row('chequing-a', '2026-10-02', 78500, { cat: 'Transfer', payee: 'SV901 TFR-TO INVENTED-SAV' }),
        row('savings', '2026-10-02', -78500, { cat: 'Transfer', payee: 'SV901 TFR-FR INVENTED-BILLS' }),
      ],
    });
    const session = driver.session();
    const rRun = await session.refresh(makeCanonical({ onlyTravelMin: true }), H.iso(at('2026-09-28', 12)), H.snapshot(allRows, at('2026-09-28', 11)), 'ok', false);
    await session.refresh(makeCanonical({ onlyTravelMin: true }), H.iso(at('2026-10-02', 12)), H.snapshot(allRows, at('2026-10-02', 11)), 'ok', true); // payday is read, so the period's end is seen (#2841)
    const rFin = await session.refresh(makeCanonical({ onlyTravelMin: true }), H.iso(at('2026-10-05', 12)), H.snapshot(allRows, at('2026-10-05', 11)), 'ok', true);

    const fin = await renderPage(rFin.data);
    assert.equal(!!fin.view.capturedClose, true, 'period is saved');
    assert.equal(fin.view.stackSummary.surplus.basis, 'posted-payday-transfer', 'closed by payday transfer');
    assert.equal(fin.view.stackSummary.surplus.amount, 785, 'Surplus is the payday transfer');
    const ded = fin.view.stackSummary.credit.totals.deduction.amount;
    assert.equal(typeof ded === 'number' && Number.isFinite(ded), true, 'deduction total is finite');
    assert.equal(fin.wfCredit, '− Credit $' + Math.round(ded), 'waterfall Credit line shows single deduction amount, not pair');
    assert.equal(fin.wfCredit.includes('/'), false, 'waterfall Credit line has no slash pair');
    assert.match(fin.wfCreditMarkup, /data-source="stackSummary\.credit\.totals\.deduction\.amount"/, 'reads stackSummary.credit.totals.deduction.amount');
    assert.equal(fin.creditHead, '$317 / $97', 'Credit card below keeps paid back / spent pair');

    // Hand-checked exact $43 case: 0 purchases on travelvisa, 43 minimum, 317 paid -> deduction is 43
    const rows43 = rowsFor({
      drop: e => e.kind === 'cardpay',
      rows: () => [
        row('chequing-a', '2026-09-25', 31700, { cat: 'Transfer', payee: 'TV317 TFR-TO C/C', notes: 'card payment: Travel Visa' }),
        row('travelvisa', '2026-09-26', -31700, { cat: 'Transfer', payee: 'PAYMENT - THANK YOU' }),
        row('chequing-a', '2026-10-02', 78500, { cat: 'Transfer', payee: 'SV901 TFR-TO INVENTED-SAV' }),
        row('savings', '2026-10-02', -78500, { cat: 'Transfer', payee: 'SV901 TFR-FR INVENTED-BILLS' }),
      ],
    });
    const s43 = driver.session();
    await s43.refresh(makeCanonical({ onlyTravelMin: true }), H.iso(at('2026-09-28', 12)), H.snapshot(rows43, at('2026-09-28', 11)), 'ok', false);
    await s43.refresh(makeCanonical({ onlyTravelMin: true }), H.iso(at('2026-10-02', 12)), H.snapshot(rows43, at('2026-10-02', 11)), 'ok', true); // payday is read, so the period's end is seen (#2841)
    const r43 = await s43.refresh(makeCanonical({ onlyTravelMin: true }), H.iso(at('2026-10-05', 12)), H.snapshot(rows43, at('2026-10-05', 11)), 'ok', true);
    const p43 = await renderPage(r43.data);
    assert.equal(p43.view.stackSummary.credit.totals.deduction.amount, 43, 'exact deduction is 43');
    assert.equal(p43.wfCredit, '− Credit $43', 'waterfall Credit line shows $43, not $317 / $43');
    assert.equal(p43.creditHead, '$317 / $43', 'Credit card below keeps $317 / $43');

    // Control: running period unchanged
    const run = await renderPage(rRun.data);
    assert.equal(run.view.role, 'active');
    assert.equal(run.wfCredit, '− Credit $' + Math.round(run.view.stackSummary.surplus.terms.credit), 'running period Credit line unchanged');
  }],

  ['Historical saved minimum survives a changed plan on both native save routes; unsaved shows a dash', async () => {
    for (const route of ['refresh', 'timer', 'unsaved']) await historicalRoute(route);
  }],

  ['Control: one card deduction unknown keeps dash (never pair, never partial sum)', async () => {
    const allRows = rowsFor({
      drop: e => e.kind === 'cardpay',
      rows: () => [
        row('chequing-a', '2026-09-25', 31700, { cat: 'Transfer', payee: 'TV317 TFR-TO C/C', notes: 'card payment: Travel Visa' }),
        row('travelvisa', '2026-09-26', -31700, { cat: 'Transfer', payee: 'PAYMENT - THANK YOU' }),
        row('chequing-a', '2026-10-02', 78500, { cat: 'Transfer', payee: 'SV901 TFR-TO INVENTED-SAV' }),
        row('savings', '2026-10-02', -78500, { cat: 'Transfer', payee: 'SV901 TFR-FR INVENTED-BILLS' }),
      ],
    });
    const session = driver.session();
    await session.refresh(makeCanonical({ onlyTravelMin: true }), H.iso(at('2026-09-28', 12)), H.snapshot(allRows, at('2026-09-28', 11)), 'ok', false);
    await session.refresh(makeCanonical({ onlyTravelMin: true }), H.iso(at('2026-10-02', 12)), H.snapshot(allRows, at('2026-10-02', 11)), 'ok', true); // payday is read, so the period's end is seen (#2841)
    const rFin = await session.refresh(makeCanonical({ onlyTravelMin: true }), H.iso(at('2026-10-05', 12)), H.snapshot(allRows, at('2026-10-05', 11)), 'ok', true);
    const page = await loadStackPage({ data: rFin.data, periods: [], globals: { innerWidth: 390 } });
    page.selectPeriod(P.start);
    const ctx = page.context();
    const view = ctx.recommendation.payPeriodViews.find(v => v.start === P.start);

    // Mutate one card line's deduction to unknown (while totals.deduction still holds a number)
    const oneUnknown = structuredClone(view);
    oneUnknown.stackSummary.credit.lines[0].deduction = { amount: null, trust: 'unavailable', reasons: ['minimum-unavailable'] };
    const html1 = page.sandbox.StackWaterfall.html({ ...ctx, recommendation: { ...ctx.recommendation, payPeriodViews: [oneUnknown] }, selectedPeriodKey: P.start }, {});
    assert.equal(wfCreditRow(html1), '− Credit —', 'unknown card deduction prints dash, never pair or partial total');

    // Also when totals.deduction.amount itself is null
    const totalUnknown = structuredClone(oneUnknown);
    totalUnknown.stackSummary.credit.totals.deduction = { amount: null, trust: 'unavailable', reasons: ['minimum-unavailable'] };
    const html2 = page.sandbox.StackWaterfall.html({ ...ctx, recommendation: { ...ctx.recommendation, payPeriodViews: [totalUnknown] }, selectedPeriodKey: P.start }, {});
    assert.equal(wfCreditRow(html2), '− Credit —', 'null totals.deduction prints dash, never pair');
  }],

  ['Control: finished period closed by formula is unchanged (uses surplusCredit)', async () => {
    const allRows = rowsFor({
      drop: e => e.kind === 'cardpay',
      rows: () => [
        row('chequing-a', '2026-09-25', 4300, { cat: 'Transfer', payee: 'TV043 TFR-TO C/C', notes: 'card payment: Travel Visa' }),
        row('travelvisa', '2026-09-26', -4300, { cat: 'Transfer', payee: 'PAYMENT - THANK YOU' }),
      ],
    });
    const session = driver.session();
    await session.refresh(makeCanonical({ onlyTravelMin: true }), H.iso(at('2026-09-28', 12)), H.snapshot(allRows, at('2026-09-28', 11)), 'ok', false);
    await session.refresh(makeCanonical({ onlyTravelMin: true }), H.iso(at('2026-10-02', 12)), H.snapshot(allRows, at('2026-10-02', 11)), 'ok', true); // payday is read, so the period's end is seen (#2841)
    const rFin = await session.refresh(makeCanonical({ onlyTravelMin: true }), H.iso(at('2026-10-05', 12)), H.snapshot(allRows, at('2026-10-05', 11)), 'ok', true);
    const fin = await renderPage(rFin.data);
    assert.equal(!!fin.view.capturedClose, true);
    assert.equal(fin.view.stackSummary.surplus.basis, 'period-formula', 'closed by formula');
    assert.equal(fin.view.stackSummary.surplusCredit?.amount, 43, 'surplusCredit already present');
    assert.equal(fin.wfCredit, '− Credit $43', 'formula close keeps its surplusCredit amount');
    assert.match(fin.wfCreditMarkup, /data-source="stackSummary\.surplusCredit\.amount"/, 'surplusCredit goes first');
  }],

  ['Control: no cards at all (credit absent or empty lines)', async () => {
    const allRows = rowsFor({
      drop: e => e.kind === 'cardpay',
      rows: () => [
        // A qualified close first; the following renderer mutations test absent/empty card lines.
        row('chequing-a', '2026-09-25', 31700, { cat: 'Transfer', payee: 'TV317 TFR-TO C/C', notes: 'card payment: Travel Visa' }),
        row('travelvisa', '2026-09-26', -31700, { cat: 'Transfer', payee: 'PAYMENT - THANK YOU' }),
        row('chequing-a', '2026-10-02', 78500, { cat: 'Transfer', payee: 'SV901 TFR-TO INVENTED-SAV' }),
        row('savings', '2026-10-02', -78500, { cat: 'Transfer', payee: 'SV901 TFR-FR INVENTED-BILLS' }),
      ],
    });
    const session = driver.session();
    await session.refresh(makeCanonical({ onlyTravelMin: true }), H.iso(at('2026-09-28', 12)), H.snapshot(allRows, at('2026-09-28', 11)), 'ok', false);
    await session.refresh(makeCanonical({ onlyTravelMin: true }), H.iso(at('2026-10-02', 12)), H.snapshot(allRows, at('2026-10-02', 11)), 'ok', true); // payday is read, so the period's end is seen (#2841)
    const rFin = await session.refresh(makeCanonical({ onlyTravelMin: true }), H.iso(at('2026-10-05', 12)), H.snapshot(allRows, at('2026-10-05', 11)), 'ok', true);
    const page = await loadStackPage({ data: rFin.data, periods: [], globals: { innerWidth: 390 } });
    page.selectPeriod(P.start);
    const ctx = page.context();
    const view = ctx.recommendation.payPeriodViews.find(v => v.start === P.start);

    assert.equal(!!view.capturedClose, true, 'the zero control has a qualified saved close');

    // No credit object at all
    const noCredit = structuredClone(view);
    noCredit.stackSummary.credit = null;
    const htmlNone = page.sandbox.StackWaterfall.html({ ...ctx, recommendation: { ...ctx.recommendation, payPeriodViews: [noCredit] }, selectedPeriodKey: P.start }, {});
    assert.equal(wfCreditRow(htmlNone), '− Credit —', 'no credit object prints dash');

    // Empty card lines with $0 deduction
    const emptyLines = structuredClone(view);
    emptyLines.stackSummary.credit = { lines: [], totals: { deduction: { amount: 0, trust: 'calculated', reasons: [] }, rowTotals: { paid: 0, total: 0 } } };
    const htmlEmpty = page.sandbox.StackWaterfall.html({ ...ctx, recommendation: { ...ctx.recommendation, payPeriodViews: [emptyLines] }, selectedPeriodKey: P.start }, {});
    assert.equal(wfCreditRow(htmlEmpty), '− Credit $0', 'empty card lines with $0 deduction prints $0, not pair');
    const unsaved = structuredClone(emptyLines); delete unsaved.capturedClose;
    const htmlUnsaved = page.sandbox.StackWaterfall.html({ ...ctx, recommendation: { ...ctx.recommendation, payPeriodViews: [unsaved] }, selectedPeriodKey: P.start }, {});
    assert.equal(wfCreditRow(htmlUnsaved), '− Credit —', "without a saved close even today's empty zero is not a historical figure");
  }],
];

(async () => {
  await driver.ready;
  await driver.session().refresh(makeCanonical({ onlyTravelMin: true }), H.iso(at('2026-09-25', 10)), H.snapshot(rowsFor({ drop: e => e.kind === 'cardpay', rows: () => [] }), at('2026-09-25', 9)), 'ok', false);
  let failed = 0;
  for (const [name, fn] of tests) {
    try {
      await fn();
      console.log('PASS ' + name);
    } catch (err) {
      failed++;
      console.log('FAIL ' + name + ': ' + (err && err.message ? err.message : err));
    }
  }
  driver.close();
  process.exit(failed ? 1 : 0);
})().catch(err => { console.error(err); driver.close(); process.exit(1); });
