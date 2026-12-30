'use strict';

// Offline ledger re-sorts. All receipts, identities and balances are invented.
const assert = require('node:assert/strict');
const { whole: inDollars } = require('./lib/whole-dollars');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const H = require('./acceptance/harness');
const F = require('../public/forecast');
const Live = require('../scripts/live-plan');
const Memory = require('../scripts/server-observation-memory');
const { loadStackPage } = require('./lib/budget-page-harness');

// The aggregate fixture imports the default identity registry at load time.
// Supply only this world's bill rule and restore the module cache immediately.
const registry = require.resolve('../docs/connectivity/transaction-identity.json');
const previous = require.cache[registry];
require.cache[registry] = {
  id: registry,
  loaded: true,
  exports: {
    rules: [{ eventId: 'lamp', payeePattern: 'Invented utility', atlasAccountId: 'chequing-a', direction: 'debit' }],
    billPaymentPayees: []
  }
};
let world;
try {
  ({ world } = require('./fixtures/card-coverage-aggregate-world'));
} finally {
  if (previous) require.cache[registry] = previous;
  else delete require.cache[registry];
}
function source(file) {
  return fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
}
const renderer = { console, URLSearchParams, Intl, location: { search: '' } };
renderer.window = renderer;
vm.createContext(renderer);
vm.runInContext(source('public/stack-shell.js'), renderer);
const renderers = {};
renderer.StackBlocks.register = (name, fn) => {
  renderers[name] = fn;
};
for (const file of ['stack-waterfall', 'stack-credit', 'stack-sheet', 'stack-cards'])
  vm.runInContext(source('public/' + file + '.js'), renderer);
const cents = (n) => (typeof n === 'number' && Number.isFinite(n) ? Math.round(n * 100) : null);
const dollars = (c) => c / 100;
function parameters(index) {
  if (!index) return { base: 80, extra: 37, payment: 25, bill: 16, mortgage: 95, hold: 150, otherHold: 50 };
  let state = (0x5eedc0de ^ Math.imul(index, 2654435761)) >>> 0;
  const rand = (n) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return Math.floor((state / 4294967296) * n);
  };
  return {
    base: dollars(3000 + rand(5000)),
    extra: dollars(1100 + rand(2800)),
    payment: dollars(1000 + rand(3001)),
    bill: dollars(1400 + rand(1000)),
    mortgage: 80 + rand(50),
    hold: 130 + rand(60),
    otherHold: 45 + rand(30)
  };
}
function ledger(p, scenario) {
  const day = '2026-09-20',
    prior = '2026-09-19';
  const row = (acct, value, kind, id, attrs = {}) => [acct, value, attrs.date || day, kind, { id, ...attrs }];
  const charge = (v, id, attrs = {}) =>
    row('card', v, 'purchase', id, { payee: 'Invented shop', original_name: 'Invented terminal', ...attrs });
  const candidate = (attrs = {}) => charge(p.extra, 103, attrs);
  const bill = row('bills', p.bill, 'purchase', 105, {
    payee: 'Invented utility',
    original_name: 'Invented utility',
    category_name: 'Utilities'
  });
  const payment = row('bills', p.payment, 'cash', 104, {
    notes: 'card payment: Travel Visa',
    original_name: 'TFR-TO C/C'
  });
  const rows = [
    charge(p.base, 101, { payee: 'Invented grocer', original_name: 'Invented grocer', date: prior }),
    payment,
    bill
  ];
  const pair = (a, b) => rows.push(candidate({ id: 102, is_pending: true, ...a }), candidate(b));
  switch (scenario) {
    case 'base':
      break;
    case 'mapped':
      rows.push(candidate());
      break;
    case 'otherMapped':
      rows.push(candidate({ category_name: 'Fuel' }));
      break;
    case 'unknown':
      rows.push(candidate({ category_name: null }));
      break;
    case 'unmapped':
      rows.push(candidate({ category_name: 'Invented unlinked' }));
      break;
    case 'business':
      rows.push(candidate({ category_name: 'Invented business' }));
      break;
    case 'external':
      rows.push(candidate({ category_name: 'Invented external' }));
      break;
    case 'asTransfer':
      rows.push(candidate({ category_name: 'Transfer' }));
      break;
    case 'asPayment':
      rows.push(candidate({ category_name: 'Credit Card Payment' }));
      break;
    case 'rename':
      rows.push(candidate({ payee: 'New display name' }));
      break;
    case 'tag':
      rows.push(candidate({ tags: ['Invented errand'] }));
      break;
    case 'pending':
      rows.push(candidate({ id: 102, is_pending: true }));
      break;
    case 'pendingUnknown':
      rows.push(candidate({ id: 102, is_pending: true, category_name: null }));
      break;
    case 'twins':
      pair({}, {});
      break;
    case 'linkedChanged':
      pair({ date: prior, category_name: null }, { pending_transaction_id: 102, payee: 'New display name' });
      break;
    case 'distinctLookalike':
      pair({ date: prior, original_name: 'Invented terminal' }, {});
      break;
    case 'unlinkedRename':
      pair(
        { date: prior, original_name: null, payee: 'Old shop name' },
        { original_name: null, payee: 'New shop name' }
      );
      break;
    case 'duplicateExact':
      rows.push(candidate(), candidate());
      break;
    case 'duplicateConflict':
      rows.push(candidate(), candidate({ amount: p.extra + 1, payee: 'Different counterparty' }));
      break;
    case 'splitPieces':
    case 'groupChildren':
    case 'splitWithParent': {
      const first = Math.floor(cents(p.extra) / 2);
      const isGroup = scenario === 'groupChildren';
      if (scenario !== 'splitPieces')
        rows.push(
          candidate(
            isGroup
              ? {
                  is_group_parent: true,
                  children: [
                    { id: 106, plaid_account_id: 3004 },
                    { id: 107, plaid_account_id: 3004 }
                  ]
                }
              : { is_split_parent: true }
          )
        );
      const parent = isGroup ? { group_parent_id: 103 } : { split_parent_id: 103 };
      rows.push(charge(dollars(first), 106, parent), charge(dollars(cents(p.extra) - first), 107, parent));
      break;
    }
    case 'refund':
      rows.push(row('card', -p.extra, 'refund', 108, { payee: 'Invented grocer', kind: 'refund' }));
      break;
    case 'payerTransfer':
      payment[4].category_name = 'Transfer';
      rows.push(candidate());
      break;
    case 'payerRecategorized':
      payment[4].category_name = 'Groceries';
      rows.push(candidate());
      break;
    case 'plainTransfer':
    case 'plainPayment':
    case 'plainRecategorized':
      Object.assign(payment[4], {
        payee: 'Invented counter',
        original_name: 'Invented counter',
        category_name: {
          plainTransfer: 'Transfer',
          plainPayment: 'Credit Card Payment',
          plainRecategorized: 'Groceries'
        }[scenario]
      });
      rows.push(candidate());
      break;
    case 'payerRename':
      payment[4].payee = 'Invented display alias';
      rows.push(candidate());
      break;
    case 'billRename':
      bill[4].payee = 'New bill display name';
      rows.push(candidate());
      break;
    case 'billTransfer':
      bill[4].category_name = 'Transfer';
      rows.push(candidate());
      break;
    case 'stale':
    case 'manual':
      rows.push(candidate());
      break;
    case 'oldSync':
      rows.splice(0, 1);
      break;
    case 'overLimitTransfer':
      rows.push(candidate({ category_name: 'Transfer' }));
      break;
    case 'twoCards':
      rows.push(candidate(), row('card2', 19, 'purchase', 111, { payee: 'Second shop' }));
      break;
    case 'reverseOrder':
      rows.push(candidate());
      rows.reverse();
      break;
    case 'carry':
    case 'lateCarry': {
      return world(
        [
          ['bills', 20, '2026-09-26', 'cash'],
          ['card', -20, '2026-09-26', 'credit'],
          ...(scenario === 'lateCarry' ? [['card', p.extra, '2026-09-27', 'purchase']] : [])
        ],
        {
          asOf: '2026-10-05',
          minimumDate: '2026-09-25',
          edit(x) {
            x.payload.accounts.forEach((a) => (a.last_fetch = x.asOf + 'T17:00:00Z'));
            // Only a shortfall against a statement minimum carries (Dale, #821 7551918654; #2379): the 25 is the card's
            // recorded statement minimum, due and scheduled 2026-09-25.
            x.data.plan.obligations[0].statementOccurrences = [{ scheduledDate: '2026-09-25', dueDate: '2026-09-25',
              minimum: 25, currency: 'cad', confidence: 'confirmed' }];
          }
        }
      );
    }
    default:
      throw Error(scenario);
  }
  return world(rows, {
    twoCards: scenario === 'twoCards',
    edit(x) {
      const plan = x.data.plan;
      x.payload.tags = [];
      x.payload.categories = [];
      x.payload.pendingCoverage.truncated = false;
      plan.budget.categories[0].plannedPayday = p.hold;
      plan.budget.categories[0].plannedWeekly = p.hold / 2;
      plan.budget.categories.push({
        id: 'fuel',
        label: 'Fuel',
        from: ['Fuel'],
        class: 'essential',
        plannedPayday: p.otherHold,
        confidence: 'confirmed'
      });
      plan.budget.excluded = [{ from: 'Invented business' }, { from: 'Invented external' }];
      plan.bills = [
        {
          id: 'lamp',
          label: 'Invented utility',
          frequency: 'monthly',
          day: 20,
          amount: p.bill,
          confidence: 'confirmed',
          payee: 'Invented utility'
        }
      ];
      plan.obligations.push({
        id: 'mortgage',
        label: 'Invented mortgage',
        debtId: 'mortgage',
        effect: 'payment',
        frequency: 'once',
        date: '2026-09-24',
        amount: p.mortgage,
        confidence: 'confirmed',
        payingAccount: 'chequing-a'
      });
      x.payload.accounts.forEach((a) => (a.last_fetch = day + 'T17:00:00Z'));
      if (scenario === 'twoCards')
        plan.obligations.push({
          id: 'second-min',
          label: 'Second minimum',
          debtId: 'mbna',
          effect: 'payment',
          frequency: 'once',
          date: day,
          amount: 9,
          payingAccount: 'chequing-a',
          confidence: 'confirmed'
        });
      // Balances represent economic events, never split parent + children, or pending + posted twice.
      const card = x.payload.accounts[3];
      const onlyPending = ['pending', 'pendingUnknown'].includes(scenario);
      const addition = scenario === 'base' || onlyPending ? 0 : scenario === 'refund' ? -p.extra : p.extra;
      card.balance = dollars(40000 + cents(p.base) + cents(addition));
      if (scenario === 'oldSync') {
        card.last_fetch = '2026-08-01T17:00:00Z';
        card.balance = 401;
      }
      if (scenario === 'overLimitTransfer') {
        card.credit_limit = 400;
        x.data.debts[0].limit = 400;
      }
      if (scenario === 'manual') {
        delete card.last_fetch;
      }
      if (scenario === 'stale') {
        x.payload.transactionWindow.endDate = prior;
        card.last_fetch = prior + 'T17:00:00Z';
        for (const tx of x.payload.transactions) if (tx.date === day) tx.date = prior;
      }
    }
  });
}
function publication(x) {
  const { data } = Live.fromObservation(x);
  return fromServed(data);
}
function fromServed(data) {
  const rec = F.recommend(data.plan, F.budgetAsOf(data), F.budgetRecommendInputs(data, {}));
  const view =
    rec.payPeriodViews.find((v) => v.role === 'active') || rec.payPeriodViews.find((v) => v.timelineRole === 'current');
  const s = view.stackSummary,
    l = s.credit.lines.find((line) => line.id === 'travelvisa');
  return {
    data,
    rec,
    view,
    s,
    l,
    ctx: { data, plan: data.plan, recommendation: rec, selectedPeriodKey: view.start, Forecast: F }
  };
}

const seen = new Set();
const defects = new Set();
const knownFaults = new Set(); // KNOWN AFTER-THE-SWITCH display faults pinned in their current print (listed at the end)
let breakdownRuns = 0;
let active;
function defect(id, label, actual, expected) {
  assert.deepEqual(actual, expected, 'KNOWN-DEFECT ' + id + ' ' + label + ' (flip in the fixing PR)');
  defects.add(id + ' ' + label);
}
function observe(p, scenario, edit) {
  const x = ledger(p, scenario);
  if (edit) edit(x);
  active = { scenario, p, rows: x.payload.transactions, window: x.payload.transactionWindow };
  seen.add(scenario);
  return publication(x);
}
function capture(html, pattern, label) {
  const m = html.match(pattern);
  assert.ok(m, 'missing ' + label);
  return m[1];
}
const plain = (html) => html.replace(/<[^>]+>/g, '').trim();
const shown = (value) => (value === null ? '\u2014' : '$' + Math.round(value).toLocaleString('en-US'));
function cell(html, source) {
  const span = capture(
    html,
    new RegExp('(<span[^>]* data-source="' + source.replaceAll('.', '\\.') + '"[^>]*>[^<]*</span>)'),
    source
  );
  if (span.includes('data-unpublished="true"')) {
    assert.equal(plain(span), '');
    return null;
  }
  assert.match(plain(span), /^[+\u2212-]?\$[\d,]+(?:\.\d{2})?$/);
  return Number(plain(span).replace('\u2212', '-').replace(/[$,]/g, ''));
}
function waterfall(view, html) {
  const s = view.stackSummary,
    t = s.surplus.terms;
  const surplus = cell(html, 'stackSummary.surplus.amount');
  // Printed in whole dollars (Dale, 2026-12-29); the published terms below add up to the cent.
  assert.equal(surplus, s.surplus.amount === null ? null : inDollars(s.surplus.amount));
  if (!t) {
    assert.equal(s.surplus.amount, null);
    return;
  }
  const terms = [
    ['stackSummary.income.total.amount', s.income.total.amount],
    ['stackSummary.bills.other', s.bills.other],
    // OD-095: the Budget line prints the surplus's household term — the hold with the held
    // posted cash folded in — so there is no separate unassigned row to print.
    ['stackSummary.surplus.terms.household', t.household],
    ['stackSummary.bills.mortgage', s.bills.mortgage],
    ['stackSummary.surplus.terms.credit', t.credit]
  ];
  if (t.savingsItemSpending) terms.push(['stackSummary.surplus.terms.savingsItemSpending', t.savingsItemSpending]);
  // Since D3c the Credit line prints the planned-repayment totals, not the deduction, so the Credit term is
  // no longer a printed cell: it still enters the arithmetic from its published value (asserted finite here),
  // and the printed check covers the remaining terms and the Surplus itself.
  terms.forEach(([key, raw]) => {
    assert.ok(Number.isFinite(raw), key);
    if (key === 'stackSummary.surplus.terms.credit') return;
    assert.equal(cell(html, key), inDollars(raw), key);
  });
  // #1980: a card hold keeps the terms (printed above) but publishes no surplus amount: nothing to subtract to.
  if (s.surplus.amount === null) return;
  const subtract = ([income, ...outflows]) => income - outflows.reduce((a, b) => a + b, 0);
  assert.equal(cents(s.surplus.amount), subtract(terms.map(([, raw]) => cents(raw))), 'waterfall cents');
}
function cardTile(html, line) {
  const card = capture(
    html,
    new RegExp('(<li><button[^>]*data-stack-sheet="card:' + line.id + '"[\\s\\S]*?</li>)'),
    line.id + ' tile'
  );
  const figure = plain(
    capture(card, /<span class="stack-credit-fig stack-n">([\s\S]*?)<\/button>/, 'card figures')
  ).replace(/[\s\u203a]+$/g, '');
  assert.equal(/Minimum covered|stack-credit-tick/.test(card), false, 'the tile prints no check (owner, Dale, 2026-12-02)');
  if (line.id === 'heloc' || line.state === 'not-a-spend-card') {
    // The HELOC keeps its old reading (#1979: the plain published target; a target of 0 only because new charges are unknown is the dash).
    const unknownZero = line.target.reasons.includes('new-charges-unavailable');
    const target = line.target.amount === 0 ? (unknownZero ? ' / —' : '') : ' / ' + shown(line.target.amount);
    const paid = (line.paidBack.amount > 0 ? '+' : '') + shown(line.paidBack.amount);
    assert.equal(figure, paid + target, 'rendered paid / target');
    assert.equal(card.includes('stack-credit-x is-good'), line.targetCovered.value === true, 'rendered payoff claim');
    return;
  }
  // #2281 (b): a spend card's tile is its published proved repayment of current spending over its published spent: a dash for a withheld
  // figure, no slash when nothing was spent. Green only when repaid has reached a spent above zero on a current trust in a non-upcoming period.
  if (line.creditRow) {
    // the Credit tile prints Forecast's one published row pair, creditRow paid / total
    // (paid uncapped, no plus sign, no tick), display only. HAND VALUES: p0 Travel paid 25, total max(spent 80, minimum 25) = 80 -> '$25 / $80';
    // p1 paid 21.01, total 44.30 -> '$21.01 / $44.30' (3.8: the row prints what was paid, so a fractional figure keeps its cents).
    const row = line.creditRow;
    const whole = v => Math.round(v).toLocaleString('en-US');
    const centsText = v => v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const moneyLike = v => {
      if (v === null) return '\u2014';
      return (v < 0 ? '\u2212' : '') + '$' + (!Number.isInteger(v) ? centsText(Math.abs(v)) : whole(Math.abs(v)));
    };
    assert.equal(figure, moneyLike(row.paid) + ' / ' + moneyLike(row.total), 'R29: rendered creditRow paid / total');
    const repaidG = line.currentPurchaseRepayment, spentG = line.spent;
    const currentG = trust => ['calculated', 'verified'].includes(trust);
    const greenG = repaidG && spentG && repaidG.amount !== null && spentG.amount !== null && spentG.amount > 0 && repaidG.amount >= spentG.amount
      && currentG(repaidG.trust) && currentG(spentG.trust) && line.status !== 'upcoming';
    assert.equal(card.includes('stack-credit-x is-good'), !!greenG, 'rendered payoff claim');
    return;
  }
  const repaid = line.currentPurchaseRepayment, spent = line.spent;
  // Owner, 2026-12-10: proved-zero spending (published $0, no reasons, not held) prints the card's published minimum (or nothing) instead of a pair.
  const provedZero = spent.amount === 0 && !(spent.reasons || []).length && line.cardActivityHold !== true && ['calculated', 'verified', 'estimated'].includes(spent.trust);
  if (provedZero || (line.noFeed === true && spent.amount === null)) {
    const min = line.minimum && typeof line.minimum.amount === 'number' ? line.minimum.amount : null;
    const dueNone = min === 0 || (min === null && (line.minimum?.reasons || []).includes('no-minimum-due-in-period'));
    assert.equal(figure, min > 0 ? 'Minimum ' + shown(min) : dueNone ? '' : '—', 'rendered minimum-only right side');
    return;
  }
  // A card with no published spent and no published repayment (the completed carry period, Forecast: spent null/unavailable, repaid null):
  // the page prints the R18 no-activity $0 / $0 (marked data-stack-credit-no-activity), not the dash pair.
  // known after-the-switch display fault: closed-period unknown-zero cards print $0 / $0 instead of dashes (#1979).
  // Pinned in the product's current print (no product change); the dash pair is the correct form and is kept as a flip alarm.
  if (repaid.amount === null && spent.amount === null && line.cardActivityHold !== true) {
    assert.notEqual(figure, '— / —', 'KNOWN AFTER-THE-SWITCH #1979 is fixed in the product: assert the dash pair hard and delete this pin');
    assert.equal(figure, '$0 / $0', 'known after-the-switch display fault #1979: current print is the unpublished $0 / $0');
    assert.ok(/data-stack-credit-no-activity/.test(card), 'the false zero is marked no-activity (never a proved $0)');
    knownFaults.add('#1979 closed-period unknown-zero card ' + line.id + ' tile prints $0 / $0 instead of dashes');
    return;
  }
  const paidText = repaid.amount === null ? (line.cardActivityHold === true ? '—' : '$0') : (repaid.amount > 0 ? '+' : '') + shown(repaid.amount);
  const spentText = spent.amount === null ? (line.cardActivityHold === true ? ' / —' : ' / $0') : spent.amount === 0 ? '' : ' / ' + shown(spent.amount);
  assert.equal(figure, paidText + spentText, 'rendered repaid / spent');
  const current = trust => ['calculated', 'verified'].includes(trust);
  const green = repaid.amount !== null && spent.amount !== null && spent.amount > 0 && repaid.amount >= spent.amount
    && current(repaid.trust) && current(spent.trust) && line.status !== 'upcoming';
  assert.equal(card.includes('stack-credit-x is-good'), green, 'rendered payoff claim');
}
// The Credit breakdown identities, shared by every view that publishes a breakdown.
function breakdownIdentity(s, scopedPending, ids) {
  const breakdown = s.creditBreakdown;
  assert.ok(breakdown, 'breakdown published');
  const open = s.credit.lines.filter((l) => l.target.amount === null || cents(l.target.amount) > 0);
  const openIds = new Set(open.map((l) => l.id));
  // A card the stack prints a dash for keeps a dash row beside them (never $0) and is no part of the total, as of the head.
  for (const row of breakdown.rows) {
    const line = s.credit.lines.find(l => l.id === row.debtId);
    if (!line || openIds.has(row.debtId)) continue;
    // Scoped publication lists the independent lines even when their target
    // is a known zero. An unknown zero must still have an unpublished remainder.
    const knownZero = scopedPending && line.target.amount === 0 && !line.target.reasons.includes('new-charges-unavailable');
    assert.equal(row.amount, knownZero ? line.stillToPayBack.amount : null, 'a dash-only dropdown row is unpublished');
  }
  const counted = breakdown.rows.filter((row) => openIds.has(row.debtId) || !s.credit.lines.some((l) => l.id === row.debtId));
  const rowsSum = counted.some((row) => row.amount === null) ? null
    : counted.reduce((a, row) => a + cents(row.amount), 0) / 100;
  assert.equal(breakdown.stillToPayBack.amount, rowsSum, 'line total is the sum of the dropdown rows');
  for (const id of ids) {
    const line = s.credit.lines.find((l) => l.id === id);
    const index = breakdown.rows.findIndex((row) => row.debtId === id);
    assert.ok(index >= 0, id + ' breakdown');
    const row = breakdown.rows[index];
    assert.deepEqual([row.amount, row.trust], [line.stillToPayBack.amount, line.stillToPayBack.trust]);
  }
  breakdownRuns++;
}
// held: what the deduction works on where the card's spend is withheld and its line shows the minimum only.
// A number is every card debit read, in cents. 'duplicate' is a bank row read twice.
const debitsRead = rows => rows.filter(t => t.account_id === 3004 && t.amount > 0).reduce((n, t) => n + cents(t.amount), 0);
function surfaces(r, ids = ['travelvisa'], scopedPending = false, held = null) {
  const box = { innerHTML: '', addEventListener() {} };
  renderers.credit(box, r.ctx);
  const html = renderer.StackWaterfall.html(r.ctx, { creditOpen: true });
  waterfall(r.view, html);
  const breakdown = r.s.creditBreakdown;
  const cards = { innerHTML: '' };
  renderers.cards(cards, r.ctx);
  const summary = capture(cards.innerHTML, /data-stack-card="bills"([\s\S]*?)<\/summary>/, 'Bills summary');
  const paidBills = plain(capture(summary, /<span class="sc-f[^"]*">([\s\S]*?)<\/span>/, 'Bills head'));
  assert.equal(
    paidBills,
    shown(r.s.bills.paid) + (r.s.bills.other === null ? '' : ' / ' + shown(r.s.bills.other))
  );
  // OD-052 (BUILD 7): the head is Σ Paid back / Σ target over the displayed lines with something to pay back, worked
  // here from those lines (a withheld figure withholds its side; a reversal is read from Forecast's published side).
  const open = r.s.credit.lines.filter((l) => l.target.amount === null || cents(l.target.amount) > 0);
  const sum = (ls, key) => (ls.some((l) => l[key].amount === null) ? null : ls.reduce((a, l) => a + cents(l[key].amount), 0) / 100);
  const headTarget = sum(r.s.credit.lines, 'target');
  assert.equal(r.s.credit.totals.target.amount, headTarget, 'head target is the sum of the displayed lines');
  if (r.s.credit.totals.paidBack.amount !== null)
    // creditHeadTotals sums each line's accounting payment: a withheld paidBack whose zero is retained
    // (repayment-zero-unproved, no confirmed paying-side payments) enters as $0, not as a withheld side.
    assert.equal(r.s.credit.totals.paidBack.amount, sum(open, 'paidBack') ?? (open.reduce((a, l) => a + (cents(l.paidBack.amount) ?? 0), 0) / 100), 'head paid back is the sum of the displayed lines (accounting payments)');
  // #2281 (b): the head prints the published current-spending totals (the published paid back / target totals above stay as controls): a single
  // dash when both are withheld, otherwise repaid over spent with a dash for a withheld side.
  const { currentRepaid, currentSpent } = r.s.credit.totals;
  // where Forecast publishes rowTotals, the Credit
  // header is the sum of the rows (each line's creditRow paid / total, paid uncapped), display only. Worked here from the
  // published rows, in cents, and read back from the printed header pair.
  const rowTotals = r.s.credit.totals.rowTotals;
  if (rowTotals) {
    const rows = r.s.credit.lines.filter(l => l && l.creditRow).map(l => l.creditRow);
    const rowSum = k => (rows.some(row => row[k] === null) ? null : rows.reduce((a, row) => a + cents(row[k]), 0) / 100);
    assert.deepEqual([rowTotals.paid, rowTotals.total], [rowSum('paid'), rowSum('total')], 'R29: rowTotals is the sum of the rows');
    const printed = plain(capture(box.innerHTML, /data-stack-credit-total>([\s\S]*?)<\/i><\/span>/, 'R29 Credit header'));
    const pairOf = /^(\$[\d,]+(?:\.\d\d)?|\u2014) \/ (\$[\d,]+(?:\.\d\d)?|\u2014)$/.exec(printed);
    const amount = s => (s === '\u2014' ? null : Number(s.replace(/[$,]/g, '')));
    assert.ok(pairOf && ['paid', 'total'].every((side, i) => { const v = rowTotals[side], close = rowTotals.paid !== null && rowTotals.total !== null && cents(rowTotals.paid) !== cents(rowTotals.total) && inDollars(rowTotals.paid) === inDollars(rowTotals.total); return amount(pairOf[i + 1]) === (v === null ? null : close ? v : inDollars(v)); }),
      'R29: the Credit header prints the sum of the rows, ' + printed);
  }
  if (currentRepaid.amount === null && currentSpent.amount === null) {
    // Partial result. R29: with rowTotals published the header is the row sum (checked above) and the display-only
    // subtotal and its note are not printed (rowTotals display only). Without rowTotals, Forecast's display-only subtotal
    // prints with its note; with none published, a single dash, not a ratio.
    if (rowTotals) assert.ok(!/data-stack-credit-partial|data-stack-credit-subtotal/.test(box.innerHTML),
      'R29: a partial head prints the row sum, with no subtotal pair and no subtotal note');
    else if (r.s.credit.totals.currentSubtotal) assert.match(box.innerHTML, /data-stack-credit-partial>[\s\S]*data-stack-credit-subtotal>Subtotal for: /,
      'a partial head prints the subtotal pair with its note');
    else assert.match(box.innerHTML, /data-stack-credit-total data-unpublished>—<\/span>/,
      'withholding both sides prints a single dash, not a ratio');
  } else {
    const header = plain(capture(box.innerHTML, /data-stack-credit-total>([\s\S]*?)<\/i>/, 'Credit header'));
    assert.equal(header, (currentRepaid.amount === null ? '—' : shown(currentRepaid.amount)) + ' / ' + (currentSpent.amount === null ? '—' : shown(currentSpent.amount)));
  }
  // Since D3c the Credit line is the capped paid total over the minimums due; the breakdown total still sums the dropdown rows.
  // A card the stack prints a dash for keeps a dash row beside them (never $0) and is no part of the total, as of the head.
  // The breakdown identities (dash-only rows unpublished, line total = the dropdown rows, each tile card has its row) run whenever the period
  // publishes a breakdown. stackCreditBreakdown returns null when the active card publication carries no safe-integer creditCents (forecast-page-
  // publication.js:1832-1833): its aggregate deduction is withheld because other cards' feeds are unread. Withheld is the low side (nothing is
  // guessed), and the page still prints the R29 header and rows from rowTotals / creditRow, so nothing shuts down. Then the withheld deduction is
  // asserted instead. breakdownIdentity() is also run on the completed carry period below, the one view that still publishes a breakdown here.
  if (breakdown) breakdownIdentity(r.s, scopedPending, ids);
  else {
    assert.ok(rowTotals, 'a withheld breakdown keeps the R29 row header (rowTotals published)');
    assert.ok(r.s.credit.lines.some((l) => l.deduction.amount === null), 'withheld breakdown only with a withheld line deduction (stackCreditBreakdown: adjusts with no safe creditCents)');
  }
  // R29 (TL 2026-12-19 09:35 PT): where Forecast publishes rowTotals the waterfall's Credit line prints that pair (display only).
  // HAND VALUE p0: $25 / $80. Otherwise the tile's paid cell prints the capped total; whole dollars, with cents where the two sides differ but round alike
  // (#2151 repair): rounding it to whole currency could print a partial total as the full due figure.
  if (rowTotals) {
    const wfLine = capture(html, /(<li class="wf-line wf-credit[\s\S]*?<\/button>)/, 'waterfall Credit line');
    const alike = rowTotals.paid !== null && rowTotals.total !== null && cents(rowTotals.paid) !== cents(rowTotals.total) && inDollars(rowTotals.paid) === inDollars(rowTotals.total);
    const shownAt = (v) => (v === null ? '\u2014' : '$' + (alike && !Number.isInteger(v) ? v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : inDollars(v).toLocaleString('en-US')));
    assert.equal(plain(wfLine).replace(/\s+/g, ' '), '\u2212Credit' + shownAt(rowTotals.paid) + ' / ' + shownAt(rowTotals.total), 'R29: the waterfall Credit line prints rowTotals');
  } else assert.equal(cell(html, 'stackSummary.credit.totals.minimumsPaidCapped.amount'),
    r.s.credit.totals.minimumsPaidCapped.amount);
  assert.ok(ids.length);
  for (const id of ids) {
    const line = r.s.credit.lines.find((l) => l.id === id);
    assert.ok(line, id + ' Forecast line');
    cardTile(box.innerHTML, line);
    const sheet = renderer.StackSheet.html(r.ctx, 'card:' + id);
    assert.ok(sheet, id + ' sheet');
    const spend = sheet.match(/<dt>(?:Spent(?: this pay period)?|Charges)<\/dt><dd[^>]*>([\s\S]*?)<\/dd>/);
    const sheetSpent = line.observedCharges || (line.creditDisplay?.spent === 'displaySpent' ? line.displaySpent : line.spent);
    const sheetAmt = f => (f && typeof f.amount === 'number' && !['unknown', 'unavailable'].includes(f.trust) ? f.amount : null);
    if (!spend) {
      // Minimum-only sheet (owner 2026-12-10): proved-zero spent or an unobserved no-feed card prints
      // Minimum / Paid back / Still owing and no Spent row.
      const provedZeroS = line.spent && line.spent.amount === 0 && ['calculated', 'verified', 'estimated'].includes(line.spent.trust) && !(line.spent.reasons || []).length && line.cardActivityHold !== true;
      const unobsNoFeed = line.noFeed === true && (!line.spent || line.spent.amount === null);
      assert.ok((provedZeroS || unobsNoFeed) && line.minimum && line.minimum.amount > 0, id + ' sheet is minimum-only only for proved-zero/no-feed');
      const minRow = sheet.match(/<dt>Minimum<\/dt><dd[^>]*>([\s\S]*?)<\/dd>/);
      assert.equal(minRow ? plain(minRow[1]) : null, shown(line.minimum.amount), id + ' sheet minimum');
    } else assert.equal(
      plain(spend[1]),
      sheetAmt(sheetSpent) === null ? '—' : !Number.isInteger(sheetAmt(sheetSpent)) ? '$' + sheetAmt(sheetSpent).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : shown(sheetAmt(sheetSpent)),
      id + ' sheet spend (observed/display spent, dash when withheld)'
    );
    const drop = capture(
      html,
      new RegExp('(<li[^>]*data-debt-id="' + id + '"[^>]*>[\\s\\S]*?</li>)'),
      id + ' dropdown'
    );
    assert.equal(/Minimum|Left|✓|wf-check|wf-due/.test(drop), false, id + ' dropdown prints no check, descriptor or date');
    // The remainder stays published for the Credit line; the dropdown row no longer prints it.
    assert.equal(drop.includes('creditBreakdown.rows'), false, id + ' dropdown prints no remainder');
    const d = line.deduction;
    if (held !== null) assert.equal(cents(line.target.amount), 2500, id + ' line target is the minimum');
    if (held === 'duplicate') {
      // Known limit, left until after the switch: the Surplus is withheld and nothing comes off.
      assert.equal(d.amount, 0, id + ' nothing comes off a doubled row');
      assert.equal(r.s.surplus.amount, null, id + ' Surplus withheld on a doubled row');
    }
    if (d.amount !== null) {
      // The deduction's parts add up on the target it used. That is the line's target, except where only an unconfirmed
      // card credit withholds Spent (#1723): the deduction then uses the known rows' upper bound, never a lower one.
      const bounded = d.reasons.includes('card-credit-purpose-unconfirmed');
      if (bounded) assert.ok(cents(d.target) >= cents(line.target.amount), id + ' bounded target is never below the line target');
      else if (typeof held === 'number') assert.equal(cents(d.target), held, id + ' deduction works on every card debit read (3.8)');
      else if (held === null) assert.equal(cents(d.target), cents(line.target.amount), id + ' deduction target is the line target');
      assert.equal(cents(d.amount), cents(d.target) - cents(d.countedOffset) - cents(d.beyondNetted));
    }
  }
  if (r.s.surplus.terms) {
    // The scoped mask affects the displayed Credit total, not the qualified
    // Bills minimums that actually feed the Surplus arithmetic.
    if (scopedPending) assert.equal(r.s.credit.totals.minimumsDue.amount, null);
    const minimums = scopedPending ? r.s.bills.cardMinimums.reduce((n, line) => n + cents(line.amount), 0)
      : cents(r.s.credit.totals.minimumsDue.amount);
    const adj = r.view.predictedEndingBalanceTerms?.cardRepaymentAdjustment;
    if (adj != null) assert.equal(cents(r.s.surplus.terms.credit), minimums + cents(adj));
    else assert.equal(cents(r.s.surplus.terms.credit), cents(r.s.credit.totals.deduction.amount), 'revised terms credit is the published deduction');
  }
}

const ordinary = [
  'mapped',
  'otherMapped',
  'rename',
  'tag',
  'reverseOrder',
  'payerRename',
  'payerTransfer',
  'plainPayment',
  'plainTransfer',
  'billRename',
  'billTransfer',
  'splitPieces',
  'groupChildren',
  'linkedChanged',
  'pending',
  'twins'
];
function preservedPayment(line, expected) {
  assert.equal(cents(line.paidBack.amount), expected, 'payer receipt survives the category edit');
}
function countedOnce(line, expected) {
  assert.equal(cents(line.spent.amount), expected, 'linked replacement counts once');
}
function knownSubtotal(line, known) {
  assert.ok(Number.isFinite(line.spent.amount) && cents(line.spent.amount) >= known, 'known subtotal survives');
}
function unreadFeed(line) {
  assert.deepEqual([line.spent.amount, line.spent.trust], [null, 'unavailable'], 'unread card spend stays unavailable');
}
const HELD_RESHUFFLE = new Set(['asTransfer', 'asPayment']);
function generated(p) {
  // Independent economic events, in cents. The two card purchases remain two
  // events whether a provider sends a split parent, two children or a new ID.
  const purchases = [cents(p.base), cents(p.extra)];
  const charges = purchases.reduce((a, b) => a + b, 0),
    paid = cents(p.payment),
    bill = cents(p.bill);
  const hold = cents(p.hold) + cents(p.otherHold),
    surplus = 100000 - cents(p.mortgage) - bill - hold;
  // OD-088: the purchases spill onto the whole minimum. A posted payment cancels only what it paid.
  const unpaidMinimum = Math.max(0, 2500 - paid);
  const base = observe(p, 'base');
  assert.equal(cents(base.l.spent.amount), purchases[0]);
  surfaces(base);
  for (const name of ordinary) {
    const r = observe(p, name),
      l = r.l;
    knownSubtotal(l, cents(base.l.spent.amount));
    // RE-POINT (HANDB1; TL ruling "both count", lane A): 'twins' is an UNLINKED look-alike pending/posted pair (no
    // pending_transaction_id), so it is two purchases: base + extra + extra (p0 80 + 37 + 37 = 154). A linked pair
    // ('linkedChanged') still counts once at the larger amount (p0 117). Old expectation for 'twins': counted once (117).
    const counted = name === 'twins' ? charges + cents(p.extra) : charges;
    if (name === 'twins') assert.equal(cents(l.spent.amount), counted, 'both count: an unlinked look-alike twin is two purchases');
    else countedOnce(l, charges);
    preservedPayment(l, paid);
    assert.deepEqual(
      [cents(l.target.amount), cents(l.stillToPayBack.amount), l.minimumCovered.value, l.targetCovered.value],
      [counted, counted - paid, paid >= 2500, false],
      name
    );
    // HAND VALUES (HAND-VALUES-W2d.md; p0 first): Bills paid 0 / other 16, Budget hold 200, Surplus 1000 − 95 − 16 − 200 = 689 (p1 680.85, p2 654.83, p3 666.56).
    //  Rule 2 (owner): a payee name alone never settles a bill, so paid is 0 and the bill stays reserved once (other = the bill).
    //  R32 count-once pot: both purchases (117 <= the 200 hold) sit inside the Budget reserve, so Credit adds nothing (deduction 0).
    //  DIRECTION NOTE: at p1/p3 this is higher than the superseded OD-088 spill reading (surplus − unpaid minimum: 676.86 / 665.75) by exactly
    //  the unpaid minimum (3.99 / 0.81): under the pot the minimum is paid out of the reserve already held, not a second cash term.
    //  twins: one purchase or two (154 <= 200) both sit inside the pot, so the Surplus is the same either way; R3/R43 (card doubt stays on its line) replaces #1980.
    assert.equal(cents(r.s.bills.other), bill, name + ' other bills carry the bill');
    assert.deepEqual(
      [cents(r.s.bills.paid), cents(r.view.budgetHold), cents(r.s.surplus.amount)],
      [0, hold, surplus],
      name + ' (fully counted purchases: deduction 0, no minimum spill)'
    );
    if (name === 'twins') {
      // RE-POINT (HANDB1; "both count"): the unlinked pair is two known purchases, so the card's pending is known and the
      // over-limit is known (0, no reason). The spend that includes the unlinked pending twin is labelled estimated (it can
      // only fall if the ledger later links the pair). Old: spent 'calculated', reasons ['over-limit-unknown'], overLimitBy null.
      assert.deepEqual(
        [l.spent.trust, l.paidBack.trust, l.target.trust, [...l.target.reasons], l.target.overLimitBy,
          l.stillToPayBack.trust, l.deduction.trust, l.targetCovered.trust, r.s.surplus.trust],
        ['estimated', 'calculated', 'estimated', [], 0,
          'estimated', 'estimated', 'estimated', 'estimated'],
        name + ' trust'
      );
    } else {
      const trust = name === 'pending' ? 'estimated' : 'calculated';
      assert.deepEqual(
        [l.spent.trust, l.target.trust, l.deduction.trust, r.s.surplus.trust],
        // Surplus 'calculated': cards outside the household count 0 without doubt (#1573 option (c)).
        [trust, trust, trust, trust],
        name + ' trust'
      );
    }
    surfaces(r);
  }
  // #1664: every recognized debit adds to the card. An excluded purchase
  // consumes its cash through Credit; the other three increase the Budget hold.
  for (const name of ['unknown', 'unmapped', 'external', 'business']) {
    const r = observe(p, name), l = r.l;
    countedOnce(l, charges);
    preservedPayment(l, paid);
    assert.deepEqual(
      [cents(l.target.amount), cents(l.stillToPayBack.amount), l.minimumCovered.value, l.targetCovered.value],
      [charges, charges - paid, paid >= 2500, false], name
    );
    // HAND VALUES (p0): unknown / unmapped: the 37 joins the Other pot (R32: unsorted never on top), hold 200, Surplus 689. external / business (#1664):
    // the 37 is outside the pot and consumes its cash through Credit: deduction = target 117 − already counted 80 = 37, hold 200, Surplus 689 − 37 = 652
    // (p1 649.33, p2 625.06, p3 648.61). Rule 2: Bills paid 0, other = the bill. Surplus trust estimated (other cards unread: fallback deduction).
    const extraHold = ['external', 'business'].includes(name) ? 0 : purchases[1];
    // An excluded purchase is not counted above, so it fills the target above the minimum first.
    // Budgeted charges spill onto the minimum only by what that excluded amount leaves open.
    // A posted payment cancels that spill and nothing more. The other three count both purchases, so the whole minimum spills.
    const spilled = extraHold === 0 ? Math.min(2500, Math.max(0, 2500 - purchases[1])) : 2500;
    const keptMinimum = Math.max(0, spilled - paid);
    assert.equal(cents(r.s.bills.other), bill, name + ' other bills carry the bill');
    assert.deepEqual(
      [cents(r.s.bills.paid), cents(r.view.budgetHold), cents(r.s.surplus.amount)],
      [0, hold, extraHold === 0 ? surplus - purchases[1] - keptMinimum : surplus], name + ' (R32 pot: unsorted joins max(budgeted, spent), never on top)'
    );
    assert.deepEqual(
      [l.spent.trust, l.target.trust, l.stillToPayBack.trust, l.deduction.trust, r.s.surplus.trust],
      ['estimated', 'estimated', 'estimated', 'estimated', 'estimated'], name + ' trust'
    );
    surfaces(r);
  }
  // #2005: an unsorted pending purchase keeps the cautious Budget and
  // Surplus deduction but does not publish an exact current Credit target.
  {
    const r = observe(p, 'pendingUnknown'), l = r.l;
    // HAND VALUES (p0): spent = target = 80 + 37 = 117 (estimated), minimum 25 (calculated), still owing 117 − 25 = 92 (estimated), deduction 0,
    // minimumCovered (25 >= 25) true, targetCovered false, hold 200, Surplus 689 estimated (p1: 75.82 / 54.81 / 680.85).
    // SEAM1-r3 fix 3: a pending uncategorized purchase counts once (Other, spent, still owing), estimated, never held.
    assert.notEqual(l.cardActivityHold, true, 'pending uncategorized is not held (SEAM1-r3 fix 3)');
    assert.deepEqual([cents(l.spent.amount), l.spent.trust, cents(l.target.amount), l.target.trust, cents(l.stillToPayBack.amount), l.stillToPayBack.trust],
      [charges, 'estimated', charges, 'estimated', charges - paid, 'estimated'], 'pending purchase counted once, estimated');
    assert.equal(cents(l.deduction.amount), 0, 'fully counted pending: deduction 0');
    assert.equal(l.minimumCovered.value, paid >= 2500);
    assert.equal(l.targetCovered.value, false);
    assert.equal(cents(r.s.bills.other), bill, 'other bills carry the bill');
    assert.deepEqual(
      [cents(r.s.bills.paid), cents(r.view.budgetHold), cents(r.s.surplus.amount), r.s.surplus.trust],
      [0, hold, surplus, 'estimated'],
      'counted once in the R32 pot: no second cash deduction'
    );
    surfaces(r);
  }
  // HAND VALUES (p0): the extra 37 is lost as spend (known defect 6 stays registered): spent null, target the 25 minimum (lower bound), hold 200,
  // Bills paid 0 / other 16 (rule 2). asTransfer / asPayment: the second purchase is still a card debit outside the Budget pot and
  // comes off once (#1664), Surplus 689 − 37 = 652 (p1 649.33, p2 625.06, p3 648.61, as for the business / external
  // purchase). manual: both purchases are in the pot and above the minimum, so nothing comes off (3.8), Surplus 689
  // (p1 680.85, p2 654.83, p3 666.56). refund (R36 bound: deduction = max(0, 25 − max(0, 80 − 37)) = 0): Surplus 689 (p1 12.22 -> 668.63, p3 8.94 -> 657.62).
  // Still-to-pay = the unpaid minimum when short (p1 3.99, p3 0.81, estimated), withheld (null / unavailable) when the minimum is paid (p0, p2).
  // The old #1980 'held, no surplus' reading is replaced by R3/R43: the doubt stays on the card line, the Surplus is the estimated reference figure.
  for (const name of ['asTransfer', 'asPayment', 'refund', 'manual']) {
    const r = observe(p, name),
      l = r.l;
    // The known subtotal still disappears. An unpaid portion of the $25
    // minimum is a lower bound. Paying the minimum gives an exact $0 remainder.
    const unpaidMinimum = paid < 2500 ? 2500 - paid : 0;
    defect(
      6,
      name + ' loses supported spend',
      [l.spent.amount, cents(l.target.amount), cents(l.stillToPayBack.amount), l.targetCovered.value],
      [null, 2500, unpaidMinimum === 0 ? null : unpaidMinimum, 'unknown']
    );
    preservedPayment(l, paid);
    assert.equal(cents(r.s.bills.paid), 0);
    assert.equal(cents(r.s.bills.other), bill, name + ' other bills carry the bill');
    assert.deepEqual(
      [l.spent.trust, l.target.trust, l.deduction.trust, r.s.surplus.trust],
      ['unavailable', 'estimated', 'estimated', 'estimated']
    );
    assert.equal(l.stillToPayBack.trust, unpaidMinimum === 0 ? 'unavailable' : 'estimated', name + ' remainder trust');
    assert.equal(cents(r.view.budgetHold), hold);
    // #1723: a reshuffle that leaves only an unconfirmed card credit (the refund) keeps the known charge row.
    // OD-088: that charge spills onto the minimum, and the posted payment cancels only what it paid.
    // Where the debits are still read (asTransfer, asPayment, manual) the minimum inside them does not come off
    // a second time (Amendment 3.8).
    assert.equal(cents(r.s.surplus.amount), surplus - (name === 'manual' ? 0 : name === 'refund' ? Math.max(0, 2500 - Math.max(0, purchases[0] - purchases[1])) : purchases[1]), name + ' surplus (refund: R36 bound reading)');
    surfaces(r, ['travelvisa'], false, name === 'refund' ? null : debitsRead(active.rows));
  }
  // HAND VALUE known defect 2: the 25 payment is lost when the payer is re-categorised; the head withholds paidBack (null, repayment-zero-unproved: the low side;
  // the old pinned 0 was a promoted zero), still = the 117 charges, minimum not covered. Defect 2 stays registered.
  for (const name of ['payerRecategorized', 'plainRecategorized']) {
    const r = observe(p, name);
    defect(
      2,
      name,
      [r.l.paidBack.amount, cents(r.l.stillToPayBack.amount), r.l.minimumCovered.value],
      [null, charges, false]
    );
    surfaces(r);
  }
  for (const name of ['distinctLookalike', 'unlinkedRename', 'splitWithParent']) {
    const r = observe(p, name);
    const counted = name === 'distinctLookalike' ? charges : charges + purchases[1];
    defect(
      name === 'splitWithParent' ? 11 : 7,
      name,
      [cents(r.l.spent.amount), cents(r.l.stillToPayBack.amount), r.l.spent.trust],
      [counted, counted - paid, name === 'unlinkedRename' ? 'estimated' : 'calculated']
    );
    surfaces(r);
  }
  for (const name of ['duplicateExact', 'duplicateConflict']) {
    const r = observe(p, name);
    defect(
      10,
      name + ' withholds unrelated bill',
      [r.s.bills.paid, r.l.spent.amount, r.l.paidBack.amount, r.s.surplus.amount],
      [null, null, null, null]
    );
    surfaces(r, ['travelvisa'], false, 'duplicate');
  }
  const two = observe(p, 'twoCards');
  assert.equal(two.s.credit.totals.minimumsDue.amount, 34);
  surfaces(two, ['travelvisa', 'mbna']);
}

async function pageFor(r) {
  const page = await loadStackPage({ data: r.data });
  assert.equal(page.status(), 'rendered');
  assert.equal(page.selectedKey(), r.view.start);
  return page;
}
async function compact(p) {
  // Successive fetches of the same receipts, first as a pending debit,
  // then beside its directed replacement, finally with the posted row alone.
  const refresh = ledger(p, 'linkedChanged');
  const rows = refresh.payload.transactions;
  for (const [minute, omitted, trust] of [['00', 103, 'estimated'], ['10', null, 'calculated'], ['20', 102, 'calculated']]) {
    refresh.payload.transactions = rows.filter(row => row.id !== omitted);
    const pending = rows.find(row => row.id === 102);
    pending.category_name = 'Groceries';
    refresh.payload.accounts[3].balance = omitted === 103 ? 480 : 517;
    refresh.payload.fetchedAt = refresh.asOf + 'T18:' + minute + ':00Z';
    active = {scenario: 'replacement refresh', at: refresh.payload.fetchedAt, rows: refresh.payload.transactions};
    const r = publication(refresh);
    countedOnce(r.l, 11700);
    assert.deepEqual([r.view.start, r.l.stillToPayBack.amount, r.l.spent.trust], ['2026-09-18', 92, trust]);
    surfaces(r);
  }
  const reversal = observe(p, 'mapped', (x) => {
    const original = x.payload.transactions.find((t) => t.id === 104);
    x.payload.transactions.push({ ...original, id: 109, amount: -original.amount });
    x.payload.accounts[0].balance += original.amount;
  });
  assert.deepEqual(
    [reversal.l.paidBack.amount, reversal.l.minimumCovered.value],
    [null, 'unknown'],
    'named payment reversal'
  );
  surfaces(reversal);
  const limit = observe(p, 'overLimitTransfer');
  assert.deepEqual(
    [limit.l.target.amount, limit.l.stillToPayBack.amount],
    [117, 92],
    'over-limit target survives uncertain activity'
  );
  surfaces(limit);
  const stale = observe(p, 'stale');
  unreadFeed(stale.l);
  assert.equal(stale.l.targetCovered.value, 'unknown');
  surfaces(stale, ['travelvisa'], false, debitsRead(active.rows));
  for (const date of ['2026-09-20', '2026-08-01']) {
    const r = observe(p, 'oldSync', (x) => {
      x.payload.accounts[3].last_fetch = date + 'T17:00:00Z';
    });
    const spend = [r.l.spent.amount, r.l.spent.trust];
    if (date === '2026-09-20') assert.deepEqual(spend, [0, 'calculated']);
    else assert.deepEqual(spend, [null, 'unavailable'], 'old contact withholds spent (defect 5 fixed here; flip note)');
    surfaces(r);
  }
  for (const failed of [false, true]) {
    const r = observe(p, 'twoCards', (x) => {
      x.payload.transactions.find((tx) => tx.id === 104).notes = 'card payment: MBNA';
      if (failed) x.payload.accounts[0].status = 'error';
    });
    const line = r.s.credit.lines.find((l) => l.id === 'mbna');
    if (failed) assert.deepEqual([line.paidBack.amount, line.paidBack.trust], [null, 'unavailable'], 'manual payer failure withholds paidBack (defect 5 fixed here; flip note)');
    else assert.equal(line.paidBack.amount, 25);
    const page = await pageFor(r);
    cardTile(page.blockHtml('credit'), line);
  }
  const billInput = ledger(p, 'mapped');
  const utility = billInput.payload.transactions.find(tx => tx.id === 105);
  utility.original_name = null;
  const first = Live.fromObservation(billInput);
  utility.payee = 'New bill display name';
  billInput.payload.fetchedAt = '2026-09-20T18:10:00Z';
  const cold = publication(billInput);
  const renamed = publication({ ...billInput, priorPostedBillReceipts: first.report.postedBillReceipts });
  // HAND VALUES (p0): Bills paid 0 / other 16 in all three scenarios (rule 2: matching no longer moves these figures; the 16 is reserved once),
  // hold 200, Surplus 1000 − 95 − 16 − 200 = 689 (the earlier 216 / 673 'cold' reading double-reserved the bill).
  const settled = [0, 200, 689];
  for (const [scenario, r, expected] of [
    ['original bill', fromServed(first.data), settled],
    ['unfamiliar payee without prior receipt', cold, [0, 200, 689]],
    ['renamed bill with prior receipt', renamed, settled]
  ]) {
    active = { scenario, receiptId: utility.id };
    assert.deepEqual([r.s.bills.paid, r.view.budgetHold, r.s.surplus.amount], expected, scenario);
    assert.equal(r.s.bills.other, 16, scenario + ' other bills carry the bill');
    const page = await pageFor(r);
    const billHead = plain(
      capture(
        capture(page.blockHtml('cards'), /data-stack-card="bills"([\s\S]*?)<\/summary>/, 'Bills summary'),
        /<span class="sc-f[^"]*">([\s\S]*?)<\/span>/,
        'Bills head'
      )
    );
    assert.equal(billHead, shown(r.s.bills.paid) + ' / $16');
    surfaces(r);
  }
  for (const name of ['carry', 'lateCarry']) {
    const unnamed = observe(p, name);
    assert.deepEqual([unnamed.s.credit.totals.minimumsDue.amount, unnamed.s.surplus.amount], [0, 850],
      name + ': an unnamed transfer does not establish a carry');
    const r = observe(p, name, x => {
      x.payload.transactions.find(tx => tx.account_id === 3001 && tx.amount === 20).notes = 'card payment: Travel Visa';
    });
    const carried = r.view.bills.filter(row => row.carriedRemainder);
    assert.deepEqual(carried.map(row => row.remaining), [5], name + ': one unpaid remainder');
    assert.deepEqual([r.s.credit.totals.minimumsDue.amount, r.s.surplus.amount], [5, 845], name);
    const page = await pageFor(r);
    waterfall(r.view, page.sandbox.StackWaterfall.html(page.context(), { creditOpen: true }));
    assert.equal(page.selectPeriod('2026-09-18'), '2026-09-18');
    const ctx = page.context(),
      historical = ctx.recommendation.payPeriodViews.find((v) => v.start === page.selectedKey());
    const line = historical.stackSummary.credit.lines.find((l) => l.id === 'travelvisa');
    assert.deepEqual([line.paidBack.amount, line.target.amount, line.stillToPayBack.amount], [20, 25, 5]);
    // The finished period's row is the pair (ruling of 2026-12-21): 20 paid of the 25 due, not the false $0 / $0 of #1979.
    cardTile(page.blockHtml('credit'), { ...line, creditRow: { paid: 20, total: 25, held: false, exact: false } });
    const html = page.sandbox.StackWaterfall.html(ctx, { creditOpen: true });
    const drop = capture(html, /(<li[^>]*data-debt-id="travelvisa"[\s\S]*?<\/li>)/, 'historical dropdown');
    // Finding 9, fixed by BUILD 7: the completed period's dropdown prints no remainder, and since D3c its
    // Credit line reads the 20 paid toward the planned repayments over the 25 minimums due (the historical
    // cash deduction, the 25 minimum, stays published in the Surplus deductions, asserted below).
    const index = historical.stackSummary.creditBreakdown.rows.findIndex((row) => row.debtId === 'travelvisa');
    assert.equal(historical.stackSummary.creditBreakdown.basis, 'minimums', name + ': completed period keeps the minimums basis');
    // The one view that still publishes a breakdown here: the breakdown identities run on it (hand: Travel 25 − 20 = 5; the other four cards are dash rows).
    breakdownIdentity(historical.stackSummary, false, ['travelvisa']);
    assert.equal(historical.stackSummary.creditBreakdown.rows[index].amount, 5, name + ': Forecast still publishes the completed period remainder (25 − 20 = 5)');
    assert.ok(!/creditBreakdown.rows|Left/.test(drop), name + ': the completed dropdown prints no remainder (owner, Dale, 2026-12-02)');
    assert.ok(!/stackSummary\.bills\.cardMinimums/.test(drop), name + ': completed dropdown no longer falls back to the minimum');
    assert.equal(historical.stackSummary.credit.totals.minimumsPaidCapped.amount, 20, name + ': published capped paid toward the minimum (control; the completed line no longer prints the D3c pair)');
    // The completed Credit line is the sum of its rows, like the current one (ruling of 2026-12-21): 20 / 25, the other cards $0.
    const creditHead = plain(capture(html, /<button[^>]*data-wf-toggle="credit"[^>]*>([\s\S]*?)<\/button>/, 'completed Credit line'));
    assert.match(creditHead, /Credit\s*\$20 \/ \$25$/, name + ': completed Credit line prints paid / total');
    assert.equal(historical.stackSummary.surplus.terms, null, name + ': the unsupported completed Surplus has no formula');
    assert.equal(historical.stackSummary.surplus.deductions.credit, 25, name + ': Forecast preserves the independent Credit deduction');
  }
  surfaces(observe({ ...p, bill: 16.5 }, 'mapped'));
}
function retention(p) {
  for (const next of ['manual', 'stale', 'duplicateExact']) {
    const memory = Memory.create();
    assert.equal(memory.readClearDisplay('invented'), null);
    for (const name of ['mapped', next]) {
      const input = ledger(p, name);
      if (name === next) input.payload.fetchedAt = input.asOf + 'T18:10:00Z';
      active = { scenario: 'retention ' + name, rows: input.payload.transactions };
      const { data } = publication(input);
      memory.publish(
        name,
        { schema: Memory.SCHEMA, payload: input.payload },
        { context: 'invented', data, checkedAt: input.payload.fetchedAt }
      );
      const clear = memory.readClearDisplay('invented');
      const retained = fromServed(clear.data);
      if (name === 'mapped' || name === 'duplicateExact')
        assert.equal(retained.l.spent.amount, 117, 'warm store retains known spend');
      else if (name === 'stale') {
        const newest = memory.readDisplay('invented');
        assert.equal(newest.checkedAt, input.payload.fetchedAt, 'the stale card packet remains the newest complete cohort');
        assert.equal(memory.read(name).payload.fetchedAt, newest.checkedAt, 'source replay uses the newest packet');
        unreadFeed(fromServed(newest.data).l);
        assert.equal(clear.checkedAt, input.asOf + 'T18:00:00Z', 'the full picture retains its own time');
        assert.deepEqual([retained.l.spent.amount, retained.l.spent.trust], [117, 'calculated'], 'the dated full picture retains its original amount and trust');
      } else defect(4, 'warm store admits ' + name, retained.l.spent.amount, null);
      surfaces(retained, ['travelvisa'], false, name === 'manual' ? debitsRead(input.payload.transactions) : null);
    }
  }
}
async function savings() {
  active = { scenario: 'linked savings spending' };
  const w = H.baseWorld();
  w.commitments = [
    { id: 'trip', label: 'Invented trip', date: '2026-11-20', amount: 600, confidence: 'confirmed', sinkingFund: true }
  ];
  w.savingsPool = { value: 1000 };
  w.links = [
    {
      categoryId: 106,
      goalRef: { kind: 'commitment', id: 'trip' },
      occurrenceDate: '2026-11-20',
      effectiveFrom: '2026-09-01',
      effectiveThrough: '2026-12-31'
    }
  ];
  w.transactions = [
    H.lm({ date: '2026-10-09', amount: -1400, category: 'Payroll', account: 'chequing-a', payee: 'Invented employer' }),
    H.lm({ date: '2026-10-12', amount: 200, category: 106, account: 'chequing-a', payee: 'Invented outfitter' })
  ];
  H.productionOpening(w);
  const { data } = Live.fromObservation({
    data: H.canonicalOf(w, H.planOf(w)),
    payload: H.rawPayload(w),
    accountMap: H.accountMapOf(w),
    identity: H.identityOf(w)
  });
  const page = await loadStackPage({ data });
  assert.equal(page.status(), 'rendered');
  const ctx = page.context(),
    view = ctx.recommendation.payPeriodViews.find((v) => v.start === page.selectedKey());
  // HAND VALUE: income 1,400; Budget rows hold 100 + 100 + 200 = 400, the tagged 200 outfitter spend sits inside the Other row (200); CORE1 count-once pot:
  // no separate savingsItemSpending term; Surplus 1,400 − 400 = 1,000 (the old 800 double-counted the 200).
  assert.deepEqual([view.stackSummary.surplus.terms.savingsItemSpending, view.stackSummary.surplus.amount], [undefined, 1000], 'tagged spend counted once in the Other pot (CORE1), no separate term');
  waterfall(view, page.sandbox.StackWaterfall.html(ctx, { creditOpen: true }));
}
// Two provider-input mutations, then two corrupted Forecast outputs. Exercise
// the same hard assertions as the green controls and require the named failure.
function mutants(p) {
  const dropped = observe(p, 'plainTransfer', (x) => {
    x.payload.transactions.find((t) => t.id === 104).notes = null;
  });
  assert.throws(() => preservedPayment(dropped.l, 2500), /payer receipt survives/);
  const doubled = observe(p, 'linkedChanged', (x) => {
    const posted = x.payload.transactions.find((t) => t.id === 103);
    delete posted.pending_transaction_id;
    posted.original_name = 'Different terminal';
    const pending = x.payload.transactions.find((t) => t.id === 102);
    pending.category_name = 'Groceries';
  });
  assert.throws(() => countedOnce(doubled.l, 11700), /linked replacement counts once/);
  assert.equal(doubled.l.spent.amount, 154, 'mutant counted both $37 rows');
  const known = observe(p, 'mapped').l;
  known.spent = { ...known.spent, amount: null };
  assert.throws(() => knownSubtotal(known, 8000), /known subtotal survives/);
  const stale = observe(p, 'stale').l;
  stale.spent = { ...stale.spent, amount: 0, trust: 'calculated' };
  assert.throws(() => unreadFeed(stale), /unread card spend stays unavailable/);
}
async function main() {
  const start = Date.now();
  assert.ok(ordinary.length);
  for (let index = 0; index < 4; index++) generated(parameters(index));
  const p = parameters(0);
  await compact(p);
  retention(p);
  await savings();
  assert.equal(seen.size, 39, 'all ledger variants exercised before mutant probes');
  mutants(p);
  assert.ok(breakdownRuns >= 1, 'the breakdown identities ran on a view that publishes a breakdown (they cannot all be skipped)');
  const ids = new Set([...defects].map((s) => Number(s.split(' ')[0])));
  assert.deepEqual(
    [...ids].sort((a, b) => a - b),
    // 9 (completed-period minimum in the dropdown) is fixed by BUILD 7 and is a hard assertion in compact().
    [2, 4, 6, 7, 10, 11]
  );
  for (const label of defects) console.log('KNOWN-DEFECT ' + label);
  for (const label of knownFaults) console.log('KNOWN-AFTER-THE-SWITCH ' + label);
  console.log(
    'Four parameter sets, ' +
      seen.size +
      ' ledger variants, four mutants caught in ' +
      ((Date.now() - start) / 1000).toFixed(2) +
      's'
  );
}
main().catch((error) => {
  process.exitCode = 1;
  let head = 'unavailable';
  try {
    head = require('node:child_process').execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: __dirname, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore']
    }).trim();
  } catch {
    // A missing git executable or checkout must not mask the original assertion.
  }
  console.error({ head, seed: '0x5eedc0de', ...active }, error);
});
