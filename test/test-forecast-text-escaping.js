'use strict';
// Stored-XSS proof for the Stack Budget page (the default Budget page since B7):
// Forecast's published text and the invented hostile household text never reach it
// as markup.
//
// The failure it catches: a Stack block writes a Forecast reason, note, payee or
// household name into innerHTML without escaping it (the stored-XSS shape the
// external audit C2 found). The release decision it changes is "may this block merge".
//
// How: the hostile household and the poisoned Forecast (every string Forecast returns
// carries a live <img onerror>) are driven through the REAL Stack shell's input step and
// the page's own four registered blocks (waterfall, cards, credit, sheet) for every
// published pay period, then every sheet item each period lists, by the figures page
// capture (scripts/figures-page-capture.js, recordHtml), which records the markup each
// one wrote. A raw payload anywhere fails; each named Stack area must print its escaped
// payload (so a world that stops reaching it fails, rather than passing vacuously); and
// mutants that stop escaping in each block fail. The poisoned text leaves clean the keys
// the Stack blocks branch on (stackBillPart, stackBillPaymentEvidence,
// displayAmountBasis: 'part|evidence|basis'), as the default list leaves the classic
// page's discriminators clean.
//
// RETIRE OLD ATLAS step 1: the classic-page (?view=classic) renderPlan worlds and the two
// classic helper checks this file used to drive were retired early under Dale's direct order
// (the classic code still ships until S6/S7). The Stack page is the live Budget page, and the
// static guard (test/test-page-renderer-escape-static.js) still scans every live script until
// S7 deletes the classic files.
//
// Invented data only.
//
// `node test/test-forecast-text-escaping.js`
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const H = require('./fixtures/hostile-page-text');
const P = require('./lib/poisoned-forecast');

const ROOT = path.join(__dirname, '..');
const REAL_FORECAST = require(path.join(ROOT, 'public', 'forecast.js'));

// ---- The Stack page (the default Budget page; C1 S4 batch 1) -------------------------------------------------------------
// The same proof against the Stack renderers: the hostile household and the poisoned Forecast (every string Forecast returns
// carries a live <img onerror>) are driven through the REAL Stack shell's input step and the page's own four registered
// blocks (waterfall, cards, credit, sheet) for every published pay period, then every sheet item each period lists, by the
// figures page capture (scripts/figures-page-capture.js, recordHtml), which records the markup each one wrote. A raw payload
// anywhere fails; each named Stack area must print its escaped payload (so a world that stops reaching it fails, rather than
// passing vacuously); and mutants that stop escaping in each block fail.
const PageCapture = require('../scripts/figures-page-capture');

const STACK_SKIP = 'part|evidence|basis';
const clone = v => JSON.parse(JSON.stringify(v));
const INVENTED = Object.fromEntries(require('../scripts/figures-snapshot').loadInventedInputs().map(i => [i.id, i.doc.data]));
// The worlds the Stack page is driven through. Each is the invented household of a figures input, or the hostile Budget
// household, with hostile text where that world's named areas print it.
function cardsWorld() {
  // A card ledger the Credit card reads (its transactions), hostile payees on every posted card row, a hostile card name.
  const d = clone(INVENTED['stack-card-summary']);
  for (const t of d.liveOverlay.currentPeriodActuals.transactions) if (t.displayedPayee) t.displayedPayee = H.LABEL;
  d.debts.find(x => x.id === 'travelvisa').label = H.LABEL;
  return d;
}
function savingsWorldOf(id) {
  // Savings goals (the Savings card's rows), hostile goal labels.
  const d = clone(INVENTED[id]);
  for (const group of d.plan.groups || []) if (typeof group.label === 'string') group.label = H.LABEL;
  return d;
}
// Fully backed: every goal is funded (the Funded badge row). Deficit cover: a goal not yet funded ("$saved of $needed" row).
const savingsWorld = () => savingsWorldOf('savings-fully-backed');
const partlyFundedWorld = () => {
  const d = savingsWorldOf('savings-deficit-cover');
  for (const c of d.plan.commitments || []) if (c && c.sinkingFund && typeof c.label === 'string') c.label = H.LABEL;
  return d;
};
// A world may force one Forecast answer a household cannot reach on its own: here every card
// row the waterfall's Credit dropdown lists carries a hostile debt id (Forecast only publishes the fixed credit-line ids, so the
// attribute cannot carry hostile text through the data alone). The dropdown lists the Credit breakdown's rows wherever
// Forecast publishes one (current and completed periods, BUILD 7), else the minimums: both are forced.
// MIG-C4 (VERC-ESC stale expectation): the waterfall's card rows now come from Forecast's published credit lines
// (stackSummary.credit.lines[].id, CORE1-r4 R29 / CR1-SCR2), so each line's id is forced too; the old two stay forced.
const hostileIds = real => function (...args) {
  const out = real.apply(this, args);
  for (const view of (out && out.payPeriodViews) || []) {
    const summary = view && view.stackSummary;
    for (const rows of [summary && summary.bills && summary.bills.cardMinimums, summary && summary.creditBreakdown && summary.creditBreakdown.rows]) {
      if (Array.isArray(rows)) for (const row of rows) row.debtId = H.ID;
    }
    const lines = summary && summary.credit && summary.credit.lines;
    if (Array.isArray(lines)) for (const line of lines) if (line) line.id = H.ID;
  }
  return out;
};
// A saved row has no Credit pair: the current period's pairs are withheld, so the waterfall prints its older line.
const withoutPairs = real => function (...args) {
  const out = hostileIds(real).apply(this, args);
  for (const view of (out && out.payPeriodViews) || []) {
    const credit = view && view.role === 'active' && view.stackSummary && view.stackSummary.credit;
    if (!credit || !Array.isArray(credit.lines)) continue;
    for (const line of credit.lines) if (line) { delete line.creditRow; line.label = H.LABEL; }
    if (credit.totals) delete credit.totals.rowTotals;
  }
  return out;
};
const STACK_WORLDS = {
  household: { data: H.hostileStack },
  cards: { data: cardsWorld },
  savings: { data: savingsWorld },
  'savings (partly funded)': { data: partlyFundedWorld },
  'hostile card ids (forced)': { data: cardsWorld, recommend: hostileIds },
  'rows without a pair (forced)': { data: cardsWorld, recommend: withoutPairs },
};
function stackMarkup(worldName, rootDir) {
  const world = STACK_WORLDS[worldName];
  const perturb = {};
  for (const [name, f] of Object.entries(REAL_FORECAST)) {
    if (typeof f !== 'function') continue;
    perturb[name] = real => {
      const poisoned = P.poisonedForecast({ f: real }, STACK_SKIP).f;
      return name === 'recommend' && world.recommend ? world.recommend(poisoned) : poisoned;
    };
  }
  const cap = PageCapture.withPerturbations(perturb, () => PageCapture.capturePages(world.data(), null, rootDir || ROOT, { recordHtml: true }));
  const chunks = [];
  for (const state of cap.stack.states) {
    for (const [name, html] of Object.entries(state.html.blocks)) chunks.push({ at: `${worldName}: ${state.id} ${name}`, kind: name, html });
    for (const [key, html] of Object.entries(state.html.sheets)) chunks.push({ at: `${worldName}: ${state.id} sheet ${key}`, kind: 'sheet:' + key.slice(0, key.indexOf(':')), html: html || '' });
  }
  return { world: worldName, status: cap.stack.status, states: cap.stack.states, chunks };
}
const LABEL_ESC = '&quot;&gt;&lt;img src=x onerror=alert\\(1\\)&gt;';
const POISON_ESC = '&lt;img src=z data-poisoned-forecast onerror=alert\\(9\\)&gt;';
const ID_ESC = 'x&quot; onmouseover=&quot;alert\\(1\\)&quot; data-x=&quot;';
// Each named Stack area must print an escaped payload in its world: the escaped text lands where the renderer writes that value.
const STACK_AREAS = {
  // MIG-C4: the waterfall names a card line by Forecast's published label (StackBlocks.cardName fallback), here the poisoned one.
  'the waterfall lists a card minimum under its (hostile) name': ['household', 'waterfall', new RegExp(`<li class="wf-card" data-row="card" data-debt-id="[^"]*"><span class="wf-name"><b>Travel${POISON_ESC}</b>`)],
  'the Bills card lists a bill by a hostile id in its sheet attribute': ['household', 'cards', new RegExp(`data-stack-sheet="bill:${ID_ESC}`)],
  'the Bills card lists a bill by its (hostile) label': ['household', 'cards', new RegExp(`<span class="sc-n">${LABEL_ESC}`)],
  'the Budget card names a category': ['household', 'cards', new RegExp(`<b class="sc-n">Groceries${POISON_ESC}`)],
  'the Credit card names a card': ['household', 'credit', new RegExp(`<b>Travel${POISON_ESC}`)],
  'a bill sheet titles its bill': ['household', 'sheet:bill', new RegExp(`<h3 id="stack-sheet-title">${LABEL_ESC}`)],
  'a budget sheet titles its category': ['household', 'sheet:budget', new RegExp(`<h3 id="stack-sheet-title">Groceries${POISON_ESC}`)],
  'a card sheet titles its card': ['household', 'sheet:card', new RegExp(`<h3 id="stack-sheet-title">Travel${POISON_ESC}`)],
  // The reviewer's four gaps (#1515): card-sheet transactions, Savings goals, the waterfall's debt-id attribute.
  // Retired (Dot, #2307 7586728267): the card sheet's card-side evidence list was the only capture-world source of a household payee on a
  // card sheet and the owner's layout removed it; the poisoned capture world withholds both sides of the new one list. Its served
  // equivalent, with the raw-output mutant, is test/test-card-sheet-name-escaping.js.
  'the Savings card names a goal not yet funded by its (hostile) label': ['savings (partly funded)', 'cards', new RegExp(`<li class="sc-row(?: sc-go-row)?"(?: data-stack-sheet="savings:[^"]*" role="button" tabindex="0")?><span><b class="sc-n">${LABEL_ESC}`)],
  'the Savings card names a funded goal by its (hostile) label': ['savings', 'cards', new RegExp(`<li class="sc-row(?: sc-go-row)?"(?: data-stack-sheet="savings:[^"]*" role="button" tabindex="0")?><span><b class="sc-n">${LABEL_ESC}`)],
  'the waterfall carries a hostile debt id in its row attribute': ['hostile card ids (forced)', 'waterfall', new RegExp(`<li class="wf-card" data-row="card" data-debt-id="${ID_ESC}"`)],
  'the waterfall names a saved card row by its (hostile) label': ['rows without a pair (forced)', 'waterfall', new RegExp(`<span class="wf-name"><b>${LABEL_ESC}</b><small>Minimum</small>`)],
  // MIG-C4: a hostile id that matches no debt (so no ledger name is known) is named by Forecast's published label, never the id.
  'the waterfall names a card by a hostile debt id when no label is known': ['hostile card ids (forced)', 'waterfall', new RegExp(`data-debt-id="${ID_ESC}"><span class="wf-name"><b>Travel${POISON_ESC}</b>`)],
};
const STACK_RAW = [P.PAYLOAD, ...H.PAYLOADS];
// What Stack runs prove: the raw payloads found, and the named areas (of the runs' worlds) that printed nothing escaped.
function stackProblems(runs) {
  const raw = runs.flatMap(run => run.chunks.filter(c => STACK_RAW.some(p => c.html.includes(p))).map(c => c.at));
  const missing = Object.entries(STACK_AREAS)
    .filter(([, [world]]) => runs.some(run => run.world === world))
    .filter(([, [world, kind, re]]) => !runs.filter(run => run.world === world).some(run => run.chunks.some(c => c.kind === kind && re.test(c.html))))
    .map(([label]) => label);
  return { raw, missing };
}

const stackBase = Object.keys(STACK_WORLDS).map(name => stackMarkup(name));
test('Stack page: no Forecast text or hostile household text reaches it as markup', () => {
  for (const run of stackBase) {
    assert.equal(run.status, 'rendered', `${run.world}: the Stack page was really driven (every block ok)`);
    assert.ok(run.states.length >= 4 && run.chunks.length > 100, `${run.world}: every pay period's blocks and sheet items were captured (${run.states.length} periods, ${run.chunks.length} chunks)`);
  }
  const { raw, missing } = stackProblems(stackBase);
  assert.deepEqual(raw, [], 'every Forecast and household string is escaped where the Stack page writes it');
  assert.deepEqual(missing, [], 'each named Stack area printed its escaped payload, so its branch ran');
});

test('Stack page: ordinary text with an apostrophe and an ampersand still displays exactly', () => {
  const html = stackBase.find(run => run.world === 'household').chunks.filter(c => c.kind === 'sheet:bill' || c.kind === 'cards').map(c => c.html).join('\n');
  assert.ok(html.includes('Tim&#39;s Café &amp; Bakery'), 'escaped once, not double-escaped');
  assert.ok(!html.includes('&amp;amp;') && !html.includes('&amp;#39;'), 'no double escaping');
});

// Mutants: a block that stops escaping a value fails, whether the hole is a property read (the static guard sees) or a call
// the static guard cannot see (String(...)). Each runs the Stack drive on a copy of public/, in the worlds that reach it.
function copyRoot(file, from, to) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stack-escape-'));
  fs.cpSync(path.join(ROOT, 'public'), path.join(dir, 'public'), { recursive: true });
  const target = path.join(dir, 'public', file);
  const text = fs.readFileSync(target, 'utf8');
  assert.ok(text.includes(from), `${file} carries the text to mutate: ${from}`);
  fs.writeFileSync(target, text.replace(from, to));
  return dir;
}
const MUTANTS = [
  // The Credit dropdown's rows where Forecast publishes a breakdown (current and completed periods, BUILD 7): the branch these
  // worlds run.
  // Every live period prints the row pair (the first two); a saved row without one still prints the older line (the next two).
  // MIG-C4: anchors re-pointed to the credit-line row the household and forced worlds render (stack-waterfall.js creditRows, the
  // line with its <small>Minimum</small> word); each anchor occurs once in the file.
  ['the waterfall prints a card name unescaped', 'stack-waterfall.js', 'data-debt-id="${escape(line.id)}"><span class="wf-name"><b>${escape(name)}</b>', 'data-debt-id="${escape(line.id)}"><span class="wf-name"><b>${String(name)}</b>', ['household']],
  ['the waterfall prints a card row\'s debt id unescaped in its attribute', 'stack-waterfall.js', 'data-debt-id="${escape(line.id)}"><span class="wf-name"><b>${escape(name)}</b>', 'data-debt-id="${String(line.id)}"><span class="wf-name"><b>${escape(name)}</b>', ['hostile card ids (forced)']],
  ['the waterfall prints a card name unescaped on a saved row', 'stack-waterfall.js', '<span class="wf-name"><b>${escape(label)}</b>${showActivity', '<span class="wf-name"><b>${String(label)}</b>${showActivity', ['rows without a pair (forced)']],
  ['the waterfall prints a debt id unescaped on a saved row', 'stack-waterfall.js', 'data-debt-id="${escape(line.id)}"><span class="wf-name"><b>${escape(label)}</b>', 'data-debt-id="${String(line.id)}"><span class="wf-name"><b>${escape(label)}</b>', ['rows without a pair (forced)']],
  ['the Credit card prints a card name unescaped', 'stack-credit.js', '<b>${esc(line.label)}${star}</b>', '<b>${String(line.label)}${star}</b>', ['household']],
  // Retired with the area above: the same mutant now runs against the served page in test/test-card-sheet-name-escaping.js.
  ['the Bills card prints a bill id unescaped in its attribute', 'stack-cards.js', `' data-stack-sheet="' + esc(target) + '"`, `' data-stack-sheet="' + String(target) + '"`, ['household']],
  ['the Savings card prints a goal label unescaped', 'stack-cards.js', `'><span><b class="sc-n">' + esc(label) + '</b>' + (due || '') + '</span>' + right`, `'><span><b class="sc-n">' + String(label) + '</b>' + (due || '') + '</span>' + right`, ['savings (partly funded)']],
  ['a sheet prints its title unescaped', 'stack-sheet.js', '<h3 id="stack-sheet-title">${esc(title)}</h3>', '<h3 id="stack-sheet-title">${String(title)}</h3>', ['household']],
];
for (const [label, file, from, to, worlds] of MUTANTS) {
  test(`Stack page mutant: ${label}`, () => {
    const dir = copyRoot(file, from, to);
    try {
      const { raw, missing } = stackProblems(worlds.map(world => stackMarkup(world, dir)));
      assert.ok(raw.length > 0 || missing.length > 0, 'the mutant is caught: a raw payload or an area that no longer prints its escaped payload');
      assert.ok(raw.length > 0, 'and the unescaped value reaches the markup as a raw payload: ' + raw.slice(0, 2).join('; '));
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });
}
