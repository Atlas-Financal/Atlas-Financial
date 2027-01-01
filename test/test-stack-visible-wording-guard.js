'use strict';

// Invented publications at the consumer seam; the real Stack shell,
// waterfall, cards and sheet dispatch draw them. No live packet is loaded.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const Forecast = require('../public/forecast');
const fixture = require('./fixtures/savings-daily-consumer-data');
const { loadStackPage } = require('./lib/budget-page-harness');

const START = '2026-10-02', DAY = '2026-10-05', END = '2026-10-15';
const TRUST_WORD = /\b(?:estimated|calculated|to\s+confirm|pending)\b/i;
const ROOT = path.resolve(__dirname, '../public');
const figure = (amount, trust = 'estimated') => ({ amount, trust, reasons: [] });
const card = {
  id: 'invented-card', label: 'Invented Card', minimum: figure(13), target: figure(53),
  paidBack: figure(19), spent: figure(53), stillToPayBack: figure(34),
  // #2281 (b): the Stack row prints repaid over spent; this invented card states its repayment (19 of its 53) so the printed row stays observable.
  currentPurchaseRepayment: figure(19),
  minimumCovered: { value: true, trust: 'calculated' }, status: 'to-go',
  transactions: [{ name: 'Invented Card Purchase', date: DAY, amount: 7, pending: true }],
};
const tripRow = pending => ({
  key: 'invented-trip', label: 'Invented Trip', memberDetails: [],
  commitmentCost: { taggedSpend: { status: 'known', amount: 17,
    recon: [{ displayedPayee: 'Invented Trip Purchase', date: DAY, amount: 17, pending }] } },
});

function published({ reviewHold, pendingSavings }) {
  const budget = { id: 'invented-food', label: 'Invented Food', spent: 23, planned: 41,
    remaining: 18, plannedTrust: 'calculated', spentTrust: 'estimated', reconMatchesSpent: true,
    recon: [{ displayedPayee: 'Invented Food Purchase', date: DAY, amount: 23, pending: true }] };
  const bill = { id: 'invented-bill', label: 'Invented Bill (estimated timing)', date: DAY,
    amount: 39, stackBillPart: 'other', paidState: 'not-paid', stackBillPaid: false };
  return { payPeriodViews: [{
    start: START, end: END, role: 'active', timelineRole: 'current', evidenceState: 'actual',
    bills: [bill], householdBudget: [budget],
    budgetProgress: { household: { spent: figure(23),
      planned: reviewHold ? { status: 'to-confirm' } : figure(41, 'calculated') } },
    ...(reviewHold ? { budgetHoldStatus: 'to-confirm' } : { budgetHold: 41 }),
    stackSummary: {
      surplus: reviewHold ? { status: 'to-confirm', amount: null } : { amount: 90, trust: 'estimated',
        terms: { income: 223, bills: 39, household: 41, mortgage: 0, credit: 53 } },
      bills: { other: 39, paid: 0, trust: 'estimated' },
      credit: {
        lines: [reviewHold ? { ...card, cardActivityHold: true, cardActivityAsOf: DAY } : card],
        totals: { paidBack: figure(19), target: figure(53), currentRepaid: figure(19), currentSpent: figure(53), targetCovered: { value: false, trust: 'calculated' } },
      },
      savings: { details: [tripRow(pendingSavings)],
        items: [{ id: 'invented-trip', label: 'Invented Trip', saved: 31, needed: 73, trust: 'estimated' }],
        totals: { saved: 31, needed: 73, trust: 'calculated' } },
      billsAccount: { status: 'ready', now: { amount: 260, asOf: DAY },
        transactions: [{ label: 'Invented Bank Entry', date: DAY, amount: 11, pending: true, direction: 'out' }] },
    },
  }], billHistory: { [bill.id]: [
    { date: DAY, paidState: 'not-paid', amountBasis: 'schedule', amount: 39, trust: 'estimated' },
  ] } };
}

async function open(state, mutation) {
  const data = fixture();
  data.debts = [{ id: card.id, label: card.label }];
  const original = fs.readFileSync;
  try {
    if (mutation) {
      const [file, anchor, replacement] = mutation;
      fs.readFileSync = function (name, ...rest) {
        const source = original.call(this, name, ...rest);
        if (name !== path.join(ROOT, file)) return source;
        assert.equal(source.split(anchor).length, 2, 'one renderer mutation anchor');
        return source.replace(anchor, () => replacement);
      };
    }
    const page = await loadStackPage({ data, Forecast: {
      ...Forecast, recommend: () => published(state),
    } });
    assert.equal(page.status(), 'rendered');
    assert.equal(page.selectedKey(), START);
    return page;
  } finally {
    fs.readFileSync = original;
  }
}

const decode = text => text.replace(/&(#\d+|#x[\da-f]+|amp|lt|gt|quot|apos|nbsp);/gi, (whole, code) => {
  if (code[0] !== '#') return { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }[code] || whole;
  const n = /^#x/i.test(code) ? parseInt(code.slice(2), 16) : Number(code.slice(1));
  return n <= 0x10ffff ? String.fromCodePoint(n) : whole;
});
const compact = text => decode(text).replace(/\s+/g, ' ').trim();

// The two CSS-clipped descriptors are not printed copy. Strip only their exact
// markup; do not discard aria-hidden content in general (it may still paint).
const SR = /<span class="(?:sc-sr|stack-credit-sr)">(spent \/ budget|repaid current purchases \/ current purchases)<\/span>/g;
function printed(html, separating = false) {
  return compact(html.replace(SR, '')
    .replace(/<\/?(?:header|section|div|button|summary|details|ul|li|h[1-6]|p|dl|dt|dd|br)\b[^>]*>/gi, ' ')
    .replace(/<[^>]+>/g, separating ? ' ' : ''));
}

// Remove only a specific phrase at its approved location and fixture state,
// once. Repetition, extra wording and copies elsewhere still fail.
// OD-060: label the bank's own pending transaction, not its global cash trust.
// #2124 owner review scope: explicit held Budget/Surplus and per-card status.
const BANK_PENDING = /(<li class="sc-row sc-acct sc-pending"><span><b class="sc-n">Invented Bank Entry<\/b><span class="sc-d">Oct 5 · )Pending(<\/span>)/;
const RULES = {
  cards: [BANK_PENDING],
  'waterfall hold': [
    // Wording: a withheld Budget line and Surplus print the withheld dash, not the words "to confirm".
    /(<li class="wf-line " data-row="budget">(?:(?!<\/li>)[\s\S])*?<span class="wf-dash" role="img" aria-label="not available">)—(<\/span>)/,
    /(<div class="wf-slab" data-row="surplus"><div class="sl">[^<]*(?:<[^>]+>[^<]*)*?<\/div><span class="n"[^>]+><\/span><span class="wf-dash" role="img" aria-label="not available">)—(<\/span>)/,
  ],
  'cards hold': [
    // Wording: the held Budget head prints the withheld dash, not "to confirm".
    /(<details class="sc-card sc-budget"[^>]*><summary[^>]*>(?:(?!<\/summary>)[\s\S])*?<span class="sc-f">)—(<\/span>)/,
    BANK_PENDING,
  ],
  // Wording: the held card sheet no longer prints "Purchases to confirm"; it reads its date and Spent / Paid back / Still owing
  // (hand: 53 - 19 = 34) and the withheld transactions dash.
  'card sheet hold': [/(<\/button><\/div><p>)As of Oct 5(<\/p><dl><div><dt>Spent<\/dt><dd class="stack-n">\$53<\/dd><\/div><div><dt>Paid back<\/dt><dd class="stack-n">\$19<\/dd><\/div><div><dt>Still owing<\/dt><dd class="stack-n">\$34<\/dd><\/div><\/dl><h4 class="stack-sheet-txh" aria-label="Card transactions">Transactions<\/h4><p><span class="stack-credit-dash" role="img" aria-label="not available">—<\/span><\/p>)/],
};

function guard(where, html) {
  assert.ok(html, `${where}: expected live markup`);
  for (const rule of RULES[where] || []) {
    assert.match(html, rule, `${where}: allowed status rendered in its own place`);
    html = html.replace(rule, '$1$2');
  }
  // Check both inline flow and separated cells: do not miss a word broken by
  // inline decoration, or a phrase rendered across different spans.
  for (const separating of [false, true]) {
    assert.doesNotMatch(printed(html, separating), TRUST_WORD, `${where}: only approved visible wording`);
  }
  for (const title of html.matchAll(/(?:^|\s)title=(?:"([^"]*)"|'([^']*)')/gi)) {
    assert.doesNotMatch(compact(title[1] ?? title[2]), TRUST_WORD, `${where}: only approved visible wording`);
  }
}

async function scan(state = {}, mutation) {
  const page = await open(state, mutation), ctx = page.context(), { sandbox } = page;
  const root = page.document.getElementById('stack-root');
  guard('shell', root.innerHTML);
  guard('timeline', page.blockHtml('timeline'));
  guard('period header', root.querySelector('[data-stack-period-head]').innerHTML);
  for (const selector of ['[data-stack-updated]', '[data-stack-refresh-status]']) {
    const label = root.querySelector(selector).textContent;
    if (label) assert.doesNotMatch(compact(label), TRUST_WORD, 'shell status: only approved visible wording');
  }
  const waterfall = sandbox.StackWaterfall.html(ctx, { creditOpen: true });
  assert.match(waterfall, /data-wf-toggle="credit" aria-expanded="true"/);
  const stateName = state.reviewHold ? ' hold' : '';
  const cards = page.blockHtml('cards'), credit = page.blockHtml('credit');
  guard('waterfall' + stateName, waterfall);
  guard('cards' + stateName, cards);
  guard('Credit card', credit);
  for (const kind of ['bills', 'budget', 'savings', 'billsacct']) {
    assert.ok(cards.includes(`data-stack-card="${kind}"`), `expected the ${kind} card`);
  }
  // Exact lists also catch any descriptor words outside the trust vocabulary.
  const creditDrop = waterfall.match(/<ul class="wf-cards"[^>]*>([\s\S]*?)<\/ul>/)?.[1];
  const creditStack = credit.match(/<ul class="stack-credit-list"[^>]*>([\s\S]*?)<\/ul>/)?.[1];
  assert.equal(printed(creditDrop ?? '', true), 'Invented Card $19 / $53', 'waterfall Credit descriptors');
  assert.equal(printed(creditStack ?? '', true), 'Invented Card $19 / $53', 'Stack Credit descriptors');
  // Open every tap target from the actual output through the real sheet
  // dispatcher. Presence checks make an empty/broken renderer fail, not pass.
  const targets = [...new Set([...(`${waterfall}${cards}${credit}`).matchAll(/data-stack-sheet="([^"]+)"/g)].map(m => m[1]))];
  assert.deepEqual(targets.map(key => key.split(':')[0]).sort(), ['bill', 'budget', 'card', 'savings']);
  for (const key of targets) {
    const kind = key.split(':')[0];
    const html = sandbox.StackSheet.html(ctx, key);
    if (kind === 'savings') assert.match(html, /Invented Trip Purchase/, 'Savings spending row really rendered');
    guard(`${kind} sheet${kind === 'card' ? stateName : ''}`, html);
  }
}

test('Stack prints only approved wording across the published and scoped-hold views', async () => {
  await scan();
  await scan({ reviewHold: true });
});

test('Visible wording and Credit descriptor mutations fail at the affected surface', async () => {
  const mutants = [
    ['stack-waterfall.js', "'Other income', cell('other')", "'Other income estimated', cell('other')", /waterfall: only approved visible wording/],
    ['stack-cards.js', "return strip('savings', 'Savings', balanceLabel, known ? saved : null, known ? needed : null,", "return strip('savings', 'Savings calculated', balanceLabel, known ? saved : null, known ? needed : null,", /cards: only approved visible wording/],
    ['stack-sheet.js', "return head('Budget', item.label || '')", "return head('Budget', item.label + ' pending')", /budget sheet: only approved visible wording/],
    ['stack-sheet.js', "return head('Savings', item.label, dueText(item))", "return head('Savings', item.label, dueText(item)) + '<span>to</span><span>confirm</span>'", /savings sheet: only approved visible wording/],
    ['stack-cards.js', "return strip('savings', 'Savings', balanceLabel, known ? saved : null, known ? needed : null,", "return strip('savings', 'Savings Pending', balanceLabel, known ? saved : null, known ? needed : null,", /cards: only approved visible wording/],
    ['stack-waterfall.js', '${due}</span></span></li>`;', 'Minimum ${due}</span></span></li>`;', /waterfall Credit descriptors/],
    ['stack-credit.js', '<b>${esc(line.label)}${star}</b>', '<b>${esc(line.label)}${star} Target</b>', /Stack Credit descriptors/],
  ];
  for (const [file, anchor, replacement, failure] of mutants) {
    await assert.rejects(scan({}, [file, anchor, replacement]), failure);
  }
});

// Executable strict witness while the separate #2150 change is in flight.
// Current production appends Pending here; it is not an allowed exception.
// Run with ATLAS_PROVE_OD089_SAVINGS=1 node --test test/test-stack-visible-wording-guard.js.
if (process.env.ATLAS_PROVE_OD089_SAVINGS === '1') {
  test('OD-089: a sorted pending Savings purchase has no visible status word', () => scan({ pendingSavings: true }));
}
