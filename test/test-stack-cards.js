// Stack page B3: Bills, Budget and Savings cards (no Mortgage card). Invented figures only.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const file = path.join(__dirname, '..', 'public', 'stack-cards.js');

// --- invented published view (shapes from #1426 stackSummary, #1429 paidState, existing budgetProgress) ---
const view = {
  start: '2026-01-01',
  stackSummary: { bills: { mortgage: 1234.56, cardMinimums: [{ debtId: 'card-a', amount: 77.77 }], other: 888.88, trust: 'calculated', paid: 111.11, paidTrust: 'calculated' } },
  bills: [
    // Each counted row carries Forecast's place for it in the split (stackBillPart) and the amount it counts
    // there (stackBillAmount); the page groups by that alone. The carried row is not counted, so it has no mark.
    { id: 'hydro', date: '2026-01-05', label: 'Hydro', amount: 111.11, paidState: 'paid', stackBillPart: 'other', stackBillAmount: 111.11, stackBillPaymentEvidence: 'posted-equal', stackBillAmountTrust: 'calculated', stackBillPaid: true },
    { id: 'phone', date: '2026-01-07', label: 'Phone', amount: 222.22, paidState: 'not-paid', stackBillPart: 'other', stackBillAmount: 222.22, stackBillPaymentEvidence: 'none', stackBillAmountTrust: 'calculated', stackBillPaid: false },
    { id: 'old', label: 'Carried one', amount: 999.99, paidState: 'carried' },
    { id: 'mortgage', date: '2026-01-02', label: 'Mortgage', amount: 1234.56, paidState: 'not-paid', stackBillPart: 'mortgage', stackBillAmount: 1234.56, stackBillPaymentEvidence: 'none', stackBillAmountTrust: 'calculated', stackBillPaid: false },
    { id: 'cardmin', label: 'Card A minimum', amount: 77.77, paidState: 'paid', stackBillPart: 'cardMinimum', stackBillAmount: 77.77, stackBillDebtId: 'card-a' },
  ],
  budgetProgress: { household: { actual: { amount: 333.33 }, planned: { amount: 666.66 } } },
  householdBudget: [
    { id: 'groceries', label: 'Groceries', spent: 123.45, planned: 400 },
    { id: 'fun', label: 'Fun <money>', spent: 10.1, planned: 50.5 },
    { label: 'Hidden', informational: true, spent: 5, planned: 5 },
  ],
};
const ctx = (v, key) => ({ data: {}, plan: {}, recommendation: { payPeriodViews: [v] }, selectedPeriodKey: key === undefined ? '2026-01-01' : key, Forecast: {} });

let registered = {};
global.window = undefined;
// B5: the cards read the shell's one trust rule, so the stub carries the real shell's rule and budget reader.
const shell = (() => {
  const sandbox = { window: {}, location: { search: '' }, URLSearchParams, Intl, Map, Number, String, Object, Array, JSON, Math, console };
  require('vm').runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'public', 'stack-shell.js'), 'utf8'), sandbox);
  return sandbox.window.StackBlocks;
})();
const STUB = globalThis.StackBlocks = { register: (n, f) => { registered[n] = f; }, isEstimated: shell.isEstimated, estClass: shell.estClass,
  budgetTrust: shell.budgetTrust, barWidth: shell.barWidth, money: shell.money, pairMoney: shell.pairMoney, billName: shell.billName };
delete require.cache[require.resolve(file)];
const mod = require(file);
assert.deepStrictEqual(registered, {}, 'Node import does not register a browser renderer');
require('vm').runInNewContext(fs.readFileSync(file, 'utf8'), { window: { StackBlocks: STUB } });
assert.strictEqual(typeof registered.cards, 'function', 'registers as cards');
const { buildCardsHTML } = mod;

// Independent of the page: whole dollars, half away from zero ($888.88 prints $889), U+2212 for a negative.
const fmt = n => { const d = Math.floor(Math.abs(n) + 0.5); return (n < 0 && d ? '−' : '') + '$' + String(d).replace(/\B(?=(\d{3})+(?!\d))/g, ','); };
const amounts = html => (html.replace(/<[^>]+>/g, ' ').match(/−?\$[\d,]+(?:\.\d\d)?/g) || []);

// 1. every printed amount equals a published value it names; nothing computed
const html = buildCardsHTML(ctx(view));
const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'stack-cards.css'), 'utf8');
const allowed = new Set([888.88, 1234.56, 111.11, 222.22, 333.33, 666.66, 123.45, 400, 10.1, 50.5].map(fmt));
const printed = amounts(html);
assert(printed.length > 0);
printed.forEach(a => assert(allowed.has(a), 'unpublished amount printed: ' + a));
// each card's headline is exactly its published value
const card = k => html.split('data-stack-card="' + k + '"')[1].split('</details>')[0];
// Dale (2026-11-20, "bills needs the paid/owed"): Forecast's paid over the Bills total, as Budget prints spent / budget.
assert(card('bills').includes('<span class="sc-f">' + fmt(111.11) + '<i> / ' + fmt(888.88) + '</i></span>'), 'bills headline = stackSummary.bills.paid / .other');
assert(card('budget').includes(fmt(333.33)) && card('budget').includes(fmt(666.66)));
assert(!html.includes('data-stack-card="mortgage"') && !html.includes(fmt(1234.56)) && !html.includes('--sc-mortgage'), 'there is no Mortgage card and its amount is on no card');
// the go button's text: everything inside <span class="sc-go"> once its tags are removed (the chevron is an svg, so none)
const goText = h => { const m = /<span class="sc-go"[^>]*>([\s\S]*?)<\/span>/.exec(h); if (!m) throw new Error('no go button'); return m[1].replace(/<[^>]*>/g, '').trim(); };
assert(goText('<summary><span class="sc-go" aria-hidden="true"><svg></svg></span></summary>') === '', 'control: an svg-only go button has no text');
assert(goText('<summary><span class="sc-go" aria-hidden="true">Open</span></summary>') === 'Open', 'control: the check reports text put in the go button');
assert((() => { try { goText('<summary></summary>'); return false; } catch (e) { return true; } })(), 'control: a head with no go button throws, never passes');
// every head carries the round go button, a chevron with no text, and mirrors its open state in aria-expanded
['bills', 'budget'].forEach(k => {
  const head = card(k).split('</summary>')[0];
  assert(/<summary aria-expanded="false">/.test(head) && /<span class="sc-go" aria-hidden="true"><svg class="sc-chev"/.test(head), k + ' head: aria-expanded and the go button');
  assert(goText(head) === '', k + ' go button has no text', JSON.stringify(goText(head)));
});
// the open state reaches the head's aria-expanded
{
  const listeners = {};
  const c = { innerHTML: '', addEventListener: (t, fn, cap) => { (listeners[t] = listeners[t] || []).push({ fn, cap }); } };
  require("../public/stack-cards.js").render(c, ctx(view));
  const attrs = { 'aria-expanded': 'false' };
  const sum = { setAttribute: (n, v) => { attrs[n] = v; } };
  // A card (the handler listens on the pile and acts only on a card: reorderable stacks put each card in its own slot).
  const det = { querySelector: () => sum, hasAttribute: () => true, classList: { contains: c => c === 'sc-card' } };
  listeners.toggle[0].fn({ target: det });
  assert(listeners.toggle[0].cap === true && attrs['aria-expanded'] === 'true', 'opening a card sets aria-expanded on its head');
  det.hasAttribute = () => false; listeners.toggle[0].fn({ target: det });
  assert(attrs['aria-expanded'] === 'false', 'closing it clears aria-expanded');
}
// excluded: mortgage, card minimum and carried rows are not in Bills; their amounts never appear there
['Mortgage', 'Card A minimum', 'Carried one'].forEach(n => assert(!card('bills').includes(n), n + ' leaked into Bills'));
assert(!card('bills').includes(fmt(77.77)) && !card('bills').includes(fmt(999.99)));
assert(!html.includes(fmt(999.99)) && !html.includes('Hidden'));
// rows: item, amount, and the check for a matched payment (#1465, Dale); no status word visible (owner direction)
const CHECK = '<span class="sc-check" role="img" aria-label="Paid">\u2713</span>';
const rowOf = (h, label) => h.split('<li class="sc-row sc-bill').slice(1).map(x => x.split('</li>')[0]).find(x => x.includes('>' + label + '<'));
assert(rowOf(card('bills'), 'Hydro').includes(CHECK), 'a paid row shows the check');
assert(!rowOf(card('bills'), 'Phone').includes('sc-check') && !rowOf(card('bills'), 'Phone').includes('\u2713'), 'an unpaid row shows no mark');
for (const k of ['bills', 'budget']) {
  // Screen-reader-only words (sc-sr, hidden by the CSS proved below) are not visible text.
  const visible = card(k).replace(/<span class="sc-sr">[^<]*<\/span>/g, ' ').replace(/<[^>]+>/g, ' ');
  assert(!/paid|Paid|Not paid/.test(visible), 'no status word is visible on ' + k);
}
assert(!/ of \d+ paid|paid \/ total/.test(html), 'no paid count or descriptor on the strips');
assert(rowOf(card('bills'), 'Hydro').includes(fmt(111.11)) && rowOf(card('bills'), 'Phone').includes(fmt(222.22)), 'the amount stays');
{
  const mp = JSON.parse(JSON.stringify(view)); mp.bills[3].stackBillPaymentEvidence = 'posted-equal'; mp.bills[3].stackBillPaid = true;
  const mh = buildCardsHTML(ctx(mp));
  assert(!/mortgage/i.test(mh), 'a paid mortgage row prints nothing on the cards (its sheet opens from the waterfall)');
  const unk = JSON.parse(JSON.stringify(view)); unk.bills[0].stackBillPaymentEvidence = 'maybe'; unk.bills[3].stackBillPaymentEvidence = 'maybe';
  // The check is Forecast's flag alone (stackBillPaid true): an absent or non-boolean flag renders none.
  unk.bills[0].stackBillPaid = 'maybe'; delete unk.bills[3].stackBillPaid;
  const u = buildCardsHTML(ctx(unk));
  assert(!u.includes('sc-check') && !u.includes('\u2713'), 'an unknown evidence word renders no check');
  const nul = JSON.parse(JSON.stringify(view)); nul.bills[0].stackBillAmount = null;
  const n = buildCardsHTML(ctx(nul)).split('data-stack-card="bills"')[1].split('</details>')[0];
  assert(rowOf(n, 'Hydro').includes('<span class="sc-a">\u2014</span>') && !/[$]0/.test(n), 'an unpublished amount is a dash, never a zero');
}
// membership is Forecast's mark only (stackBillPart), never this page's own rule
{
  // A plain bill named "mortgage" that Forecast files under other stays in Bills; a row with no mark is listed nowhere.
  const look = JSON.parse(JSON.stringify(view));
  look.bills.push({ id: 'mortgage', date: '2026-01-09', label: 'Mortgage lookalike', amount: 44.44, paidState: 'not-paid', stackBillPart: 'other', stackBillAmount: 44.44 });
  look.bills.push({ id: 'unmarked', date: '2026-01-10', label: 'Unmarked', amount: 55.55, paidState: 'not-paid' });
  const lh = buildCardsHTML(ctx(look));
  const of = k => lh.split('data-stack-card="' + k + '"')[1].split('</details>')[0];
  assert(of('bills').includes('Mortgage lookalike'), 'a plain bill named mortgage stays in Bills, by its mark');
  assert(!lh.includes('Unmarked') && !lh.includes(fmt(55.55)), 'a row with no mark is listed nowhere');
  // The row prints the amount the split counts there, not the row's own amount.
  const counted = JSON.parse(JSON.stringify(view)); counted.bills[0].stackBillAmount = 131.31;
  const ch = buildCardsHTML(ctx(counted)).split('data-stack-card="bills"')[1].split('</details>')[0];
  assert(rowOf(ch, 'Hydro').includes(fmt(131.31)) && !rowOf(ch, 'Hydro').includes(fmt(111.11)), 'a row prints its stackBillAmount');
  // No marks at all (Forecast could not say): the heads stay, no row is listed.
  const bare = JSON.parse(JSON.stringify(view));
  bare.bills.forEach(b => { delete b.stackBillPart; delete b.stackBillAmount; delete b.stackBillDebtId; });
  const bh = buildCardsHTML(ctx(bare));
  assert(!/sc-row sc-bill/.test(bh) && bh.includes(fmt(888.88)), 'unmarked rows: the heads, and no bill row');
}
// category rows read spent of planned; markup is escaped
assert(card('budget').includes(fmt(123.45)) && card('budget').includes(fmt(400)));
assert(card('budget').includes('Fun &lt;money&gt;'));
// closed strips: native <details>, no `open` attribute
assert(!/<details[^>]* open/.test(html));

// 2. not published => nothing, never $0
const bare = JSON.parse(JSON.stringify(view));
bare.stackSummary.bills = { mortgage: null, cardMinimums: null, other: null, trust: 'unavailable' };
bare.budgetProgress.household = { actual: { amount: null }, planned: { amount: null } };
// A withheld split marks no row (Forecast publishStackBillParts; proved in forecast-authorized-additions).
bare.bills.forEach(b => { delete b.paidState; delete b.stackBillPart; delete b.stackBillAmount; delete b.stackBillDebtId; delete b.stackBillPaymentEvidence; delete b.stackBillAmountTrust; });
bare.householdBudget = [{ label: 'X', spent: null }];
const h2 = buildCardsHTML(ctx(bare));
assert(!/\$0(\.00)?\b/.test(h2) && amounts(h2).length === 0, 'unpublished figure printed');
assert(/class="sc-f">\u2014</.test(h2), 'an unpublished headline is a dash'); assert(!/[$]0(\.00)?\b/.test(h2));
assert(!h2.includes('sc-check') && !h2.includes('\u2713'), 'no check without paidState');
const none = { start: '2026-01-01' }; // no stackSummary at all (#1426 not merged)
assert.strictEqual(amounts(buildCardsHTML(ctx(none))).length, 0);
assert.strictEqual(buildCardsHTML(ctx(view, 'zzz')), '', 'unknown period renders nothing');
assert.strictEqual(buildCardsHTML(null), '');
// a published zero is a real value and prints
const z = JSON.parse(JSON.stringify(view)); z.stackSummary.bills.other = 0;
assert(buildCardsHTML(ctx(z)).includes('$0<'));

// Every selector must start with html.stack-view. An at-rule wrapper line (@media ... {) is not a selector, so it is skipped;
// the selectors nested inside it are still checked.
function unscopedSelectors(text) {
  return text.replace(/\/\*[\s\S]*?\*\//g, '').match(/[^{}]+(?=\{)/g)
    .map(x => x.trim()).filter(x => !x.startsWith('@'))
    .flatMap(x => x.split(',').map(y => y.trim())).filter(x => !x.startsWith('html.stack-view '));
}
assert.deepStrictEqual(unscopedSelectors('@media (max-width:359px){html.stack-view .a{x:1}}'), [], 'an @media wrapper with scoped selectors passes');
assert.deepStrictEqual(unscopedSelectors('@media (max-width:359px){.a{x:1}}'), ['.a'], 'an unscoped selector inside @media still fails');
assert.deepStrictEqual(unscopedSelectors('html.stack-view .a, .b{x:1}'), ['.b'], 'an unscoped selector in a list still fails');
assert.deepStrictEqual(unscopedSelectors('.a{x:1}'), ['.a'], 'an unscoped top-level selector still fails');

// card colours: every kind's variable is defined in the CSS file
['bills', 'budget', 'savings'].forEach(k => assert(css.includes('--sc-' + k + ':'), 'css var missing: ' + k));
// both themes: fixed fills with dark ink, so no theme-dependent rule is needed; every selector is scoped
assert.deepStrictEqual(unscopedSelectors(css), [], 'selectors scoped');

// Savings card (owner rule 2026-11-20, invented values): nothing until published
assert(!html.includes('data-stack-card="savings"'), 'savings renders nothing until published');
const withSavings = s => { const v = JSON.parse(JSON.stringify(view)); v.stackSummary.savings = s; return v; };
const savingsOf = v => { const h = buildCardsHTML(ctx(v)); const p = h.split('data-stack-card="savings"')[1]; return p ? p.split('</details>')[0] : null; };
const txt = h => h.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

// Savings (owner rule, Dale 2026-11-20): the balance poured nearest due first. Head "$saved / $needed" with the bar;
// one row per goal "$saved / $needed" with its own bar; Unallocated last, only when above $0; dashes when withheld.
const POURED = { items: [
  { id: 'club', label: 'Club <fund>', saved: 95, needed: 230, trust: 'calculated' },
  { id: 'home', label: 'Home', saved: 24, needed: 24, trust: 'calculated' },
  { id: 'trip', label: 'Trip', saved: 0, needed: 40, trust: 'calculated' }],
  totals: { balance: 160, saved: 119, needed: 294, unallocated: 41, trust: 'calculated', reasons: ['owner-rule:balance-poured-nearest-due-first', 'balance-current'] } };
const cur = savingsOf(withSavings(POURED));
assert(cur.includes('class="sc-f">' + fmt(119) + '<i> / ' + fmt(294) + '</i>'), 'head: total saved / total needed');
assert(cur.includes('style="width:' + shell.barWidth(119, 294) * 100 + '%"'), 'head bar = barWidth(saved, needed)');
// Savings blitz S2 (lead brief, 2026-12-09): every goal row has one format, "$funded of $needed", with no badge and no bar, funded or not.
assert(cur.includes('<span class="sc-a">' + fmt(95) + '<i> of ' + fmt(230) + '</i></span>') && !/sc-mini/.test(cur),
  'a partly saved goal: "$95 of $230", no bar on any goal row');
assert(cur.includes('<span class="sc-a">' + fmt(24) + '<i> of ' + fmt(24) + '</i></span>'), 'a goal funded to its need reads the same way: funded of goal');
assert(!/sc-badge|sc-fd|\bfunded<|Funded</.test(cur), 'no badge and no "funded" wording on any row');
assert(!/\$0 spent/.test(cur), 'no Spent is published for an untagged goal, so none is shown and no $0 is invented');
assert(cur.includes('<span class="sc-a">$0<i> of ' + fmt(40) + '</i></span>'), 'a goal the pour has not reached: $0 of its need');
// One format at every funded level, to the cent.
{
  const row = (saved, needed) => savingsOf(withSavings({ items: [{ id: 'g', label: 'Edge', saved, needed, trust: 'calculated' }],
    totals: { balance: 100, saved, needed, unallocated: 0, trust: 'calculated', reasons: [] } }));
  assert(txt(row(3600, 3600)).includes('$3,600 of $3,600') && !/sc-badge/.test(row(3600, 3600)), 'funded = needed: funded of goal');
  assert(txt(row(3600.01, 3600)).includes('of $3,600') && !/sc-badge/.test(row(3600.01, 3600)), 'funded above needed: funded of goal');
  assert(!/sc-badge/.test(row(3599.99, 3600)) && /3,599\.99|3,600/.test(txt(row(3599.99, 3600))), 'one cent short: funded of goal');
  assert(txt(row(0, 3000)).includes('$0 of $3,000'), '$0 of $3,000');
  assert(!/sc-badge/.test(row(null, 3600)) && !/sc-badge/.test(row(3600, null)), 'a withheld figure is a dash or a bare figure, never a badge');
}
assert(cur.includes('Club &lt;fund&gt;') && !cur.includes('<fund>'), 'goal names are escaped');
assert(!/sc-full|sc-mini/.test(cur), 'no bar on any goal row, funded or not, nor on Unallocated (the head keeps its bar)');
assert(/<b class="sc-n">Unallocated<\/b><\/span><span class="sc-a">\$41<\/span><\/li><\/ul>$/.test(cur), 'Unallocated is the last row, its amount alone');
assert(txt(cur).indexOf('Club') < txt(cur).indexOf('Home') && txt(cur).indexOf('Home') < txt(cur).indexOf('Trip'), 'goals print in Forecast\'s pour order');
amounts(cur).forEach(a => assert([119, 294, 95, 230, 24, 0, 40, 41].map(fmt).includes(a), 'unpublished amount ' + a));
assert(!cur.includes(fmt(160)), 'the balance itself is not printed (the head is saved / needed)');
assert(!/moved|entitlement|this period/.test(txt(cur)), 'no period words');
// Nothing left over: no Unallocated row
{
  const v = JSON.parse(JSON.stringify(POURED)); v.totals.unallocated = 0;
  assert(!/Unallocated/.test(savingsOf(withSavings(v))), 'unallocated $0: no row');
  v.totals.unallocated = null;
  assert(!/Unallocated/.test(savingsOf(withSavings(v))), 'unallocated withheld: no row');
}
// The balance withheld: the card stays, a dash head and a dash on every goal, names kept, no amount at all
const nt = savingsOf(withSavings({ items: [{ id: 'club', label: 'Club', saved: null, needed: null, trust: 'unavailable' },
  { id: 'home', label: 'Home', saved: null, needed: null, trust: 'unavailable' }],
  totals: { balance: null, saved: null, needed: null, unallocated: null, trust: 'unavailable', reasons: ['owner-rule:balance-poured-nearest-due-first', 'balance-unavailable'] } }));
assert(nt && /class="sc-f">\u2014</.test(nt) && (nt.match(/<span class="sc-a">\u2014<\/span>/g) || []).length === 2 && /Club/.test(nt) && /Home/.test(nt),
  'balance withheld: the card stays with every goal name and a dash, never hidden');
assert(amounts(nt).length === 0 && !/sc-full|sc-mini/.test(nt) && /<i style="width:0%">/.test(nt), 'balance withheld: no amount, no goal bar, an empty head track');
// Forecast publishes null on every period but the current and next: no card
{
  const v = withSavings(null);
  assert(savingsOf(v) === null, 'null savings: no card');
  ['current', 'next', 'future', 'past', undefined].forEach(role => { const w = withSavings(POURED); w.timelineRole = role; assert(savingsOf(w) !== null, 'the card follows what Forecast publishes, not the role: ' + role); });
}
assert(savingsOf(withSavings({ items: [], totals: { saved: null, entitlement: null } })) === null, 'empty savings renders nothing');
// When all the goals are due, Forecast publishes the balance as the head and the remainder as the only row.
const balanceCard = (balance, unallocated, balanceTrust, trust) => savingsOf(withSavings({
  items: [], totals: { balance, unallocated, balanceHeadTrust: balanceTrust, trust }
}));
const allDue = balanceCard(100, 15, 'calculated', 'estimated');
assert(allDue && txt(allDue).includes('Savings Balance $100') && /class="sc-f">\$100<\/span>/.test(allDue),
  'the reported balance heads the all-due card with its own trust');
assert(/Unallocated<\/b><\/span><span class="sc-a">\$15<\/span>/.test(allDue) && amounts(allDue).length === 2,
  'only the remaining money is shown as unallocated, drawn like every other figure (no estimate styling)');
assert(txt(balanceCard(50, 0, 'calculated', 'estimated')).includes('Unallocated $0'), 'an exhausted balance explicitly shows zero left');
const unknownDue = balanceCard(50, null, 'estimated', 'unavailable');
assert(/class="sc-f">\$50<\/span>/.test(unknownDue) && txt(unknownDue).includes('Unallocated —'),
  'the dated balance prints plain when the unallocated amount is unknown, which is still a dash');
assert(amounts(balanceCard(null, null, 'unavailable', 'unavailable')).length === 0, 'unavailable all-due figures show dashes');
// #1802: an item past its date stays listed with its tally only (no saved or needed). When no row is still in the
// pour, Forecast publishes the balance head beside that row; the card heads with the balance, never "$0 / $0".
{
  const tallyOnly = savingsOf(withSavings({
    items: [{ id: 'row:trip', label: 'Trip', saved: null, needed: null, trust: 'unavailable' }],
    totals: { balance: 50, saved: 0, needed: 0, unallocated: 50, balanceHeadTrust: 'calculated', trust: 'calculated' },
  }));
  assert(tallyOnly && txt(tallyOnly).includes('Savings Balance $50') && /class="sc-f">\$50<\/span>/.test(tallyOnly)
    && !/\$0<i> \/ \$0/.test(tallyOnly), 'tally-only rows: the reported balance heads the card, not $0 / $0');
  assert(/Trip/.test(tallyOnly) && txt(tallyOnly).includes('Unallocated $50'), 'tally-only rows: the row stays listed and the balance shows as unallocated');
}

// card colours: every kind's variable is defined in the CSS file
['bills', 'budget', 'savings'].forEach(k => assert(css.includes('--sc-' + k + ':'), 'css var missing: ' + k));
// both themes: fixed fills with dark ink, so no theme-dependent rule is needed; every selector is scoped
assert.deepStrictEqual(unscopedSelectors(css), [], 'selectors scoped');

// strips are numbers only: Budget reads the spent figure, then "of" the budget figure in the muted style, no words
{
  const b = card('budget');
  assert(b.includes('<span class="sc-f">' + fmt(333.33) + '<i> / ' + fmt(666.66) + '</i></span>'), 'Budget strip: X / Y');
  assert(!/<span class="sc-s">/.test(b) && b.includes('<span class="sc-sr">spent / budget</span>'),
    'Budget head: no visible grey subtitle (Dale, 2026-11-20); the words stay as screen-reader-only text');
  assert(/\.sc-sr\{position:absolute;width:1px;height:1px;[^}]*clip:rect\(0 0 0 0\)/.test(fs.readFileSync(path.join(__dirname, '..', 'public', 'stack-cards.css'), 'utf8')),
    'the screen-reader-only class really hides the words');
  assert(!/<span class="sc-s">/.test(card('bills')) && !/<span class="sc-sr">/.test(card('bills')), 'Bills head: no subtitle, visible or hidden (no wording beyond the approved design)');
}

// 2b. sheet contract: each published row carries the right attribute, is focusable and a button; no savings rows
const attr = (h, v) => h.includes('data-stack-sheet="' + v + '" role="button" tabindex="0"');
assert(attr(card('bills'), 'bill:hydro@2026-01-05') && attr(card('bills'), 'bill:phone@2026-01-07'));
assert(!card('bills').includes('mortgage:') && !card('bills').includes('bill:old@'));
assert(attr(card('budget'), 'budget:groceries') && attr(card('budget'), 'budget:fun'));
assert(!/mortgage:mortgage@/.test(html), 'no card opens a mortgage sheet');
const noId = JSON.parse(JSON.stringify(view)); delete noId.bills[0].date; delete noId.householdBudget[0].id;
const nh = buildCardsHTML(ctx(noId));
assert(!nh.includes('bill:hydro') && !nh.includes('budget:groceries'), 'no attribute without the ids');
assert(!savingsOf(withSavings(POURED)).includes('data-stack-sheet'));
// Enter / Space act as a click
{
  let handler = null, clicked = 0;
  const cont = { addEventListener: (n, f) => { if (n === 'keydown') handler = f; }, innerHTML: '' };
  require(file).render(cont, ctx(view));
  assert(handler && cont.innerHTML.includes('data-stack-sheet'));
  // A row inside a card (the handler listens on the pile, so it acts only on rows of this block's cards).
  const row = { getAttribute: () => 'bill:hydro@2026-01-05', click: () => clicked++, closest: sel => (sel === '.sc-card' ? {} : null) };
  ['Enter', ' ', 'a'].forEach(key => handler({ key, target: row, preventDefault() {} }));
  assert.strictEqual(clicked, 2, 'Enter and Space click; other keys do not');
  const outside = { getAttribute: () => 'card:visa', click: () => clicked++, closest: () => null };
  handler({ key: 'Enter', target: outside, preventDefault() {} });
  assert.strictEqual(clicked, 2, 'a sheet row outside the cards (Credit\'s own button) is left to its own handler');
}

// 2c. trust has no look (owner decision, Dale, 2026-11-23: "remove all estimate styling"). These views differ from the
// plain one only in published trust words, never in an amount, so the cards must render byte-for-byte the same: an
// estimated or projected figure draws exactly as a calculated one, and the word never appears.
{
  const plain = buildCardsHTML(ctx(view));
  const e = JSON.parse(JSON.stringify(view));
  e.budgetProgress.household.actual.trust = 'estimated';
  e.householdBudget[0].plannedTrust = 'estimated';
  e.stackSummary.bills.trust = 'estimated';
  e.stackSummary.bills.paidTrust = 'estimated';
  e.bills.forEach(b => { if (b.stackBillAmount != null) b.stackBillAmountTrust = 'estimated'; });
  const eh = buildCardsHTML(ctx(e));
  assert(eh === plain, 'estimated budget, bills and bill-row trust: the cards render exactly as the calculated ones');
  assert(!/estimated/i.test(eh) && !/stack-est/.test(eh), 'no estimate word and no estimate class in the DOM');
  // A row with no sheet target, and one whose sheet headline is a dash: both draw plain too (no fallback soft look).
  const nt = JSON.parse(JSON.stringify(view));
  nt.bills[1].stackBillAmountTrust = 'estimated'; delete nt.bills[1].date;
  nt.bills[0].stackBillAmountTrust = 'estimated';
  const ntPlain = JSON.parse(JSON.stringify(view)); delete ntPlain.bills[1].date;
  assert(buildCardsHTML(ctx(nt)) === buildCardsHTML(ctx(ntPlain)), 'an estimated row with no sheet target draws plain');
  {
    STUB.isEstimated = shell.isEstimated;
    globalThis.StackSheet = { billHeadline: (c, row) => (row.id === 'phone' ? { amount: 222.22, trust: 'estimated' } : { amount: null, trust: null }) };
    try {
      assert(buildCardsHTML(ctx(nt)) === buildCardsHTML(ctx(ntPlain)), 'with a sheet module present, estimated rows still draw plain');
    } finally { delete globalThis.StackSheet; }
  }
  // A projected period: no figure is drawn differently for being projected.
  const pv = JSON.parse(JSON.stringify(view)); pv.evidenceState = 'projected';
  assert(!/stack-est/.test(buildCardsHTML(ctx(pv))), 'a projected period: no estimate class on any card');
  // Savings: an estimated dated balance draws as the same balance would when calculated.
  const savingsWith = trust => withSavings({ items: [{ id: 'r', label: 'Rainy', saved: 3, needed: 8, trust }],
    totals: { balance: 5, saved: 3, needed: 8, unallocated: 2, trust, reasons: [] } });
  const se = savingsOf(savingsWith('estimated'));
  assert(se === savingsOf(savingsWith('calculated')) && !/estimated/i.test(se), 'an estimated savings card draws exactly as a calculated one');
  assert(!/stack-est/.test(css), 'the css has no estimate style');
}
// 2d. a completed period whose original plan Forecast withholds: no category denominator, no progress bar
{
  const h = JSON.parse(JSON.stringify(view));
  h.budgetProgress.household.planned = { amount: null, trust: 'unavailable' };
  const hh = buildCardsHTML(ctx(h)), b = hh.split('data-stack-card="budget"')[1].split('</details>')[0];
  assert(!b.includes(fmt(400)) && !b.includes(fmt(50.5)) && !/sc-mini"><i style="width:[1-9]/.test(b) && /sc-mini"><i style="width:0%"/.test(b),
    'withheld plan: not printed, and each row draws an empty track, never a guessed fill');
  assert(b.includes(fmt(123.45)), 'spent still printed');
}

// 2f. the bar fill comes from the shell's shared StackBlocks.barWidth; no local ratio helper
assert(!/drawWidth/.test(fs.readFileSync(file, 'utf8')), 'local drawWidth removed');
{
  const wide = JSON.parse(JSON.stringify(view)); wide.householdBudget[0].spent = 200; wide.householdBudget[0].planned = 400;
  const b = buildCardsHTML(ctx(wide)).split('data-stack-card="budget"')[1];
  assert(b.includes('style="width:' + shell.barWidth(200, 400) * 100 + '%"'), 'row bar = barWidth(spent, planned)');
  const zero = JSON.parse(JSON.stringify(view)); zero.householdBudget[0].planned = 0;
  assert(buildCardsHTML(ctx(zero)).split('data-stack-card="budget"')[1].includes('width:0%'), 'no whole: empty bar');
}

// 2g. no explanatory words anywhere on the cards (owner rule): names, numbers, bars and the check only
{
  const all = withSavings(POURED);
  all.stackSummary.bills.trust = 'estimated'; all.budgetProgress.household.actual.trust = 'estimated';
  all.bills[0].stackBillPaymentEvidence = 'posted-equal'; all.bills[3].stackBillPaymentEvidence = 'posted-equal'; all.bills[0].stackBillPaid = all.bills[3].stackBillPaid = true;
  // the screen-reader-only Budget words are not visible text; they are removed before the visible-word check
  const visible = buildCardsHTML(ctx(all)).replace(/<[^>]+>/g, ' ').replace('spent / budget', ' ');
  assert(!/needs|set aside|planned|spent|estimated|projected|confirm|excludes|moved|entitlement|paid|period/i.test(visible), 'a word label is visible: ' + visible);
}

// 3. no money arithmetic in the page code
const src = fs.readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
assert(!/\.reduce\(/.test(src), 'no reduce over money');

// 4. no-flag: nothing outside this file loads it, and without a shell nothing renders
const index = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
// B1's index.html loads the file after the shell; loading the file itself only registers a function
// (no element, style, listener or fetch).
assert(index.indexOf('/stack-shell.js') < index.indexOf('/stack-cards.js'), 'cards file loads after the shell');
assert(!/document\.(createElement|write)|addEventListener\('(DOMContentLoaded|load)/.test(fs.readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').split('function render')[0]), 'no load-time side effects');
registered = {}; delete globalThis.StackBlocks; delete require.cache[require.resolve(file)];
require(file); // loads inertly with no StackBlocks
assert.deepStrictEqual(registered, {});
globalThis.StackBlocks = STUB; // the checks below render again, through the shell's money format
// Completed grouping is a layout change only: native disclosure, unchanged targets, and no effect on open rows.
{
  const current = { key: 'fixture-finished', completed: { plannedCost: 25, trust: 'calculated' } };
  const closed = { key: 'fixture-closed', label: 'Fixture closed goal', ownerPaid: true, completed: { plannedCost: 20 } };
  const open = { id: 'fixture-open', label: 'Fixture open goal', saved: 10, needed: 12 };
  const finished = { id: current.key, label: 'Fixture finished goal', saved: 0, needed: 0 };
  const totals = { saved: 10, needed: 12, unallocated: 5 };
  const markup = (items, details) => buildCardsHTML(ctx(withSavings({ items, details, totals })));
  const shown = markup([finished, open], [current, closed]);
  const parts = /<details class="sc-completed"><summary><b>COMPLETED<\/b><\/summary>([\s\S]*?)<\/details>/.exec(shown);
  assert(parts, 'the Completed disclosure exists and has no open attribute');
  assert(parts[1].includes('data-stack-sheet="savings:fixture-finished"'), 'the current-period completed goal keeps its sheet');
  assert(parts[1].includes('data-stack-sheet="savings:fixture-closed"'), 'the previously closed goal keeps its sheet');
  assert(!parts[1].includes('Fixture open goal'), 'open goals stay outside the group');
  assert(shown.indexOf('Fixture open goal') < parts.index && shown.indexOf('Unallocated', parts.index) > parts.index + parts[0].length,
    'the group follows open goals and precedes Unallocated');
  assert(!markup([open], []).includes('class="sc-completed"'), 'no empty disclosure for an open-only card');
  assert(markup([], [closed]).includes('data-stack-sheet="savings:fixture-closed"'), 'a closed-only card still lists the goal');
}
console.log('test-stack-cards: ok');



// B: the bar lives in the head (always visible closed), the bar follows the design's sizes, no dashed outline, Savings peach
{
  const css1 = fs.readFileSync(path.join(__dirname, '..', 'public', 'stack-cards.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const sh = fs.readFileSync(path.join(__dirname, '..', 'public', 'stack.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const cr = fs.readFileSync(path.join(__dirname, '..', 'public', 'stack-credit.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  ['bills', 'budget'].forEach(k => {
    const head = card(k).split('</summary>')[0];
    assert(/<span class="sc-bar[^"]*" aria-hidden="true"><i style="width:[\d.]+%"><\/i><\/span>/.test(head), k + ': the bar is in the head, so it shows closed');
    assert(!/<\/summary>[\s\S]*sc-bar/.test(card(k).replace(/<li[\s\S]*?<\/li>/g, '')), k + ': no second bar below the head');
  });
  assert(/\.sc-bar\{[^}]*height:8px[^}]*margin-top:12px/.test(css1) && /\.sc-card\[open\] \.sc-bar\{height:12px;margin-top:14px\}/.test(css1), 'bar: 8px closed with 12px above, 12px open with 14px above');
  assert(/\.sc-card\[open\] \.sc-f\{font-size:52px/.test(css1), 'the open head figure is 52px');
  assert(!/dashed/.test(css1 + cr) && !/stack-(credit-bar|credit-minibar|sheet-bar)[^{]*\{[^}]*dashed/.test(sh), 'no dashed outline on any bar');
  assert(!/stack-est/.test(css1), 'no estimate style on any bar (owner decision, Dale, 2026-11-23)');
  assert(/--sc-savings:#ffcfb3/.test(css1) && !/--sc-savings:#b4ead3/.test(css1), 'Savings is peach, not mint');
  assert(/\.stack-chev \{[^}]*width: 14px; height: 14px/.test(cr), 'Credit\'s chevron is the same 14px as the other cards\' (not stretched by the global svg rule)');
  // an unpublished budget figure: a dash and an empty track, never a $0 or a guessed fill
  const nb = JSON.parse(JSON.stringify(view)); nb.budgetProgress.household.actual = null; nb.householdBudget = [];
  const b0 = buildCardsHTML(ctx(nb)).split('data-stack-card="budget"')[1].split('</summary>')[0];
  assert(/—/.test(b0) && /<i style="width:0%">/.test(b0) && !/\$0/.test(b0), 'a withheld Budget head: a dash and an empty track');
}

// B (rows and bars): mini bars show (block), every sheet row has its chevron, Bills bar stays empty until a paid figure is published
{
  const css1 = fs.readFileSync(path.join(__dirname, '..', 'public', 'stack-cards.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const cr = fs.readFileSync(path.join(__dirname, '..', 'public', 'stack-credit.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  assert(/\.sc-mini\{display:block;height:6px;border-radius:3px/.test(css1), 'the category mini bar is a block with its 6px height (an inline span would draw nothing)');
  const rows = h => (h.match(/<li class="sc-row[^>]*data-stack-sheet[\s\S]*?<\/li>/g) || []);
  ['bills', 'budget'].forEach(k => {
    const rs = rows(card(k));
    assert(rs.length > 0 && rs.every(r => /<svg class="sc-cv"/.test(r)), k + ': every row that opens a sheet carries its chevron');
  });
  assert(/<svg class="sc-cv"/.test(rowOf(card('bills'), 'Hydro')) === true, 'a bill row ends with its chevron');
  // The Bills bar fills paid / owed through the shell's one drawing ratio, as Budget's: 111.11 / 888.88 = 12.5%.
  assert(/<span class="sc-bar[^"]*" aria-hidden="true"><i style="width:12.5%"><\/i><\/span>/.test(card('bills').split('</summary>')[0]),
    'bills: the bar fills paid / owed (12.5%)');
  const np = JSON.parse(JSON.stringify(view)); np.stackSummary.bills.paid = null; np.stackSummary.bills.paidTrust = 'unavailable';
  const nh = buildCardsHTML(ctx(np)).split('data-stack-card="bills"')[1].split('</details>')[0].split('</summary>')[0];
  assert(/<span class="sc-bar" aria-hidden="true"><i style="width:0%"><\/i><\/span>/.test(nh) && !/[$]0</.test(nh),
    'bills: an unpublished paid is a dash and an empty track, never $0 or a fill from the total');
  assert(/\.sc-f>\[role=img\]\{font-size:\.6em/.test(css1) && /\.stack-credit-figure\[data-unpublished\] \{ font-size: 14\.4px/.test(cr),
    'a withheld head figure is a small dash like the "/ b" part, not a big minus');
}

// C1 S4 B2: a real recommendation whose operating plan is unavailable. Replaces the classic page's printed "unavailable
// Plan surface lists no bills or Household Budget planned dollars" (test-plan-calendar-waterfalls.js section 18): with the
// plan unavailable Forecast publishes no bills total and no budget figures for the current period, and the cards must
// print no amount for it, never $0. The trusted control prints its published figures; a mutant printing $0 is caught.
{
  const H = require('./acceptance/harness.js');
  const F = require('../public/forecast.js');
  const w = H.baseWorld();
  w.transactions = [H.lm({ date: '2026-10-09', amount: -1400, category: 'Payroll', account: 'chequing-a', payee: 'Invented employer' })];
  w.bills = [{ id: 'hydro', label: 'Invented hydro', amount: 90, frequency: 'monthly', day: 12, confidence: 'confirmed' }];
  const { data, packet, error } = H.dataOf(w);
  if (error) throw error;
  const base = { debts: data.debts, currentPeriodActuals: packet };
  const trusted = F.recommend(data.plan, w.asOf, base);
  const unavailable = F.recommend(data.plan, w.asOf, Object.assign({ operatingPlan: 'unavailable', operatingPlanNote: 'Current plan unavailable. The dated opening is stale.' }, base));
  const active = rec => rec.payPeriodViews.find(v => v.role === 'active');
  const cardsOf = (rec, view, builder) => (builder || buildCardsHTML)({ data, plan: data.plan, recommendation: rec, selectedPeriodKey: view.start, Forecast: F });
  const aT = active(trusted), aU = active(unavailable);
  assert(unavailable.operatingPlanUnavailable === true && aU.stackSummary.bills.other == null
      && aU.budgetProgress.household.planned.amount == null && aU.budgetProgress.household.actual.amount == null
      && aT.stackSummary.bills.other === 90 && aT.budgetProgress.household.planned.amount === 400,
    'independent facts: the trusted current period publishes bills $90 and a $400 budget plan, the unavailable one publishes neither');
  const htmlT = cardsOf(trusted, aT), htmlU = cardsOf(unavailable, aU);
  assert(amounts(htmlT).includes('$90') && amounts(htmlT).includes('$400'), 'control: the trusted current period prints its $90 bills and $400 budget plan');
  assert(amounts(htmlU).length === 0, 'the unavailable current period prints no amount on the cards: ' + JSON.stringify(amounts(htmlU)));
  assert(!/[$]0(?![\d.,])/.test(htmlU), 'and nothing reads $0');
  // Mutation: print an unpublished figure as $0; the unavailable period then prints money and the checks above fail.
  const src = fs.readFileSync(file, 'utf8');
  const target = 'return isNum(v) ? root.StackBlocks.money(v) : null;';
  assert(src.split(target).length === 2, 'the mutation target appears once');
  const Module = require('module');
  const mm = new Module(file);
  mm.filename = file;
  mm.paths = Module._nodeModulePaths(path.dirname(file));
  mm._compile(src.replace(target, 'return root.StackBlocks.money(isNum(v) ? v : 0);'), file);
  const mutantHtml = cardsOf(unavailable, aU, mm.exports.buildCardsHTML);
  assert(amounts(mutantHtml).length > 0, 'mutant: printing an unpublished figure as $0 shows money on the unavailable period and is caught');
  console.log('PASS unavailable-plan period prints no amount on the cards (real recommendation, control, $0 mutant)');
}

// Bill names print without their timing qualifiers (owner decision, Dale, queued 2026-11-22): the shell's one rule,
// StackBlocks.billName. Invented labels; the published label itself is unchanged.
{
  const n = shell.billName;
  assert.strictEqual(n('Rehearsal room (estimated timing)'), 'Rehearsal room');
  assert.strictEqual(n('Rehearsal room (Estimated Timing) '), 'Rehearsal room');
  assert.strictEqual(n('Car insurance \u2014 15 August posting unknown'), 'Car insurance');
  assert.strictEqual(n('Car insurance - 15 August posting unknown'), 'Car insurance');
  assert.strictEqual(n('Car insurance posting unknown'), 'Car insurance');
  assert.strictEqual(n('Hydro'), 'Hydro', 'a plain label is untouched');
  assert.strictEqual(n('Mid-month top-up'), 'Mid-month top-up', 'a hyphen alone is not a qualifier');
  assert.strictEqual(n('Car-insurance posting unknown'), 'Car-insurance', 'a hyphen inside a name is not the qualifier dash');
  assert.strictEqual(n('Car-insurance \u2014 9 March posting unknown'), 'Car-insurance', 'a hyphenated name keeps its hyphen before the dash');
  assert.strictEqual(n('(estimated timing)'), '(estimated timing)', 'an all-qualifier label prints as given, never empty');
  assert.strictEqual(n(null), '');
  const q = JSON.parse(JSON.stringify(view));
  q.bills[1].label = 'Phone (estimated timing)';
  q.bills[0].label = 'Hydro \u2014 15 August posting unknown';
  const qh = buildCardsHTML(ctx(q));
  assert(!/estimated timing|posting unknown/i.test(qh) && qh.includes('>Phone<') && qh.includes('>Hydro<'),
    'the Bills card rows print the names without the qualifiers');
  assert.strictEqual(q.bills[1].label, 'Phone (estimated timing)', 'the published label is not changed');
}
console.log('bill names and ungreyed bills: ok');
