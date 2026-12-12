'use strict';

const assert = require('node:assert/strict');
const { observation, replay } = require('./replay');
const { inspect, checks } = require('./oracle');
const { proveScheduledPaymentEvidence } = require('./test-payment-evidence');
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
  // The Credit row prints no reading date (owner, Dale, 2026-12-02); the stale stock is still published, with its date, by Forecast.
  assert.doesNotMatch(stale.row('travelvisa'), /data-stack-credit-as-of|\bas of\b/i);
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
  // A thin activity feed still supplied a new, independently dated balance.
  // Check both observations against their own source, never the polling day.
  const balanceSource = entry => entry.payload.accounts.find(row => String(row.id) === String(providerId('card')));
  const older = await render(prior.data);
  assert.equal(older.line.balance.asOf, '2026-10-10');
  assert.equal(older.line.balance.asOf, balanceSource(prior).balance_last_update.slice(0, 10));
  assert.equal(held.line.balance.asOf, balanceSource(thin).balance_last_update.slice(0, 10));
  assert.equal(held.line.balance.amount, Number(balanceSource(thin).balance));
  assert.equal(held.line.spent.amount, older.line.spent.amount);
  assert.equal(held.line.spent.trust, 'estimated');
  // The row prints no reading date (owner, Dale, 2026-12-02); the retained activity instant above is still published.
  assert.doesNotMatch(held.row('travelvisa'), /data-stack-credit-as-of|as of/i);
}

function bankDescribedTopup(seed, name, day) {
  const event = build(seed, name, day);
  for (const row of event.rows) {
    const suffix = row.key === 'bills' ? 'INVENTED-WEEKLY-5274' : 'INVENTED-BILLS-1063';
    row.raw = { ...row.raw, original_name: row.payee.replace(/INVENTED$/, suffix) };
  }
  return event;
}

async function provedTopupControls(seed) {
  const day = 4;
  const earlier = bankDescribedTopup(seed, 'topup', 1);
  const baseline = (await replay(seed, day, [earlier])).view;
  assert.ok(baseline.qualified && Number.isInteger(baseline.amounts.bad));
  for (const name of ['topup-late', 'topup-pending']) {
    const event = bankDescribedTopup(seed, name, day);
    const fullyPosted = {
      ...event,
      rows: event.rows.filter((row) => !row.pending).map((row) => ({ ...row, sync: row.when })),
    };
    const settled = (await replay(seed, day, [earlier, fullyPosted])).view;
    const pending = await replay(seed, day, [earlier, event]);
    const { view } = pending;
    const debitIds = new Set(event.transfers.map((move) => move.debit));
    assert.ok(settled.qualified && Number.isInteger(settled.amounts.billsEnd));
    assert.ok(view.qualified, name);
    // The earlier pair already establishes the destination. The new debit
    // moves cash between accounts and changes neither income nor spending.
    assert.equal(view.amounts.bad, baseline.amounts.bad, name + ': no extra deduction');
    assert.equal(view.amounts.income, baseline.amounts.income, name + ': no income');
    assert.equal(view.amounts.spending, baseline.amounts.spending, name + ': no spending');
    assert.ok(!view.heldRows.some((row) => debitIds.has(row.id)), name + ': no held debit');
    assert.equal(view.amounts.billsEnd, settled.amounts.billsEnd, name + ': same Bills close as posted receipt');
    if (name === 'topup-pending') {
      const warm = await replay(seed, day + 1, [earlier, event], 'missing-balance', pending.raw);
      assert.ok(warm.view.retained && warm.view.sourceDay === day, 'retain the qualified pending top-up reading');
      assert.deepEqual(warm.view.amounts, view.amounts, 'a refused refresh preserves the qualified figures');
    }
  }
}

async function competingTopupControls(seed) {
  const day = 4;
  const earlier = bankDescribedTopup(seed, 'topup', 1);
  const baseline = (await replay(seed, day, [earlier])).view;
  const afterPosting = (await replay(seed, day + 2, [earlier])).view;
  assert.ok(baseline.qualified && afterPosting.qualified && Number.isInteger(baseline.amounts.billsEnd));

  for (const shape of ['different account', 'two pending receipts']) {
    const event = bankDescribedTopup(seed, 'topup-pending', day);
    const [move] = event.transfers;
    const posted = event.rows.find((row) => row.id === move.receipt);
    const pending = event.rows.find((row) => row.pending && row.payee === posted.payee);
    if (shape === 'different account') {
      pending.key = posted.key = move.to = 'pool';
    } else {
      event.rows.push({ ...pending, id: 9100004 });
    }
    for (const transfer of event.transfers) {
      const receipt = event.rows.find((row) => row.id === transfer.receipt);
      const cash = event.entries.find((entry) => entry.id === transfer.receipt);
      // The receipt keeps its bank effective date, but cash arrives only
      // on posting. The pending alternatives never enter the cash ledger.
      cash.key = receipt.key;
      cash.day = receipt.sync;
    }

    const unsettled = await replay(seed, day, [earlier, event]);
    const { view } = unsettled;
    assert.ok(view.qualified, shape);
    assert.equal(view.amounts.bad, baseline.amounts.bad - move.cents, shape + ': hold the debit once');
    assert.deepEqual(view.heldRows.filter((row) => row.id === move.debit).map((row) => row.cents), [move.cents]);
    assert.equal(view.amounts.billsEnd, null, shape + ': withhold Bills close');
    assert.ok(view.tileIssues.includes('unpaired-bills-transfer'), shape);
    assert.equal(view.amounts.income, baseline.amounts.income, shape + ': no income');
    assert.equal(view.amounts.spending, baseline.amounts.spending, shape + ': no spending');

    const settled = (await replay(seed, day + 2, [earlier, event], null, unsettled.raw)).view;
    assert.ok(settled.qualified && Number.isInteger(settled.amounts.billsEnd), shape + ': a real posting resolves the close');
    assert.equal(settled.amounts.bad, afterPosting.amounts.bad, shape + ': settled transfer is neutral');
    assert.ok(!settled.heldRows.some((row) => row.id === move.debit), shape + ': release the hold');
    assert.equal(settled.amounts.income, afterPosting.amounts.income, shape + ': posted leg is not income');
    assert.equal(settled.amounts.spending, afterPosting.amounts.spending, shape + ': posted leg is not spending');
  }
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

  // #1700: one Weekly grocery purchase. The journal posts one debit, while
  // the provider still exposes the unlinked authorization two days later.
  const replacement = build(seed, 'pending-new-date', 3);
  const purchase = replacement.purchases[0];
  const [authorization, posting] = purchase.versions;
  assert.deepEqual(replacement.entries.map(({ cents }) => cents), [2142]);
  const datedCash = await replay(seed, day, [replacement]);
  assert.ok(datedCash.raw.qualified);
  const rawRows = purchase.ids.map((id) => datedCash.raw.payload.transactions.find((row) => row.id === id));
  assert.deepEqual(rawRows.map((row) => [row.date, row.is_pending]), [
    ['2026-10-12', true],
    ['2026-10-14', false],
  ]);
  assert.ok(rawRows[0].plaid_account_id != null && rawRows[0].plaid_account_id === rawRows[1].plaid_account_id);
  assert.ok(rawRows[0].original_name && rawRows[0].original_name === rawRows[1].original_name);
  assert.equal(rawRows[1].pending_transaction_id, undefined);
  assert.equal(datedCash.view.amounts.groceries - clean.view.amounts.groceries, 2142, 'Weekly cash purchase counts once across dates');
  assert.deepEqual(datedCash.view.buys.filter((row) => row.id === authorization.id || row.id === posting.id)
    .map((row) => [row.id, row.cents]), [[posting.id, 2142]]);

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
  await provedTopupControls(seed);
  await competingTopupControls(seed);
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
  await proveScheduledPaymentEvidence();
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
