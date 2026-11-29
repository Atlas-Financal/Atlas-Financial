'use strict';

const assert = require('node:assert/strict');
const { observation, replay } = require('./replay');
const { inspect, checks } = require('./oracle');
const { build } = require('./habits');
const { date, providerId, world } = require('./household');
const { loadStackPage } = require('../lib/budget-page-harness');
const Forecast = require('../../public/forecast');
const Memory = require('../../scripts/server-observation-memory');

async function creditReadingDateControl() {
  // #1707: qualify both observations while one card reads three days
  // behind Bills and the other card. Exercise the actual Stack renderer.
  const seed = 37;
  const day = 5;
  const render = async (data) => {
    const page = await loadStackPage({ data });
    assert.equal(page.status(), 'rendered');
    const { recommendation } = page.context();
    const direct = Forecast.recommend(data.plan, data.meta.asOf,
      Forecast.budgetRecommendInputs(data, { periods: null, settlementEvidence: null }));
    for (const key of ['currentPeriodAction', 'paydayAllocation']) {
      assert.equal(JSON.stringify(recommendation[key]), JSON.stringify(direct[key]), key);
    }
    const view = recommendation.payPeriodViews.find((period) => period.start === page.selectedKey());
    const publication = view.stackSummary.credit;
    const line = publication.lines.find(({ id }) => id === 'travelvisa');
    const row = (id) => page.blockHtml('credit').split(`data-stack-sheet="card:${id}"`)[1]?.split('</button>')[0];
    return { line, row };
  };
  const show = async (behind) => {
    const input = world(seed, day, []);
    const card = input.payload.plaid_accounts.find((row) => row.id === providerId('card'));
    card.last_fetch = date(day - behind) + 'T17:00:00Z';
    card.balance_last_update = date(day - behind) + 'T12:00:00Z';
    const observed = await observation(seed, day, [], null, input);
    assert.ok(observed.qualified);
    return render(observed.data);
  };
  const current = await show(0);
  const stale = await show(3);
  assert.equal(current.line.balance.asOf, '2026-10-14');
  assert.doesNotMatch(current.row('travelvisa'), /data-stack-credit-as-of/);
  assert.equal(stale.line.balance.asOf, '2026-10-11');
  assert.equal(stale.line.balance.trust, 'estimated');
  const oct11 = /<time datetime="2026-10-11" data-stack-credit-as-of>as of Oct\.? 11<\/time>/;
  assert.match(stale.row('travelvisa'), oct11);
  assert.doesNotMatch(stale.row('cashback'), /data-stack-credit-as-of/, 'the current sibling has no stale date');
  for (const figure of ['paidBack', 'spent', 'target', 'deduction']) {
    assert.equal(stale.line[figure].amount, current.line[figure].amount, figure);
  }
  assert.equal(stale.line.target.trust, 'estimated');

  // A retained activity instant falls on Oct 11 in the household, even
  // though its UTC day is Oct 12. Its earlier balance date is distinct.
  const priorInput = world(seed, day - 3, []);
  const checkedAt = '2026-10-12T00:30:00Z';
  priorInput.payload.fetchedAt = checkedAt;
  priorInput.payload.plaid_accounts.find((row) => row.id === providerId('card')).balance_last_update =
    '2026-10-10T12:00:00Z';
  const prior = await observation(seed, day - 3, [], null, priorInput);
  const thin = await observation(seed, day, [], 'thin-card');
  assert.ok(prior.qualified && thin.qualified);
  const memory = Memory.create();
  const key = 'invented-credit-reading-date';
  memory.publish(key, { schema: Memory.SCHEMA, payload: prior.payload }, {
    context: key, householdAccountId: key, lastBudgetAccountId: key,
    credentialSource: 'env', data: prior.data, checkedAt,
  }, undefined, Forecast.cardActivityForDisplay(prior.data));
  const held = await render(memory.withLastKnownCardActivity(key, key, thin.payload.fetchedAt, thin.data));
  assert.equal(held.line.activityObservedAt, checkedAt);
  assert.equal(held.line.balance.asOf, '2026-10-10');
  assert.equal(held.line.spent.trust, 'estimated');
  assert.match(held.row('travelvisa'), oct11);
}

async function workedControls() {
  const seed = 37,
    day = 5,
    prior = await replay(seed, 4, []),
    clean = await replay(seed, day, []);
  assert.ok(prior.raw.qualified && clean.raw.qualified);
  assert.equal(prior.raw.payload.fetchedAt, date(4) + 'T18:00:00.000Z');
  // Two opening card purchases (211 + 212), daily fruit 151..156.
  assert.equal(prior.view.amounts.groceries, 1188);
  assert.equal(clean.view.amounts.groceries, 1344);
  assert.equal(clean.view.amounts.cardSpent, 211);
  const cold = await replay(seed, day, [], 'thin-card'),
    warm = await replay(seed, day, [], 'thin-card', prior.raw);
  assert.equal(cold.view.amounts.cardSpent, null, 'never observed');
  assert.deepEqual(
    [warm.view.amounts.cardSpent, warm.view.cardTrust, warm.view.cardObservedAt],
    [211, 'estimated', prior.raw.payload.fetchedAt]
  );
  assert.equal(warm.view.amounts.groceries, 1344, 'fresh sibling advances from yesterday');
  const stable = await replay(seed, day, [], 'stable-pages', prior.raw);
  const edited = await replay(seed, day, [], 'edit-between-pages', prior.raw);
  assert.deepEqual(
    stable.view.amounts,
    clean.view.amounts,
    'byte-identical overlap retains exactly one purchase'
  );
  assert.ok(!edited.raw.qualified && edited.view.retained, 'one real edit prevents qualified publication');
  assert.deepEqual(
    edited.raw.payload.transactions.filter((r) => r.id !== 410000 + day),
    stable.raw.payload.transactions.filter((r) => r.id !== 410000 + day),
    'the edit cannot add or drop another row'
  );
  const hit = new Set();
  function probe(check, alter, extra = {}) {
    const view = structuredClone(clean.view);
    const input = { seed, day, events: [], view, clean: clean.view, prior: prior.view, ...extra };
    alter(view, input);
    assert.ok(
      inspect(input).failures.some((f) => f.check === check),
      'silent oracle for ' + check
    );
    hit.add(check);
  }
  const noFailures = inspect({ seed, day, events: [], view: clean.view }).failures;
  assert.deepEqual(noFailures, [], 'hand-worked healthy ledger');
  probe('purchase-once', (v) => v.buys.push({ ...v.buys.find((r) => r.id === 410005) }));
  const own = build(seed, 'topup', day);
  probe('internal-neutral', (v) => v.incomeRows.push({ id: own.transfers[0].receipt, cents: -141 }), {
    events: [own],
  });
  probe('lists', (v) => {
    v.budgets.find((b) => b.id === 'groceries').spent = 1337;
  });
  probe('figures', (v) => {
    v.amounts.surplus = v.amounts.bad - 1;
  });
  probe(
    'fault-isolation',
    (v) => {
      v.amounts.groceries = null;
    },
    { fault: 'thin-card' }
  );
  probe(
    'last-known',
    (v) => {
      v.amounts.cardSpent = null;
      v.cardTrust = 'unavailable';
    },
    { fault: 'thin-card' }
  );
  probe('refresh', (v) => {
    v.exception = { code: 'TypeError', message: 'invented refresh exception' };
  });
  probe('no-move', (v) => {
    v.unresolved = true;
    v.moves = [{ kind: 'pay', cents: 701 }];
  });
  const changed = structuredClone(cold.view);
  const newReceipt = build(seed, 'equal-card', day - 2);
  const obsolete = inspect({
    seed,
    day,
    events: [newReceipt],
    fault: 'thin-card',
    view: changed,
    clean: clean.view,
    prior: prior.view,
  });
  assert.ok(
    !obsolete.failures.some((f) => f.check === 'last-known'),
    'a new issuer receipt supersedes the old evidence'
  );
  assert.equal(hit.size, checks.length);
  await creditReadingDateControl();
  return {
    invariants: [...hit],
    priorQualified: true,
    coldCardSpent: null,
    warmCardSpent: 211,
    warmTrust: 'estimated',
    freshGroceries: 1344,
  };
}
module.exports = { workedControls };
