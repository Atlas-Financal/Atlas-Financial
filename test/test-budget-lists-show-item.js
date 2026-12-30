'use strict';
/* The Budget lists show what was bought (owner, Dale, 2026-12-29, #2739; replaces the rule of #1853).
 *
 * The whole path: invented Lunch Money rows -> the provider reader -> the published packet -> Forecast -> the Stack page's
 * Budget sheets. One household buys once in each of twenty categories, from two bank accounts and a card, posted and
 * pending, with and without rows of its own for the two people. It is read three times: without notes, with an item
 * line on every row, and with other notes.
 *
 *   1. the table of the issue, on a category with a Budget row and on one without;
 *   2. every purchase and every refund on every Budget list shows its item text, a refund without one who sent it;
 *   3. apart from that text the packet, every figure and every row's class are the same;
 *   4. of the notes only the item text is ever published;
 *
 *   5. Amazon and PayPal without an item: the plain shop name and an asterisk, in the Budget lists, posted and pending (on a card and in a
 *      finished period: test/test-middleman-asterisk-on-card.js); an ordinary shop, a refund and a purchase with an item have none. The published names stay as the ledger has them.
 *
 * The short list the page shows when the settlement evidence is unavailable is proved in
 * test/test-settlement-evidence-publication-gating.js (N2).
 * Invented data only. `node test/test-budget-lists-show-item.js` */
const assert = require('node:assert/strict');
const H = require('./acceptance/harness');
const F = require('../public/forecast');
const { loadStackPage } = require('./lib/budget-page-harness');
const { withInventedCards } = require('./lib/invented-card-evidence');
const { MIDDLEMEN, checkMiddlemen } = require('./lib/middleman-lines');

const OWN = ['Groceries', 'Restaurants', 'Fuel', 'Utilities', 'Internet', 'Trip', 'Gifts', 'Uncategorised', 'Transfer'];
const MORE = ['Health', 'Shopping', 'Dale', 'Amanda', 'Household', 'Mortgage', 'Interest', 'Fees', 'Credit Card Payment', 'Business', 'Pets'];
const CARD = 9010;
const pay = () => H.lm({ id: 900000, date: '2026-10-09', amount: -1400, category: 'Payroll', account: 'chequing-a', payee: 'Invented employer' });

function world(people) {
  const w = H.baseWorld('2026-10-14');
  w.categories.push(...MORE.map((name, i) => ({ id: 301 + i, name, exclude_from_totals: name === 'Credit Card Payment' })));
  w.debts = withInventedCards(w.asOf, w.debts || []);
  w.accounts.push({ id: 'travelvisa', role: 'revolving-credit', collection: 'debts', label: 'Invented card', providerId: CARD, value: 0 });
  w.budget.push({ id: 'household', label: 'Household', class: 'essential', plannedPayday: 60, confidence: 'confirmed', from: ['Household'] });
  if (people) {
    for (const name of ['Dale', 'Amanda']) {
      w.budget.push({ id: name.toLowerCase() + '-guilt-free', label: name + ' guilt-free spending', class: 'discretionary',
        plannedPayday: 150, confidence: 'confirmed', from: [name] });
    }
  }
  return w;
}
const idOf = (w, name) => w.categories.find(c => c.name === name).id;

async function read(w) {
  H.resetCaptures();
  const { data, packet, error } = H.dataOf(w);
  assert.equal(error, null);
  const page = await loadStackPage({ data });
  assert.equal(page.status(), 'rendered');
  const ctx = page.context();
  const view = ctx.recommendation.payPeriodViews.find(v => v.role === 'active');
  const lines = [];
  for (const row of view.stackSummary?.budgetRows || view.householdBudget) {
    const html = page.sandbox.StackSheet.html(ctx, 'budget:' + row.id) || '';
    for (const m of html.matchAll(/stack-sheet-txl">([^<]*)<\/span><span class="stack-sheet-txa stack-n">([^<]*)</g)) {
      lines.push({ row: row.id, name: m[1], amount: m[2] });
    }
  }
  return { packet, plan: data.plan, advice: ctx.recommendation, lines };
}

async function table() {
  const cases = [
    ['item: Garden Hose', 'Garden Hose'],
    ['PayPal: Corner Books (receipt 2031-03-05)', 'Corner Books'],
    ['item: Lamp 20 watt (PayPal receipt 2031-03-05)', 'Lamp 20 watt'],
    [null, null], // the payee
  ];
  for (const category of ['Groceries', 'Health', 'Dale']) {
    const w = world(false);
    w.transactions = [pay(), ...cases.map(([notes], i) => H.lm({ id: 810000 + i, date: '2026-10-12', amount: 10 + i,
      account: 'chequing-b', payee: 'Invented payee ' + i, originalName: 'INVENTED BANK TEXT ' + i, notes, raw: { category_id: idOf(w, category) } }))];
    const { lines } = await read(w);
    assert.deepEqual(lines.map(line => [line.amount, line.name]),
      cases.map(([, name], i) => ['$' + (10 + i), name || 'Invented payee ' + i]), category);
  }
  const w = world(false);
  w.transactions = [pay(), H.lm({ id: 811000, date: '2026-10-12', amount: 25, account: 'chequing-a', category: 'Transfer',
    payee: 'Invented payee', originalName: 'INVENTED BANK TEXT', notes: 'item: ATM Cash Withdrawal' })];
  assert.deepEqual((await read(w)).lines, [{ row: 'other-spending', name: 'ATM Cash Withdrawal', amount: '$25' }]);
  console.log('PASS 1. the table of the issue, with and without a Budget row, and the cash withdrawal');
}

// The one thing that may differ: the item text, on a packet or list row, and the name a card's list prints from it.
const without = value => JSON.stringify(value, function (key, v) {
  return key === 'displayedNote' || key === 'displayName' || key === 'itemNamed' || key === 'refundName' || (key === 'name' && 'direction' in this) || (key === 'name' && 'kind' in this)
    || (key === 'label' && 'direction' in this) ? undefined : v;
});

async function everywhere(people) {
  const build = note => {
    const w = world(people);
    w.transactions = [pay()];
    let i = 0;
    for (const account of ['chequing-a', 'chequing-b', 'card']) {
      for (const name of [...OWN, ...MORE]) {
        for (const kind of ['posted', 'pending', 'credit']) {
          if (account === 'card' && kind === 'pending') continue;
          i++;
          w.transactions.push(H.lm({ id: 820000 + i, date: '2026-10-1' + (i % 4), amount: (kind === 'credit' ? -1 : 1) * (5 + i / 100),
            account: account === 'card' ? 'none' : account, providerAccountId: CARD, pending: kind === 'pending',
            payee: 'Shop ' + i, originalName: 'BANK ' + i, notes: note(i), raw: { category_id: idOf(w, name) } }));
        }
      }
    }
    return read(w);
  };
  const plain = await build(() => null);
  const item = await build(i => (i % 2 ? 'item: ' : 'PayPal: ') + 'Thing ' + i + ' (receipt 2031-03-05)\nHIDDENLINE');
  const other = await build(i => ['HIDDEN ' + i, 'gift item: HIDDEN ' + i, 'HIDDENLINE\nitems: HIDDEN', 'paid with PayPal: HIDDEN'][i % 4]);

  const purchases = item.lines.filter(line => !line.amount.startsWith('−'));
  assert.ok(purchases.length > 50 && new Set(purchases.map(line => line.row)).size === (people ? 6 : 4), 'every Budget list is read');
  // The amount names the row: 5 dollars and its number in cents.
  for (const line of purchases) {
    assert.equal(line.name, 'Thing ' + Math.round((Number(line.amount.slice(1)) - 5) * 100), line.row);
  }
  const refunds = lines => lines.filter(line => line.amount.startsWith('−'));
  assert.ok(refunds(item.lines).length > 5);
  // Money back says who sent it: the item text of its note, else the payee.
  const numbers = (lines, word) => refunds(lines).map(line => { assert.match(line.name, new RegExp('^' + word + ' \\d+$'), line.row); return line.name.slice(word.length); });
  assert.deepEqual(numbers(item.lines, 'Thing'), numbers(plain.lines, 'Shop'));
  assert.deepEqual(item.lines.map(line => [line.row, line.amount]), plain.lines.map(line => [line.row, line.amount]));

  assert.equal(without(item.packet), without(plain.packet), 'the packet differs in the item text only');
  assert.equal(without(item.advice), without(plain.advice), 'no figure moves');
  const classes = side => side.packet.transactions.map(tx => F.classifyCurrentPeriodTransaction(tx, side.plan,
    { packet: side.packet, currentPeriodActuals: side.packet }));
  assert.deepEqual(classes(item), classes(plain), 'every row is read the same way');

  assert.doesNotMatch(JSON.stringify([item, other]), /HIDDEN|receipt 2031/, 'no other note text is published');
  assert.equal(JSON.stringify(other.packet), JSON.stringify(plain.packet), 'another note publishes nothing at all');
  assert.deepEqual(other.lines, plain.lines);
  console.log('PASS 2-4. ' + purchases.length + ' purchases, ' + refunds(item.lines).length + ' refunds'
    + (people ? ', with' : ', without') + ' rows for the two people');
}

async function middlemen() {
  for (const pending of [false, true]) {
    const w = world(false);
    w.transactions = [pay(), ...MIDDLEMEN.map(([payee, , notes], i) => H.lm({ id: 830000 + i, date: '2026-10-12', amount: 10 + i, account: 'chequing-b', pending, payee, originalName: payee, notes, category: 'Groceries' })),
      H.lm({ id: 831000, date: '2026-10-13', amount: -3, account: 'chequing-b', payee: 'Amazon', originalName: 'Amazon', category: 'Groceries' })];
    H.resetCaptures();
    const { data, error } = H.dataOf(w);
    assert.equal(error, null);
    const page = await loadStackPage({ data }), ctx = page.context(), view = ctx.recommendation.payPeriodViews.find(v => v.role === 'active');
    checkMiddlemen(page.sandbox.StackSheet.html(ctx, 'budget:groceries'), pending ? 'pending' : 'posted');
    assert.deepEqual(Array.from(view.householdBudget.find(row => row.id === 'groceries').recon.filter(tx => tx.amount > 0), tx => tx.displayedPayee).sort(), MIDDLEMEN.map(([payee]) => payee).sort());
    assert.doesNotMatch(JSON.stringify(ctx.recommendation), /(?:Amazon|PayPal)[ \u00a0]\*/, 'the asterisk is the page\'s alone');
  }
  console.log('PASS 5. Amazon and PayPal without an item have an asterisk, posted and pending');
}

(async () => {
  await table();
  await everywhere(false);
  await everywhere(true);
  await middlemen();
})().catch(error => { console.error(error); process.exitCode = 1; });
