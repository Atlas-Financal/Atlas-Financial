'use strict';
// One recommend works out each card question once (#2530), and that moves no figure.
//
// Failure it catches: reconcileCardPurchases walking the whole ledger again for a question the same recommend has already
// answered (45 walks for 4 questions on the probe fixture), and every way remembering could go wrong: two different questions
// given one answer, an answer changed by a reader, a changed input met with an old answer, or one run reading another's.
//
// The questions are counted from outside: Forecast takes the card matcher's factory in, and here that factory is wrapped, so
// every question and the answer object handed back are seen without touching either file's text. The reference is the same
// engine whose matcher is told that no recommend is in progress, so it works out every question. Invented inputs only.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const FORECAST = require.resolve('../public/forecast.js');
const MATCHER = require.resolve('../public/forecast-card-purchase-matching.js');
const createMatcher = require(MATCHER);
const Carry = require('./ledger-simulator/card-ended-purchase-carry');
const Live = require('../scripts/live-plan');

// Diagnostic answers include private, callable proof readers. Snapshot their
// data (including Map/Set own properties) without dropping those readers.
// Across engines compare callable definitions and their relevant outputs;
// against the same answer also require every original function identity.
function answerSnapshot(answer, transactions, opts) {
  const seen = new Map(), functions = [];
  function clone(value) {
    if (typeof value === 'function') {
      functions.push(value);
      return { functionSource: Function.prototype.toString.call(value) };
    }
    if (value == null || typeof value !== 'object') return value;
    if (seen.has(value)) return seen.get(value);
    const copy = Array.isArray(value) ? [] : value instanceof Map ? new Map()
      : value instanceof Set ? new Set() : {};
    seen.set(value, copy);
    if (value instanceof Map) for (const [key, item] of value) copy.set(clone(key), clone(item));
    if (value instanceof Set) for (const item of value) copy.add(clone(item));
    for (const key of Object.keys(value)) copy[key] = clone(value[key]);
    return copy;
  }
  const alloc = answer.paymentAllocations, refs = new Set([
    ...(transactions || []).map(row => row.coverageRef).filter(Boolean),
    ...(alloc instanceof Map ? alloc.keys() : []),
  ]);
  const cards = new Set((opts.debts || []).map(row => row.id).filter(Boolean));
  const starts = new Set([opts.window?.start, opts.cycle?.start,
    ...(answer.publication?.olderMetMinimum || []).map(row => row.start)].filter(Boolean));
  const proof = {
    refs: [...refs].map(ref => [ref, alloc?.payerRefFor?.(ref),
      alloc?.minimumPartsFor?.(ref), alloc?.purchasePartsFor?.(ref), alloc?.savingsMinimumPartsFor?.(ref)]),
    cards: [...cards].flatMap(card => [...starts].map(start => [card, start,
      alloc?.outsideMinimumFor?.(card, start), alloc?.hasLaterMinimum?.(card, start),
      alloc?.olderGoalDueFor?.(card, start)])),
    payer: (transactions || []).map(row => [
      answer.payerEvidence?.payingSidePayment?.(row),
      answer.payerEvidence?.incomingCardReversal?.(row),
      answer.payerEvidence?.cardPaymentNoteCard?.(row),
    ]),
  };
  return { data: clone(answer), proof: clone(proof), functions };
}

function engine({ remembers }) {
  const own = { asked: [], onQuestion: null };
  const prior = require.cache[FORECAST];
  delete require.cache[FORECAST];
  require.cache[MATCHER].exports = lookup => {
    const matcher = createMatcher(remembers ? lookup : new Proxy(lookup, {
      get: (names, name) => name === 'recommendationCardAnswers' ? () => null : names[name] }));
    return Object.assign((transactions, opts) => {
      own.onQuestion?.();
      const answer = matcher(transactions, opts);
      own.asked.push({ transactions, opts, answer, first: answerSnapshot(answer, transactions, opts) });
      return answer;
    }, matcher);
  };
  try { own.F = require(FORECAST); }
  finally {
    require.cache[MATCHER].exports = createMatcher;
    if (prior) require.cache[FORECAST] = prior; else delete require.cache[FORECAST];
  }
  own.recommend = input => {
    own.asked = [];
    const advice = own.F.recommend(input.plan, input.asOf, input.opts);
    return { advice, asked: own.asked };
  };
  return own;
}
const once = engine({ remembers: true }), afresh = engine({ remembers: false });

// Two invented households: the probe fixture, whose payday search asks most, and a card with 55 of an earlier period's 100
// purchase still to repay, whose current period therefore asks a question of its own.
const PROBE = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'cardcov-probe-inputs.json'), 'utf8'));
const world = Carry.loadWorld();
function carryHousehold(asOf, extra = []) {
  const { data } = Live.fromObservation(world([Carry.purchase, ...Carry.paid(45), ...extra], { asOf, minimumDate: '2026-09-25',
    identity: { rules: [], billPaymentPayees: [] }, edit(candidate) {
      for (const account of candidate.payload.accounts) {
        account.last_fetch = account.plaid_last_successful_update = account.updated_at = account.balance_last_update = asOf + 'T17:00:00Z';
      }
    } }));
  return { plan: data.plan, asOf: once.F.budgetAsOf(data), opts: once.F.budgetRecommendInputs(data, { periods: null, settlementEvidence: null }) };
}
const households = {
  'payday probe search': structuredClone(PROBE),
  'no card evidence': (() => { const i = structuredClone(PROBE); delete i.plan.cardPurchaseCoverage; return i; })(),
  'earlier purchase to repay': carryHousehold(Carry.NEXT),
  'earlier purchase, a later payment': carryHousehold(Carry.NEXT_LATE, Carry.paid(20, Carry.NEXT_LATE)),
};

// The rule in the test's own words: of a period's window the ledger reads only whether it is the current pay period itself.
const isCurrentPeriod = ({ window, cycle, asOf }) => !!window && !!cycle && window.start === cycle.start && window.end === cycle.end
  && window.start <= asOf && asOf <= window.end;
const sameQuestion = (a, b) => a.transactions === b.transactions && isCurrentPeriod(a.opts) === isCurrentPeriod(b.opts)
  && [...new Set([...Object.keys(a.opts), ...Object.keys(b.opts)])]
    .every(name => name === 'window' || name === 'cycle' || Object.is(a.opts[name], b.opts[name]));
const questions = asked => asked.filter((row, i) => asked.findIndex(other => sameQuestion(row, other)) === i);
const answers = asked => new Set(asked.map(row => row.answer));
// Every object a value reaches, and the places that reach one again.
function reached(root) {
  const seen = new Map(), again = [];
  (function walk(value, place) {
    if (!value || typeof value !== 'object') return;
    if (seen.has(value)) { again.push(seen.get(value) + ' = ' + place); return; }
    seen.set(value, place);
    if (value instanceof Map || value instanceof Set) [...value].forEach((entry, i) => walk(entry, place + '<' + i + '>'));
    for (const key of Object.keys(value)) walk(value[key], place + '.' + key);
  })(root, 'advice');
  return { objects: seen, again };
}

let failures = 0;
function check(name, fn) {
  try { fn(); console.log('PASS ' + name); }
  catch (error) { failures++; console.log('FAIL ' + name + '\n  ' + String(error && error.message || error).split('\n').slice(0, 12).join('\n  ')); }
}

for (const [name, household] of Object.entries(households)) {
  const got = once.recommend(structuredClone(household));
  const expected = afresh.recommend(structuredClone(household));
  check(`${name}: every card question is worked out once`, () => {
    const distinct = questions(got.asked).length;
    assert.ok(got.asked.length > 4 * distinct, `the household must repeat its questions: ${got.asked.length} asked, ${distinct} different`);
    assert.equal(answers(expected.asked).size, expected.asked.length, 'the reference works out every one');
    assert.equal(answers(got.asked).size, distinct, `${got.asked.length} asked, ${distinct} different`);
  });
  check(`${name}: each question gets its own answer, unchanged to the end of the run`, () => {
    assert.equal(got.asked.length, expected.asked.length);
    got.asked.forEach((row, i) => {
      assert.deepEqual(row.first.data, expected.asked[i].first.data, `question ${i + 1}`);
      assert.deepEqual(row.first.proof, expected.asked[i].first.proof, `question ${i + 1} private proof`);
      const later = answerSnapshot(row.answer, row.transactions, row.opts);
      assert.deepEqual(later, row.first, `answer ${i + 1} was changed by a reader`);
    });
  });
  check(`${name}: the whole advice is the reference's, and so are the places that hold one object`, () => {
    assert.deepEqual(got.advice, expected.advice);
    assert.deepEqual(reached(got.advice).again, reached(expected.advice).again);
  });
  check(`${name}: the advice holds no object of a remembered answer`, () => {
    const published = reached(got.advice).objects;
    const inputs = reached(got.asked.map(row => [row.transactions, row.opts])).objects;
    for (const answer of answers(got.asked)) {
      for (const [object, place] of reached(answer).objects) assert.ok(!published.has(object) || inputs.has(object), place + ' is ' + published.get(object));
    }
  });
}

check('the current pay period asks a question of its own: 100 bought less 45 repaid leaves 55 to repay, there only', () => {
  const { advice, asked } = once.recommend(structuredClone(households['earlier purchase to repay']));
  const carried = row => row.answer.purchaseRepaymentCarry?.get('travelvisa')?.cents ?? 0;
  const periods = asked.filter(row => row.opts.window);
  assert.ok(periods.some(row => isCurrentPeriod(row.opts)) && periods.some(row => !isCurrentPeriod(row.opts)), 'both are asked');
  for (const row of periods) assert.equal(carried(row), isCurrentPeriod(row.opts) ? 5500 : 0, row.opts.window.start);
  const active = advice.payPeriodViews.find(view => view.role === 'active');
  assert.equal(active.stackSummary.credit.lines.find(line => line.id === 'travelvisa').target.amount, 55);
});

check('inputs changed in place between two runs are read anew', () => {
  const change = input => {
    input.opts.currentPeriodActuals.transactions.find(tx => tx.accountRole === 'revolving-credit' && tx.amount > 0).amount += 31;
    input.opts.debts.find(debt => debt.structure === 'Revolving').balance += 2500;
  };
  const kept = structuredClone(PROBE), changed = structuredClone(PROBE);
  const before = once.recommend(kept);
  change(kept); change(changed);
  const after = once.recommend(kept), expected = afresh.recommend(changed);
  assert.deepEqual(after.advice, expected.advice);
  assert.notDeepEqual(after.advice.cardPurchaseCoverage ?? after.advice.sim.cardPurchaseCoverage,
    before.advice.cardPurchaseCoverage ?? before.advice.sim.cardPurchaseCoverage, 'the change must show');
  for (const answer of answers(after.asked)) assert.ok(!answers(before.asked).has(answer), 'an answer outlived its run');
});

// Asked twice in a row, outside or inside a run: is the answer the same object?
const askTwice = (run, input, extra = {}) => {
  const { transactions } = input.opts.currentPeriodActuals, from = run.asked.length;
  const question = { plan: input.plan, asOf: input.asOf, packet: input.opts.currentPeriodActuals, debts: input.opts.debts, ...extra };
  for (let i = 0; i < 2; i++) run.F.cardNotePaymentReceipts(transactions, question);
  const [a, b] = run.asked.splice(from).map(row => row.answer);
  return a === b;
};
// Do something once, in the middle of a run.
const duringRun = (input, act) => {
  let left = 20;
  once.onQuestion = () => { if (--left === 0) { once.onQuestion = null; act(); } };
  try { return once.recommend(input); } finally { once.onQuestion = null; assert.ok(left <= 0, 'the run was long enough'); }
};
check('nothing is remembered outside a run, also after one that threw', () => {
  const input = structuredClone(PROBE);
  assert.equal(askTwice(once, input), false, 'before any run on these inputs');
  once.recommend(input);
  assert.equal(askTwice(once, input), false, 'after a run');
  let left = 20;
  once.onQuestion = () => { if (--left <= 0) throw new Error('invented failure'); };
  try { assert.throws(() => once.recommend(input), /invented failure/); } finally { once.onQuestion = null; }
  assert.equal(askTwice(once, input), false, 'after a run that threw');
});

check('any other input is a question of its own, also when it is asked first', () => {
  const input = structuredClone(PROBE);
  const inputs = { plan: input.plan, asOf: input.asOf, packet: input.opts.currentPeriodActuals, debts: input.opts.debts, observedCash: input.opts.observedCash };
  const others = { 'another plan object': { plan: structuredClone(inputs.plan) }, 'another day': { asOf: once.F.addDays(inputs.asOf, 1) },
    'another packet object': { packet: structuredClone(inputs.packet) }, 'other debts': { debts: structuredClone(inputs.debts) },
    'another cash reading': { observedCash: structuredClone(inputs.observedCash) }, 'no cash reading': { observedCash: undefined },
    'a live overlay': { cardLiveOverlay: {} }, 'payment diagnostics': { paymentDiagnostics: true }, 'close funding': { closeFunding: true } };
  duringRun(input, () => {
    const ask = (question, transactions = inputs.packet.transactions) => {
      once.F.cardNotePaymentReceipts(transactions, question);
      return once.asked.pop().answer;
    };
    for (const [name, other] of Object.entries(others)) {
      // A plan object the run has not asked about: the changed question comes first.
      const plain = { ...inputs, plan: structuredClone(inputs.plan) }, changed = { ...plain, ...other };
      const answer = ask(changed);
      assert.notEqual(ask(plain), answer, name);
      assert.equal(ask({ ...changed }), answer, name + ', asked again');
      assert.notEqual(ask(plain, inputs.packet.transactions.slice()), ask(plain), 'other transactions');
    }
  });
});

check('a run started inside another shares no answer with it, on the very same inputs too', () => {
  const outer = structuredClone(PROBE), other = structuredClone(households['earlier purchase to repay']);
  const expected = [outer, other].map(input => afresh.recommend(structuredClone(input)).advice);
  const inside = [];
  const result = duringRun(outer, () => {
    const { asked } = once;
    for (const input of [other, outer]) inside.push(once.recommend(input));
    once.asked = asked;
    assert.equal(askTwice(once, outer), true, 'the outer run still has its own memory');
    assert.equal(askTwice(once, outer, { onMinimumGroup() {} }), false, 'a question that reports back is worked out every time');
  });
  assert.deepEqual([result.advice, inside[0].advice, inside[1].advice], [expected[0], expected[1], expected[0]]);
  const own = answers(result.asked);
  for (const run of inside) for (const answer of answers(run.asked)) assert.ok(!own.has(answer), 'an inner answer reached the outer run');
});

if (failures) { console.log(`${failures} check(s) failed`); process.exit(1); }
console.log('card questions answered once: all checks passed');
