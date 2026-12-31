'use strict';
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');

// These salary-only ledgers have no category IDs. Extend the immutable
// pre-protocol expected report with exactly the declared schema additions;
// never delete actual fields or relax comparison of any historical value.
module.exports = function minimumCategoryExpectation(report, input, historicalObserver) {
  assert.ok(!Object.hasOwn(report, 'cardMinimumCategoryEvidence'),
    'historical baseline predates the minimum category packet');
  const expected = JSON.parse(JSON.stringify(report));
  for (const field of ['transactions', 'collapsedTransactions']) {
    assert.ok(Array.isArray(expected[field]), field + ' remains part of whole-payload conservation');
    for (const tx of expected[field]) {
      assert.equal(tx.categoryId, null, 'salary fixture cannot supply a minimum category ID');
      assert.ok(!Object.hasOwn(tx, 'minimumCategoryDebt'), 'historical transaction predates the new leaf');
      tx.minimumCategoryDebt = null;
      const raw = input.payload.transactions.find(row => String(row.id) === tx.providerTransactionId);
      assert.ok(raw && typeof raw.is_pending === 'boolean', 'salary fixtures explicitly declare their posting status');
      tx.savingsPostingEvidence = raw.is_pending ? 'pending' : 'posted';
      // Dog food Lunch Money link addition: the normalized row carries the
      // v2 recurring_id. These salary-only ledgers link no recurring item, so
      // the exact expectation is null; no historical value is relaxed.
      assert.ok(!Object.hasOwn(tx, 'recurringId'), 'historical transaction predates the recurring leaf');
      assert.ok(raw.recurring_id == null, 'salary fixtures link no recurring item');
      tx.recurringId = null;
    }
  }
  expected.cardMinimumCategoryEvidence = {
    source: 'lunchmoney-minimum-category',
    asOf: historicalObserver.householdFinancialDate(input, report.observations),
    payments: [],
    // Grok Bot Q2 addition: debits the ledger link and an owner record disagree on. No owner
    // records in these ledgers, so exactly empty.
    disagreements: [],
  };
  // Authorized addition (outgoing e-transfer review list): the sanitized
  // packet now stamps an identity boolean on every row and carries the
  // transaction window bounds. These salary-only ledgers contain no
  // SEND E-TFR descriptor, so every expected boolean is exactly false, and
  // the expected window is the report's own normalized window re-stamped
  // in the packet's shape — no historical value is deleted or relaxed.
  const packet = expected.currentPeriodActuals;
  assert.ok(packet && Array.isArray(packet.transactions),
    'current-period packet remains part of whole-report conservation');
  assert.ok(!Object.hasOwn(packet, 'transactionWindow'),
    'historical packet predates the window-bounds leaf');
  for (const tx of packet.transactions) {
    assert.ok(!Object.hasOwn(tx, 'outgoingETransferIdentity'),
      'historical packet row predates the identity boolean');
    tx.outgoingETransferIdentity = false;
  }
  // #1711 addition: a served row whose source carries the bank's own original
  // description is stamped originalDescriptionKnown (no text). Derived from the
  // raw invented row (matched by date, amount and pending state; every raw row
  // sharing that key must agree), not from the observer under test; no
  // historical value is deleted or relaxed.
  const described = new Map();
  for (const row of input.payload.transactions || []) {
    const key = JSON.stringify([String(row.date).slice(0, 10), Math.round(Number(row.amount) * 100), row.is_pending === true]);
    const description = row.original_name || row.originalName || null;
    const known = typeof description === 'string' && description.trim() !== '' ? description : null;
    assert.ok(!described.has(key) || described.get(key) === known, 'raw rows sharing a key agree on the description');
    described.set(key, known);
  }
  for (const tx of packet.transactions) {
    assert.ok(!Object.hasOwn(tx, 'originalDescriptionKnown'), 'historical packet row predates the description flag');
    const key = JSON.stringify([String(tx.date).slice(0, 10), Math.round(Number(tx.amount) * 100), tx.pending === true]);
    assert.ok(described.has(key), 'every served row has its raw invented row');
    if (described.get(key)) {
      tx.originalDescriptionKnown = true;
      // #2841 private open-row identity evidence, independently derived from the invented source row.
      // It is never part of served page output; keep every incumbent financial field in the comparison.
      tx.bankPayeeSeal = createHash('sha256').update('atlas-open-row-bank-payee/v1:' + described.get(key)).digest('hex');
    }
  }
  const w = expected.transactionWindow || {};
  packet.transactionWindow = {
    startDate: w.startDate || null,
    endDate: w.endDate || null,
    complete: w.complete === true ? true : w.complete === false ? false : null,
    hasMore: w.hasMore === true ? true : w.hasMore === false ? false : null,
    truncated: w.truncated === true,
  };
  // P1 4253396900 addition: the packet also carries the dates-only
  // unprocessable-candidate list. These ledgers contain no SEND E-TFR
  // descriptor at all, so the exact expectation is the empty list.
  assert.ok(!Object.hasOwn(packet, 'outgoingETransferUnconfirmed'),
    'historical packet predates the outgoing e-transfer unconfirmed leaf');
  packet.outgoingETransferUnconfirmed = [];
  // C1/N2 addition: the packet also carries a per-account sync-evidence qualifier. These
  // salary-only ledgers carry no sync field on any account, so every household account
  // is exactly 'absent' with every field boolean false, and coverage is unaffected.
  assert.ok(!Object.hasOwn(packet, 'syncEvidence'), 'historical packet predates the sync-evidence leaf');
  const syncRoles = new Set(['household-cash', 'household-reserve', 'revolving-credit', 'heloc', 'mortgage']);
  packet.syncEvidence = [];
  for (const account of input.payload.accounts || []) {
    const mapping = input.accountMap.mappings.find(row => String(row.providerAccountId) === String(account.id));
    if (!mapping || !syncRoles.has(mapping.atlasRole) || !(mapping.canonical && mapping.canonical.id)) continue;
    assert.ok(!['last_fetch', 'plaid_last_successful_update', 'status'].some(key => Object.hasOwn(account, key)),
      'salary ledgers declare no sync field');
    packet.syncEvidence.push({ id: String(mapping.canonical.id), role: mapping.atlasRole, syncEvidence: 'absent',
      fields: { last_fetch: false, plaid_last_successful_update: false, status: false } });
  }
  assert.ok(!input.accountMap.mappings.some(row => ['savings', 'savings-dont-touch'].includes(row.canonical?.id)),
    'these salary-only ledgers have no canonical Savings accounts');
  assert.ok(!Object.hasOwn(expected.currentPeriodActuals, 'savingsMovementUnconfirmed'),
    'historical actuals predate the account-scoped Savings provenance leaf');
  expected.currentPeriodActuals.savingsMovementUnconfirmed = [];
  // Card-minimum owner export status (rank 18, Transfer / Payment; lead ruling (B)): the packet carries only the
  // export's status, and no row is stamped owned. These salary-only ledgers have no durable
  // card-minimum record, so the status follows the derived minimum packet alone: readable
  // (a calendar asOf) is 'available'; a derivation the observer could not date (asOf null)
  // cannot say which debits it owns, so it is 'unavailable' (Grok Bot (d)). The date is the
  // expectation above, computed from the historical observer, not from the code under test.
  assert.ok(!Object.hasOwn(expected.currentPeriodActuals, 'cardMinimumOwnership'),
    'historical packet predates the card-minimum ownership status');
  assert.ok(!(input.data.plan.obligations || []).some(row => row && row.sentPayments != null),
    'salary ledgers carry no durable card-minimum record');
  const derivedAsOf = expected.cardMinimumCategoryEvidence.asOf;
  const derivedDated = typeof derivedAsOf === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(derivedAsOf);
  expected.currentPeriodActuals.cardMinimumOwnership = derivedDated ? 'available' : 'unavailable';
  // Grok Bot (#1149 condition 3): an unreadable source is named; an undated derived packet is the
  // ledger minimum links, with no obligation label.
  if (!derivedDated) expected.currentPeriodActuals.cardMinimumUnreadable = [{ label: null, what: 'ledger minimum links' }];
  const rawWindow = input.payload.transactionWindow || input.payload.transaction_window || {};
  const originalDate = keys => {
    const values = keys.filter(key => Object.hasOwn(rawWindow, key)).map(key => rawWindow[key]);
    return values.length && values.every(value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
      && value === values[0]) ? values[0] : null;
  };
  const sourceWindow = { complete: Object.hasOwn(rawWindow, 'complete') && rawWindow.complete === true
    && ['hasMore', 'has_more', 'truncated'].every(key => !Object.hasOwn(rawWindow, key)
      || rawWindow[key] == null || rawWindow[key] === false),
    startDate: originalDate(['startDate', 'start_date']), endDate: originalDate(['endDate', 'end_date']) };
  assert.ok(!Object.hasOwn(expected.transactionWindow, 'savingsFetchCoverage'));
  assert.ok(!Object.hasOwn(expected.currentPeriodActuals, 'savingsFetchCoverage'));
  expected.currentPeriodActuals.savingsFetchCoverage = sourceWindow;
  expected.transactionWindow.savingsFetchCoverage = sourceWindow;
  for (const row of expected.currentPeriodActuals.transactions) {
    assert.equal(typeof row.pending, 'boolean');
    row.savingsPostingEvidence = row.pending ? 'pending' : 'posted';
  }
  // C1 (Atlas, #847): a row whose date is not a valid calendar date can no longer be scoped, so
  // the observer drops it from the packet exactly as it drops an undated row, and for an
  // account that feeds household figures the period's coverage reads incomplete. The historical
  // baseline kept the row, so the expectation removes exactly those rows and stamps coverage.
  const validDay = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}/.test(value)
    && Number.isFinite(Date.parse(value.slice(0, 10)))
    && new Date(value.slice(0, 10) + 'T00:00:00Z').toISOString().slice(0, 10) === value.slice(0, 10);
  const coverageRoles = new Set(['household-cash', 'household-reserve', 'revolving-credit', 'heloc', 'mortgage']);
  const keptRows = [];
  let degraded = false;
  for (const row of expected.currentPeriodActuals.transactions) {
    if (validDay(row.date)) { keptRows.push(row); continue; }
    if (coverageRoles.has(row.accountRole)) degraded = true;
  }
  // Packet-local ids are sequential in the order rows are kept, so removing a row renumbers the rest.
  if (keptRows.length !== expected.currentPeriodActuals.transactions.length) {
    const renumbered = new Map();
    keptRows.forEach((row, i) => {
      assert.match(String(row.id), /^tx-\d+$/, 'packet-local ids are sequential');
      renumbered.set(row.id, 'tx-' + (i + 1));
      row.id = 'tx-' + (i + 1);
    });
    // Represented actuals point at packet-local ids; they follow the renumbering.
    for (const entry of expected.currentPeriodActuals.representedActuals || []) {
      if (entry && renumbered.has(entry.transactionId)) entry.transactionId = renumbered.get(entry.transactionId);
      if (entry && Array.isArray(entry.transactionIds)) {
        entry.transactionIds = entry.transactionIds.map(id => renumbered.has(id) ? renumbered.get(id) : id);
      }
    }
  }
  expected.currentPeriodActuals.transactions = keptRows;
  // A1 (#850): 'complete' now requires positive evidence. Derived independently from the
  // raw invented input: an affirmative completed window with both dates, a mapped Bills
  // account, a boolean pending state on every in-window household row, and CAD on every
  // surviving in-window household cash row. These salary ledgers carry no splits.
  const roleOf = id => (input.accountMap.mappings.find(m => String(m.providerAccountId) === String(id)) || {}).atlasRole;
  const inWindow = date => !validDay(date) || ((!sourceWindow.startDate || date.slice(0, 10) >= sourceWindow.startDate)
    && (!sourceWindow.endDate || date.slice(0, 10) <= sourceWindow.endDate));
  const rawRows = input.payload.transactions || [];
  assert.ok(!rawRows.some(row => row.is_group || row.parent_id != null), 'salary ledgers carry no splits');
  const evidenceGap = rawWindow.complete !== true
    || !sourceWindow.startDate || !sourceWindow.endDate
    || !input.accountMap.mappings.some(m => m.atlasRole === 'household-cash' && m.canonical && m.canonical.id === 'chequing-a')
    || rawRows.some(row => coverageRoles.has(roleOf(row.account_id)) && inWindow(row.date) && typeof row.is_pending !== 'boolean')
    || (expected.collapsedTransactions || []).some(row => ['household-cash', 'household-reserve'].includes(roleOf(row.providerAccountId))
      && inWindow(row.date) && row.currency !== 'cad');
  if (degraded) {
    assert.equal(expected.currentPeriodActuals.transactionCoverage, 'complete', 'historical coverage was complete');
    expected.currentPeriodActuals.transactionCoverage = 'incomplete';
  }
  if (evidenceGap && expected.currentPeriodActuals.transactionCoverage === 'complete') {
    expected.currentPeriodActuals.transactionCoverage = 'incomplete';
  }
  // Early-income settlement addition (#879): each sanitized ambiguity row now
  // carries the earliest competing posting date, a date only. In these salary
  // ledgers the competing hits are posted Bills-account credits paired with an
  // equal same-day debit on a household-external account, on or after the
  // occurrence's scheduled date; derive that date from
  // the raw invented input, not from the observer under test.
  const billsIds = new Set(input.accountMap.mappings.filter(m => m.atlasRole === 'household-cash'
    && m.canonical && m.canonical.id === 'chequing-a').map(m => String(m.providerAccountId)));
  const externalIds = new Set(input.accountMap.mappings.filter(m => m.atlasRole === 'household-external')
    .map(m => String(m.providerAccountId)));
  const accountOf = row => String(row.account_id != null ? row.account_id : row.plaid_account_id);
  const pairedCreditDates = rawRows.filter(row => row.is_pending === false && Number(row.amount) < 0
    && billsIds.has(accountOf(row)) && rawRows.some(other => other !== row && other.is_pending === false
      && externalIds.has(accountOf(other)) && other.date === row.date
      && Math.abs(Number(other.amount) + Number(row.amount)) < 0.005))
    .map(row => String(row.date).slice(0, 10)).sort();
  for (const row of expected.sameDayInboundAmbiguity || []) {
    assert.ok(!Object.hasOwn(row, 'earliestPostingDate'), 'historical ambiguity row predates the posting-date leaf');
    // Salary transfer rules cover their occurrence on or after the scheduled
    // date, so the competing credits are the paired credits from that date on.
    const competing = pairedCreditDates.filter(date => date >= row.date);
    assert.ok(competing.length, 'an ambiguity row implies at least one paired Bills credit');
    row.earliestPostingDate = competing[0];
  }
  // Identity evidence addition (owner rules 1 and 2, 2026-12-16: a specific link outranks a payee, and a payee alone
  // never settles a bill): a candidate that one posted row matched carries the tier that matched it. These salary
  // ledgers identify a credit by its payee pattern alone (no recurring link, category, note or tag in the raw invented
  // row), so the exact expectation is 'payee'; a paired salary transfer is not matched by a tier and carries no leaf.
  for (const candidate of expected.representedEventCandidates || []) {
    assert.ok(!Object.hasOwn(candidate, 'identityEvidence'), 'historical candidate predates the identity-evidence leaf');
    const raw = rawRows.find(row => String(row.id) === String(candidate.providerTransactionId));
    assert.ok(raw && typeof raw.payee === 'string' && raw.payee.trim(), 'every candidate has its raw invented row');
    assert.ok(raw.recurring_id == null && raw.category_id == null, 'salary fixtures carry no specific link');
    if (candidate.identity === 'payee+account+date') candidate.identityEvidence = 'payee';
  }
  // Stack card names addition (owner, Dale, 2026-11-20; Grok Bot, rule 17):
  // every mapped entry carries its account's Lunch Money name, display_name
  // first, else name. Derived here from the raw invented account by provider
  // id, not from the observer under test; displayName is unchanged.
  const rawAccounts = new Map((input.payload.accounts || []).map(row => [String(row.id), row]));
  const nameOf = raw => {
    for (const value of [raw && raw.display_name, raw && raw.name]) {
      if (typeof value === 'string' && value.replace(/\s+/g, ' ').trim()) return value.replace(/\s+/g, ' ').trim().slice(0, 60);
    }
    return null;
  };
  // Only an entry mapped to an Atlas account carries it: an external-role
  // entry (atlasId null) names nothing on the page.
  for (const entry of expected.mapped || []) {
    assert.ok(!Object.hasOwn(entry, 'ledgerName'), 'historical mapped entry predates the ledger-name leaf');
    if (entry.atlasId != null) entry.ledgerName = nameOf(rawAccounts.get(String(entry.providerAccountId)));
  }
  // #1727 item 4 addition: beside a stamp that is not complete, the packet names the checks that set it
  // (scripts/transaction-coverage-causes.js). Derived here from the historical observer's own packet lists,
  // the raw invented input and the evidence gap above, not from the observer under test. These salary
  // ledgers carry no sync field and no splits, so a failed sync never fires.
  const cpa = expected.currentPeriodActuals;
  assert.ok(!Object.hasOwn(cpa, 'transactionCoverageCauses'), 'historical packet predates the coverage-causes leaf');
  assert.ok(cpa.syncEvidence.every(row => row.syncEvidence === 'absent'), 'salary ledgers: no failed sync');
  const hw = expected.transactionWindow || {};
  if (cpa.transactionCoverage !== 'complete') {
    cpa.transactionCoverageCauses = [
      ...(hw.truncated === true || hw.complete === false || hw.hasMore === true ? ['window-truncated'] : []),
      ...((cpa.cardCoverageUnconfirmed || []).length ? ['card-row-unconfirmed'] : []),
      ...((cpa.currencyUnconfirmed || []).length ? ['currency-unconfirmed'] : []),
      ...(degraded ? ['row-dropped'] : []),
      ...(cpa.transactions.some(row => row.accountRole === 'unmapped') ? ['row-unmapped'] : []),
      ...(evidenceGap || hw.complete !== true ? ['evidence-unproven'] : []),
    ].sort();
  }
  return expected;
};

// Money that comes back (#2488): a served credit names the ids of the earlier purchases at its shop, or says that no shop gave it back. Row marks
// newer than the immutable base, no figure of it. They are taken out of a copy; every other field is still compared in full.
module.exports.withoutMoneyBackMarks = report => {
  const copy = JSON.parse(JSON.stringify(report));
  for (const row of copy.currentPeriodActuals?.transactions || []) { delete row.moneyBackFrom; delete row.moneyBackNever; }
  return copy;
};
