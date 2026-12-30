'use strict';
// Other income opens to the receipts it counts (display only). Invented data only.
//   - Forecast publishes stackSummary.income.other.items from the same classed rows and per-row contribution; the counted
//     entries sum, in cents, to the published Other income line (a second income-flagged category counts like the first);
//   - a held receipt publishes counted: null and To confirm, never a zero or an uncounted amount;
//   - no ledger name publishes no name; the item line is shown as text, escaped; nothing else from a note is published;
//   - a detail that does not sum is withheld, the line stays; the page prints only what is published.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const H = require('./acceptance/harness');
const F = require('../public/forecast.js');
const path = require('node:path');
const shellMoney = (() => {
  const sandbox = { window: {}, location: { search: '' }, URLSearchParams, Intl, Map, Number, String, Object, Array, JSON, Math, console };
  require('node:vm').runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'public', 'stack-shell.js'), 'utf8'), sandbox);
  return sandbox.window.StackBlocks.money;
})();
globalThis.StackBlocks = { register() {}, money: shellMoney };
const W = require('../public/stack-waterfall.js');

const world = () => {
  const w = H.baseWorld();
  w.categories.push({ id: 120, name: 'Windfall', is_income: true }, { id: 121, name: 'Odd money in', is_income: true });
  w.transactions = [H.lm({ date: '2026-10-09', amount: -1400, category: 'Payroll', account: 'chequing-a', payee: 'Invented employer' })];
  return w;
};
const currentView = w => {
  const { data, error } = H.dataOf(w); assert.ifError(error);
  const o = data.liveOverlay;
  const adv = F.recommend(data.plan, w.asOf, { debts: data.debts, currentPeriodActuals: o.currentPeriodActuals, operatingPlan: o.operatingPlan, observedCash: o.observedCash });
  return adv.payPeriodViews.find(p => p.timelineRole === 'current');
};
const cents = v => Math.round(v * 100);

// 1 counted receipts from two income-flagged categories, one with an item line and one without a ledger name
{
  const w = world();
  w.transactions.push(H.lm({ date: '2026-10-12', amount: -300, category: 120, account: 'chequing-a', payee: 'Invented gift giver', notes: 'item: Invented birthday gift' }));
  w.transactions.push(H.lm({ date: '2026-10-13', amount: -125.5, category: 121, account: 'chequing-a', payee: 'Invented second payer' }));
  const view = currentView(w);
  const other = view.stackSummary.income.other;
  assert.equal(other.amount, 425.5);
  assert.ok(Array.isArray(other.items) && other.items.length === 2, 'two receipts listed');
  assert.equal(other.items.reduce((s, i) => s + cents(i.counted), 0), cents(other.amount), 'list sums to the published line, in cents');
  assert.ok(other.items.every(i => i.toConfirm !== true && typeof i.date === 'string'), 'counted receipts carry a date');
  // This call passes no receipt-only projection (test-other-income-receipt-names.js proves that path), and the transaction
  // rows carry no ledger text for an income credit, so the list names nothing: a missing name is omitted, never invented.
  assert.ok(other.items.every(i => i.name === undefined && i.note === undefined), 'no projection, no name or note');
  assert.ok(!JSON.stringify(other.items).includes('item:') && !JSON.stringify(other.items).includes('Invented'), 'no raw note, no payee text');
}
// 2 a deposit under an expense category is not listed; a base world has no list
{
  const w = world();
  w.transactions.push(H.lm({ date: '2026-10-12', amount: -300, category: 'Gifts', account: 'chequing-a', payee: 'Invented friend' }));
  const other = currentView(w).stackSummary.income.other;
  assert.equal(other.amount, 0); assert.ok(!other.items, 'no receipts, no list');
}
// 3 page: counted, held, missing name, escaping, and a withheld detail
const view = items => ({ id: 'p', start: '2026-10-09', timelineRole: 'current', budgetHold: 0,
  stackSummary: { income: { dale: { amount: 1400, trust: 'calculated' }, amanda: { amount: 0, trust: 'calculated' },
    other: { amount: 300, trust: 'calculated', ...(items ? { items } : {}) }, total: { amount: 1700, trust: 'calculated' } },
  bills: { mortgage: 0, cardMinimums: [], other: 0, trust: 'calculated' },
  surplus: { amount: 1700, terms: { income: 1700, bills: 0, household: 0, mortgage: 0, credit: 0 }, trust: 'calculated', projected: false } } });
const ctx = v => ({ data: { debts: [] }, plan: {}, recommendation: { payPeriodViews: [v] }, selectedPeriodKey: null, Forecast: null });
const rowsOf = html => [...html.matchAll(/<li class="wf-card wf-receipt" data-row="other-item">([\s\S]*?)<\/li>/g)].map(m => m[1].replace(/<[^>]+>/g, '|').replace(/\|+/g, '|'));
{
  const items = [
    { date: '2026-10-12', name: 'Invented payer', note: 'Birthday <b>gift</b>', counted: 300 },
    { date: '2026-10-14', counted: null, toConfirm: true },
  ];
  const html = W.html(ctx(view(items)), {});
  assert.ok(/data-wf-toggle="other"/.test(html) && /aria-expanded="false"/.test(html));
  const rows = rowsOf(html);
  assert.equal(rows.length, 2);
  // Escaping, of each of the two texts where it is the one a row shows.
  const noteOnly = W.html(ctx(view([{ date: '2026-10-12', note: 'Birthday <b>gift</b>', counted: 300 }])), {});
  assert.ok(rowsOf(noteOnly)[0].includes('Birthday &lt;b&gt;gift&lt;/b&gt;') && !/<b>/.test(noteOnly), 'note is escaped text');
  const nameOnly = W.html(ctx(view([{ date: '2026-10-12', name: 'Invented <b>payer</b>', counted: 300 }])), {});
  assert.ok(rowsOf(nameOnly)[0].includes('Invented &lt;b&gt;payer&lt;/b&gt;') && !/<b>/.test(nameOnly), 'name is escaped text');
  assert.ok(rows[0].includes('Invented payer') && /\$300\b/.test(rows[0]) && !/<b>/.test(html), 'counted receipt: its name and amount');
  // Held receipt: the row and one dash, with no words about it (docs/OWNER_DECISIONS.md, Display: "no label and no discriptor").
  const heldRow = html.match(/<li class="wf-card wf-receipt" data-row="other-item">/g).length === 2 && html.split('data-row="other-item">')[2].split('</li>')[0];
  assert.equal((heldRow.match(/aria-label="not available">\u2014</g) || []).length, 1, 'held receipt: one dash');
  assert.ok(!/confirm|held|\$/i.test(heldRow), 'held receipt: no notice and no amount');
  assert.ok(!/\$0(?!\d)|\$0\.00/.test(rows[1]), 'held receipt never prints a zero');
  assert.ok(!/Invented payer.*Invented payer/.test(rows.join()), 'name printed once');
  const noName = W.html(ctx(view([{ date: '2026-10-12', counted: 300 }])), {});
  assert.ok(!/Other income[^<]*<\/span>[\s\S]*Other income/.test(rowsOf(noName).join()), 'no invented payee for a missing name');
  assert.ok(/data-wf-toggle="other"/.test(noName));
  // opening
  const container = { innerHTML: '', handlers: [], addEventListener(t, f) { this.handlers.push([t, f]); } };
  W.render(container, ctx(view(items)));
  assert.ok(/aria-expanded="false"/.test(container.innerHTML));
  for (const [t, f] of container.handlers) if (t === 'click') f({ target: { closest: sel => sel === '[data-wf-toggle="other"]' ? { disabled: false } : null } });
  assert.ok(/aria-expanded="true"/.test(container.innerHTML) && !/<ul class="wf-cards" hidden>[\s\S]*other-item/.test(container.innerHTML.split('data-row="other"')[1]), 'Other income opens in place');
  // withheld or absent detail: the plain line, total untouched
  for (const v of [view(null), view([])]) {
    const out = W.html(ctx(v), {});
    assert.ok(!/data-wf-toggle="other"/.test(out) && /data-row="other"/.test(out) && /stackSummary\.income\.other\.amount/.test(out));
  }
}
// 1b only the authorized item line can enter the payload: a packet row that also carries raw note text, a note field or a bank
// description publishes none of it; the one displayed field is held to the observer's bound; a non-item note never becomes it
{
  const { displayedItemNote } = require('../scripts/provider-observe.js');
  assert.equal(displayedItemNote('item: Invented gift'), 'Invented gift');
  assert.equal(displayedItemNote('plain note about the deposit'), null, 'a non-item note is never a displayed note');
  assert.equal(displayedItemNote('first line\nitem: Invented gift'), 'Invented gift', 'the item line counts on whichever line it stands');
  const w = world();
  w.categories.push({ id: 122, name: 'Third income', is_income: true });
  w.transactions.push(H.lm({ date: '2026-10-12', amount: -300, category: 120, account: 'chequing-a', payee: 'Invented gift giver', notes: 'plain note about the deposit' }));
  w.transactions.push(H.lm({ date: '2026-10-13', amount: -75, category: 122, account: 'chequing-a', payee: 'Invented third payer', notes: 'item: Invented item' }));
  const { data, error } = H.dataOf(w); assert.ifError(error);
  const o = data.liveOverlay;
  const rows = o.currentPeriodActuals.transactions;
  const plain = rows.find(t => t.amount === -300), item = rows.find(t => t.amount === -75);
  plain.notes = 'RAW SECRET NOTE'; plain.note = 'RAW SECRET NOTE'; plain.bankDescription = 'RAW BANK TEXT'; plain.displayedPayee = 'Invented gift giver';
  item.displayedNote = 'Invented item\u0007' + ' x'.repeat(80); item.displayedPayee = 'Invented third payer'; item.bankDescription = 'RAW BANK TEXT';
  const run = extra => F.recommend(data.plan, w.asOf, { debts: data.debts, currentPeriodActuals: o.currentPeriodActuals, operatingPlan: o.operatingPlan,
    observedCash: o.observedCash, ...extra }).payPeriodViews.find(p => p.timelineRole === 'current').stackSummary.income.other;
  // ledger text injected on a transaction row is never read: with no projection the list names nothing
  const bare = run({});
  assert.ok(bare.items.every(i => !i.name && !i.note), 'row fields are not an identity source');
  assert.ok(!/RAW/.test(JSON.stringify(bare)), 'no raw note, note field or bank description in the payload');
  // a projection entry is held to the observer's bound at publication: control characters out, 60 characters
  const other = run({ otherIncomeReceipts: [{ id: plain.id, name: 'Invented gift giver' }, { id: item.id, note: 'Invented item\u0007' + ' x'.repeat(80) }] });
  const payload = JSON.stringify(other);
  assert.ok(!/RAW/.test(payload), 'no raw note, note field or bank description in the payload');
  const first = other.items.find(i => i.counted === 300), second = other.items.find(i => i.counted === 75);
  assert.equal(first.note, undefined, 'a deposit with no item line publishes no note');
  assert.equal(first.name, 'Invented gift giver');
  assert.ok(second.note && Array.from(second.note).length <= 60 && !/[\u0000-\u001f]/.test(second.note), 'the displayed field is bounded and clean');
  // and the DOM prints only name and the item line, whatever else an item carries
  const html = W.html(ctx(view([{ date: '2026-10-12', name: 'Invented payer', note: 'Invented item', counted: 300, notes: 'RAW SECRET NOTE', bankDescription: 'RAW BANK TEXT', rawNote: 'RAW' }])), {});
  assert.ok(!/RAW/.test(html) && /Invented payer/.test(html), 'the page prints the name and nothing raw from a row');
  const itemOnly = W.html(ctx(view([{ date: '2026-10-12', note: 'Invented item', counted: 300, notes: 'RAW SECRET NOTE', bankDescription: 'RAW BANK TEXT', rawNote: 'RAW' }])), {});
  assert.ok(!/RAW/.test(itemOnly) && /Invented item/.test(itemOnly), 'the page prints the item line and nothing else from a row');
}
// 4 a detail that does not sum is withheld by Forecast, the line stays (mutant: remove the parity check)
{
  const src = fs.readFileSync(require.resolve('../public/forecast-page-publication.js'), 'utf8');
  assert.ok(/if \(sum === Math\.round\(out\.other\.amount \* 100\)\) out\.other\.items = items;/.test(src), 'parity check present');
}
// 5 a receipt with both a payer name and an item line prints the payer, once, and not the item line (tech lead's ruling, 2026-12-22)
{
  const both = rowsOf(W.html(ctx(view([{ date: '2026-10-12', name: 'Invented payer', note: 'Birthday gift', counted: 300 }])), {}))[0];
  assert.equal(both.split('Invented payer').length, 2, 'the payer, once');
  assert.ok(!both.includes('Birthday gift') && /\$300\b/.test(both), 'its amount and no item line');
}
process.stdout.write('PASS Other income receipt list\n');
