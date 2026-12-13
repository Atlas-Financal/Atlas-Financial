'use strict';

// Offline ledger re-sorts. All receipts, identities and balances are invented.
const assert = require('node:assert/strict');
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
  assert.equal(surplus, s.surplus.amount);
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
  const printed = terms.map(([key, raw]) => {
    assert.ok(Number.isFinite(raw), key);
    const value = cell(html, key);
    assert.equal(cents(value), cents(raw), key);
    return cents(value);
  });
  // #1980: a card hold keeps the terms (printed above) but publishes no surplus amount: nothing to subtract to.
  if (s.surplus.amount === null) return;
  const subtract = ([income, ...outflows]) => income - outflows.reduce((a, b) => a + b, 0);
  assert.equal(cents(s.surplus.amount), subtract(terms.map(([, raw]) => cents(raw))), 'waterfall cents');
  assert.equal(cents(surplus), subtract(printed), 'printed amounts add up to the cent');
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
  const balance = /<\/b><\/span><small[^>]*data-stack-credit-row-balance[^>]*aria-label="Last balance ([^"]*)">([^<]*)<\/small>/.exec(card);
  assert.equal(Boolean(balance), Number.isFinite(line.balance?.amount), 'the balance under the card name requires its own reading');
  if (balance) {
    const printed = Number(balance[2].replace(/[\$,]/g, '').replace('−', '-'));
    assert.equal(balance[1], balance[2], 'the announced balance agrees with the display');
    assert.equal(printed, balance[2].includes('.') ? line.balance.amount : Math.round(line.balance.amount),
      'the card balance is separate from its period progress');
  }
  assert.equal(/Minimum covered|stack-credit-tick/.test(card), false, 'the tile prints no check (owner, Dale, 2026-12-02)');
  if (line.id === 'heloc' || line.state === 'not-a-spend-card') {
    // The HELOC keeps its old reading (#1979: the plain published target; a target of 0 only because new charges are unknown is the dash).
    const unknownZero = line.target.reasons.includes('new-charges-unavailable');
    const target = line.target.amount === 0 ? (unknownZero ? ' / —' : '') : ' / ' + shown(line.target.amount);
    const paid = shown(line.paidBack.amount);
    const nothingDue = line.minimum.amount === 0 || line.minimum.reasons.includes('no-minimum-due-in-period');
    const quiet = line.id === 'heloc' && nothingDue && line.paidBack.amount === 0
      && !line.paidBack.reasons.some(reason => ['includes-pending', 'paid-unavailable-counted-as-zero'].includes(reason));
    assert.equal(figure, quiet ? '' : paid + target, 'rendered HELOC payment and target');
    assert.equal(card.includes('stack-credit-x is-good'), line.targetCovered.value === true, 'rendered payoff claim');
    return;
  }
  // #2281 (b): a spend card's tile is its published proved repayment of current spending over its published spent: a dash for a withheld
  // figure, no slash when nothing was spent. Green only when repaid has reached a spent above zero on a current trust in a non-upcoming period.
  const repaid = line.paymentAboveSpending || line.currentPurchaseRepayment, spent = line.spent;
  // Owner, 2026-12-10: proved-zero spending (published $0, no reasons, not held) prints the card's published minimum (or nothing) instead of a pair.
  const provedZero = spent.amount === 0 && !(spent.reasons || []).length && line.cardActivityHold !== true && ['calculated', 'verified', 'estimated'].includes(spent.trust);
  if (provedZero || (line.noFeed === true && spent.amount === null)) {
    const min = line.minimum && typeof line.minimum.amount === 'number' ? line.minimum.amount : null;
    const dueNone = min === 0 || (min === null && (line.minimum?.reasons || []).includes('no-minimum-due-in-period'));
    assert.equal(figure, min > 0 ? 'Minimum ' + shown(min) : dueNone ? '' : '—', 'rendered minimum-only right side');
    return;
  }
  const precise = line.paymentAboveSpending || repaid.amount === null
    || (repaid.amount < spent.amount && Math.round(repaid.amount) === Math.round(spent.amount));
  const progress = v => v !== null && !Number.isInteger(v) && (precise || (v > 0 && v < 0.5))
    ? '$' + v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : shown(v);
  const paidText = repaid.amount === null ? '—' : progress(repaid.amount);
  const spentText = spent.amount === null ? ' / —' : spent.amount === 0 ? '' : ' / ' + progress(spent.amount);
  assert.equal(figure, paidText + spentText, 'rendered repaid / spent');
  const current = trust => ['calculated', 'verified', 'estimated'].includes(trust);
  const green = repaid.amount !== null && spent.amount !== null && spent.amount > 0 && repaid.amount >= spent.amount
    && current(repaid.trust) && current(spent.trust) && line.status !== 'upcoming';
  assert.equal(card.includes('stack-credit-x is-good'), green, 'rendered payoff claim');
}
function surfaces(r, ids = ['travelvisa'], scopedPending = false) {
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
    assert.equal(r.s.credit.totals.paidBack.amount, sum(open, 'paidBack'), 'head paid back is the sum of the displayed lines');
  // The head prints a single current spending pair. A subtotal has
  // declared members and cannot claim a bar for the missing rows.
  const { currentRepaid, currentSpent, currentSubtotal } = r.s.credit.totals;
  const head = box.innerHTML.split('</button>')[0];
  assert.equal((head.match(/data-stack-credit-total/g) || []).length, 1, 'one Credit header pair');
  if (currentRepaid.amount === null && currentSpent.amount === null) {
    const sub = currentSubtotal;
    const quiet = sub && sub.repaid.amount === 0 && sub.spent.amount === 0;
    if (sub && !quiet) {
      const header = plain(capture(head, /data-stack-credit-total data-stack-credit-partial>([\s\S]*?)<\/small>/, 'subtotal pair'));
      assert.equal(header, shown(sub.repaid.amount) + ' / ' + shown(sub.spent.amount) + ' Subtotal');
      const labels = sub.ids.map(id => {
        const marker = 'data-stack-sheet="card:' + id + '"';
        const tile = box.innerHTML.split('<li>').find(row => row.includes(marker));
        return capture(tile, /<b>([^<]+)<\/b>/, id + ' subtotal member name');
      });
      const note = capture(box.innerHTML, /data-stack-credit-subtotal>([^<]*)<\/span>/, 'subtotal membership');
      assert.equal(note, 'Subtotal for ' + labels.join(', '), 'only the published subtotal members are named');
    } else {
      assert.match(head, /data-stack-credit-total data-unpublished>— \/ —<\/span>/);
      if (quiet) assert.match(box.innerHTML, /data-stack-credit-subtotal>Some repayments are unknown</);
    }
  } else {
    const header = plain(capture(head, /data-stack-credit-total>([\s\S]*?)<\/i>/, 'Credit header'));
    assert.equal(header, shown(currentRepaid.amount) + ' / ' + shown(currentSpent.amount));
    assert.doesNotMatch(head, /data-stack-credit-partial/);
  }
  // The Forecast breakdown still reconciles even when there is no
  // supported spending pair or unpaid minimum to show in the drawer.
  const openIds = new Set(open.map((l) => l.id));
  for (const row of breakdown.rows) {
    const line = r.s.credit.lines.find(l => l.id === row.debtId);
    if (!line || openIds.has(row.debtId)) continue;
    // Scoped publication lists the independent lines even when their target
    // is a known zero. An unknown zero must still have an unpublished remainder.
    const knownZero = scopedPending && line.target.amount === 0 && !line.target.reasons.includes('new-charges-unavailable');
    assert.equal(row.amount, knownZero ? line.stillToPayBack.amount : null, 'a dash-only dropdown row is unpublished');
  }
  const counted = breakdown.rows.filter((row) => openIds.has(row.debtId) || !r.s.credit.lines.some((l) => l.id === row.debtId));
  const rowsSum = counted.some((row) => row.amount === null) ? null
    : counted.reduce((a, row) => a + cents(row.amount), 0) / 100;
  assert.equal(breakdown.stillToPayBack.amount, rowsSum, 'line total is the sum of the dropdown rows');
  assert.doesNotMatch(html, /data-source="stackSummary\.credit\.totals\.minimums(?:PaidCapped|Due)\.amount"/);
  assert.ok(ids.length);
  for (const id of ids) {
    const line = r.s.credit.lines.find((l) => l.id === id);
    assert.ok(line, id + ' Forecast line');
    cardTile(box.innerHTML, line);
    const sheet = renderer.StackSheet.html(r.ctx, 'card:' + id);
    assert.ok(sheet, id + ' sheet');
    const figures = [...sheet.matchAll(/<dt>(Spent|Minimum|Paid back|Still owing)<\/dt><dd[^>]*>([\s\S]*?)<\/dd>/g)];
    const minimumOnly = figures[0]?.[1] === 'Minimum';
    assert.deepEqual(figures.map(m => m[1]), [minimumOnly ? 'Minimum' : 'Spent', 'Paid back', 'Still owing']);
    const operands = minimumOnly ? [line.minimum, line.minimumPaid, line.minimumRemainder]
      : [line.spent, line.currentPurchaseRepayment, line.currentPurchaseRemainder];
    for (const [i, actual] of figures.entries()) {
      if (operands[i]?.amount == null) assert.equal(plain(actual[2]), '—', id + ' sheet unknown ' + actual[1]);
      else assert.equal(cents(Number(plain(actual[2]).replace(/[$,]/g, ''))), cents(operands[i].amount), id + ' sheet ' + actual[1]);
    }
    const drop = html.match(new RegExp('(<li[^>]*data-debt-id="' + id + '"[^>]*>[\\s\\S]*?</li>)'))?.[1];
    const owedSpending = id !== 'heloc' && line.spent.amount > 0 && line.currentPurchaseRemainder?.amount !== 0;
    const owedMinimum = line.minimumCovered?.value !== true
      && (line.minimum?.amount > 0 || line.minimum?.reasons?.includes('minimum-amount-unqualified'));
    assert.equal(Boolean(drop), Boolean(owedSpending || owedMinimum), id + ' dropdown requires owing current spending or minimum');
    if (drop) {
      assert.doesNotMatch(drop, /Left|✓|wf-check|wf-due|creditBreakdown\.rows/);
      assert.equal(drop.includes('>Minimum</small>'), !owedSpending);
      const lineIndex = r.s.credit.lines.indexOf(line);
      for (const field of owedSpending ? ['currentPurchaseRepayment', 'spent'] : ['minimumPaid', 'minimum']) {
        const source = 'stackSummary.credit.lines.' + lineIndex + '.' + field + '.amount';
        if (line[field]?.amount == null) assert.ok(drop.includes('data-source="' + source + '" data-unpublished="true"'));
        else assert.equal(cell(drop, source), line[field].amount);
      }
    }
    const row = breakdown.rows.find(row => row.debtId === id);
    assert.ok(row, id + ' engine breakdown');
    assert.deepEqual([row.amount, row.trust], [line.stillToPayBack.amount, line.stillToPayBack.trust]);
    const d = line.deduction;
    if (d.amount !== null) {
      // The deduction's parts add up on the target it used. That is the line's target, except where only an unconfirmed
      // card credit withholds Spent (#1723): the deduction then uses the known rows' upper bound, never a lower one.
      const bounded = d.reasons.includes('card-credit-purpose-unconfirmed');
      if (bounded) assert.ok(cents(d.target) >= cents(line.target.amount), id + ' bounded target is never below the line target');
      else assert.equal(cents(d.target), cents(line.target.amount), id + ' deduction target is the line target');
      assert.equal(cents(d.amount), cents(d.target) - cents(d.countedOffset) - cents(d.beyondNetted));
    }
  }
  if (r.s.surplus.terms) {
    // The scoped mask affects the displayed Credit total, not the qualified
    // Bills minimums that actually feed the Surplus arithmetic.
    if (scopedPending) assert.equal(r.s.credit.totals.minimumsDue.amount, null);
    const minimums = scopedPending ? r.s.bills.cardMinimums.reduce((n, line) => n + cents(line.amount), 0)
      : cents(r.s.credit.totals.minimumsDue.amount);
    assert.equal(cents(r.s.surplus.terms.credit),
      minimums + cents(r.view.predictedEndingBalanceTerms.cardRepaymentAdjustment ?? 0));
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
    countedOnce(l, charges);
    preservedPayment(l, paid);
    assert.deepEqual(
      [cents(l.target.amount), cents(l.stillToPayBack.amount), l.minimumCovered.value, l.targetCovered.value],
      [charges, charges - paid, paid >= 2500, false],
      name
    );
    assert.deepEqual(
      [cents(r.s.bills.paid), cents(r.view.budgetHold), cents(r.s.surplus.amount)],
      // #1980: the unlinked twins hold the card coverage (they may be two purchases), so no surplus amount is published.
      [bill, hold, name === 'twins' ? null : surplus - unpaidMinimum],
      name
    );
    if (name === 'twins') {
      // An unlinked pending/posted pair leaves the card's pending unknown. Spent still counts the purchase once and
      // the payer and cash figures reconcile (asserted above), but the over-limit is unknown, so the target and what
      // hangs on it are a lower bound, estimated.
      assert.deepEqual(
        [l.spent.trust, l.paidBack.trust, l.target.trust, [...l.target.reasons], l.target.overLimitBy,
          l.stillToPayBack.trust, l.deduction.trust, l.targetCovered.trust, r.s.surplus.trust],
        ['calculated', 'calculated', 'estimated', ['over-limit-unknown'], null,
          'estimated', 'estimated', 'estimated', 'unavailable'],
        name + ' trust'
      );
    } else {
      const trust = name === 'pending' ? 'estimated' : 'calculated';
      assert.deepEqual(
        [l.spent.trust, l.target.trust, l.deduction.trust, r.s.surplus.trust],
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
    const extraHold = ['external', 'business'].includes(name) ? 0 : purchases[1];
    // An excluded purchase is not counted above, so it fills the target above the minimum first.
    // Budgeted charges spill onto the minimum only by what that excluded amount leaves open.
    // A posted payment cancels that spill and nothing more. The other three count both purchases, so the whole minimum spills.
    const spilled = extraHold === 0 ? Math.min(2500, Math.max(0, 2500 - purchases[1])) : 2500;
    const keptMinimum = Math.max(0, spilled - paid);
    assert.deepEqual(
      [cents(r.s.bills.paid), cents(r.view.budgetHold), cents(r.s.surplus.amount)],
      [bill, hold + extraHold, surplus - purchases[1] - keptMinimum], name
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
    assert.equal(l.cardActivityHold, true, 'only the affected line is held');
    assert.equal(l.cardActivityAsOf, undefined, 'no prior card line was supplied');
    for (const field of ['spent', 'target', 'minimum', 'stillToPayBack', 'deduction']) {
      assert.deepEqual([l[field].amount, l[field].trust], [null, 'unavailable'], field);
    }
    assert.equal(l.minimumCovered.value, 'unknown');
    assert.equal(l.targetCovered.value, 'unknown');
    assert.ok(r.s.credit.lines.filter(line => line.id !== l.id).every(line => line.cardActivityHold !== true),
      'no unrelated card line is held');
    assert.deepEqual(
      [cents(r.s.bills.paid), cents(r.view.budgetHold), cents(r.s.surplus.amount), r.s.surplus.trust],
      [bill, hold + purchases[1], surplus - purchases[1] - unpaidMinimum, 'estimated'],
      'the held Credit line neither blanks Budget nor adds a second cash deduction'
    );
    surfaces(r, ['travelvisa'], true);
  }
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
      [null, 2500, unpaidMinimum, 'unknown']
    );
    preservedPayment(l, paid);
    assert.equal(cents(r.s.bills.paid), bill);
    assert.deepEqual(
      [l.spent.trust, l.target.trust, l.deduction.trust, r.s.surplus.trust],
      // #1980: a debit that may be a card payment holds the card coverage: no surplus amount is published.
      ['unavailable', 'estimated', 'estimated', HELD_RESHUFFLE.has(name) ? 'unavailable' : 'estimated']
    );
    assert.equal(l.stillToPayBack.trust, 'estimated', name + ' remainder trust');
    assert.equal(cents(r.view.budgetHold), hold);
    // #1723: a reshuffle that leaves only an unconfirmed card credit (the refund) keeps the known charge row.
    // OD-088: that charge spills onto the minimum, and the posted payment cancels only what it paid.
    // A reshuffle that loses the counted charges themselves (manual) still deducts the whole minimum:
    // nothing spilled, so the payment does not release it.
    if (HELD_RESHUFFLE.has(name)) assert.equal(r.s.surplus.amount, null, name + ' surplus withheld');
    else assert.equal(cents(r.s.surplus.amount), surplus - (name === 'refund' ? unpaidMinimum : 2500), name + ' surplus');
    surfaces(r);
  }
  for (const name of ['payerRecategorized', 'plainRecategorized']) {
    const r = observe(p, name);
    defect(
      2,
      name,
      [r.l.paidBack.amount, cents(r.l.stillToPayBack.amount), r.l.minimumCovered.value],
      [0, charges, false]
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
    surfaces(r);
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
  surfaces(stale);
  for (const date of ['2026-09-20', '2026-08-01']) {
    const r = observe(p, 'oldSync', (x) => {
      x.payload.accounts[3].last_fetch = date + 'T17:00:00Z';
    });
    const spend = [r.l.spent.amount, r.l.spent.trust];
    if (date === '2026-09-20') assert.deepEqual(spend, [0, 'calculated']);
    else assert.deepEqual(spend, [null, 'unavailable'], 'a stale card cannot establish zero purchases');
    surfaces(r);
  }
  for (const failed of [false, true]) {
    const r = observe(p, 'twoCards', (x) => {
      x.payload.transactions.find((tx) => tx.id === 104).notes = 'card payment: MBNA';
      if (failed) x.payload.accounts[0].status = 'error';
    });
    const line = r.s.credit.lines.find((l) => l.id === 'mbna');
    if (failed) defect(5, 'manual payer failure', [line.paidBack.amount, line.paidBack.trust], [0, 'estimated']);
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
  const settled = [16, 200, 689];
  for (const [scenario, r, expected] of [
    ['original bill', fromServed(first.data), settled],
    ['unfamiliar payee without prior receipt', cold, [0, 216, 673]],
    ['renamed bill with prior receipt', renamed, settled]
  ]) {
    active = { scenario, receiptId: utility.id };
    assert.deepEqual([r.s.bills.paid, r.view.budgetHold, r.s.surplus.amount], expected, scenario);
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
    cardTile(page.blockHtml('credit'), line);
    const html = page.sandbox.StackWaterfall.html(ctx, { creditOpen: true });
    const drop = capture(html, /(<li[^>]*data-debt-id="travelvisa"[\s\S]*?<\/li>)/, 'historical dropdown');
    // A proved completed-period minimum keeps its own repayment pair while
    // the equation publishes only the independently saved deduction.
    const index = historical.stackSummary.creditBreakdown.rows.findIndex((row) => row.debtId === 'travelvisa');
    assert.equal(historical.stackSummary.creditBreakdown.basis, 'minimums');
    assert.equal(historical.stackSummary.creditBreakdown.rows[index].amount, 5);
    assert.match(drop, /minimumPaid\.amount">\$20<.*minimum\.amount">\$25</);
    assert.doesNotMatch(drop, /creditBreakdown\.rows|Left|stackSummary\.bills\.cardMinimums/);
    assert.doesNotMatch(html, /data-source="stackSummary\.credit\.totals\.minimums(?:PaidCapped|Due)\.amount"/);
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
      surfaces(retained);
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
  assert.deepEqual([view.stackSummary.surplus.terms.savingsItemSpending, view.stackSummary.surplus.amount], [200, 800]);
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
  const ids = new Set([...defects].map((s) => Number(s.split(' ')[0])));
  assert.deepEqual(
    [...ids].sort((a, b) => a - b),
    // 9 (completed-period minimum in the dropdown) is fixed by BUILD 7 and is a hard assertion in compact().
    [2, 4, 5, 6, 7, 10, 11]
  );
  for (const label of defects) console.log('KNOWN-DEFECT ' + label);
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
