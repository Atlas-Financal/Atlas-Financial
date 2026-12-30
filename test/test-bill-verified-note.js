'use strict';
/* Grok Bot's "bill verified" note confirms a differing posted bill payment (owner, Dale, 2026-11-20, #821 7046237901:
 * "it's up grok bot... To confirm or not confirm"; Grok Bot, Plan #6 thread, ts 1795188508.458429: "Use a note on the
 * payment transaction itself, in this exact form: bill verified").
 *
 *   - The marker: exactly "bill verified" at the start of any line of the posted payment's note, then the end of the
 *     line or a comment starting " - " or " (". Case-sensitive. Read by the observer, which emits only a boolean on posted
 *     rows (billVerifiedNote), never the note text.
 *   - "bill verified" is only a tag beside a tie (recurring link, "bill paid: <name>" note, or the bill's own payment history).
 *     Alone, as a note, it ties nothing: an untied differing payment stays at the plan, unchecked.
 *   - A tied payment is the occurrence's amount, above or below the plan (OD-050): Balance After Deductions moves by exactly the
 *     difference, and the check stands beside what was paid. A verified one reads 'posted-verified'.
 *   - The note is append-only, so "bill not verified", with the same line grammar, withdraws it: the LAST marker line in the
 *     note decides.
 *   - A tied pending payment counts as paid, once (OD-089). The note on a pending row verifies nothing.
 *
 * Proof, independent of the code under test: hand-derived expectations on invented Lunch Money rows driven through the
 * observer, Forecast and the rendered Stack Bills card and the bill history (paidConfirmed, which the bill sheet reads); then mutants. Invented names and amounts only.
 * `node test/test-bill-verified-note.js`
 */
const fs = require('fs');
const path = require('path');
const Module = require('module');
const vm = require('vm');
const F = require('../public/forecast.js');
const O = require('../scripts/provider-observe.js');
const H = require('./acceptance/harness.js');

let checks = 0, failures = 0;
const ok = (cond, label, detail = '') => {
  checks++;
  if (!cond) failures++;
  console.log(`  ${cond ? 'PASS' : 'FAIL'}  ${label}${detail !== '' ? ' — ' + detail : ''}`);
};
const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const FILE = path.join(__dirname, '..', 'public', 'forecast.js');
const { compileForecastPageProbe, compileForecastEngineSource, readForecastPageProbe, readForecastEngineSource, readProviderObserveSource } = require('./lib/engine-source');
const SOURCE = readForecastEngineSource();
function compile(text, name, file = FILE) {
  // Forecast text is the engine text (the recommend module and forecast.js, A3 step 6c); any other file is compiled alone.
  if (file === FILE) return compileForecastEngineSource(text, module, file.replace(/.js$/, '-' + name + '.js'));
  const mod = new Module(file, module);
  mod.filename = file;
  mod.paths = Module._nodeModulePaths(path.dirname(file));
  mod._compile(text, file.replace(/\.js$/, '-' + name + '.js'));
  return mod.exports;
}
const OBSERVE_FILE = path.join(__dirname, '..', 'scripts', 'provider-observe.js');
const OBSERVE_SOURCE = readProviderObserveSource();
const swap = (text, from, to, label) => {
  const parts = text.split(from);
  if (parts.length !== 2) throw new Error('anchor not found exactly once: ' + label);
  return parts.join(to);
};

// The cards, loaded as test-stack-bill-parts loads them.
const cards = (() => {
  const sandbox = { window: {}, location: { search: '' }, URLSearchParams, Intl, Map, Number, String, Object, Array, JSON, Math, console };
  vm.runInNewContext(read('public/stack-shell.js'), sandbox);
  const shell = sandbox.window.StackBlocks;
  globalThis.StackBlocks = { register: () => {}, isEstimated: shell.isEstimated, estClass: shell.estClass, budgetTrust: shell.budgetTrust, barWidth: shell.barWidth, money: shell.money, pairMoney: shell.pairMoney };
  return require('../public/stack-cards.js');
})();
// An invented 90 monthly hydro bill due on the 12th; as of 2026-10-14. September paid 90 (posted). October's payment varies.
const HYDRO = { id: 'hydro', label: 'Invented hydro', amount: 90, frequency: 'monthly', day: 12, confidence: 'confirmed', payee: 'Invented hydro' };
const pay = (date, amount, extra = {}) => H.lm({ date, amount, category: 'Utilities', account: 'chequing-a', payee: 'Invented hydro', ...extra });
// The tied side of every case: the same bill and payment with the recurring link.
const LINKED = { ...HYDRO, rule: { lunchMoneyRecurringIds: ['7001'] } };
const link = { raw: { recurring_id: 7001 } };
function observe(october, { september = pay('2026-09-12', 90), tags = [], packet = p => p, bill = HYDRO } = {}) {
  const w = H.baseWorld();
  w.bills = [bill];
  w.transactions = [september, ...october];
  w.tags = tags;
  const o = H.observe(w);
  if (o.error) throw o.error;
  return { w, plan: o.plan, packet: packet(JSON.parse(JSON.stringify(o.packet))) };
}
function run(october, opts = {}, Fx = F) {
  const { w, plan, packet } = observe(october, opts);
  return Fx.recommend(plan, w.asOf, { currentPeriodActuals: packet });
}
// The October occurrence as published and as rendered.
function october(rec) {
  const view = rec.payPeriodViews.find(v => (v.bills || []).some(b => b.id === 'hydro' && b.date === '2026-10-12'));
  const row = view.bills.find(b => b.id === 'hydro' && b.date === '2026-10-12');
  const html = cards.buildCardsHTML({ data: {}, plan: {}, recommendation: { payPeriodViews: [view] }, selectedPeriodKey: view.start, Forecast: {} });
  const bills = html.split('data-stack-card="bills"')[1] || '';
  const li = bills.split('<li class="sc-row sc-bill').slice(1).map(x => x.split('</li>')[0]).find(x => x.includes('Invented hydro')) || '';
  const entry = (rec.billHistory.hydro || []).find(e => e.date === '2026-10-12');
  return { view, row, evidence: row.stackBillPaymentEvidence, counted: row.stackBillAmount, cardCheck: li.includes('sc-check'),
    cardName: (li.match(/class="sc-a[^"]*" aria-label="([^"]*)"/) || [])[1] || null,
    paidConfirmed: entry && entry.paidConfirmed, bad: view.balanceAfterDeductions, other: view.stackSummary.bills.other };
}
const sumOther = view => (view.bills || []).filter(r => r.stackBillPart === 'other').reduce((s, r) => s + Math.round(r.stackBillAmount * 100), 0);

console.log('1. The marker (observer)');
{
  const m = O.billVerifiedMarker;
  const yes = ['bill verified', 'bill verified - short by the fee', 'bill verified (Grok)', 'ref 1\nsecond line\nbill verified', 'a\r\nbill verified'];
  const no = ['Bill verified', 'BILL VERIFIED', 'bill verified?', 'not bill verified', ' bill verified', 'bill verifiedx', 'bill verified.', 'bill verified-',
    'bill  verified', '', null, undefined, 42];
  ok(yes.every(m), 'the marker on line 1, line 3, with " - " or " (" comment, after a CRLF', JSON.stringify(yes.filter(s => !m(s))));
  ok(no.every(s => !m(s)), 'near misses do not count: case, "?", "not", a leading space, a suffix, a full stop, a non-string', JSON.stringify(no.filter(m)));
  // Append-only withdrawal: the last marker line decides.
  const last = [['bill verified\nbill not verified', false], ['bill not verified\nbill verified', true], ['bill not verified', false],
    ['bill verified\nbill not verified - amount to be corrected\nbill verified (re-checked)', true], ['bill verified\nbill not verified (was 40)', false],
    ['bill verified\nref 9', true], ['bill verified\nbill not verified?', true], ['bill verified\nBill not verified', true],
    ['bill verified\nnot bill not verified', true], ['bill verified\n bill not verified', true], ['bill verified\nbill not verifiedx', true],
    ['bill verified\nbill  not verified', true]];
  ok(last.every(([n, want]) => m(n) === want), 'the last marker line decides; "bill not verified" near misses (?, case, prefix, leading space, suffix, double space) do not withdraw',
    JSON.stringify(last.filter(([n, want]) => m(n) !== want)));
}

console.log('2. Hand-derived worlds through the Stack Bills card and the bill sheet (plan 90, October)');
const NOTE = 'bill verified';
const tiedRun = (rows, opts = {}) => october(run(rows, { bill: LINKED, ...opts }));
const paid40 = (amount, extra = {}) => tiedRun([pay('2026-10-12', amount, { ...link, ...extra })]);
// A 120 tied by the payee's history: only a verification note or tag changes its label.
const over = (extra = {}, opts = {}) => october(run([pay('2026-10-12', 120, extra)], opts));
const unverified120 = r => r.evidence === 'posted-differs' && r.counted === 120 && r.cardCheck;
// An untied payment changes nothing: the plan 90 is counted, with no check and no paid mark on the bill sheet.
const untiedAt90 = r => r.counted === 90 && !r.cardCheck && r.paidConfirmed === false;
{
  // Posted 90, no note: posted-equal, counted 90, checked.
  const a = october(run([pay('2026-10-12', 90)]));
  ok(a.evidence === 'posted-equal' && a.counted === 90 && a.cardCheck && a.paidConfirmed === true,
    'posted equal to the plan: confirmed, counted 90, check on the card, paid on the bill sheet', JSON.stringify([a.evidence, a.counted, a.cardCheck, a.paidConfirmed]));
  // Posted 40 named by payee only: the history is one 90, so nothing ties it.
  const none = october(run([]));
  const b = october(run([pay('2026-10-12', 40)]));
  ok(untiedAt90(b), 'posted 40, no note, untied: counted at the plan 90, no check', JSON.stringify([b.evidence, b.counted, b.cardCheck, b.paidConfirmed]));
  const c = october(run([pay('2026-10-12', 40, { notes: NOTE })]));
  ok(untiedAt90(c), 'posted 40 with "bill verified" and no tie: the tag alone pays nothing', JSON.stringify([c.evidence, c.counted, c.cardCheck, c.paidConfirmed]));
  ok(Math.round(b.bad * 100) === Math.round(none.bad * 100) && Math.round(c.bad * 100) === Math.round(none.bad * 100),
    'Balance After Deductions does not move for an untied payment', JSON.stringify([none.bad, b.bad, c.bad]));
  // The same 40 with the recurring link: paid at what left the account.
  const noneTied = tiedRun([]);
  const bt = paid40(40);
  ok(bt.counted === 40 && bt.cardCheck && bt.paidConfirmed === true,
    'linked 40, no note: paid at 40, ticked, paid on the bill sheet', JSON.stringify([bt.evidence, bt.counted, bt.cardCheck, bt.paidConfirmed]));
  const ct = paid40(40, { notes: NOTE });
  ok(ct.evidence === 'posted-verified' && ct.counted === 40 && ct.cardCheck && ct.paidConfirmed === true,
    'linked 40 with "bill verified": the same figures', JSON.stringify([ct.evidence, ct.counted, ct.cardCheck, ct.paidConfirmed]));
  ok(Math.round((ct.bad - noneTied.bad) * 100) === 5000 && Math.round((bt.bad - noneTied.bad) * 100) === 5000,
    'Balance After Deductions moves by exactly the plan minus the linked payment, 50.00, with or without the note',
    JSON.stringify([noneTied.bad, bt.bad, ct.bad]));
  ok(sumOther(ct.view) === Math.round(ct.other * 100) && Math.round((noneTied.other - ct.other) * 100) === 5000,
    'the Bills rows still add up to the head, which is 50.00 lower', JSON.stringify([noneTied.other, ct.other]));
  ok(/Paid \$40/.test(ct.cardName || ''), 'the card names what was paid, "Paid $40"', ct.cardName);
  // The note on line 3, and with a comment.
  for (const [label, notes] of [['on line 3', 'ref 7\nchecked statement\nbill verified'], ['with a " - " comment', 'bill verified - short by the waived fee'],
    ['with a " (" comment', 'bill verified (Grok)']]) {
    const d = over({ notes });
    ok(d.evidence === 'posted-verified' && d.counted === 120 && d.cardCheck, `the marker ${label} on a history-tied 120: verified`, JSON.stringify([d.evidence, d.counted]));
    ok(untiedAt90(october(run([pay('2026-10-12', 40, { notes })]))), `the marker ${label}, untied: counted at the plan`);
  }
  // Withdrawn without a tie, and re-verified, appended in order: the last marker decides.
  const w = october(run([pay('2026-10-12', 40, { notes: 'bill verified\nbill not verified - amount under correction' })]));
  ok(untiedAt90(w), 'verified then "bill not verified", untied: counted at the plan', JSON.stringify([w.evidence, w.counted]));
  const rv = over({ notes: 'bill not verified\nbill verified' });
  ok(rv.evidence === 'posted-verified' && rv.counted === 120 && rv.cardCheck, 'not verified then "bill verified": verified', JSON.stringify([rv.evidence, rv.counted]));
  const it = over({ notes: 'item: invented widget\nbill verified' });
  ok(it.evidence === 'posted-verified' && it.counted === 120 && it.cardCheck, 'a marker appended after an "item:" line: verified', JSON.stringify([it.evidence, it.counted]));
  // Near misses: as if no note.
  for (const notes of ['bill verified?', 'Bill verified', 'not bill verified']) {
    const e = paid40(40, { notes });
    ok(e.counted === 40 && e.cardCheck, `near miss ${JSON.stringify(notes)}, linked: paid at 40 as with no note`);
    ok(unverified120(over({ notes })), `near miss ${JSON.stringify(notes)} on a history-tied 120: not verified`);
    ok(untiedAt90(october(run([pay('2026-10-12', 40, { notes })]))), `near miss ${JSON.stringify(notes)}, untied: counted at the plan`);
  }
  // Overpaid and verified: counted at the posted 120, as an overpayment already was, now checked.
  const f = october(run([pay('2026-10-12', 120, { notes: NOTE })]));
  const g = october(run([pay('2026-10-12', 120)]));
  ok(f.evidence === 'posted-verified' && f.counted === 120 && f.cardCheck && g.evidence === 'posted-differs' && g.counted === 120 && g.cardCheck
    && Math.round(f.bad * 100) === Math.round(g.bad * 100),
  'overpaid 120: paid at 120 and ticked with or without the note, and Balance After Deductions does not move', JSON.stringify([f.evidence, g.evidence, f.bad, g.bad]));
}

console.log('3. What verifies nothing');
{
  // The tag on an untied pending payment: nothing is paid.
  const p = october(run([pay('2026-10-12', 40, { pending: true, notes: NOTE })]));
  ok(untiedAt90(p), 'the note on an untied pending payment: not confirmed, counted at the plan', JSON.stringify([p.evidence, p.counted]));
  // Tied by the link, the pending payment counts as paid at its amount (OD-089).
  const tp = paid40(40, { pending: true });
  ok(tp.counted === 40 && tp.cardCheck, 'a linked pending 40 counts as paid at 40', JSON.stringify([tp.evidence, tp.counted, tp.cardCheck]));
  // The note on September's payment (another occurrence) does nothing for October.
  const noted = { september: pay('2026-09-12', 90, { notes: NOTE }) };
  ok(untiedAt90(october(run([pay('2026-10-12', 40)], noted))), 'the note on another occurrence\'s payment changes nothing: the untied 40 is counted at the plan');
  ok(unverified120(over({}, noted)), 'and a history-tied 120 is not labelled verified by it');
  // A posted linked payment and its pending twin: the money left once.
  const r = tiedRun([pay('2026-10-12', 40, { ...link, notes: NOTE }), pay('2026-10-12', 40, { ...link, pending: true })]);
  ok(r.counted === 40 && r.cardCheck, 'a posted linked row and its pending twin: 40 counted once', JSON.stringify([r.evidence, r.counted]));
  // The packet never carries the note text.
  const { packet } = observe([pay('2026-10-12', 40, { notes: 'bill verified - private comment xyz' })]);
  ok(!JSON.stringify(packet).includes('private comment xyz') && packet.transactions.some(tx => tx.billVerifiedNote === true),
    'the packet carries the boolean, never the note text');
}

console.log('4. Receipt verification by the exact payment tag (OD-067)');
{
  const tagged = pay('2026-10-12', 40, { tagIds: [701] });
  const tags = [{ id: 701, name: NOTE }];
  const named = pay('2026-10-12', 40, { tags: [NOTE] });
  const linkedTagged = pay('2026-10-12', 40, { tagIds: [701], ...link });
  const byId = tiedRun([linkedTagged], { tags });
  const byName = paid40(40, { tags: [NOTE] });
  const byNote = paid40(40, { notes: NOTE });
  ok([byId, byName].every(result => result.evidence === 'posted-verified' && result.counted === 40
    && result.cardCheck && result.paidConfirmed === true && result.bad === byNote.bad),
  'linked: the exact inline tag and the catalog-resolved tag give the same posted deduction as the note');
  ok(untiedAt90(october(run([tagged], { tags }))) && untiedAt90(october(run([named]))), 'a tag without a tie pays nothing');
  const { packet } = observe([tagged], { tags });
  ok(packet.transactions.some(tx => tx.billVerifiedNote === true)
    && !packet.transactions.some(tx => Object.hasOwn(tx, 'tagIds') || Object.hasOwn(tx, 'tags'))
    && !JSON.stringify(packet).includes(NOTE), 'the observer publishes the verification bit without tag identity');

  for (const name of ['Bill verified', 'bill verified - checked', ' bill verified', 'bill verified ']) {
    ok(unverified120(over({ tags: [name] })), 'a near-match tag changes nothing: the history-tied 120 is not labelled verified');
  }
  ok(unverified120(over({ tagIds: [701] })), 'an unresolved tag ID supplies no verification');
  const missingCatalog = tiedRun([linkedTagged]);
  ok(missingCatalog.counted === 40 && missingCatalog.cardCheck, 'and the linked 40 is paid without it');

  const pendingTag = pay('2026-10-12', 40, { pending: true, tags: [NOTE] });
  const unknownPosting = { ...named };
  delete unknownPosting.is_pending;
  delete unknownPosting.status;
  const credit = pay('2026-10-12', -40, { tags: [NOTE] });
  for (const [row, label] of [[pendingTag, 'pending debit'], [unknownPosting, 'unknown posting'], [credit, 'credit']]) {
    const result = observe([row]);
    ok(!result.packet.transactions.some(tx => tx.billVerifiedNote), 'the exact tag cannot verify a ' + label);
  }
  const withdrawn = october(run([pay('2026-10-12', 40, { notes: 'bill verified\nbill not verified', tags: [NOTE] })]));
  ok(untiedAt90(withdrawn), 'an explicit note withdrawal beside the tag, untied: counted at the plan');
  const september = { september: pay('2026-09-12', 90, { tags: [NOTE] }) };
  ok(untiedAt90(october(run([pay('2026-10-12', 40)], september))), 'the tag on another posted occurrence is irrelevant to an untied 40');
  ok(unverified120(over({}, september)), 'and a history-tied 120 is not labelled verified by it');
}

console.log('5. Mutants are caught');
{
  const noCount = compile(swap(SOURCE, /    if \(actual != null && [^\n]*billPaymentVerified\(row, asOf, opts\)[^\n]*\) return actual;\n/, '', 'count'), 'no-count');
  const m1 = october(run([pay('2026-10-12', 40, { ...link, notes: NOTE })], { bill: LINKED }, noCount));
  ok(!(m1.evidence === 'posted-verified' && m1.counted === 40 && m1.cardCheck), 'counting the plan for a verified payment is caught (no check beside the plan)');
  const probe = readForecastPageProbe();
  const publication = swap(probe.publication, ' || row.billPaymentVerified === true\n        || (row.stackBillPaid', '\n        || (row.stackBillPaid', 'paidConfirmed'); // the clause is followed by the off-plan clause
  const noConfirm = compileForecastPageProbe({ ...probe, publication }, module, 'no-confirm');
  ok(october(run([pay('2026-10-12', 40, { ...link, notes: NOTE })], { bill: LINKED }, noConfirm)).paidConfirmed === false, 'dropping the verified clause from paidConfirmed is caught');
  const anyRow = compile(swap(SOURCE, '      if (found.some(row => row.billVerifiedNote === true)) verified = true;',
    "      if (packet.transactions.some(row => row.billVerifiedNote === true)) verified = true;", 'any row'), 'any-row');
  // A history-tied 120 reads 'posted-differs'; only its own note may make it verified.
  ok(october(run([pay('2026-10-12', 120)], { september: pay('2026-09-12', 90, { notes: NOTE }) }, anyRow)).evidence === 'posted-verified',
    'reading the marker from any packet row (not the occurrence\'s own link) is caught');
  const observeMutant = (from, to, label) => compile(swap(OBSERVE_SOURCE, from, to, label), label, OBSERVE_FILE).billVerifiedMarker;
  const DECIDE = '    if (m) verified = m[1] === undefined;';
  const first = observeMutant(DECIDE, '    if (m) { verified = m[1] === undefined; break; }', 'first-wins');
  ok(first('bill verified\nbill not verified') === true && O.billVerifiedMarker('bill verified\nbill not verified') === false, 'the first marker line winning is caught');
  const anyPos = observeMutant(DECIDE, '    if (m && m[1] === undefined) verified = true;', 'any-positive');
  ok(anyPos('bill verified\nbill not verified') === true && O.billVerifiedMarker('bill verified\nbill not verified') === false, 'any positive line winning is caught');
  const caseless = observeMutant('const BILL_VERIFIED_LINE = /^bill (not )?verified(?:$| - | \\()/;', 'const BILL_VERIFIED_LINE = /^bill (not )?verified(?:$| - | \\()/i;', 'caseless');
  ok(caseless('Bill verified') === true && O.billVerifiedMarker('Bill verified') === false, 'a case-insensitive marker (production regex with /i) is caught');
}

console.log(failures ? `\n${failures} of ${checks} FAILED` : `\nAll ${checks} bill verified note checks passed`);
process.exit(failures ? 1 : 0);
