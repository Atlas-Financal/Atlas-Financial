'use strict';

// Turns the hand-kept journal into what the invented bank feed and ledger would show on a given day, and holds the
// household's settings (plan, account map, identity rules). It works out no expected figure: that is journal.js only.
//
// Loaded with --require inside the refresh worker too, where it swaps the two private files for invented ones, stops any
// read of data.json, and sets the clock to the day being replayed.
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { isMainThread } = require('node:worker_threads');
const J = require('./journal');

// The Atlas build under test: this repository, or the folder run.js was given.
const ROOT = path.resolve(process.env.ATLAS_REPLAY_ROOT || path.join(__dirname, '..', '..'));
const dollars = cents => cents / 100;

// ------------------------------------------------------------------ accounts
const ACCOUNT = { // journal name: provider number, Atlas id, role, where the bank balance comes from
  bills: { pid: 81001, id: 'chequing-a', role: 'household-cash', collection: 'cash', label: 'Invented bills' },
  spend: { pid: 81002, id: 'chequing-b', role: 'household-cash', collection: 'cash', label: 'Invented spending' },
  second: { pid: 81003, role: 'household-external', externalId: 'tennis-income', label: 'Invented second chequing' },
  savings: { pid: 81004, id: 'savings', role: 'household-reserve', collection: 'cash', label: 'Invented savings' },
  reserve: { pid: 81005, id: 'savings-dont-touch', role: 'household-reserve', collection: 'cash', label: 'Invented reserve' },
  travel: { pid: 81011, id: 'travelvisa', role: 'revolving-credit', collection: 'debts', label: 'Travel Visa', note: 'Travel Visa', limit: 5000 },
  cashback: { pid: 81012, id: 'cashback', role: 'revolving-credit', collection: 'debts', label: 'TD Cash Back Visa', note: 'TD Cash Back Visa', limit: 5000 },
  emerald: { pid: 81013, id: 'tdcc', role: 'revolving-credit', collection: 'debts', label: 'TD Emerald Flex', note: 'TD Personal Credit Card',
    limit: 6000, minimum: 'Minimum payment - TD Emerald Flex' },
  triangle: { pid: 81014, id: 'triangle', role: 'revolving-credit', collection: 'debts', label: 'Triangle Mastercard', note: 'Triangle Mastercard',
    limit: 6000, minimum: 'Minimum payment - Triangle Mastercard', payee: 'CAN TIRE MC', byHand: true },
  amazon: { pid: 81015, id: 'mbna', role: 'revolving-credit', collection: 'debts', label: 'Amazon Mastercard', note: 'MBNA',
    limit: 6000, minimum: 'Minimum payment - Amazon Mastercard', payee: 'MBNA M/C', byHand: true },
  line: { pid: 81016, id: 'heloc', role: 'heloc', collection: 'debts', label: 'HELOC', note: 'HELOC', limit: 20000 },
};
// Days the household types the two hand-kept cards up to date: rows and balance arrive together, late.
const TYPED = {
  triangle: ['2026-10-22', '2026-11-01', '2026-11-16', '2026-11-25', '2026-12-07', '2026-12-17', '2026-12-28', '2027-01-08'],
  amazon: ['2026-10-22', '2026-11-03', '2026-11-19', '2026-12-03', '2026-12-21', '2027-01-05'],
};
const typedOn = (account, day) => TYPED[account].filter(d => d <= day).at(-1);
const typedNext = (account, day) => TYPED[account].find(d => d >= day) || '9999-12-31';
// The invented number the bank prints for each of the household's own accounts. A transfer's two sides share a reference: the
// debit names the account that receives, the credit the account that sent. A payment to a card says C/C and no number.
// A payment to the line of credit reads exactly like a transfer between own accounts; only the note on the debit tells them apart.
const NUMBER = { bills: 7000001, spend: 7000002, second: 7000003, savings: 7000004, reserve: 7000005, line: 7000009 };
const DAY_BEHIND = { account: 'spend', day: '2026-12-18' };

// ------------------------------------------------------------------ the ledger's own lists
const CATEGORIES = [['Groceries'], ['Restaurants'], ['Fuel'], ['Household'], ['Pets'], ['Travel'], ['Yearly fee'], ['Utilities'], ['Interest'],
  ['Payroll', { is_income: true }], ['Income', { is_income: true }], ['Transfer', { exclude_from_totals: true, exclude_from_budget: true }],
  ...Object.values(ACCOUNT).filter(a => a.minimum).map(a => [a.minimum, { exclude_from_totals: true, exclude_from_budget: true }]),
].map(([name, more], i) => ({ id: 82001 + i, name, is_income: false, is_group: false, archived: false,
  exclude_from_totals: false, exclude_from_budget: false, ...more }));
const categoryId = name => CATEGORIES.find(c => c.name === name).id;
const TAGS = J.GOALS.map((g, i) => ({ id: 83001 + i, name: g.label }));
const VERIFIED = { id: 83901, name: 'bill verified' };
TAGS.push(VERIFIED);
const tagOf = goal => TAGS[J.GOALS.findIndex(g => g.id === goal)].id;

const BILL_PAYEE = { mortgage: 'INVENTED MORTGAGE CO', gym: 'INVENTED GYM', streaming: 'INVENTED STREAMING', phone: 'INVENTED PHONE CO', gas: 'INVENTED GAS CO',
  internet: 'INVENTED INTERNET', hydro: 'INVENTED HYDRO', insurance: 'INVENTED INSURANCE', water: 'INVENTED WATER' };
const recurringId = name => 84001 + Object.keys(J.BILLS).indexOf(name);

// How the ledger agent settles a bill. A day or two after it posts, the row is linked to its recurring item and tagged
// "bill verified", with no note. Until then it is a bare bank row. The exceptions, by posting day:
const LINKED_ONLY = new Set(['water 2026-10-29', 'internet 2026-11-17', 'streaming 2026-12-02', 'gym 2026-12-18']); // linked as it posts, never tagged
const NOTE_ONLY = 'insurance 2026-11-26'; // never linked; a note line names the bill
function settledAs(line, day) {
  const key = line.bill + ' ' + line.d, seenTo = line.knownFrom || J.addDays(line.d, Number(line.d.slice(8)) % 2 ? 1 : 2);
  if (line.ledgerSaysMissing) return {};
  if (LINKED_ONLY.has(key)) return { recurring: recurringId(line.bill) };
  if (day < seenTo) return {};
  if (key === NOTE_ONLY) return { notes: 'bill verified - Invented ' + line.bill };
  return { recurring: recurringId(line.bill), tags: [VERIFIED.id] };
}

// ------------------------------------------------------------------ rows
function raw(account, id, date, cents, payee, more = {}) {
  const { category = null, notes = null, tags = [], pending = false, recurring = null } = more;
  const a = ACCOUNT[account];
  return { id, date, amount: dollars(cents).toFixed(4), currency: 'cad', to_base: dollars(cents), payee, original_name: payee, notes,
    category_id: category == null ? null : categoryId(category), recurring_id: recurring, tag_ids: tags,
    plaid_account_id: a.byHand ? null : a.pid, manual_account_id: a.byHand ? a.pid : null,
    is_pending: pending, status: pending ? 'pending' : category == null ? 'unreviewed' : 'reviewed',
    is_group: false, group_parent_id: null, split_parent_id: null, is_split_parent: false, is_group_parent: false, source: a.byHand ? 'manual' : 'plaid',
    created_at: date + 'T15:00:00.000Z', updated_at: date + 'T15:00:00.000Z' };
}

// One journal line gives one row, or two when money moves between two accounts the ledger holds. Money out is positive.
function rowsOf(line, day) {
  const out = [];
  if (line.goneFrom && line.goneFrom <= day) return out;
  const show = (account, side, cents, payee, more) => {
    const seen = side === 'to' ? J.seenTo(line) : J.seenFrom(line);
    const arrives = ACCOUNT[account].byHand ? typedNext(account, seen) : seen;
    if (arrives > day) return;
    out.push(raw(account, line.id + (side === 'to' ? 1 : 0), side === 'to' && line.what !== 'move' ? seen : line.d, cents, payee, more));
  };
  const ref = 'AB' + String(line.id).slice(-3);
  const cents = line.amount;
  if (line.what === 'buy') {
    const recat = line.recat && line.recat[0] <= day ? line.recat[1] : line.cat;
    show(line.from, 'from', cents, line.cat === 'Unexplained' ? 'SEND E-TFR ***' + ref : 'INVENTED ' + line.cat.toUpperCase() + ' SHOP', {
      category: line.cat === 'Unexplained' ? null : recat, tags: line.goal ? [tagOf(line.goal)] : [],
      notes: line.lateNote && line.lateNote <= day ? 'invented note added later' : null,
      pending: !!line.hold || !!(line.pendingUntil && line.pendingUntil > day) });
  } else if (line.what === 'interest') show(line.from, 'from', cents, 'INTEREST CHARGES', { category: 'Interest' });
  else if (line.what === 'pay' && line.who === 'main') {
    const renamed = line.d >= J.PERIODS[2].start;
    show('bills', 'to', -cents, renamed ? 'INVENTED EMPLOYER 0042 DIR DEP' : 'Invented Employer PAY', { category: 'Payroll',
      notes: line.early ? 'early pay for scheduled payday ' + line.early : null });
  } else if (line.what === 'pay') show('second', 'to', -cents, 'INVENTED SCHOOL PAY', { category: 'Income' });
  else if (line.what === 'deposit') show(line.to, 'to', -cents, 'INVENTED REBATE DEPOSIT', { category: 'Income' });
  else if (line.what === 'bill') show('bills', 'from', cents, BILL_PAYEE[line.bill], { category: 'Utilities', ...settledAs(line, day) });
  else if (line.what === 'move') {
    show(line.from, 'from', cents, ref + ' TFR-TO ' + NUMBER[line.to], { category: 'Transfer' });
    show(line.to, 'to', -cents, ref + ' TFR-FR ' + NUMBER[line.from], { category: 'Transfer' });
  } else if (line.what === 'cardpay') {
    const card = ACCOUNT[line.to];
    const named = (!line.named || line.named <= day) && (!line.noted || line.noted <= day);
    const toLine = line.to === 'line';
    show(line.from, 'from', cents, card.payee || ref + ' TFR-TO ' + (toLine ? NUMBER.line : 'C/C'), {
      category: line.minimum && card.minimum && line.from === 'bills' ? card.minimum : 'Transfer',
      notes: named ? 'card payment: ' + card.note : null });
    show(line.to, 'to', -cents, toLine ? ref + ' TFR-FR ' + NUMBER[line.from] : 'PAYMENT - THANK YOU', { category: 'Transfer' });
  } else if (line.what === 'reversed') {
    show(line.from, 'from', cents, 'PAYMENT REVERSED', { category: 'Transfer' });
    show('bills', 'to', -cents, 'RETURNED PAYMENT ' + ACCOUNT[line.from].note.toUpperCase(), { category: ACCOUNT[line.from].minimum,
      notes: 'returned card payment: ' + ACCOUNT[line.from].note });
  } else throw new Error('journal line the ledger cannot show: ' + line.what);
  return out;
}

// Earlier months, before the journal opens, so the ledger has a payment history for each bill as a real one does.
function earlier() {
  const out = [];
  let id = 600001;
  for (const [name, term] of Object.entries(J.BILLS)) {
    const days = term.every === 'payday' ? Array.from({ length: 11 }, (_, i) => J.addDays('2026-10-09', -14 * i))
      : ['2026-05', '2026-06', '2026-07', '2026-08', '2026-09', '2026-10'].map(m => m + '-' + String(term.day).padStart(2, '0')).filter(d => d < J.OPENING);
    for (const d of days) {
      if (term.pieces === 2) {
        out.push(raw('bills', id++, d, 5000, BILL_PAYEE[name], { category: 'Utilities', recurring: recurringId(name) }));
        out.push(raw('bills', id++, d, term.amount - 5000, BILL_PAYEE[name], { category: 'Utilities', recurring: recurringId(name) }));
      } else out.push(raw('bills', id++, d, term.amount, BILL_PAYEE[name], { category: 'Utilities', recurring: recurringId(name) }));
    }
  }
  for (let i = 0; i < 11; i++) out.push(raw('bills', id++, J.addDays('2026-10-09', -14 * i), -J.PAY.main, 'Invented Employer PAY', { category: 'Payroll' }));
  return out;
}
const EARLIER = earlier();
// A purchase and its repayment from before the story, on a card that opens at zero. By January the repayment is more than
// 120 days old, which is as far back as Atlas reads. Only the CARD-15 check adds these rows (feed.old).
const OLD = { from: '2026-08-28', day: '2027-01-09', paid: '2026-09-04', rows: [
  raw('travel', 690001, '2026-08-30', 12000, 'INVENTED GROCERIES SHOP', { category: 'Groceries' }),
  raw('bills', 690002, '2026-09-04', 12000, 'AB002 TFR-TO C/C', { category: 'Transfer', notes: 'card payment: Travel Visa' }),
  raw('travel', 690003, '2026-09-04', -12000, 'PAYMENT - THANK YOU', { category: 'Transfer' }) ] };
const ledger = day => [...EARLIER, ...J.LINES.flatMap(line => rowsOf(line, day))];

// The ledger's own recurring list. It reports the December gas bill as missing although it was paid.
function recurringItems(day, start, end) {
  const rows = ledger(day);
  return Object.entries(J.BILLS).map(([name, term]) => {
    const expect = [];
    for (let d = start; d <= end; d = J.addDays(d, 1)) {
      if (term.every === 'payday' ? (Date.parse(d) - Date.parse('2026-10-23')) % (14 * 86400000) === 0 : Number(d.slice(8)) === term.day) expect.push(d);
    }
    const found = rows.filter(r => r.recurring_id === recurringId(name) && r.date >= start && r.date <= end);
    const missing = expect.filter(d => d <= day && !found.some(r => Math.abs(Date.parse(r.date) - Date.parse(d)) <= 6 * 86400000));
    return { id: recurringId(name), description: 'Invented ' + name, status: 'reviewed', source: 'manual', created_by: 1,
      created_at: '2026-05-01T15:00:00.000Z', updated_at: '2026-05-01T15:00:00.000Z',
      transaction_criteria: { start_date: '2026-05-01', end_date: null, granularity: term.every ? 'week' : 'month', quantity: term.every ? 2 : 1,
        anchor_date: term.every ? '2026-10-23' : '2026-05-' + String(term.day).padStart(2, '0'), payee: BILL_PAYEE[name], amount: dollars(term.amount).toFixed(4),
        to_base: dollars(term.amount), currency: 'cad', plaid_account_id: ACCOUNT.bills.pid, manual_account_id: null },
      overrides: { category_id: categoryId('Utilities') },
      matches: { request_start_date: start, request_end_date: end, expected_occurrence_dates: expect,
        found_transactions: found.map(r => ({ date: r.date, transaction_id: r.id })), missing_transaction_dates: missing } };
  });
}

// ------------------------------------------------------------------ balances, each with its last-synced date
function accounts(day) {
  const plaid = [], manual = [];
  for (const [name, a] of Object.entries(ACCOUNT)) {
    const asOf = a.byHand ? typedOn(name, day) : DAY_BEHIND.account === name && DAY_BEHIND.day === day ? J.addDays(day, -1) : day;
    const cents = name === 'reserve' ? 0 : J.balance(name, asOf);
    const base = { id: a.pid, name: a.label, currency: 'cad', balance: dollars(cents).toFixed(4), to_base: dollars(cents),
      type: a.collection === 'debts' ? 'credit' : 'cash', status: 'active' };
    if (a.byHand) manual.push({ ...base, balance_as_of: asOf + 'T17:00:00.000Z', balance_last_update: asOf + 'T17:00:00.000Z' });
    else plaid.push({ ...base, type: a.collection === 'debts' ? 'credit' : 'depository', balance_last_update: asOf + 'T17:00:00.000Z',
      last_fetch: asOf + 'T17:00:00.000Z', last_import: asOf + 'T17:00:00.000Z' });
  }
  return { plaid, manual };
}

// ------------------------------------------------------------------ the household's settings
const groups = [['Groceries', 'essential'], ['Restaurants', 'discretionary'], ['Fuel', 'essential'], ['Household', 'essential'], ['Pets', 'discretionary']];
function canonical(day, { coverageFrom = J.PERIODS[0].start } = {}) {
  const targets = J.targetsOn(day);
  const debts = Object.entries(ACCOUNT).filter(([, a]) => a.collection === 'debts').map(([name, a]) => ({ id: a.id, label: a.label,
    structure: name === 'line' ? 'Interest-only revolving' : 'Revolving', secured: name === 'line', balance: dollars(J.OPEN[name]), pending: 0,
    limit: a.limit, rate: name === 'line' ? 6.5 : 19.99, statementCloseDay: 20, evidenceDate: J.OPENING }));
  debts.push({ id: 'mortgage', label: 'Invented mortgage', structure: 'Amortizing', secured: true, balance: 300000, pending: 0, rate: 4.5, limit: null,
    interestTreatment: 'paid-in-payment', evidenceDate: J.OPENING });
  const cash = ['bills', 'spend', 'savings'].map(name => ({ id: ACCOUNT[name].id, label: ACCOUNT[name].label, value: dollars(J.OPEN[name]),
    evidenceDate: J.OPENING, confidence: 'confirmed' }));
  const pay = { payingAccount: 'chequing-a', confidence: 'confirmed' };
  return {
    meta: { asOf: J.OPENING, title: 'Invented release household' }, accounts: [], debts,
    revolvingExtra: [{ id: 'invented-overdraft', cash: 'chequing-b', limit: 500, pending: 0 }],
    plan: {
      opening: { asOf: J.OPENING, representedEvents: [] }, windowDays: 60,
      defaults: { targetBuffer: 0, extraDebtMonthly: 0 },
      startingCash: { breakdown: cash, heldElsewhere: [{ id: 'savings-dont-touch', value: 0, class: 'purpose-reserve' }] },
      income: [
        { id: 'payroll', label: 'Invented salary', frequency: 'biweekly', anchor: '2026-10-23', amount: dollars(J.PAY.main), confidence: 'confirmed' },
        { id: 'amandaSalary15', label: 'Invented second salary, 15th', frequency: 'monthly', day: 15, amount: dollars(J.PAY.mid), confidence: 'confirmed' },
        { id: 'amandaSalaryMonthEnd', label: 'Invented second salary, month end', frequency: 'monthly', day: 31, amount: dollars(J.PAY.end), confidence: 'confirmed' },
      ],
      bills: Object.entries(J.BILLS).filter(([name]) => name !== 'mortgage').map(([name, t]) => ({ id: name, label: 'Invented ' + name, amount: dollars(t.amount),
        ...(t.every ? { frequency: 'biweekly', anchor: '2026-10-23' } : { frequency: 'monthly', day: t.day }), ...pay })),
      obligations: [
        { id: 'mortgage-payment', label: 'Invented mortgage', debtId: 'mortgage', effect: 'payment', frequency: 'biweekly', anchor: '2026-10-23',
          amount: dollars(J.BILLS.mortgage.amount), ...pay },
        ...Object.entries(J.MINIMUMS).map(([name, t]) => ({ id: name + '-minimum', label: ACCOUNT[name].label + ' minimum', debtId: ACCOUNT[name].id,
          effect: 'payment', frequency: 'monthly', day: t.day, amount: dollars(t.amount), ...pay })),
      ],
      commitments: J.GOALS.map(g => ({ id: g.id, label: g.label, date: g.due, amount: dollars(g.amount), sinkingFund: true, confidence: 'confirmed' })),
      groups: [], funding: { options: [] },
      budget: { categories: groups.map(([label, kind]) => ({ id: label.toLowerCase(), label, class: kind,
        plannedPayday: dollars(targets[label]), confidence: 'confirmed', from: [label] })) },
      savingsEarmarks: { version: 1, currency: 'CAD',
        history: [{ revision: 1, confirmedAt: '2026-10-01', source: 'Invented anchor confirmation', pools: [{ poolId: 'pool', allocations: [] }] }],
        allocationPolicy: { order: 'due-date-first-combined-pool', effectiveFrom: '2026-10-01', source: 'Invented owner policy' },
        pools: [{ id: 'pool', accountId: 'savings', label: 'Invented pool', role: 'purpose-reserve', purpose: 'Invented goals',
          goalRefs: J.GOALS.map(g => ({ kind: 'commitment', id: g.id })) },
        { id: 'reserve', accountId: 'savings-dont-touch', label: 'Invented reserve', role: 'purpose-reserve', purpose: 'Invented reserve',
          reconciledOn: J.OPENING, goalRefs: [] }] },
      savingsPoolObservation: { asOf: J.OPENING, accounts: [['savings', dollars(J.OPEN.savings)], ['savings-dont-touch', 0]].map(([accountId, value]) => ({
        accountId, value, currency: 'CAD', source: 'provider-observe:lunchmoney', evidenceDate: J.OPENING, pendingState: 'clear' })) },
      cardPurchaseCoverage: { opening: { asOf: coverageFrom, confirmed: true, currency: 'cad', fundingAccountId: 'chequing-a', purchases: [] },
        payments: [], refunds: [], reversals: [], rule: 'aggregate-per-card-per-pay-period', payDownOnly: ['tdcc', 'triangle', 'mbna'] },
    },
  };
}
const ACCOUNT_MAP = { schema: 'atlas-provider-account-map/v1', provider: 'lunchmoney', scope: 'live',
  savingsLinks: { version: 1, anchorRevision: 1, links: J.GOALS.map(g => ({ tagId: tagOf(g.id), goalRef: { kind: 'commitment', id: g.id },
    occurrenceDate: g.due, effectiveFrom: J.OPENING, effectiveThrough: '2027-06-30' })) },
  mappings: Object.values(ACCOUNT).map(a => ({ providerAccountId: String(a.pid), atlasRole: a.role,
    ...(a.externalId ? { externalId: a.externalId } : { canonical: { id: a.id, collection: a.collection } }) })) };

// The shipped rule shapes (docs/connectivity/transaction-identity.json), with invented names.
const second = eventId => ({ eventId, salaryReceiptPayeePatterns: ['INVENTED SCHOOL PAY'], transactionKind: 'transfer', counterpartExternalId: 'tennis-income',
  atlasAccountId: 'chequing-a', direction: 'credit', settlesWhen: 'near-scheduled-amount-and-payday', amountToleranceDollars: 5, postingBusinessDays: 3 });
const billRule = (eventId, name, more = {}) => ({ eventId, lunchMoneyRecurringIds: [String(recurringId(name))], linkedFrom: '2026-10-01', payeePattern: BILL_PAYEE[name],
  atlasAccountId: 'chequing-a', direction: 'debit', postingDateRule: 'covers-early-or-due-on-or-before-posting', ...more });
const IDENTITY = { schema: 'atlas-provider-transaction-identity/v1', billPaymentPayees: Object.values(BILL_PAYEE), rules: [
  { eventId: 'payroll', payeePattern: 'Invented employer', atlasAccountId: 'chequing-a', direction: 'credit', earlyPayrollNote: true },
  second('amandaSalary15'), second('amandaSalaryMonthEnd'),
  { eventId: 'mortgage-payment', payeePattern: BILL_PAYEE.mortgage, atlasAccountId: 'chequing-a', direction: 'debit',
    postingDateRule: 'covers-early-or-due-on-or-before-posting' },
  ...Object.keys(J.BILLS).filter(n => n !== 'mortgage').map(n => billRule(n, n, J.BILLS[n].pieces === 2
    ? { lunchMoneyRecurringIds: undefined, linkedFrom: undefined, settlesWhen: 'two-leg-sum', sameAccountSplitLegs: true, singleLegSettles: true } : {})),
  // A card's minimum, as shipped: TD cards by the credit that lands on the card, the others by the debit that leaves Bills.
  ...['travel', 'cashback', 'emerald'].map(n => ({ eventId: n + '-minimum', payeePatterns: ['TFR-TO C/C', 'PAYMENT-THANKYOU', 'PAYMENT THANK YOU', 'PAYMENT - THANK YOU'],
    payeePattern: 'TFR-TO C/C', payeeExcludePatterns: ['REFUND', 'REVERSAL'], atlasAccountId: ACCOUNT[n].id, direction: 'credit',
    postingDateRule: 'covers-due-on-or-before-posting', settlesWhen: 'amount-at-least' })),
  ...['triangle', 'amazon'].map(n => ({ eventId: n + '-minimum', payeePattern: ACCOUNT[n].payee, atlasAccountId: 'chequing-a', direction: 'debit',
    postingDateRule: 'covers-statement-cycle-or-latest-due', settlesWhen: 'amount-at-least' })),
  // As shipped, this looks for one fixed reference. The references here change each month, so it is the note that has to do.
  { eventId: 'line-minimum', payeePattern: 'IP470', atlasAccountId: 'chequing-a', direction: 'debit',
    postingDateRule: 'covers-early-or-due-on-or-before-posting' },
].map(rule => JSON.parse(JSON.stringify(rule))) };

// ------------------------------------------------------------------ the loopback feed
async function provider() {
  let day = J.OPENING, failing = false, spoil = null, old = false;
  const asked = new Set();
  const unknown = [];
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const q = url.searchParams, at = url.pathname.replace(/^\/v2/, '');
    const send = (status, body) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
    if (req.method !== 'GET') { unknown.push(req.method + ' ' + at); return send(405, {}); }
    if (failing) return send(503, { error: 'invented outage' });
    if (at === '/me') return send(200, { id: 1, account_id: 424242 });
    const list = accounts(day);
    if (spoil?.accounts) spoil.accounts(list);
    if (at === '/plaid_accounts') return send(200, { plaid_accounts: list.plaid });
    if (at === '/manual_accounts') return send(200, { manual_accounts: list.manual });
    if (at === '/categories') return send(200, { categories: CATEGORIES });
    if (at === '/tags') return send(200, { tags: TAGS });
    if (at === '/recurring_items') return send(200, { recurring_items: recurringItems(day, q.get('start_date'), q.get('end_date')) });
    if (at === '/budgets/settings') return send(200, { budget_period_granularity: 'month', budget_period_quantity: 1, budget_period_anchor_date: '2026-01-01' });
    if (at === '/summary') return send(200, { aligned: false, categories: [] });
    if (at === '/transactions') {
      let rows = old ? [...OLD.rows, ...ledger(day)] : ledger(day);
      if (q.get('start_date')) asked.add(q.get('start_date'));
      if (q.get('is_pending') === 'true') rows = rows.filter(r => r.is_pending);
      else rows = rows.filter(r => (!q.get('start_date') || r.date >= q.get('start_date')) && (!q.get('end_date') || r.date <= q.get('end_date')));
      if (spoil?.transactions) rows = spoil.transactions(rows.map(row => ({ ...row })));
      rows.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.id - b.id));
      const offset = Number(q.get('offset') || 0), limit = Number(q.get('limit') || 1000);
      return send(200, { transactions: rows.slice(offset, offset + limit), has_more: offset + limit < rows.length });
    }
    unknown.push(at); return send(404, {});
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return { base: 'http://127.0.0.1:' + server.address().port + '/v2', unknown, day(value) { day = value; }, fail(value) { failing = value; },
    spoil(value) { spoil = value; }, old(value) { old = value; asked.clear(); }, asked, async close() { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); } };
}

// ------------------------------------------------------------------ clock and private files
function sandbox() {
  const read = fs.readFileSync, RealDate = Date;
  let now = null;
  const clock = () => now ?? (process.env.ATLAS_LIVE_OVERLAY_NOW ? RealDate.parse(process.env.ATLAS_LIVE_OVERLAY_NOW) : RealDate.now());
  global.Date = class Date extends RealDate {
    constructor(...args) { if (args.length) super(...args); else super(clock()); }
    static now() { return clock(); }
  };
  const swapped = { [path.join(ROOT, 'docs', 'connectivity', 'transaction-identity.json')]: JSON.stringify(IDENTITY),
    [path.join(ROOT, 'public', 'periods.json')]: '{"monthly":[]}' };
  fs.readFileSync = function (file, ...args) {
    if (typeof file === 'string') {
      const at = path.resolve(file);
      if (at === path.join(ROOT, 'data.json')) throw new Error('the release replay never reads data.json');
      if (Object.hasOwn(swapped, at)) return args[0] ? swapped[at] : Buffer.from(swapped[at]);
    }
    return read.call(this, file, ...args);
  };
  return { set(value) { now = RealDate.parse(value); } };
}
if (!isMainThread) sandbox();

module.exports = { ROOT, OLD, ACCOUNT, TYPED, typedOn, DAY_BEHIND, CATEGORIES, ACCOUNT_MAP, IDENTITY, canonical, ledger, accounts, provider, sandbox, dollars };
