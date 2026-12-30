'use strict';
// ATLAS-080 — configured-unavailable publication gating at the serving
// surfaces (assistant packet, Budget page).
//
// The settlement evidence loader returns a tri-state outcome —
// unconfigured / qualified / unavailable(reason) — but Forecast's only
// input channel is the evidence value itself, so before this slice a
// configured-but-unavailable store had no downstream representation:
// it collapsed into the same null that means "never configured", and
// settlement-dependent Savings / funding / transfer-guidance /
// assistant figures were published as though no settlement existed.
//
// These tests pin the surface contract over synthetic served-data
// outcomes (a status carried ALONGSIDE the evidence on the served
// object the surfaces already consume — never inside the evidence):
//   unconfigured  -> behaviour and output identical to no status at all
//   qualified     -> the verified effective evidence reaches every
//                    dependent Forecast call the surface makes
//   unavailable   -> every settlement-dependent claim is withheld with
//                    the loader's reason named (packet) or the page
//                    publishes no recommendation and draws no figure
//                    (Budget page); genuinely independent reported
//                    facts stay published on the packet; no zero, no
//                    stale fallback, no badge over legacy figures
//   malformed status / qualified-without-evidence / evidence without a
//   qualified status -> fail closed as unavailable
//   ('invalid-configuration'), never as unconfigured.
//
// The two surfaces are exercised the way production loads them:
// the packet through its Node builder; the Budget page through the gate
// it applies before it asks Forecast for anything (planSettlementOutcome
// in public/stack-boot.js, loaded here in a vm the way the page loads
// it) and through the real Stack page (loadStackPage), which hands its
// blocks no recommendation when the outcome is unavailable.
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ROOT = process.env.ATLAS_TEST_APP_ROOT || path.resolve(__dirname, '..');
const F = require(path.join(ROOT, 'public/forecast.js'));
const C = require(path.join(ROOT, 'scripts/planned-obligation-settlement-contract.js'));
const Assistant = require(path.join(ROOT, 'scripts/assistant-packet.js'));
const fx = require('./fixtures/savings-daily-allocation-contract');
const { loadStackPage } = require('./lib/budget-page-harness');

const householdId = 'household-' + 'a'.repeat(32);
const actorId = 'session-' + 'c'.repeat(64);
const op = n => 'operation-' + n.toString(16).padStart(32, '0');
const tx = n => 'tx-' + n.toString(16).padStart(32, '0');
const T0 = Date.parse('2026-10-04T12:00:00Z');
const REASONS = ['pin-unavailable', 'document-missing', 'digest-mismatch'];

// A real Phase 1 link (25 of a 60-cent assignment) projected through
// the contract's effectiveEvidence — the exact shape the loader
// returns as outcome.evidence on a qualified read.
function linkEvidence(assignedCents = 2500) {
  let body = C.adopt({ householdId });
  const evidence = { accountId: 'acct-main', currency: 'cad', direction: 'debit', date: '2026-10-03', cents: 6000, posted: true };
  const cmd = { version: 1, kind: 'link', goalId: 'commitment:near', txRef: tx(1), evidence, evidenceDigest: C.digest(evidence), assignedCents, asOf: '2026-10-04' };
  const prepared = C.prepare(body, { householdId, actorId, operationId: op(1), command: cmd, now: T0 });
  const confirmed = C.confirmCandidate(body, { householdId, actorId, preview: prepared.preview, confirmationDigest: prepared.confirmationDigest, now: T0 + 1 });
  assert.equal(confirmed.status, 'candidate', 'link recorded through the contract');
  body = confirmed.document;
  const state = JSON.parse(body.toString('utf8'));
  return C.effectiveEvidence({ householdId: state.householdId, revision: state.revision, operations: state.operations });
}

function fixtureInput(commitmentAmount) {
  const x = fx.fixture();
  x.plan.savingsEarmarks.pools[0].goalRefs = [{ kind: 'commitment', id: 'near' }];
  if (commitmentAmount != null) x.plan.commitments[0].amount = commitmentAmount;
  return x;
}

// The household above has no savings policy and no transactions of this pay period, so what is free to spend from today is
// unknown and no weekly figure is published, with or without evidence (Amendment 3.3, decision 4: no spending permission
// from evidence nobody identified; OD-022: today's cash stays withheld when it cannot be confirmed). This one has both.
function completeInput() {
  const x = fixtureInput();
  x.plan.savingsEarmarks.allocationPolicy = { order: 'due-date-first-combined-pool', effectiveFrom: '2026-10-01',
    source: 'Invented owner policy' };
  x.complete = true;
  return x;
}

// The served-data object the surfaces already consume, with the
// settlement outcome fields attached the way the composition point
// will attach them (status alongside, never inside, the evidence).
function servedData(x, settlement) {
  const data = {
    plan: x.plan,
    debts: [],
    revolvingExtra: undefined,
    meta: { asOf: x.asOf },
    liveOverlay: x.complete ? { applied: true, asOf: x.asOf, currentPeriodActuals: x.opts.currentPeriodActuals } : null,
    coverage: [],
  };
  if (settlement) {
    if (settlement.status !== undefined) data.settlementEvidenceStatus = settlement.status;
    if (settlement.evidence !== undefined) data.settlementEvidence = settlement.evidence;
  }
  return data;
}

// Invented monthly history in the public/periods.json shape, so the packet's
// actuals window is published without reading the household's file.
const INVENTED_WINDOW = {
  label: 'Invented year to date', months: 9,
  spending: [{ label: 'Invented groceries', total: 120, type: 'essential' }, { label: 'Uncategorised', total: 15 }],
  spendingTotal: 135, feesTotal: 0, interestTotal: 0,
};
const periods = () => JSON.parse(JSON.stringify({
  asOf: '2026-10-04', thisMonth: '2026-10', lastMonth: '2026-09', source: { note: 'invented' },
  periods: { ytd: INVENTED_WINDOW, all: INVENTED_WINDOW }, monthly: [],
}));
const UNCONFIGURED = { status: { status: 'unconfigured' } };
const QUALIFIED = () => ({ status: { status: 'qualified' }, evidence: linkEvidence() });
const UNAVAILABLE = reason => ({ status: { status: 'unavailable', reason } });

function numbersIn(value, out = []) {
  if (typeof value === 'number') out.push(value);
  else if (Array.isArray(value)) value.forEach(v => numbersIn(v, out));
  else if (value && typeof value === 'object') Object.values(value).forEach(v => numbersIn(v, out));
  return out;
}

/* ------------------------------------------------ assistant packet */

function buildFor(x, settlement) {
  return Assistant.buildPacket({
    data: servedData(x, settlement),
    periods: periods(),
    questionsMarkdown: '',
    now: '2026-10-05T12:00:00.000Z',
    env: {},
  });
}

function directRecommend(x, eff) {
  const plan = x.plan;
  return F.recommend(plan, x.asOf, {
    fundingSources: plan.funding && plan.funding.options,
    debts: [],
    revolvingExtra: undefined,
    periods: periods(),
    currentPeriodActuals: x.complete ? x.opts.currentPeriodActuals : null,
    operatingPlan: null,
    operatingPlanNote: null,
    ...(eff ? { settlementEvidence: eff } : {}),
  });
}

test('packet: live Credit repayments withhold with the Budget settlement gate', async () => {
  const { data } = require('./fixtures/figures-inputs/card-hold-release.json');
  const packetFor = data => Assistant.buildPacket({ data, periods: null, questionsMarkdown: '', env: {} });
  const normal = packetFor(data);
  assert.equal(normal.current.creditRepayments.status, 'ok');
  assert.ok(normal.current.creditRepayments.lines.some(line => line.paidBack > 0), 'fixture has a proved repayment');

  const held = { ...data, settlementEvidenceStatus: UNAVAILABLE('pin-unavailable').status };
  const page = await loadStackPage({ data: held });
  const pageContext = page.sandbox.StackBlocks.context();
  assert.ok(pageContext, 'the Budget shell hands its blocks a context');
  assert.equal(pageContext.recommendation, null, 'Budget withholds all recommendations');
  const packet = packetFor(held);
  assert.deepEqual(packet.current.creditRepayments, { status: 'unavailable', reason: 'pin-unavailable' });
  for (const key of ['spendableHouseholdCash', 'pending', 'debts']) {
    assert.deepEqual(packet.current[key], normal.current[key], key + ' stays independent');
  }
});

test('packet: absent status and explicit unconfigured are identical', () => {
  const a = buildFor(fixtureInput(), null);
  const b = buildFor(fixtureInput(), UNCONFIGURED);
  assert.deepEqual(b, a);
  assert.equal(a.metadata.settlementEvidence, undefined,
    'unconfigured packet carries no settlement metadata');
});

test('packet: qualified threads the verified evidence into recommend', () => {
  // By hand. Savings 95 + 24 = 119 go to the goals by due date: near 60 (Oct 21), home 24 (Oct 25), and 35 of far's 170
  // (Oct 28), so far still takes 135 from cash. Cash until the pay of Oct 30: 200 + 200 pay - 40 - 40 bill - 135 - 20
  // buffer = 165 over the 25 days Oct 5-29 is 46.20 a week, in whole fives 45. With 25 of near already paid, near needs
  // 35, far gets 60 and takes 110 from cash: 190 over 25 days is 53.20 a week, so 50.
  const x = completeInput();
  const packet = buildFor(x, QUALIFIED());
  const expected = directRecommend(completeInput(), linkEvidence());
  const baseline = directRecommend(completeInput(), null);
  assert.equal(baseline.weekly, 45, 'without evidence 45 a week is free to spend');
  assert.equal(expected.weekly, 50, 'evidence moves the recommendation on this plan to 50');
  assert.equal(packet.forecast.recommendation.weekly, expected.weekly,
    'packet weekly is the with-evidence Forecast recommendation');
  assert.deepEqual(packet.metadata.settlementEvidence, { status: 'qualified', reason: null });
  const major = (packet.forecast.majorPlanFunding.items || [])
    .find(item => item.id === 'near' || /first club/.test(item.label || ''));
  assert.ok(major, 'major plan funding includes the linked commitment');
  assert.equal(major.need, 35, 'funding need is the relieved remaining, not the original cost');
});

test('packet: a household whose free money is unknown gets no weekly figure, with or without evidence', () => {
  for (const [settlement, evidence, need] of [[null, null, 60], [QUALIFIED(), linkEvidence(), 35]]) {
    const packet = buildFor(fixtureInput(), settlement);
    assert.equal(packet.forecast.recommendation.weekly, null, 'no weekly figure from unknown money');
    assert.equal(directRecommend(fixtureInput(), evidence).weekly, null, 'Forecast publishes none either');
    const near = packet.forecast.majorPlanFunding.items.find(item => item.id === 'near');
    assert.equal(near.need, need, 'the remaining need still follows the evidence: 60, less the 25 already paid');
  }
});

test('packet: configured-unavailable withholds the forecast block with the reason named', () => {
  for (const reason of REASONS) {
    const packet = buildFor(fixtureInput(), UNAVAILABLE(reason));
    assert.deepEqual(packet.metadata.settlementEvidence, { status: 'unavailable', reason });
    assert.equal(packet.forecast.status, 'unavailable');
    assert.equal(packet.forecast.reason, reason);
    for (const key of ['recommendation', 'horizon', 'upcomingModeledCommitments',
      'facilityCrossings', 'majorPlanFunding', 'currentPeriodAction', 'budgetCap',
      'paydayAllocation', 'predictedEndingBalance', 'savingsStatus', 'savingsItems']) {
      assert.deepEqual(packet.forecast[key], { status: 'unavailable', reason },
        `${key} withheld with the settlement reason (${reason})`);
    }
    assert.deepEqual(numbersIn(packet.forecast), [],
      'no figure at all survives inside the withheld forecast block');
    assert.deepEqual(packet.current.nextSignificantObligations,
      { status: 'unavailable', reason });
    // Independent reported facts stay published, unchanged.
    const baseline = buildFor(fixtureInput(), null);
    assert.deepEqual(packet.current.spendableHouseholdCash, baseline.current.spendableHouseholdCash,
      'spendable cash (startingCashAmount) is evidence-independent and preserved');
    assert.deepEqual(packet.current.pending, baseline.current.pending);
    assert.deepEqual(packet.current.debts, baseline.current.debts);
    assert.deepEqual(packet.actuals.window, baseline.actuals.window,
      'periods.json reported window is preserved');
    assert.deepEqual(packet.actuals.spendingTotal, baseline.actuals.spendingTotal);
    assert.deepEqual(packet.actuals.budgetCategories, { status: 'unavailable', reason });
    assert.deepEqual(packet.actuals.currentPeriodCategories, { status: 'unavailable', reason });
  }
});

test('packet: the three loader reasons produce distinctly withheld packets', () => {
  const packets = REASONS.map(r => buildFor(fixtureInput(), UNAVAILABLE(r)));
  for (let i = 0; i < packets.length; i++) {
    for (let j = i + 1; j < packets.length; j++) {
      assert.notDeepEqual(packets[i], packets[j],
        `${REASONS[i]} output is distinguishable from ${REASONS[j]}`);
    }
  }
});

test('packet: withheld output does not depend on the settlement-dependent figures', () => {
  // Same plan, different commitment cost: under unavailable the packet
  // must be identical — nothing about the withheld figures may leak
  // through aggregates, counts or ordering.
  const a = buildFor(fixtureInput(60), UNAVAILABLE('pin-unavailable'));
  const b = buildFor(fixtureInput(97), UNAVAILABLE('pin-unavailable'));
  assert.deepEqual(b, a);
  // …while unconfigured output DOES move with the cost (control).
  const c = buildFor(fixtureInput(60), null);
  const d = buildFor(fixtureInput(97), null);
  assert.notDeepEqual(d, c, 'control: unconfigured packet tracks the plan');
});

// Malformed served outcomes: each must fail closed as invalid-configuration,
// never read as unconfigured (used at the packet and at the page gate).
const MALFORMED_STATUS_CASES = [
  { status: { status: 'bogus' } },
  { status: { status: 'qualified' } },
  { status: { status: 'qualified' }, evidence: null },
  { status: { status: 'qualified' }, evidence: { nope: true } },
  { status: { status: 'unavailable' } },
  { status: { status: 'unavailable' }, },
  { status: { status: 'unavailable', reason: 42 } },
  { status: { status: 'unavailable', reason: 'Not A Reason!' } },
  { status: 'qualified' },
  { status: { status: 'unconfigured' }, evidence: linkEvidence() },
  { evidence: linkEvidence() },
];

test('packet: malformed status and qualified-without-evidence fail closed', () => {
  for (const settlement of MALFORMED_STATUS_CASES) {
    const packet = buildFor(fixtureInput(), settlement);
    assert.deepEqual(packet.metadata.settlementEvidence,
      { status: 'unavailable', reason: 'invalid-configuration' },
      `fails closed: ${JSON.stringify(settlement.status)}`);
    assert.equal(packet.forecast.status, 'unavailable');
    assert.equal(packet.forecast.reason, 'invalid-configuration');
    assert.deepEqual(numbersIn(packet.forecast), [], 'no figures on the fail-closed path');
  }
});

/* ------------------------------------------------- Budget page gate */

// The gate the Budget page applies first, loaded the way the page loads
// it: public/stack-boot.js run as a classic script in a bare context
// (no App there, so its start-up call is skipped). Outcomes are cloned
// out of the vm so they compare by value.
const plain = value => JSON.parse(JSON.stringify(value));
const gateContext = vm.createContext({});
vm.runInContext(fs.readFileSync(path.join(ROOT, 'public/stack-boot.js'), 'utf8'), gateContext,
  { filename: 'public/stack-boot.js' });
const gate = data => plain(gateContext.planSettlementOutcome(data));
const INVALID = { kind: 'unavailable', reason: 'invalid-configuration' };

/* -------------------------------------------------- Stack page */

// The real Stack page over a served object, and what it handed its
// blocks. A page whose outcome is unavailable has no recommendation:
// the harness reports it as 'no-recommendation' and context() is null.
const stackPage = (x, settlement) => loadStackPage({ data: servedData(x, settlement), periods: periods() });
const rec = page => plain(page.context().recommendation);
const needOf = (page, id) => page.context().recommendation.majorPlans.find(m => m.id === id).need;
const rawBlock = (page, name) => page.document.__root.querySelector(`[data-stack-block="${name}"]`).innerHTML;
const BLOCKS = ['waterfall', 'cards', 'credit'];
const blocksOf = page => BLOCKS.map(name => rawBlock(page, name));
const textOf = html => html.replace(/<[^>]*>/g, '').trim();

// The settlement fields a served object carries, and a same-instance
// re-render of the page with them replaced (the page's own App.rerender
// over its held data; the fields are removed first, so an omitted field
// is omitted, as on a fresh load).
const fieldsOf = data => {
  const out = {};
  if (data.settlementEvidenceStatus !== undefined) out.settlementEvidenceStatus = data.settlementEvidenceStatus;
  if (data.settlementEvidence !== undefined) out.settlementEvidence = data.settlementEvidence;
  return out;
};
function restage(page, fields) {
  vm.runInContext(`(function (fields) {
    const d = App.data;
    delete d.settlementEvidenceStatus; delete d.settlementEvidence;
    Object.assign(d, fields);
    App.rerender();
  })(${JSON.stringify(fields)})`, page.sandbox);
  assert.equal(page.errors.length, 0, 're-render raised no page error');
}
const restageWith = (page, settlement) => restage(page, fieldsOf(servedData(fixtureInput(), settlement)));

// What a withheld Budget page looks like: no recommendation handed to
// the blocks, no retry state, and every block unpublished — no figure.
function assertWithheld(page, label) {
  assert.equal(page.status(), 'no-recommendation', `${label}: the page has no recommendation`);
  assert.equal(page.context(), null, `${label}: the blocks are handed no context`);
  assert.equal(page.errors.length, 0, `${label}: withheld, not fallen back`);
  assert.ok(!page.document.__root.innerHTML.includes('data-stack-retry-state'), `${label}: no retry state`);
  for (const name of BLOCKS) {
    assert.equal(textOf(rawBlock(page, name)), '', `${label}: the ${name} block draws no figure`);
  }
  assert.ok(rawBlock(page, 'waterfall').includes('data-unpublished="true"'),
    `${label}: the waterfall says it is unpublished`);
}
function assertPublished(page, label) {
  assert.equal(page.status(), 'rendered', `${label}: the page renders`);
  assert.equal(page.errors.length, 0, `${label}: no page error`);
  for (const name of BLOCKS) assert.ok(rawBlock(page, name).length > 200, `${label}: the ${name} block drew`);
}

/* The Savings cost facts Forecast attaches to each commitment row
 * (the Stack page's own recommendation; the sheet prints these). */
const costRows = page => page.context().recommendation.savingsFunding.rows
  .filter(row => row.commitmentCost)
  .map(row => ({
    label: row.label,
    original: row.commitmentCost.originalCost.amount,
    paid: row.commitmentCost.confirmedLinkedPaid.amount,
    unpaid: row.commitmentCost.unpaidCost.amount,
  }));
function displayInput(grouped = false) {
  const x = require('./fixtures/chronological-savings-data').policy(fx.advance(fx.fixture(), '2026-10-07'));
  if (!grouped) {
    x.plan.commitments = x.plan.commitments.filter(c => c.id === 'near');
    delete x.plan.commitments[0].group;
  } else x.plan.commitments[1].label = x.plan.commitments[0].label;
  return x;
}

/* ------------------------------------------------------- Budget page */

test('gate: absent status and explicit unconfigured are one outcome, and the Stack page publishes identically', async () => {
  assert.deepEqual(gate(servedData(fixtureInput(), null)), { kind: 'unconfigured' });
  assert.deepEqual(gate(servedData(fixtureInput(), UNCONFIGURED)), { kind: 'unconfigured' });
  const a = await stackPage(fixtureInput(), null);
  const b = await stackPage(fixtureInput(), UNCONFIGURED);
  assertPublished(a, 'absent status');
  assertPublished(b, 'explicit unconfigured');
  assert.deepEqual(rec(b), rec(a));
  assert.deepEqual(blocksOf(b), blocksOf(a));
});

test('gate: qualified hands Forecast the verified evidence; the Stack recommendation shows the relieved remaining', async () => {
  const outcome = gate(servedData(fixtureInput(), QUALIFIED()));
  assert.equal(outcome.kind, 'qualified');
  assert.deepEqual(outcome.evidence, linkEvidence(), 'the gate passes the effective evidence through unchanged');
  const plainPage = await stackPage(fixtureInput(), null);
  const qualified = await stackPage(fixtureInput(), QUALIFIED());
  assertPublished(qualified, 'qualified');
  assert.notDeepEqual(rec(qualified), rec(plainPage), 'qualified evidence changes the published recommendation');
  const near = page => page.context().recommendation.majorPlans.find(m => m.id === 'near');
  assert.equal(near(plainPage).label, 'Invented first club cost');
  assert.equal(needOf(plainPage, 'near'), 60, 'control: unconfigured publishes the unrelieved cost');
  assert.equal(near(qualified).label, 'Invented first club cost', 'major plans name the commitment');
  assert.equal(needOf(qualified, 'near'), 35, 'relieved remaining (35) is published under qualified');
});

test('gate: unavailable names the loader reason; the Stack page publishes no recommendation and no figure', async () => {
  const outcomes = REASONS.map(reason => gate(servedData(fixtureInput(), UNAVAILABLE(reason))));
  for (let i = 0; i < REASONS.length; i++) {
    assert.deepEqual(outcomes[i], { kind: 'unavailable', reason: REASONS[i] }, 'the gate names the reason');
    for (let j = i + 1; j < REASONS.length; j++) assert.notDeepEqual(outcomes[i], outcomes[j]);
    assertWithheld(await stackPage(fixtureInput(), UNAVAILABLE(REASONS[i])), REASONS[i]);
  }
});

function independentFactsInput() {
  const x = fixtureInput();
  x.plan.opening.priorAsOf = '2026-10-02';
  x.plan.budget.categories[0].targetEffectiveFrom = '2026-10-02';
  const actuals = x.opts.currentPeriodActuals;
  Object.assign(actuals.representedActuals[0], { postedOn: '2026-10-02', actual: -199 });
  actuals.transactions[0].amount = -199;
  x.plan.income.push({ id: 'invented-arrival', label: 'Invented scheduled income',
    frequency: 'monthly', day: 8, amount: 220, confidence: 'confirmed' });
  return x;
}

function independentFactsServed(x, settlement, overlay = {}) {
  return { ...servedData(x, settlement), liveOverlay: {
    applied: true, effectiveAsOf: x.asOf, currentPeriodActuals: x.opts.currentPeriodActuals, ...overlay,
  } };
}

test('N2 whitelist carries only independent Budget-page facts through configured unavailable', async () => {
  const x = independentFactsInput();
  const render = (settlement, overlay) => loadStackPage({
    data: independentFactsServed(x, settlement, overlay), periods: periods(),
  });
  const partial = await render(QUALIFIED());
  const full = await render({ status: { status: 'qualified' }, evidence: linkEvidence(6000) });
  const held = await render(UNAVAILABLE('pin-unavailable'));
  const malformed = await render({ status: { status: 'unavailable' } });

  for (const control of [partial, full]) {
    assertPublished(control, 'qualified control');
    const view = rec(control).payPeriodViews.find(v => v.role === 'active');
    const food = view.householdBudget.find(row => row.id === 'groceries');
    assert.equal(food.spent, 20, 'ordinary spending is already known');
    assert.equal(food.planned, 80, 'valid target is already published');
    assert.equal(food.reconMatchesSpent, true);
    assert.equal(view.income.find(row => row.id === 'payroll').actual, -199, 'posted independent receipt');
    assert.equal(view.income.find(row => row.id === 'invented-arrival').actual, null, 'expectation is not a receipt');
  }

  assert.equal(needOf(partial, 'near'), 35, 'the partial control actually relieves a dependent obligation');
  assert.equal(needOf(full, 'near'), 0, 'the full control actually clears the dependent obligation');
  assert.equal(held.errors.length, 0);
  const income = rawBlock(held, 'waterfall');
  const budget = income; // One bounded disclosure; ordinary Stack cards stay withheld.
  assert.equal(textOf(rawBlock(held, 'cards')), '');
  assert.match(income, /data-settlement-independent-receipt/, 'publish the posted receipt, not an empty waterfall');
  assert.match(income, /2026-10-02/);
  assert.match(textOf(income), /\$199/);
  assert.doesNotMatch(income, /Invented scheduled income|\$200|\$220|Total income|Surplus/);
  assert.match(budget, /data-settlement-independent-category/, 'publish the ordinary category, not an empty card');
  assert.match(budget, /Invented grocer/);
  assert.match(textOf(budget), /Spent[^$]*\$20/);
  assert.match(textOf(budget), /Target[^$]*\$80/);
  assert.doesNotMatch(budget, /Left|Over|Reserve|data-progress|data-stack-sheet/);
  assert.equal(textOf(rawBlock(held, 'credit')), '');
  assert.equal(held.context(), null, 'no full recommendation leaked into the ordinary Stack blocks');
  const cashControl = page => page.document.__root.querySelector('[data-stack-cash-info]');
  assert.equal(cashControl(held).hidden, true);
  assert.equal(cashControl(held).innerHTML, '');
  restageWith(partial, UNAVAILABLE('pin-unavailable'));
  assert.equal(cashControl(partial).hidden, true);
  assert.equal(cashControl(partial).innerHTML, '', 'the prior cash disclosure is removed, not merely hidden');
  assert.deepEqual(blocksOf(partial), blocksOf(held));
  restageWith(partial, QUALIFIED());
  assertPublished(partial, 'qualified again in the same tab');
  assert.doesNotMatch(rawBlock(partial, 'waterfall'), /data-settlement-independent-receipt/);
  assertWithheld(malformed, 'malformed still fully closed');
  assertWithheld(await render(UNAVAILABLE('pin-unavailable'), { applied: false }), 'cold shell');
  assertWithheld(await render(UNAVAILABLE('pin-unavailable'), { operatingPlan: 'unavailable' }), 'separate operating hold');
  assertWithheld(await render(UNAVAILABLE('pin-unavailable'), { retainedRefresh: { figureTrust: 'estimated' } }),
    'retained view cannot be recomputed');
});

test('N2 names a category purchase by what was bought (#2739)', async () => {
  const x = independentFactsInput();
  const purchase = x.opts.currentPeriodActuals.transactions.find(tx => tx.id === 'food-1');
  const shown = async () => textOf(rawBlock(await loadStackPage({
    data: independentFactsServed(x, UNAVAILABLE('pin-unavailable')), periods: periods() }), 'waterfall'));
  const payee = await shown();
  assert.match(payee, /Invented grocer/);
  purchase.displayedNote = 'Garden Hose (receipt 2031-03-05)';
  assert.equal(await shown(), payee.replace('Invented grocer', 'Garden Hose'), 'the item text, and nothing else, differs');
  delete purchase.displayedNote;
  Object.assign(purchase, { displayedPayee: 'AMZN Mktp CA', originalMerchant: 'AMZN Mktp CA' });
  assert.equal((await shown()).replace(/\u00a0/g, ' '), payee.replace('Invented grocer', 'Amazon *'), 'a middleman without an item');
});

test('N2 withholds category Spent when it would include a pending estimate', async () => {
  const x = independentFactsInput();
  const pending = x.opts.currentPeriodActuals.transactions.find(tx => tx.id === 'food-1');
  Object.assign(pending, { pending: true, pendingAmountEstimated: true });
  const page = await loadStackPage({ data: independentFactsServed(x, UNAVAILABLE('pin-unavailable')),
    periods: periods() });
  assert.equal(page.errors.length, 0);
  const rendered = rawBlock(page, 'waterfall') + rawBlock(page, 'cards');
  assert.match(rendered, /data-settlement-independent-category/);
  assert.match(textOf(rendered), /Target[^$]*\$80/, 'the independent dated target is unchanged');
  assert.doesNotMatch(textOf(rendered), /Spent[^$]*\$20|Invented grocer/, 'neither pending estimate nor its line looks settled');
  assert.doesNotMatch(textOf(rendered), /Spent[^$]*\$0/, 'do not substitute the sum of the posted subset');
});

test('gate: withheld output does not depend on the settlement-dependent figures', async () => {
  assert.deepEqual(gate(servedData(fixtureInput(60), UNAVAILABLE('digest-mismatch'))),
    gate(servedData(fixtureInput(97), UNAVAILABLE('digest-mismatch'))));
  const a = await stackPage(fixtureInput(60), UNAVAILABLE('digest-mismatch'));
  const b = await stackPage(fixtureInput(97), UNAVAILABLE('digest-mismatch'));
  assertWithheld(a, 'cost 60');
  assertWithheld(b, 'cost 97');
  assert.deepEqual(blocksOf(b), blocksOf(a), 'every block is identical whatever the withheld figures would have been');
  assert.equal(b.document.__root.innerHTML, a.document.__root.innerHTML);
  // ...while the unconfigured page DOES move with the cost (control).
  const c = await stackPage(fixtureInput(60), null);
  const d = await stackPage(fixtureInput(97), null);
  assert.notEqual(needOf(d, 'near'), needOf(c, 'near'), 'control: the unconfigured page tracks the plan');
});

test('gate: no stale fallback - re-rendering unavailable after unconfigured clears every figure on the same page', async () => {
  const page = await stackPage(fixtureInput(), null);
  assertPublished(page, 'first render');
  restageWith(page, UNAVAILABLE('pin-unavailable'));
  assertWithheld(page, 're-render unavailable');
});

test('gate: malformed status fails closed', async () => {
  assert.deepEqual(gate(servedData(fixtureInput(), { status: { status: 'unavailable' } })), INVALID);
  assertWithheld(await stackPage(fixtureInput(), { status: { status: 'unavailable' } }), 'unavailable without a reason');
  for (const settlement of MALFORMED_STATUS_CASES) {
    assert.deepEqual(gate(servedData(fixtureInput(), settlement)), INVALID,
      `fails closed: ${JSON.stringify(settlement.status)}`);
  }
});

// Effective-evidence mutations the surface validators must reject (B3).
const MALFORMED_EVIDENCE = {
  'link is null': ev => { ev.commitments[0].links = [null]; },
  'link assignedCents is a string': ev => { ev.commitments[0].links[0].assignedCents = '2500'; },
  'link assignedCents is zero': ev => { ev.commitments[0].links[0].assignedCents = 0; },
  'link assignedCents is negative': ev => { ev.commitments[0].links[0].assignedCents = -100; },
  'link assignedCents is fractional': ev => { ev.commitments[0].links[0].assignedCents = 2500.5; },
  'link operationId is not the contract format': ev => { ev.commitments[0].links[0].operationId = 'operation-1'; },
  'link txRef is not the contract format': ev => { ev.commitments[0].links[0].txRef = 'tx-1'; },
  'link evidenceDigest is not a sha256 hex': ev => { ev.commitments[0].links[0].evidenceDigest = 'abc'; },
  'link effectiveDate is not a real date': ev => { ev.commitments[0].links[0].effectiveDate = '2026-13-40'; },
  'link asOf is not a real date': ev => { ev.commitments[0].links[0].asOf = 'yesterday'; },
  'entry goalId has an empty commitment id': ev => { ev.commitments[0].goalId = 'commitment:'; },
  'entry goalId is not a commitment goal': ev => { ev.commitments[0].goalId = 'group:near'; },
  'entry goalId id is not an identifier': ev => { ev.commitments[0].goalId = 'commitment:Near'; },
  'entry links is empty': ev => { ev.commitments[0].links = []; },
  'duplicate goal entry': ev => {
    ev.commitments.push({ goalId: 'commitment:near', links: [{ ...ev.commitments[0].links[0], operationId: op(7) }] });
  },
  'duplicate operation identity across goals': ev => {
    ev.commitments.push({ goalId: 'commitment:far', links: [{ ...ev.commitments[0].links[0] }] });
  },
  'reversals is not an array': ev => { ev.commitments[0].links[0].reversals = {}; },
  'reversal entry is null': ev => { ev.commitments[0].links[0].reversals = [null]; },
  'reversal cents is not positive': ev => {
    ev.commitments[0].links[0].reversals = [{ operationId: op(8), counterTxRef: tx(8), cents: -1, date: '2026-10-04' }];
  },
};

test('packet: malformed effective evidence fails closed, contract-shaped evidence stays qualified (B3)', () => {
  for (const [name, mutate] of Object.entries(MALFORMED_EVIDENCE)) {
    const evidence = linkEvidence();
    mutate(evidence);
    const packet = buildFor(fixtureInput(), { status: { status: 'qualified' }, evidence });
    assert.deepEqual(packet.metadata.settlementEvidence,
      { status: 'unavailable', reason: 'invalid-configuration' }, `fails closed: ${name}`);
    assert.equal(packet.forecast.status, 'unavailable', `forecast withheld: ${name}`);
    assert.equal(packet.forecast.reason, 'invalid-configuration', `reason named: ${name}`);
  }
  // Controls: contract-shaped variations stay qualified.
  const empty = buildFor(fixtureInput(), { status: { status: 'qualified' }, evidence: { commitments: [] } });
  assert.deepEqual(empty.metadata.settlementEvidence, { status: 'qualified', reason: null },
    'a qualified store with no active links is valid evidence');
  const nearEmpty = (empty.forecast.majorPlanFunding.items || []).find(i => i.id === 'near');
  assert.equal(nearEmpty.need, 60, 'no links, no relief — full cost under a qualified label');
  const withReversal = linkEvidence();
  withReversal.commitments[0].links[0].reversals = [
    { operationId: op(2), counterTxRef: tx(2), cents: 500, date: '2026-10-04' },
  ];
  const reversed = buildFor(fixtureInput(), { status: { status: 'qualified' }, evidence: withReversal });
  assert.deepEqual(reversed.metadata.settlementEvidence, { status: 'qualified', reason: null },
    'a contract-shaped reversal record stays qualified (Forecast judges it uncertain)');
  const nearReversed = (reversed.forecast.majorPlanFunding.items || []).find(i => i.id === 'near');
  assert.equal(nearReversed.need, null, 'Forecast withholds the reversed row itself');
  const split = linkEvidence();
  split.commitments.push({
    goalId: 'commitment:far',
    links: [{ ...split.commitments[0].links[0], operationId: op(3), assignedCents: 500 }],
  });
  const splitPacket = buildFor(fixtureInput(), { status: { status: 'qualified' }, evidence: split });
  assert.deepEqual(splitPacket.metadata.settlementEvidence, { status: 'qualified', reason: null },
    'one payment split across two goals (shared txRef, distinct operations) is contract-shaped');
});

// B3 (continued): an explicit null served status is a published
// outcome that is malformed — distinct from an omitted status,
// which is the unconfigured seam. Null must fail closed, never
// read as "never configured".
test('packet: explicit null status fails closed and is not omitted status (B3)', () => {
  const omitted = buildFor(fixtureInput(), null);
  assert.equal(omitted.metadata.settlementEvidence, undefined, 'omitted status stays unconfigured');
  const explicitNull = buildFor(fixtureInput(), { status: null });
  assert.deepEqual(explicitNull.metadata.settlementEvidence,
    { status: 'unavailable', reason: 'invalid-configuration' },
    'explicit null status is malformed, not unconfigured');
  assert.equal(explicitNull.forecast.status, 'unavailable');
  const nullWithEvidence = buildFor(fixtureInput(), { status: null, evidence: linkEvidence() });
  assert.deepEqual(nullWithEvidence.metadata.settlementEvidence,
    { status: 'unavailable', reason: 'invalid-configuration' },
    'null status with evidence also fails closed');
});

test('gate: malformed effective evidence fails closed at the page surface (B3)', async () => {
  for (const [name, mutate] of Object.entries(MALFORMED_EVIDENCE)) {
    const evidence = linkEvidence();
    mutate(evidence);
    assert.deepEqual(gate(servedData(fixtureInput(), { status: { status: 'qualified' }, evidence })), INVALID,
      `fails closed: ${name}`);
  }
  // Controls: contract-shaped variations stay qualified.
  const qualified = evidence => gate(servedData(fixtureInput(), { status: { status: 'qualified' }, evidence })).kind;
  assert.equal(qualified({ commitments: [] }), 'qualified', 'a qualified store with no active links is valid evidence');
  const withReversal = linkEvidence();
  withReversal.commitments[0].links[0].reversals = [
    { operationId: op(2), counterTxRef: tx(2), cents: 500, date: '2026-10-04' },
  ];
  assert.equal(qualified(withReversal), 'qualified', 'a contract-shaped reversal record stays qualified');
  const split = linkEvidence();
  split.commitments.push({
    goalId: 'commitment:far',
    links: [{ ...split.commitments[0].links[0], operationId: op(3), assignedCents: 500 }],
  });
  assert.equal(qualified(split), 'qualified', 'one payment split across two goals is contract-shaped');
  // The page withholds on malformed evidence, and on an explicit null status.
  const badEvidence = linkEvidence();
  badEvidence.commitments[0].links = [null];
  assertWithheld(await stackPage(fixtureInput(), { status: { status: 'qualified' }, evidence: badEvidence }),
    'malformed evidence');
  assert.deepEqual(gate(servedData(fixtureInput(), { status: null })), INVALID, 'explicit null status fails closed');
  assert.deepEqual(gate(servedData(fixtureInput(), null)), { kind: 'unconfigured' }, 'omitted status stays unconfigured');
  assertWithheld(await stackPage(fixtureInput(), { status: null }), 'explicit null status');
});

// B1: what the page publishes must follow the settlement outcome on the
// SAME page instance. The Stack page keeps no schedule or evidence cache
// of its own: every render asks Forecast again, so the expected page is
// the fresh page for each outcome.
test('gate: the published recommendation follows the settlement outcome on the same page instance (B1)', async () => {
  const freshQualified = rec(await stackPage(fixtureInput(), QUALIFIED()));
  const freshUnconfigured = rec(await stackPage(fixtureInput(), null));
  assert.notDeepEqual(freshQualified, freshUnconfigured, 'oracle: the settlement outcome changes the published page');
  // unconfigured -> qualified on one instance
  const pg = await stackPage(fixtureInput(), null);
  assert.deepEqual(rec(pg), freshUnconfigured, 'prime: unconfigured render matches fresh');
  restageWith(pg, QUALIFIED());
  assert.deepEqual(rec(pg), freshQualified, 'same-instance qualified render must not reuse the unconfigured plan');
  // qualified -> unconfigured on the same instance
  restageWith(pg, null);
  assert.deepEqual(rec(pg), freshUnconfigured, 'same-instance unconfigured render must not reuse the qualified plan');
  // withheld -> qualified (prime, withhold, then qualify)
  const pg2 = await stackPage(fixtureInput(), null);
  restageWith(pg2, UNAVAILABLE('pin-unavailable'));
  assertWithheld(pg2, 'withheld between');
  restageWith(pg2, QUALIFIED());
  assert.deepEqual(rec(pg2), freshQualified, 'qualified render after a withheld render uses the qualified plan');
  // qualified A -> qualified B with different relief, same instance
  const evA = { status: { status: 'qualified' }, evidence: linkEvidence(1000) };
  const freshA = rec(await stackPage(fixtureInput(), evA));
  const pg3 = await stackPage(fixtureInput(), evA);
  restageWith(pg3, QUALIFIED());
  assert.deepEqual(rec(pg3), freshQualified, 'qualified B after qualified A matches fresh B output');
  assert.notDeepEqual(rec(pg3), freshA, 'qualified B differs from qualified A');
});

/* ------------------------- Systems Review repair round (B4) */
/* The old page placed structural mounts inside one container and its
 * unavailable renderer cleared the container, deleting the mounts the
 * next render wrote to. The Stack page has no such mounts: its shell
 * keeps one root and each block draws into its own container, so the
 * equivalent contract is that a withheld render leaves the page
 * healthy (no retry state, no error) and a later render on the same
 * instance publishes exactly what a fresh page does. */

test('gate: same-instance recovery from unavailable to qualified restores publication (B4)', async () => {
  const page = await stackPage(fixtureInput(), null);
  restageWith(page, UNAVAILABLE('digest-mismatch'));
  assertWithheld(page, 'withheld');
  restageWith(page, QUALIFIED());
  assertPublished(page, 'recovered');
  assert.equal(needOf(page, 'near'), 35, 'relieved remaining is republished after recovery');
  const fresh = await stackPage(fixtureInput(), QUALIFIED());
  assert.deepEqual(rec(page), rec(fresh), 'recovered recommendation matches a fresh qualified page');
  assert.deepEqual(blocksOf(page), blocksOf(fresh), 'recovered blocks match a fresh qualified page');
});

test('gate: same-instance recovery from unavailable to unconfigured restores publication (B4)', async () => {
  const page = await stackPage(fixtureInput(), QUALIFIED());
  restageWith(page, UNAVAILABLE('document-missing'));
  assertWithheld(page, 'withheld');
  restageWith(page, null);
  assertPublished(page, 'recovered');
  assert.equal(needOf(page, 'near'), 60, 'unrelieved cost is republished after recovery');
  const fresh = await stackPage(fixtureInput(), null);
  assert.deepEqual(rec(page), rec(fresh), 'recovered recommendation matches a fresh unconfigured page');
  assert.deepEqual(blocksOf(page), blocksOf(fresh), 'recovered blocks match a fresh unconfigured page');
});

// Savings cost facts: Forecast attaches original, assigned and unpaid
// cost to each commitment row (the Stack page hands them to its blocks
// in the recommendation); the gate decides whether they are published.
test('gate: Forecast cost facts separate original, assigned and unpaid cost from funding need', async () => {
  for (const [cents, paid, unpaid] of [[2500, 25, 35], [6000, 60, 0]]) {
    const page = await stackPage(displayInput(), { status: { status: 'qualified' }, evidence: linkEvidence(cents) });
    assertPublished(page, `assigned ${cents}`);
    const first = costRows(page).find(row => row.label === 'Invented first club cost');
    assert.deepEqual(first, { label: 'Invented first club cost', original: 60, paid, unpaid });
  }
});
test('gate: group and same-label members carry their own attached facts', async () => {
  const x = displayInput(true);
  const grouped = costRows(await stackPage(x, QUALIFIED())).find(row => row.label === 'Invented club costs');
  assert.deepEqual(grouped, { label: 'Invented club costs', original: 230, paid: 25, unpaid: 205 });
  const before = structuredClone(x);
  x.plan.commitments[0].settledOn = '2026-10-04';
  const retired = costRows(await stackPage(x, QUALIFIED())).find(row => row.label === 'Invented club costs');
  assert.equal(retired.original, 170, 'a settled member leaves the group original');
  assert.equal(before.plan.commitments.length, 2, 'synthetic group has exactly two native commitments');
});
test('gate: cost facts clear on unavailable and return only from the new qualified publication', async () => {
  const x = displayInput(true);
  const page = await stackPage(x, QUALIFIED());
  const first = costRows(page);
  assert.ok(first.length > 0, 'cost facts published under qualified');
  restageWith(page, UNAVAILABLE('digest-mismatch'));
  assertWithheld(page, 'withheld');
  assert.equal(page.document.__root.innerHTML.includes('Invented club costs'), false, 'no cost label survives');
  restageWith(page, QUALIFIED());
  assert.deepEqual(costRows(page), first, 'the facts return from the new qualified publication');
});

/* ----------------- renderer-seam composition (real stack) ------ */
// Renderer-seam composition coverage: the join the sections above
// cannot express. Every pin above hands the surfaces a settlement
// outcome built in this file — linkEvidence() runs the Phase 1
// contract directly and servedData() attaches its projection by
// hand. Here the outcome is produced by the real read composition:
// the confirmation controller (scripts/settlement-evidence-
// confirmation.js) commits through the real store over the merged
// file + object adapters in a temp directory, and the serving bridge
// (scripts/settlement-evidence-serving.js) runs the loader over that
// durable state and projects the outcome onto the served object —
// the same fields, produced the production way. The receipt-bound
// read rides as an independent oracle only: it must include the
// controller's own receipt against the same snapshot attach
// publishes; its output is never fed to the page and never written
// into a served object. The page is fed only JSON-round-tripped
// attach output (the /data.json byte shape).
//
// Synthetic authority/transport, explicitly: the controller's
// authorize and selection resolver are synthetic trusted fixtures
// (the resolver invokes the controller-owned classify closure
// exactly once, so the verdict comes from the real Forecast
// classifier); the object transport is a file-backed double in a
// temp directory; encryption is a synthetic double. This is
// renderer-seam coverage over the Stack page in the vm harness the
// sections above use — NOT browser acceptance, NOT theme or
// App.rerender acceptance, and NOT an implemented whole-view
// replacement: no production wiring performs this composition while
// the serving is default-inactive.
//
// The file adapter is POSIX-only by design (private-root validation),
// so these three tests run where the production host runs, not on
// Windows.
const rsOs = require('node:os');
const rsCrypto = require('node:crypto');
const rsStoreModule = require(path.join(ROOT, 'scripts/settlement-evidence-store.js'));
const rsFileAdapterModule = require(path.join(ROOT, 'scripts/settlement-evidence-file-adapter.js'));
const rsObjectAdapterModule = require(path.join(ROOT, 'scripts/settlement-evidence-object-adapter.js'));
const rsConfirmationModule = require(path.join(ROOT, 'scripts/settlement-evidence-confirmation.js'));
const rsServingModule = require(path.join(ROOT, 'scripts/settlement-evidence-serving.js'));

const RS_NS = 'gating-composition-fixture';
const rsSha256 = bytes => rsCrypto.createHash('sha256').update(bytes).digest('hex');
const rsEvidence = (over = {}) => ({
  accountId: 'acct-main', currency: 'cad', direction: 'debit',
  date: '2026-10-03', cents: 6000, posted: true, ...over,
});

// Minimal file-backed object transport implementing the object
// adapter's contract (conditional create/replace with version +
// integrity acks, paged list) — the server-seam suite's double,
// layout-compatible: objects are JSON records under
// <root>/objects/<base64url(key)>.json.
function rsMakeFileTransport(root) {
  const dir = path.join(root, 'objects');
  fs.mkdirSync(dir, { recursive: true });
  const fileFor = key => path.join(dir, Buffer.from(key, 'utf8').toString('base64url') + '.json');
  const readRec = key => {
    try { return JSON.parse(fs.readFileSync(fileFor(key), 'utf8')); } catch { return null; }
  };
  const conflict = () => { const e = new Error('synthetic transport: conditional write conflict'); e.code = 'conflict'; return e; };
  return {
    dir,
    fileFor,
    readRaw(key) {
      const rec = readRec(key);
      return rec ? Buffer.from(rec.bytesB64, 'base64') : null;
    },
    async read(key) {
      const rec = readRec(key);
      return rec ? { bytes: Buffer.from(rec.bytesB64, 'base64'), version: rec.version, metadata: { ...rec.metadata } } : null;
    },
    async create(key, bytes, metadata) {
      if (readRec(key)) throw conflict();
      fs.writeFileSync(fileFor(key), JSON.stringify({
        bytesB64: Buffer.from(bytes).toString('base64'), version: 'v1', metadata,
      }));
      return { version: 'v1', integrity: rsSha256(bytes) };
    },
    async replace(key, bytes, version, metadata) {
      const rec = readRec(key);
      if (!rec || rec.version !== version) throw conflict();
      const next = 'v' + (Number.parseInt(version.slice(1), 10) + 1);
      fs.writeFileSync(fileFor(key), JSON.stringify({
        bytesB64: Buffer.from(bytes).toString('base64'), version: next, metadata,
      }));
      return { version: next, integrity: rsSha256(bytes) };
    },
    async list(prefix, cursor) {
      const keys = fs.readdirSync(dir).filter(f => f.endsWith('.json'))
        .map(f => Buffer.from(f.slice(0, -'.json'.length), 'base64url').toString('utf8'))
        .filter(k => k.startsWith(prefix)).sort();
      const offset = cursor === null ? 0 : Number.parseInt(cursor, 10);
      const page = keys.slice(offset, offset + 2);
      return {
        entries: page.map(k => ({ key: k, metadata: { ...readRec(k).metadata } })),
        nextCursor: offset + 2 < keys.length ? String(offset + 2) : null,
      };
    },
  };
}

// Synthetic encryption double (the adapter never decrypts; backups
// are owner-recovery-only by design). Output always differs from
// plaintext.
const rsSyntheticEncrypt = async bytes => Buffer.concat([
  Buffer.from('synthetic-enc:'), Buffer.from(bytes).reverse(),
]);

const rsTreeHash = root => {
  const out = [];
  const walk = dir => {
    for (const name of fs.readdirSync(dir).sort()) {
      const p = path.join(dir, name);
      if (fs.statSync(p).isDirectory()) walk(p);
      else out.push(path.relative(root, p) + ':' + rsSha256(fs.readFileSync(p)));
    }
  };
  walk(root);
  return out.join('\n');
};

// The real read stack over one durable fixture: merged adapters,
// real store (bootstrapped genesis), real controller, and servings
// over the adapters' real async read methods — the server-seam §9
// composition, rebuilt here because neither suite exports helpers.
async function rsMakeStack() {
  const dir = fs.mkdtempSync(path.join(rsOs.tmpdir(), 'atlas-gating-rs-'));
  const transport = rsMakeFileTransport(path.join(dir, 'vault'));
  const clock = { t: T0 };
  const now = () => (clock.t += 1);
  const openAdapters = () => {
    const fileAdapter = rsFileAdapterModule.createSettlementEvidenceFileAdapter(dir);
    const objectAdapter = rsObjectAdapterModule.createSettlementEvidenceObjectAdapter({
      householdId, namespace: RS_NS, transport, encrypt: rsSyntheticEncrypt,
    });
    return { fileAdapter, objectAdapter };
  };
  const openStore = ({ fileAdapter, objectAdapter }) => rsStoreModule.createSettlementEvidenceStore({
    householdId,
    documentStore: fileAdapter.documentStore, journalStore: fileAdapter.journalStore,
    pinStore: objectAdapter.pinStore, backupStore: objectAdapter.backupStore,
    quarantine: fileAdapter.quarantine, lock: fileAdapter.lock, now,
  });
  const adapters = openAdapters();
  const store = openStore(adapters);
  assert.equal((await store.bootstrap()).status, 'bootstrapped', 'composition store bootstraps genesis');
  const authorize = async ctx => (ctx.ticket === 'synthetic-seam-session' ? { householdId, actorId } : null);
  // Synthetic trusted resolver: one stable provider identity -> tx(1),
  // the 6000-cent posted CAD debit on 2026-10-03, goal commitment:near
  // — the same commitment the gating fixtures render, so the real
  // controller links the very goal these pages publish.
  const resolveSelection = async input => {
    const transactionId = 'synthetic-provider-transaction';
    input.classify(
      { id: transactionId, date: '2026-10-03', amount: 60, categoryLabel: 'Groceries', merchantKnown: true },
      { budget: { categories: [{ id: 'groceries', label: 'Groceries' }], excluded: [] } },
      { currentPeriodActuals: { representedActuals: [], transactions: [] } });
    return {
      matchCount: 1,
      identity: { householdId, source: 'lunchmoney', providerAccountId: 'synthetic-provider-account', transactionId },
      txRef: tx(1), selectionBinding: 'synthetic-private-selection-v1',
      goalId: 'commitment:near', goalBinding: 'synthetic-plan-goal-v1', asOf: '2026-10-04',
      evidence: rsEvidence(),
    };
  };
  const controllerFor = st => rsConfirmationModule.createSettlementEvidenceConfirmation({
    householdId, authorize, resolveSelection, store: st, now,
  });
  const servingFor = (a, over = {}) => rsServingModule.createSettlementEvidenceServing({
    householdId,
    readDocument: over.readDocument || (() => a.fileAdapter.documentStore.read()),
    readPin: over.readPin || (() => a.objectAdapter.pinStore.read()),
  });
  return {
    dir, transport, adapters, store, openAdapters, openStore, controllerFor, servingFor,
    documentFile: adapters.fileAdapter.paths.documentFile,
    ctl: controllerFor(store),
  };
}

const RS_CONTEXT = { ticket: 'synthetic-seam-session' };
const RS_SELECTION = { transaction: 'selection-' + '1'.repeat(32), commitment: 'choice-' + '2'.repeat(32) };

async function rsConfirm(stack, cents) {
  const prepared = await stack.ctl.prepare(RS_CONTEXT, { operationId: op(1), selection: RS_SELECTION, assignedCents: cents });
  assert.equal(prepared.status, 'prepared', 'controller prepares');
  const receipt = await stack.ctl.confirm(RS_CONTEXT, { operationId: op(1), confirmed: true, previewToken: prepared.previewToken });
  assert.equal(receipt.status, 'committed', 'controller commits');
  return receipt;
}

// The durable bytes the two separate reads (oracle, then attach)
// must leave untouched: document bytes, pin bytes, and a hash of
// every file in the fixture tree (journal, backups, vault included).
function rsDurableBytes(stack) {
  return {
    document: fs.readFileSync(stack.documentFile),
    pin: stack.transport.readRaw(RS_NS + '/pin.json'),
    tree: rsTreeHash(stack.dir),
  };
}
function rsAssertBytesUnchanged(stack, before, label) {
  const after = rsDurableBytes(stack);
  assert.ok(after.document.equals(before.document), `${label}: document bytes unchanged`);
  assert.ok(after.pin.equals(before.pin), `${label}: pin bytes unchanged`);
  assert.equal(after.tree, before.tree, `${label}: no durable write anywhere in the fixture tree`);
}

const rsRoundTrip = value => JSON.parse(JSON.stringify(value));
const rsBaseServed = () => servedData(fixtureInput(), null);


// Page-side seam helpers: the Stack page over an already-built served
// object (the round-tripped attach output), and the gate over it.
const rsStackPage = data => loadStackPage({ data, periods: periods() });

test('renderer-seam composition: a real controller commit publishes through attach to the Budget page', async () => {
  const stack = await rsMakeStack();
  const receipt = await rsConfirm(stack, 2500);
  assert.deepEqual(Object.keys(receipt).sort(), ['digest', 'operationId', 'revision', 'status'],
    'the controller receipt is exactly the four-field public shape');
  assert.ok(!Object.hasOwn(receipt, 'actorId'), 'no embedded actor is projected');
  assert.deepEqual(await stack.ctl.outcome(RS_CONTEXT, { operationId: op(1) }), receipt,
    'controller outcome returns the original receipt');
  const serving = stack.servingFor(stack.adapters);
  const beforeReads = rsDurableBytes(stack);
  // Oracle (independent): the receipt-bound read includes the
  // controller's own receipt against this snapshot. Its output is
  // asserted here and never fed to the page.
  const oracle = await serving.receiptBoundPublication(receipt, actorId);
  assert.equal(oracle.status, 'included', 'receipt-bound oracle includes the controller receipt');
  assert.deepEqual(Object.keys(oracle).sort(), ['evidence', 'status']);
  const attached = await serving.attach(rsBaseServed());
  rsAssertBytesUnchanged(stack, beforeReads, 'oracle + attach reads');
  assert.deepEqual(attached.settlementEvidenceStatus, { status: 'qualified' });
  assert.deepEqual(attached.settlementEvidence, linkEvidence(2500),
    'the real stack publishes the same effective evidence the contract builds directly');
  assert.deepEqual(oracle.evidence, attached.settlementEvidence,
    'the oracle publication is the same snapshot attach publishes');
  // The page's gate reads the attach output as qualified, evidence intact.
  const outcome = gate(rsRoundTrip(attached));
  assert.equal(outcome.kind, 'qualified', 'the page gate accepts the real attach output');
  assert.deepEqual(outcome.evidence, linkEvidence(2500));
  // Named cost facts on the disclosure fixture: the original cost
  // may stand at 60.00; what relief moves is paid / unpaid. Read from
  // the Forecast facts the Budget page hands its blocks.
  const displayAttached = await serving.attach(servedData(displayInput(), null));
  const display = await rsStackPage(rsRoundTrip(displayAttached));
  const first = costRows(display).find(row => row.label === 'Invented first club cost');
  assert.equal(first.original, 60, 'original cost stands at 60.00');
  assert.equal(first.paid, 25, 'linked paid is 25.00');
  assert.equal(first.unpaid, 35, 'unpaid remaining is 35.00, not the original 60.00');
  // The Budget page, from attach output only.
  const view = await rsStackPage(rsRoundTrip(await serving.attach(rsBaseServed())));
  assertPublished(view, 'attach-driven page');
  assert.deepEqual(rec(view), rec(await stackPage(fixtureInput(), QUALIFIED())),
    'attach-driven page matches the incumbent qualified page');
  const near = view.context().recommendation.majorPlans.find(m => m.id === 'near');
  assert.equal(near.label, 'Invented first club cost', 'major plans name the commitment');
  assert.equal(near.need, 35, 'relieved remaining is published on the page');
  assert.deepEqual(await stack.ctl.outcome(RS_CONTEXT, { operationId: op(1) }), receipt,
    'the original receipt is unchanged after every read');
});

test('renderer-seam composition: same-instance qualified → unavailable → recovered, no second commit', async () => {
  const stack = await rsMakeStack();
  const receipt = await rsConfirm(stack, 2500);
  const serving = stack.servingFor(stack.adapters);
  const oracle = await serving.receiptBoundPublication(receipt, actorId);
  assert.equal(oracle.status, 'included', 'receipt-bound oracle includes the controller receipt');
  const afterCommit = rsDurableBytes(stack);
  const qualifiedData = async () => rsRoundTrip(await serving.attach(rsBaseServed()));
  // Wholesale replacement of the served object with a fresh attach
  // output taken while the pin reader fails (the C6 idiom).
  const downServing = stack.servingFor(stack.adapters, {
    readPin: () => Promise.reject(new Error('synthetic pin transport down')),
  });
  const downAttached = await downServing.attach(rsBaseServed());
  assert.deepEqual(downAttached.settlementEvidenceStatus, { status: 'unavailable', reason: 'pin-unavailable' });
  assert.ok(!('settlementEvidence' in downAttached), 'unavailable attach carries no evidence');
  assert.deepEqual(gate(rsRoundTrip(downAttached)), { kind: 'unavailable', reason: 'pin-unavailable' },
    'the page gate names the real unavailable reason');
  // The Budget page on one instance.
  const qualifiedFirst = await qualifiedData();
  const view = await rsStackPage(qualifiedFirst);
  assertPublished(view, 'first qualified render');
  const first = rec(view), firstBlocks = blocksOf(view);
  restage(view, fieldsOf(rsRoundTrip(await downServing.attach(rsBaseServed()))));
  assertWithheld(view, 'withheld by the real unavailable attach');
  restage(view, fieldsOf(await qualifiedData()));
  assertPublished(view, 'recovered');
  assert.deepEqual(rec(view), first, 'recovered page matches the first qualified render');
  assert.deepEqual(blocksOf(view), firstBlocks, 'recovered blocks match the first qualified render');
  // Nothing above committed again: durable bytes, the recorded
  // revision / operation count and the original receipt are all
  // unchanged by the failure + recovery sequence.
  rsAssertBytesUnchanged(stack, afterCommit, 'failure + recovery sequence');
  const parsed = JSON.parse(fs.readFileSync(stack.documentFile, 'utf8'));
  assert.equal(parsed.revision, 1, 'still the original revision — no second commit');
  assert.equal(parsed.operations.length, 1, 'still the original single operation');
  assert.deepEqual(await stack.ctl.outcome(RS_CONTEXT, { operationId: op(1) }), receipt,
    'the original receipt is unchanged after failure and recovery');
});

test('renderer-seam composition: repeated renders on a used instance follow Forecast semantics', async () => {
  const stack = await rsMakeStack();
  const receipt = await rsConfirm(stack, 2500);
  const serving = stack.servingFor(stack.adapters);
  assert.equal((await serving.receiptBoundPublication(receipt, actorId)).status, 'included',
    'receipt-bound oracle includes the controller receipt');
  const data = rsRoundTrip(await serving.attach(rsBaseServed()));
  // Repeated renders of the same qualified object are identical.
  const view = await rsStackPage(data);
  const first = rec(view);
  restage(view, fieldsOf(data));
  assert.deepEqual(rec(view), first, 'repeated renders of the same object are identical');
  // The render on the used instance must be exactly what a fresh instance
  // produces over the same qualified object — Forecast semantics decide the
  // figures, and no stale remaining-need state may survive.
  const usedFresh = await rsStackPage(data);
  assert.deepEqual(rec(view), rec(usedFresh), 'render on the used instance matches a fresh instance');
  assert.deepEqual(blocksOf(view), blocksOf(usedFresh));
  assert.equal(needOf(usedFresh, 'near'), 35, 'the relieved remaining is the published need');
  assert.deepEqual(await stack.ctl.outcome(RS_CONTEXT, { operationId: op(1) }), receipt,
    'the original receipt is unchanged');
});
