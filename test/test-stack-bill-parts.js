'use strict';
/* Stack Wallet bill cards (DISPLAY design audit, lead 2026-11-20): each card's rows add up to its head.
 * Forecast publishes, on each bill row its period's bills split counts, that row's place in the split
 * (stackBillPart 'mortgage' | 'cardMinimum' | 'other'), the amount it adds there (stackBillAmount) and, for a
 * card minimum, its line (stackBillDebtId). The Bills and Mortgage cards list exactly their part's rows, so a
 * head (stackSummary.bills.other / .mortgage) never sits over rows that add up to something else.
 *
 * Proof, independent of the publisher: the invented Budget-surface household with its answer worked by hand,
 * through Forecast and the rendered cards; a plain bill named "mortgage" (a lookalike) that stays in Bills;
 * every invented figures input (each part's rows add up to that part, in cents); mutants of the one owner
 * (stackBillPartOf) and of the marker. Invented numbers only.  `node test/test-stack-bill-parts.js`
 */
const fs = require('fs');
const path = require('path');
const F = require('../public/forecast.js');
const fx = require('./fixtures/budget-surface-data');
const Snap = require('../scripts/figures-snapshot.js');

let checks = 0, failures = 0;
const ok = (cond, label, detail = '') => {
  checks++;
  if (!cond) failures++;
  console.log(`  ${cond ? 'PASS' : 'FAIL'}  ${label}${detail !== '' ? ' — ' + detail : ''}`);
};
const {
  readForecastPageProbe,
  compileForecastPageProbe,
  replaceForecastPageProbeSource: replaceOnce,
  exposeForecastPageProbe,
} = require('./lib/engine-source');
const SOURCE = readForecastPageProbe();
const compile = (sources, name) => compileForecastPageProbe(sources, module, name);

// The cards, as the Stack shell loads them (its trust rule and bar width).
const cards = (() => {
  const sandbox = { window: {}, location: { search: '' }, URLSearchParams, Intl, Map, Number, String, Object, Array, JSON, Math, console };
  require('vm').runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'public', 'stack-shell.js'), 'utf8'), sandbox);
  const shell = sandbox.window.StackBlocks;
  globalThis.StackBlocks = { register: () => {}, isEstimated: shell.isEstimated, estClass: shell.estClass, budgetTrust: shell.budgetTrust, barWidth: shell.barWidth, money: shell.money, pairMoney: shell.pairMoney };
  const file = path.join(__dirname, '..', 'public', 'stack-cards.js');
  delete require.cache[require.resolve(file)];
  return require(file);
})();
const cardHtml = (view, kind) => cards.buildCardsHTML({ data: {}, plan: {}, recommendation: { payPeriodViews: [view] },
  selectedPeriodKey: view.start, Forecast: {} }).split('data-stack-card="' + kind + '"')[1].split('</details>')[0];
const pageHtml = view => cards.buildCardsHTML({ data: {}, plan: {}, recommendation: { payPeriodViews: [view] },
  selectedPeriodKey: view.start, Forecast: {} });
const text = h => h.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
// Each listed bill row's visible text (label and amount; a paid check shows as a check mark).
const rowLabels = h => h.split('<li class="sc-row sc-bill').slice(1).map(x => { const li = x.split('</li>')[0]; return text(li.slice(li.indexOf('>') + 1)); });
// The head's visible text (screen-reader-only words, sc-sr, are not shown).
const headOf = h => { const sum = h.slice(h.indexOf('<summary'), h.indexOf('</summary>')).replace(/<span class="sc-sr">[^<]*<\/span>/g, ''); return text(sum.slice(sum.indexOf('>') + 1)); };
const CHECK = '\u2713';

const current = (Forecast, opts) => {
  const d = fx.served(opts);
  return Forecast.recommend(d.plan, d.meta.asOf, { debts: d.debts }).payPeriodViews.find(v => v.timelineRole === 'current');
};
const placed = view => (view.bills || []).filter(r => r.stackBillPart).map(r => [r.id, r.stackBillPart, r.stackBillAmount, r.stackBillDebtId || null]);

console.log('1. The invented household, mortgage as a mortgage payment (the answer by hand)');
{
  // Aug 14-27: mortgage 1,400 (paid), hydro 120, card minimum 60 (travelvisa), internet 85. Load 1,665.
  // Mortgage 1,400; card minimum 60; other = 120 + 85 = 205.
  const v = current(F, { mortgageObligation: true });
  ok(JSON.stringify([v.stackSummary.bills.mortgage, v.stackSummary.bills.other, v.stackSummary.bills.cardMinimums]) ===
    JSON.stringify([1400, 205, [{ debtId: 'travelvisa', amount: 60 }]]), 'split: mortgage 1,400, other 205, travelvisa minimum 60', JSON.stringify(v.stackSummary.bills));
  ok(JSON.stringify(placed(v)) === JSON.stringify([['mortgage', 'mortgage', 1400, null], ['hydro', 'other', 120, null],
    ['card-minimum', 'cardMinimum', 60, 'travelvisa'], ['internet', 'other', 85, null]]), 'each row is placed once, with its amount', JSON.stringify(placed(v)));
  const bills = cardHtml(v, 'bills');
  ok(headOf(bills) === 'Bills — / $205' && JSON.stringify(rowLabels(bills)) === JSON.stringify(['Hydro Due Aug 18 $120', 'Internet Due Aug 24 $85']),
    'Bills card: no ledger packet in this world, so paid is withheld (a dash), over Hydro Due Aug 18 $120 and Internet Due Aug 24 $85 (the card minimum is not here)', headOf(bills) + ' | ' + rowLabels(bills).join(' | '));
  // There is no Mortgage card: Forecast still places the mortgage row (above), the page prints it only in the waterfall.
  ok(!pageHtml(v).includes('data-stack-card="mortgage"') && !/mortgage/i.test(text(pageHtml(v))), 'no Mortgage card on the page, and no mortgage row on any card');
}

console.log('2. A plain bill named "mortgage" is not a mortgage payment');
{
  // The served fixture's mortgage is a plan bill, not an obligation: the split files its 1,400 under other,
  // so other = 1,400 + 120 + 85 = 1,605 and mortgage 0, and the cards follow the split.
  const v = current(F, {});
  ok(v.stackSummary.bills.mortgage === 0 && v.stackSummary.bills.other === 1605, 'split: mortgage 0, other 1,605');
  const bills = cardHtml(v, 'bills');
  ok(headOf(bills) === 'Bills — / $1,605' && JSON.stringify(rowLabels(bills)) === JSON.stringify(['Mortgage Due Aug 15 $1,400', 'Hydro Due Aug 18 $120', 'Internet Due Aug 24 $85']),
    'Bills card lists the lookalike with hydro and internet: 1,400 + 120 + 85 = 1,605 (other), paid withheld with no ledger packet', headOf(bills) + ' | ' + rowLabels(bills).join(' | '));
  ok(!pageHtml(v).includes('data-stack-card="mortgage"'), 'no Mortgage card to show a $0 head');
}

console.log('3. Every invented figures input: each part\'s rows add up to that part');
const cents = v => Math.round(v * 100);
function corpus(Forecast) {
  const out = { periods: 0, mismatched: 0, unmarkedPublished: 0, markedWithheld: 0, counted: 0, differs: 0 };
  for (const inp of Snap.loadInventedInputs()) {
    const d = structuredClone(inp.doc.data);
    const rec = Forecast.recommend(d.plan, d.meta.asOf, Snap.pageOptions(d, inp.doc.periods == null ? null : structuredClone(inp.doc.periods)));
    for (const v of rec.payPeriodViews) {
      const b = v.stackSummary.bills, rows = (v.bills || []).filter(r => r.stackBillPart);
      if (b.other === null) { if (rows.length) out.markedWithheld++; continue; }
      out.periods++;
      if (!rows.length && (v.bills || []).length) { out.unmarkedPublished++; continue; }
      out.counted += rows.length;
      out.differs += rows.filter(r => cents(r.stackBillAmount) !== cents(Math.abs(Number(r.amount) || 0))).length;
      const sum = part => rows.filter(r => r.stackBillPart === part).reduce((t, r) => t + cents(r.stackBillAmount), 0);
      const lines = {};
      for (const r of rows.filter(r => r.stackBillPart === 'cardMinimum')) lines[r.stackBillDebtId] = (lines[r.stackBillDebtId] || 0) + cents(r.stackBillAmount);
      const want = {}; for (const c of b.cardMinimums) want[c.debtId] = cents(c.amount);
      if (sum('other') !== cents(b.other) || sum('mortgage') !== cents(b.mortgage)
        || JSON.stringify(Object.entries(lines).sort()) !== JSON.stringify(Object.entries(want).sort())) out.mismatched++;
    }
  }
  return out;
}
{
  const c = corpus(F);
  ok(c.periods > 50 && c.mismatched === 0, `on ${c.periods} periods with a published split, the rows of each part add up to it`, `${c.mismatched} mismatched`);
  ok(c.unmarkedPublished === 0, 'every published split marks its rows', `${c.unmarkedPublished} unmarked`);
  ok(c.markedWithheld === 0, 'a withheld split marks no row', `${c.markedWithheld} marked`);
}
// A row can count an amount other than its own (a scheduled fee counts its periodCost; an overpaid bill its
// actual): no invented input has one today, so a hand-built period carries both.
const EXPORT = "  if (typeof module !== 'undefined' && module.exports) module.exports = Forecast;";
const exposeMarks = sources => compile(replaceOnce(exposeForecastPageProbe(sources, 'publishStackBillParts'), EXPORT,
  '  Forecast.__marks = { publishStackBillParts, periodAssignedBillParts, periodBillLoadPartsByPeriod };\n' + EXPORT, 'expose'), 'marks-' + checks);
function handPeriod(Forecast) {
  const M = Forecast.__marks;
  const plan = { obligations: [{ id: 'inv-mortgage', debtId: 'mortgage', effect: 'payment' }] };
  const view = { bills: [
    { id: 'fees', kind: 'bill', planned: 5, amount: 5, scheduledFeeAllowance: { periodCost: 8 } },
    { id: 'gas', kind: 'bill', planned: 40, amount: 40, actual: 47.5, status: 'PAID' },
    { id: 'inv-mortgage', kind: 'obligation', planned: 300, amount: 300 },
  ] };
  // 8 + 47.50 (paid above plan) + 300 = 355.50.
  const parts = M.periodAssignedBillParts(view.bills, row => (row.actual > row.planned ? row.actual : row.planned), plan, 355.5);
  M.periodBillLoadPartsByPeriod.set(view, parts);
  M.publishStackBillParts(view, { mortgage: parts.mortgage, cardMinimums: parts.cardMinimums, other: parts.other, trust: 'calculated' });
  return { view, parts };
}
{
  const { view, parts } = handPeriod(exposeMarks(SOURCE));
  ok(parts.other === 55.5 && parts.mortgage === 300
    && JSON.stringify(view.bills.map(r => [r.id, r.stackBillPart, r.stackBillAmount])) === JSON.stringify([['fees', 'other', 8], ['gas', 'other', 47.5], ['inv-mortgage', 'mortgage', 300]]),
  'a scheduled fee is marked at its periodCost and an overpaid bill at what it counts (8 + 47.50 = other 55.50)', JSON.stringify(view.bills.map(r => r.stackBillAmount)));
}

console.log('3b. The check is a confirmed payment only; otherwise no check and the plan (Dale, #1465)');
// A tied pending payment counts as paid and is checked (OD-089); this replaces what follows for tied pending payments.
// Owner (Dale, 2026-11-20, relayed by the lead on #1465): "a check for confirmed and no check for not confirmed I don't
// need an in between"; a pending payment is up to Grok Bot, who verifies posted rows only. So only a posted payment exactly
// the counted amount gets the check ("Paid $X"); pending, differing or unmatched show no check and "Planned $X".
// Owner decision PATCH-TICK (forecast-page-publication.js stackBillPostedOffPlanPaid): a posted payment of another amount
// that the Bills count already holds (counted row = the posted amount, e.g. an overpayment) is paid too: "Paid $X" with the
// check, display only (no total, Surplus or close moves). A posted payment below the plan is not taken up (rules 2/3: the
// plan stays reserved, no tolerance configured) and a payment before the observed window (coverageStart 2026-09-01) is
// unobserved: both read the plan with no check.
const H = require('./acceptance/harness.js');
const sheetWin = (() => {
  const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
  const ctx = { console, URLSearchParams, Intl, Map, WeakMap, Number, String, Object, Array, JSON, Math, Date,
    location: { search: '' }, document: { addEventListener: () => {}, getElementById: () => null } };
  ctx.window = ctx; ctx.globalThis = ctx;
  require('vm').createContext(ctx);
  for (const f of ['shell', 'waterfall', 'cards', 'credit', 'sheet']) require('vm').runInContext(read(`public/stack-${f}.js`), ctx);
  return ctx;
})();
function sheetOf(rec, date) {
  const v = rec.payPeriodViews.find(p => (p.bills || []).some(b => b.id === 'hydro' && b.date === date));
  const bill = v.bills.find(b => b.id === 'hydro' && b.date === date);
  return sheetWin.StackSheet.html({ recommendation: rec, selectedPeriodKey: v.start, data: { meta: { asOf: '2026-12-31' } }, Forecast: {} }, `bill:hydro@${date}`) || '';
}
function hydroWorld(Forecast, octoberPending, octoberOverpaid, coverageStart, untied) {
  const HYDRO = { id: 'hydro', label: 'Invented hydro', amount: 90, frequency: 'monthly', day: 12, confidence: 'confirmed', payee: 'Invented hydro' };
  const pay = (date, amount, extra = {}) => H.lm({ date, amount, category: 'Utilities', account: 'chequing-a', payee: 'Invented hydro', ...extra });
  const w = H.baseWorld(); w.bills = [HYDRO];
  if (coverageStart) w.windowStart = coverageStart;
  w.transactions = [pay('2026-08-12', 120), pay('2026-09-12', 90), octoberPending ? pay('2026-10-12', 90, { pending: true }) : pay('2026-10-12', octoberOverpaid ? 120 : 40)];
  // Untied: the pending 90 alone, named by payee only, with no earlier payment to tie it.
  if (untied) w.transactions = w.transactions.slice(-1);
  const o = H.observe(w); if (o.error) throw o.error;
  return Forecast.recommend(o.plan, w.asOf, { currentPeriodActuals: o.packet });
}
function hydroCards(rec, render = cardHtml) {
  const out = {};
  for (const v of rec.payPeriodViews) {
    const b = (v.bills || []).find(r => r.id === 'hydro' && r.stackBillPart);
    if (!b) continue;
    const li = render(v, 'bills').split('<li class="sc-row sc-bill').slice(1).map(x => x.split('</li>')[0]).find(x => x.includes('Invented hydro')) || '';
    out[b.date] = { evidence: b.stackBillPaymentEvidence, shown: b.stackBillAmount, check: li.includes('sc-check'),
      name: (li.match(/class="sc-a[^"]*" aria-label="([^"]*)"/) || [])[1] || null,
      checkName: (li.match(/class="sc-check" role="img" aria-label="([^"]*)"/) || [])[1] || null,
      visible: li.replace(/ (aria-label|data-stack-sheet)="[^"]*"/g, ''), paidState: b.paidState };
  }
  return out;
}
{
  const rec = hydroWorld(F, false);
  const c = hydroCards(rec), sheet = new Map((rec.billHistory.hydro || []).map(e => [e.date, e.amount]));
  const got = ['2026-08-12', '2026-09-12', '2026-10-12'].map(d => [d, c[d] && c[d].evidence, c[d] && c[d].shown, c[d] && c[d].checkName, c[d] && c[d].name, sheet.get(d)]);
  // Hand values: Aug 12 (posted 120, before the observed window 2026-09-01): unobserved, the plan 90, no check, history 90;
  // Sep 12 posted 90 = plan 90: Paid $90 + check; Oct 12 posted 40 below plan 90: not taken up, the plan 90 stays
  // reserved (low side), no check, history 90.
  ok(JSON.stringify(got) === JSON.stringify([
    ['2026-08-12', 'none', 90, null, 'Planned $90', 90],
    ['2026-09-12', 'posted-equal', 90, 'Paid', 'Paid $90', 90],
    ['2026-10-12', 'none', 90, null, 'Planned $90', 90]]),
  'outside coverage Aug 12: plan, no check; posted 90 = 90: "Paid $90" + check; posted 40 below plan: plan, no check', JSON.stringify(got));
  // What a sighted reader sees (Atlas 7045795702): with the accessible names removed, the confirmed row has a check
  // and the pending and differing rows have none.
  ok(c['2026-09-12'].visible.includes('\u2713') && !c['2026-08-12'].visible.includes('\u2713') && !c['2026-10-12'].visible.includes('\u2713')
    && c['2026-09-12'].visible !== c['2026-08-12'].visible,
  'visibly: a check on the confirmed row only, none on the pending or differing row', JSON.stringify([c['2026-08-12'].visible, c['2026-09-12'].visible]));
  // Atlas's probe: a pending payment (status pending, actual null) the ledger matched: no check until it posts, the plan.
  // The history basis distinguishes a confirmed schedule amount from a confirmed payment.
  // The September observation window never promotes the August debit to a posted history amount.
  const history = new Map(rec.billHistory.hydro.map(entry => [entry.date, entry]));
  const basis = ['2026-08-12', '2026-09-12', '2026-10-12', '2026-11-12']
    .map(date => [history.get(date)?.amountBasis, history.get(date)?.paidConfirmed]);
  ok(JSON.stringify(basis) === JSON.stringify([
    ['schedule', false], ['posted-actual', true], ['schedule', false], ['schedule', false]]),
    'history basis withholds payment confirmation outside coverage and on unmatched or future bills', JSON.stringify(basis));
  ok(c['2026-08-12'].visible.includes('Due Aug 12') && c['2026-10-12'].visible.includes('Due Oct 12')
    && !c['2026-09-12'].visible.includes('Due '),
    'the unpaid dates read Due and the posted row has no Due line');
  // A posted receipt on the first covered day qualifies. The earlier August debit still does not.
  const boundary = hydroWorld(F, false, false, '2026-09-12');
  const firstCovered = boundary.billHistory.hydro.find(entry => entry.date === '2026-09-12');
  ok(firstCovered?.amount === 90 && firstCovered.amountBasis === 'posted-actual' && firstCovered.paidConfirmed,
    'the evidence window includes its first day', JSON.stringify(firstCovered));
  const u = hydroCards(hydroWorld(F, true, false, undefined, true))['2026-10-12'];
  ok(u && u.check === false && u.name === 'Planned $90', 'an untied pending payment: no check, the planned amount', JSON.stringify(u));
  // OD-089: tied by the bill's history, the pending 90 counts as paid, once, with no pending mark.
  const p = hydroCards(hydroWorld(F, true))['2026-10-12'];
  ok(p && p.paidState === 'paid' && p.check === true && p.name === 'Paid $90' && p.shown === 90 && !p.visible.includes('sc-pend'),
    'a tied pending payment: paid at 90 with the check, no pending mark', JSON.stringify(p));
  // A posted overpayment is still compared with the PLAN ('posted-differs', 7046237901); PATCH-TICK: the count already holds
  // the posted 120 (counted row 120 = posted 120), so it is paid: "Paid $120" with the check. Hand: counted 120 (excess 30).
  const over = hydroCards(hydroWorld(F, false, true))['2026-10-12'];
  ok(over && over.evidence === 'posted-differs' && over.check === true && over.shown === 120 && over.name === 'Paid $120',
    'a posted overpayment (plan 90, posted 120): $120 counted, "Paid $120" with the check (PATCH-TICK), still posted-differs (never "Planned $120")', JSON.stringify(over && { e: over.evidence, shown: over.shown, check: over.check, name: over.name }));
  // The bill sheet's check follows the same rule (billHistory paidConfirmed): Sep (posted 90 = plan 90) and Oct (counted 120 = posted 120).
  const sheetRec = hydroWorld(F, false, true);
  const conf = Object.fromEntries((sheetRec.billHistory.hydro || []).map(e => [e.date, e.paidConfirmed]));
  ok(conf['2026-08-12'] === false && conf['2026-09-12'] === true && conf['2026-10-12'] === true,
    'billHistory paidConfirmed: unobserved Aug no, posted 90 = plan yes, posted 120 counted 120 yes (PATCH-TICK)', JSON.stringify(conf));
  const sheetHtml = sheetOf(sheetRec, '2026-10-12');
  const hist = sheetHtml.split('<li>').slice(1);
  ok(/<div class="stack-sheet-big stack-n">\$120<\/div><span class="stack-sheet-check" role="img" aria-label="Paid">\u2713<\/span>/.test(sheetHtml.split('stack-sheet-hist')[0])
    && hist.length === 2 && hist.filter(li => li.includes('\u2713')).length === 1 && hist.find(li => li.includes('\u2713')).includes('$90'),
    'bill sheet: the counted $120 headline carries its check (PATCH-TICK); history: the confirmed Sep $90 keeps its check, unobserved Aug none', sheetHtml);
  // No matched payment: no check.
  const n = hydroCards(hydroWorld(F, false))['2026-11-12'] || hydroCards(hydroWorld(F, false))[Object.keys(hydroCards(hydroWorld(F, false))).pop()];
  ok(n && n.evidence === 'none' && n.check === false && n.name === 'Planned $90', 'no matched payment: the plan, no check', JSON.stringify(n));
}

console.log('4. Mutants are caught');
{
  // The one owner files every obligation under other: the split and the rows move together.
  const allOther = compile(replaceOnce(SOURCE, "    if (context.mortgageIds.has(id)) return { part: 'mortgage', debtId: null };\n", '', 'mortgage part'), 'all-other');
  const v1 = current(allOther, { mortgageObligation: true });
  ok(v1.stackSummary.bills.mortgage === 0 && v1.stackSummary.bills.other === 1605 && !pageHtml(v1).includes('data-stack-card="mortgage"')
    && rowLabels(cardHtml(v1, 'bills')).length === 3, 'removing the mortgage part moves the split and the rows together (one owner)');
  // The marker stamps the row's own amount, not the counted one: some part no longer adds up.
  const ownAmount = exposeMarks(replaceOnce(SOURCE, '    mark.row.stackBillAmount = mark.cents / 100;', '    mark.row.stackBillAmount = mark.row.amount;', 'own amount'));
  const own = handPeriod(ownAmount).view.bills;
  ok(own[0].stackBillAmount === 5 && own[0].stackBillAmount + own[1].stackBillAmount !== 55.5, 'marking the row\'s own amount is caught: the other rows stop adding up to other');
  // The marker forgets to clear a stale mark: a withheld split would keep it.
  const EXPORT = "  if (typeof module !== 'undefined' && module.exports) module.exports = Forecast;";
  const expose = replaceOnce(exposeForecastPageProbe(SOURCE, 'publishStackBillParts'), EXPORT, '  Forecast.__marks = publishStackBillParts;\n' + EXPORT, 'expose');
  const CLEAR = "    for (const row of rows) if (row && typeof row === 'object') for (const key of STACK_BILL_MARKS) delete row[key];\n";
  const shipped = compile(expose, 'marks'), stale = compile(replaceOnce(expose, CLEAR, '', 'stale'), 'stale');
  const withheld = () => ({ bills: [{ id: 'x', stackBillPart: 'other', stackBillAmount: 5 }] });
  const a = withheld(), b = withheld();
  shipped.__marks(a, { other: null, trust: 'unavailable' });
  stale.__marks(b, { other: null, trust: 'unavailable' });
  ok(!Object.hasOwn(a.bills[0], 'stackBillPart') && Object.hasOwn(b.bills[0], 'stackBillPart'),
    'a stale mark under a withheld split is cleared, and keeping it is caught');
}

{
  // The marker calls a differing posted payment equal: the plan would be named as the payment.
  const allEqual = compile(replaceOnce(SOURCE, "      return posted === cents && posted === stackBillPlannedCents(row) ? 'posted-equal' : 'posted-differs';", "      return 'posted-equal';", 'all equal'), 'all-equal');
  // The posted 40 below plan is no longer a posted-actual row, so the mutant is read on the overpaid world: the shipped
  // 'posted-differs' would be called 'posted-equal'.
  ok(hydroCards(hydroWorld(allEqual, false, true))['2026-10-12'].evidence === 'posted-equal', 'calling a differing payment equal is caught (the overpayment is called equal to the plan)');
  // The marker compares with the counted amount only: an overpayment the count took up gets the check.
  const countedOnly = compile(replaceOnce(SOURCE, "posted === cents && posted === stackBillPlannedCents(row) ?", "posted === cents ?", 'counted only'), 'counted-only');
  // PATCH-TICK already checks the counted overpayment, so the mutant is caught by its evidence: equal to the count, not the plan.
  ok(hydroCards(hydroWorld(countedOnly, false, true))['2026-10-12'].evidence === 'posted-equal', 'comparing with the counted amount only is caught (an overpayment is called equal)');
  // The page checks every matched payment: the pending and differing rows gain a check.
  const file = path.join(__dirname, '..', 'public', 'stack-cards.js');
  // The pending mark gives way and every matched payment gets the check (pending and unconfirmed rows gain one).
  const allCheck = replaceOnce(replaceOnce(fs.readFileSync(file, 'utf8'), "(pending ? '<span class=\"sc-pend\"", "(false ? '<span class=\"sc-pend\"", 'all check: no pending mark'),
    ": exact ? '<span class=\"sc-check\"", ": r.stackBillPaymentEvidence !== 'none' ? '<span class=\"sc-check\"", 'all check');
  const box = { module: { exports: {} }, window: { StackBlocks: globalThis.StackBlocks }, StackBlocks: globalThis.StackBlocks }; box.exports = box.module.exports;
  require('vm').runInNewContext(allCheck, box);
  const m = box.module.exports.buildCardsHTML ? box.module.exports : box.window.StackCards;
  const render = (view, kind) => m.buildCardsHTML({ data: {}, plan: {}, recommendation: { payPeriodViews: [view] },
    selectedPeriodKey: view.start, Forecast: {} }).split('data-stack-card="' + kind + '"')[1].split('</details>')[0];
  const mc = hydroCards(hydroWorld(F, true, false, undefined, true), render);
  // Only the untied pending Oct row has a matched payment, so only it can gain the mutant's check.
  ok(mc['2026-10-12'].check === true && mc['2026-11-12']?.check !== true, 'checking every matched payment is caught (the untied pending row gains a check)');
}

{
  // The sheet checks every paid occurrence (paidState only): the unconfirmed past payment gains a check.
  const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
  const ctx = { console, URLSearchParams, Intl, Map, WeakMap, Number, String, Object, Array, JSON, Math, Date,
    location: { search: '' }, document: { addEventListener: () => {}, getElementById: () => null } };
  ctx.window = ctx; ctx.globalThis = ctx;
  require('vm').createContext(ctx);
  for (const f of ['shell', 'waterfall', 'cards', 'credit']) require('vm').runInContext(read(`public/stack-${f}.js`), ctx);
  require('vm').runInContext(replaceOnce(read('public/stack-sheet.js'), '${ePaid && e.paidConfirmed === true ? CHECK', '${ePaid ? CHECK', 'sheet paid only'), ctx);
  // The Nov sheet on the untied pending-Oct world: its history holds Oct (seen, pending, not confirmed); shipped draws
  // no check, the mutant one.
  const rec = hydroWorld(F, true, false, undefined, true);
  const v = rec.payPeriodViews.find(p => (p.bills || []).some(b => b.id === 'hydro' && b.date === '2026-11-12'));
  const html = ctx.StackSheet.html({ recommendation: rec, selectedPeriodKey: v.start, data: { meta: { asOf: '2026-12-31' } }, Forecast: {} }, 'bill:hydro@2026-11-12') || '';
  ok(html.split('<li>').slice(1).filter(li => li.includes('\u2713')).length === 1, 'a sheet that checks every paid occurrence is caught (the unconfirmed pending one gains a check)');
}


// PARTIAL2 and amendment 3.1-3: distinct linked parts count once for this occurrence.
// The extra rule sees the first receipt again, but it does not create a third leg.
{
  const due = '2026-10-12';
  const splitRule = { settlesWhen: 'two-leg-sum', sameAccountSplitLegs: true, payeeMatchMode: 'exact' };
  const w = H.baseWorld();
  w.bills = [{ id: 'hydro', label: 'Invented hydro', payee: 'Invented hydro', amount: 90,
    frequency: 'monthly', day: 12, confidence: 'confirmed', rule: splitRule }];
  const receipt = (id, amount, originalName) => H.lm({ id, date: due, amount, originalName,
    payee: 'Invented hydro', category: 'Utilities', account: 'chequing-a' });
  w.transactions = [receipt(510001, 40, 'Invented hydro first receipt'),
    receipt(510002, 50, 'Invented hydro second receipt')];
  w.identityRules.push({ ...splitRule, eventId: 'hydro', atlasAccountId: 'chequing-a', direction: 'debit',
    payeePattern: 'Invented hydro', originalNamePattern: 'Invented hydro first receipt' });

  const { plan, packet, error } = H.observe(w);
  if (error) throw error;
  plan.bills.find(bill => bill.id === 'hydro').amountFixed = true;
  const links = packet.representedActuals.filter(link => link.id === 'hydro' && link.date === due && !link.pending);
  const linkEvidence = links.map(link => [link.actual, link.transactionIds?.length, new Set(link.transactionIds).size]);
  ok(JSON.stringify(linkEvidence) === JSON.stringify([[90, 2, 2]]),
    'one represented actual from two distinct linked receipts, 40 + 50 = 90', JSON.stringify(linkEvidence));

  const rec = F.recommend(plan, w.asOf, { currentPeriodActuals: packet });
  const occurrences = rec.billHistory.hydro.filter(entry => entry.date === due);
  const history = occurrences.map(entry => [entry.amount, entry.amountBasis, entry.paidConfirmed]);
  ok(JSON.stringify(history) === JSON.stringify([[90, 'posted-actual', true]]),
    'the split posts one confirmed $90 bill-history occurrence', JSON.stringify(history));
  const card = hydroCards(rec)[due];
  ok(card?.shown === 90 && card.check && card.name === 'Paid $90' && !card.visible.includes('Due '),
    'the split card counts $90 with a Paid check', JSON.stringify(card));
  const sheetHeadline = sheetOf(rec, due).split('stack-sheet-hist')[0];
  ok(sheetHeadline.includes('$90') && sheetHeadline.includes('stack-sheet-check'),
    'the split sheet shows the confirmed $90', sheetHeadline);
}

console.log(failures ? `\n${failures} of ${checks} FAILED` : `\nAll ${checks} stack bill part checks passed`);
process.exit(failures ? 1 : 0);
