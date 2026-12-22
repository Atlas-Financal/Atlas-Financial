'use strict';
// Finding 3 (switch rehearsal): the household moves its real surplus to savings every payday. The correction that
// records the move was refused whenever anything else in the period was incomplete, such as a bill
// whose amount is not known.
// Rule under test: the correction is judged on the proof of that transfer (both sides posted and paired, read from
// complete posted coverage), not on unrelated bills. Invented data only.
const assert = require('node:assert/strict');
const { H, household, archive, visit, PAYDAYS } = require('./fixtures/saved-history-household');
const History = require('../scripts/private-period-history');
const Read = require('../scripts/period-history-read');

let checks = 0;
const eq = (a, b, m) => { assert.deepEqual(a, b, m); checks++; };
const [A, PAYDAY] = PAYDAYS, SPEND = [['2026-10-12', 50]];
// An invented hydro bill due inside the period, and a debit of its amount that day under another name. Only the amount matches, so the
// bill is saved as unpaid, and that is a complete record: the period closes at 1,400 - 50 - 90 still due - 90 of other spending = 1,170.
const unprovenBill = w => {
  w.transactions.push(H.lm({ date: '2026-10-15', amount: 90, account: 'chequing-a', category: 'Bills', payee: 'HYD 0012' }));
  w.bills = [...(w.bills || []), { id: 'hydro', label: 'Invented hydro', amount: 90, day: 15, anchor: '2026-10-15', frequency: 'monthly', confidence: 'estimated' }];
};
// A bill due inside the period whose amount nobody knows: the period's bills have no total, so the record really is incomplete.
const unknownBill = w => {
  w.bills = [...(w.bills || []), { id: 'hydro', label: 'Invented hydro', amount: null, day: 15, anchor: '2026-10-15', frequency: 'monthly', confidence: 'estimated' }];
};
const read = (day, more = {}) => household({ day, spend: SPEND, ...more });
const worlds = [['clean', w => w, 'complete'], ['with a bill only an amount might have paid', unprovenBill, 'complete'],
  ['with a bill of unknown amount', unknownBill, 'incomplete']];
const facts = book => book.corrections().map(r => [r.content.period.start, r.content.publication.balanceAfterDeductions, r.content.publication.paydayTransferDate]);
async function servedClose(book) {
  const lines = [], reader = Read.create({ env: { [Read.FLAG]: 'on' }, openStore: async () => book.store, log: l => lines.push(l), gate: { tryAcquire: () => () => {} } });
  reader.withHistory({});
  for (let i = 0; i < 300 && !lines.length; i++) await new Promise(r => setTimeout(r, 5));
  const row = reader.withHistory({}).periodHistory.find(r => r.content.kind === 'closing' && r.content.period.start === A).content;
  return [row.publication.balanceAfterDeductions, row.publication.paydayTransferDate ?? null, row.closingState];
}

(async () => {
  for (const [name, world, status] of worlds) {
    const book = archive();
    await visit(read('2026-10-24'), book); // the close is saved before the move shows
    const before = structuredClone(book.table);
    eq(await servedClose(book), [1350, null, 'complete-at-capture'], 'before: the calculated 1,400 - 50');
    const moved = read('2026-10-26', { sweep: [PAYDAY, 612.34], tweak: world });
    eq((await visit(moved, book, [{ start: A, amount: 612.34 }])).closing, 'appended', name + ': the transfer is recorded');
    eq(facts(book), [[A, 612.34, PAYDAY]], 'the real amount and date');
    eq(book.corrections()[0].content.sourceCompleteness.status, status, name + ': the record says whether anything else was incomplete');
    eq(await servedClose(book), [612.34, PAYDAY, 'complete-at-capture'], 'the saved period shows the real surplus');
    eq(book.table.slice(0, before.length), before, 'the close itself is byte-identical');
    const after = book.table.length;
    await visit(moved, book, [{ start: A, amount: 612.34 }]);
    eq(book.table.length, after, 'the same transfer is recorded once');
  }

  {
    const book = archive();
    await visit(read('2026-10-24', { tweak: unprovenBill }), book);
    eq(await servedClose(book), [1170, null, 'complete-at-capture'], 'a bill only an amount might have paid is saved as unpaid');
  }

  // No proof of the transfer: refused, and asked again, however it is short.
  const cut = { 'more rows not read': p => { p.transactionWindow.hasMore = true; p.transactionWindow.complete = false; },
    'truncated': p => { p.transactionWindow.truncated = true; },
    'one side missing': p => { p.transactions = p.transactions.filter(t => !/TFR-FR/.test(t.payee || t.original_name || '')); },
    'one side pending': p => { for (const t of p.transactions) if (/TFR-FR/.test(t.payee || t.original_name || '')) t.is_pending = true; } };
  for (const [what, editPayload] of Object.entries(cut)) {
    const book = archive();
    await visit(read('2026-10-24'), book);
    await visit(read('2026-10-26', { sweep: [PAYDAY, 612.34], tweak: unknownBill, editPayload }), book, [{ start: A, amount: 612.34 }]);
    eq([book.corrections().length, (await servedClose(book))[0]], [0, 1350], what + ': no correction');
  }
  // The rule itself, on one proved record: any sign of a cut-short read undoes the proof, an unrelated gap does not.
  {
    const book = archive();
    await visit(read('2026-10-24'), book);
    await visit(read('2026-10-26', { sweep: [PAYDAY, 612.34] }), book, [{ start: A, amount: 612.34 }]);
    const proved = reasons => { const c = structuredClone(book.corrections()[0].content); c.sourceCompleteness = { status: reasons.length ? 'incomplete' : 'complete', reasons }; return History.paydayTransferProved(c); };
    eq([proved([]), proved(['publication:bills-actual-partial', 'evidence:reconciliation-unresolved'])], [true, true], 'unrelated gaps leave it proved');
    for (const reason of ['transport:posted-pages-incomplete', 'transport:posted-window-incomplete', 'evidence:mapped-account-missing', 'publication:income-actual-unavailable']) {
      eq(proved(['publication:bills-actual-partial', reason]), false, reason + ' undoes it');
    }
  }
  // The period's own pay is missing from the reading: rows are being lost, so it proves nothing (G3 ruling, kept).
  {
    const book = archive();
    await visit(read('2026-10-24'), book);
    const res = await visit(read('2026-10-26', { sweep: [PAYDAY, 612.34], pay: [PAYDAY] }), book, [{ start: A, amount: 612.34 }]);
    eq([res.closing, book.corrections().length], ['history-closing-incomplete', 0], 'no pay at all in the period: refused and retried');
  }
  console.log('PASS payday transfer correction judged on its own proof (' + checks + ' checks)');
  process.exit(0);
})().catch(error => { console.error(error); process.exit(1); });
