'use strict';

// Bind the observer helpers at the original initialization point, without a circular import.
// The moved declarations retain their original source text.
module.exports = function bindProviderObserveIncome({
  EXTERNAL_LIVE_ROLE,
  Forecast,
  IDENTITY_AMOUNT_EPSILON,
  NEAR_PAYDAY_EXCLUDED_WORDS,
  NEAR_PAYDAY_RELATION,
  NEAR_PAYDAY_SALARY_CATEGORY,
  SETTLES_WHEN_NEAR_AMOUNT_AND_PAYDAY,
  amountsMatchExactly,
  anyIdentityFieldMatches,
  hasPostedReceipt,
  identityOriginalNameFields,
  identityPayeeFields,
  lunchMoneyDebitAmount,
  mappingExternalId,
  mappingFor,
  parseIsoDate,
  payeeMatchesRule,
  ruleCounterpartExternalId,
  ruleMatchesTransactionIdentity,
  rulePayeeExcludePatterns,
  scheduledEventsOnRange,
  scheduledOccurrence,
  transactionIsTransfer,
  uniqueTransferCounterpart,
}) {
// #1713 (Rule 17): the literal note supplies the scheduled date, not a
// nearby occurrence or an amount match. Undefined leaves the legacy matcher
// alone; null means a marker was present but cannot settle any occurrence.
function earlyPayrollNoteDate(input, rule, tx, mapping, uniquePosted) {
  if (rule?.earlyPayrollNote !== true || rule.eventId !== 'payroll' || rule.direction !== 'credit'
    || rule.transactionKind || typeof tx?.notes !== 'string') return undefined;
  const lines = tx.notes.split(/\r\n|\r|\n/).filter(line => /^\s*early pay for scheduled payday\b/i.test(line));
  if (!lines.length) return undefined;
  const date = lines.length === 1 && /^early pay for scheduled payday (\d{4}-\d{2}-\d{2})$/.exec(lines[0])?.[1];
  if (!realDay(date) || !(date > tx.date) || !payeeMatchesRule(tx, rule)
    || !explicitPayrollReceipt(input, rule, tx, mapping, uniquePosted)) return null;

  const occurrence = scheduledOccurrence(input.plan, rule.eventId, date);
  return occurrence.length === 1 && occurrence[0].date === date && occurrence[0].kind === 'income'
    && Number.isFinite(occurrence[0].amount) && occurrence[0].amount > 0 ? date : null;
}

const realDay = value => typeof value === 'string' && Forecast.financialDate(value) === value;

// Receipt eligibility only: a dated note or the provider's own paired
// payroll item still has to identify an occurrence independently.
function explicitPayrollReceipt(input, rule, tx, mapping, uniquePosted) {
  const window = input.transactionWindow;
  const amount = lunchMoneyDebitAmount(tx.amount);
  return realDay(tx.date) && realDay(input.asOf)
    && window?.complete === true && window.hasMore !== true && window.truncated !== true
    && realDay(window.startDate) && realDay(window.endDate)
    && tx.date >= window.startDate && tx.date <= window.endDate && tx.date <= input.asOf
    && uniquePosted && hasPostedReceipt(tx) && Number.isFinite(amount) && amount < 0
    && mapping?.atlasRole === 'household-cash' && !!rule.atlasAccountId && mapping.canonical?.id === rule.atlasAccountId
    && tx.currency === 'cad' && !tx.coverageCurrencyConflict && !tx.currencySettlementUnconfirmed
    && !tx.isGroup && tx.parentId == null && !tx.splitIdentity && !tx.pendingPostedAmbiguous
    && !tx.pendingReplacementHit && !tx.excludeFromTotals && !transactionIsTransfer(tx)
    && !/^(?:refund|reversal|reimbursement|card-payment|payment|transfer|internal-transfer)$/i.test(tx.kind || '');
}

// The one shape a near-amount-and-payday rule may take: a credit rule with a
// positive dollar tolerance and a whole number of business days.
function nearPaydayRule(rule) {
  return !!rule && rule.settlesWhen === SETTLES_WHEN_NEAR_AMOUNT_AND_PAYDAY && rule.direction === 'credit'
    && !!rule.atlasAccountId && Number.isFinite(rule.amountToleranceDollars) && rule.amountToleranceDollars > 0
    && Number.isInteger(rule.postingBusinessDays) && rule.postingBusinessDays >= 0;
}

// Business days between a posting and the projected payday, either side
// (Forecast.businessDaysAfter: Monday to Friday, no holiday calendar).
function businessDaysApart(left, right) {
  return left <= right ? Forecast.businessDaysAfter(left, right) : Forecast.businessDaysAfter(right, left);
}

// Which posted deposit is a scheduled payday's pay. This one function is the whole reading rule; the callers only list
// the deposits.
// 1. By payer: the pay is the payer's one deposit within the rule's business days of the payday, at whatever amount it
//    really was. The payer is proven only by salaryPayee (the bank's name for the sender, exactly one of the rule's
//    salary names), on the deposit into Bills itself or on the deposit into the rule's salary source account that a
//    transfer of the same amount then carried into Bills. Date and amount alone never prove a payer.
// 2. Otherwise by amount, as before: within amountToleranceDollars of the planned pay. A payer deposit that fits by
//    amount is read by this rule alone, so an on-plan payday reads as it always did.
// An off-plan pay paid straight into Bills in another pay period than its payday is not read here: Forecast already counts
// that cash once in the period it lands and drops the planned pay. A move from the source account is a transfer, which
// Forecast never counts by itself, so it is read here and counts once, with its payday.
// Two off-plan payer deposits in one window both qualify, so the classifier settles neither. A deposit of half the
// planned pay or less, or of twice or more, may be part of a pay or two pays: it is left to the existing holds.
const PAYER_AMOUNT_FLOOR = 0.5;
const PAYER_AMOUNT_CEILING = 2;
function depositIsPaydayPay(plan, candidate, event, candidates, payerDeposits) {
  const { rule } = candidate, planned = Math.abs(Number(event.amount));
  const near = row => row.rule === rule && businessDaysApart(row.tx.date, event.date) <= rule.postingBusinessDays;
  const onPlan = row => Math.abs(Math.abs(row.amount) - planned) <= rule.amountToleranceDollars + IDENTITY_AMOUNT_EPSILON;
  if (!near(candidate)) return false;
  const paid = payerDeposits.filter(near);
  const offPlan = !paid.some(onPlan) && paid.some(row => Math.abs(row.amount) > planned * PAYER_AMOUNT_FLOOR
    && Math.abs(row.amount) < planned * PAYER_AMOUNT_CEILING);
  const period = date => Forecast.spendingCycle(plan, date)?.start;
  // The rows that brought a payer deposit into Bills: the deposit itself, or its equal transfer from the source account.
  const carriers = !offPlan ? [] : candidates.filter(row => near(row) && paid.some(deposit =>
    (deposit.tx === row.tx && (deposit.atSource || period(row.tx.date) === period(event.date)))
    || (row.fromSalarySource && deposit.atSource && deposit.tx.date <= row.tx.date && amountsMatchExactly(deposit.amount, row.amount))));
  if (!carriers.length || carriers.length < paid.length
    || !paid.concat(carriers).every(row => wholeDeposit(row.tx, event.date))) return onPlan(candidate);
  return carriers.includes(candidate) || (candidate.salaryEvidence && onPlan(candidate));
}

// The payer's name on a deposit: exactly one of the rule's salary names.
function salaryPayee(tx, rule) {
  return Array.isArray(rule.salaryReceiptPayeePatterns) && rule.salaryReceiptPayeePatterns.length > 0
    && payeeMatchesRule(tx, { payeePatterns: rule.salaryReceiptPayeePatterns, payeeMatchMode: 'exact',
      payeeExcludePatterns: ['REFUND', 'REVERSAL', 'REIMBURSEMENT'] });
}

// One whole posted row (not a group, a split part or an unresolved pending twin) whose note names no other payday.
function wholeDeposit(tx, payday) {
  const named = /early pay for scheduled payday\s*(\S*)/i.exec(typeof tx.notes === 'string' ? tx.notes : '');
  return !tx.isGroup && !tx.isLedgerGroup && tx.parentId == null && !tx.splitIdentity && !tx.pendingPostedAmbiguous
    && !tx.pendingReplacementHit && !tx.coverageCurrencyConflict && (!named || named[1] === payday);
}

// Q2 (owner decision 6967081727): the hits of the near-amount-and-payday rules.
// Each qualifying credit is pushed under every occurrence it qualifies for; the
// incumbent classifier then leaves two credits for one occurrence unresolved,
// and representedEventHitGroups leaves every occurrence a shared credit
// qualifies for To confirm, before any occurrence is classified.
function nearPaydaySalaryHits(input, rules, sourceOnly = false) {
  const hits = [];
  const candidates = nearPaydaySalaryCandidates(input, rules, sourceOnly);
  const payerDeposits = !candidates.length ? [] : [false, true].flatMap(atSource =>
    (atSource === sourceOnly ? candidates : nearPaydaySalaryCandidates(input, rules, atSource))
      .filter(row => salaryPayee(row.tx, row.rule)).map(row => ({ ...row, atSource })));
  for (const candidate of candidates) {
    const { tx, amount, rule, mapping } = candidate;
    // Each calendar day within reach of postingBusinessDays business days (a weekend adds at most
    // two days per five), read from the income's own schedule.
    const reach = rule.postingBusinessDays + 2 * Math.ceil((rule.postingBusinessDays + 1) / 5) + 2;
    const events = scheduledEventsOnRange(input.plan, Forecast.addDays(tx.date, -reach), Forecast.addDays(tx.date, reach))
      .filter(event => event && event.id === rule.eventId && event.kind === 'income' && event.amount > 0);
    for (const event of events) {
      if (!depositIsPaydayPay(input.plan, candidate, event, candidates, payerDeposits)) continue;
      if (scheduledOccurrence(input.plan, rule.eventId, event.date).length !== 1) continue;
      hits.push({
        id: rule.eventId,
        date: event.date,
        postingDate: tx.date,
        postingDateRelation: NEAR_PAYDAY_RELATION,
        direction: 'credit',
        providerTransactionId: tx.providerTransactionId,
        providerAccountId: tx.providerAccountId,
        payee: tx.payee,
        identity: 'near-scheduled-amount-and-payday',
        amountNotUsed: false,
        observedAmount: amount,
        atlasAccountId: mapping.canonical?.id,
        settlesWhen: SETTLES_WHEN_NEAR_AMOUNT_AND_PAYDAY,
      });
    }
  }
  return hits;
}

function salaryDescriptionEligible(tx) {
  const fields = identityPayeeFields(tx).concat(identityOriginalNameFields(tx),
    [tx.categoryLabel, tx.notes], (Array.isArray(tx.tags) ? tx.tags : []).map(tag => tag && typeof tag === 'object' ? tag.name : tag));
  return !(tx.isIncome === true && !NEAR_PAYDAY_SALARY_CATEGORY.test(String(tx.categoryLabel || '')))
    && !fields.some(text => typeof text === 'string' && NEAR_PAYDAY_EXCLUDED_WORDS.some(word => word.test(text)));
}

// Every posted credit that could be her pay under a near-amount-and-payday rule, before timing and amount: each
// exclusion nearPaydaySalaryHits applies (posted native CAD money in on the rule's account; no refund, reversal,
// reimbursement, coaching or business mark; no non-salary income category; no other credit rule's identity; no
// internal household move; a transfer only from the rule's salary source). One home for those exclusions: the
// matcher adds the owner's window, and the early plain-credit hold (futureIncomeUncertainty) reads the same pairs.
function nearPaydaySalaryCandidates(input, rules, sourceOnly = false) {
  const window = input && input.transactionWindow;
  if (!window || window.complete !== true || !parseIsoDate(window.startDate) || !parseIsoDate(window.endDate)) return [];
  const near = (rules || []).filter(nearPaydayRule);
  if (!near.length || !input.plan) return [];
  const others = (rules || []).filter(rule => rule && !nearPaydayRule(rule) && rule.direction === 'credit');
  const mapDoc = input.accountMap;
  const posted = tx => tx && tx.pending === false && tx.savingsPostingEvidence === 'posted'
    && tx.contradictoryEvidence !== true && tx.currencySettlementUnconfirmed !== true && tx.currency === 'cad'
    && !!parseIsoDate(tx.date) && tx.providerTransactionId != null;
  const householdRole = mapping => !!mapping && ['household-cash', 'household-reserve'].includes(mapping.atlasRole);
  // A posted debit of the same amount on another account, within the rule's business-day window of the credit.
  const equalDebitsNear = (tx, amount, days) => (input.transactions || []).filter(other => other && other !== tx
    && posted(other) && String(other.providerAccountId) !== String(tx.providerAccountId)
    && lunchMoneyDebitAmount(other.amount) > 0 && amountsMatchExactly(lunchMoneyDebitAmount(other.amount), Math.abs(amount))
    && businessDaysApart(other.date, tx.date) <= days);
  // An internal household move: an equal debit on another household account within the window, the same day or
  // posted days apart (#1294 review).
  const internalMove = (tx, amount, days) => equalDebitsNear(tx, amount, days)
    .some(other => householdRole(mappingFor(mapDoc, other.providerAccountId)));
  // A credit Lunch Money marks as a transfer (excluded from totals, or a transfer category) is her pay only when its
  // counterpart is the rule's own salary source account (TENNIS INCOME, the owner-confirmed path): an equal debit there
  // within the window. Any other transfer is not her pay (#1294 review).
  const transferFromSalarySource = (tx, amount, days, rule) => {
    const source = ruleCounterpartExternalId(rule);
    return !!source && equalDebitsNear(tx, amount, days).some(other => {
      const mapping = mappingFor(mapDoc, other.providerAccountId);
      return !!mapping && mapping.atlasRole === EXTERNAL_LIVE_ROLE && mappingExternalId(mapping) === source;
    });
  };
  const candidates = [];
  for (const tx of input.transactions || []) {
    if (!posted(tx)) continue;
    const amount = lunchMoneyDebitAmount(tx.amount);
    if (!(amount < 0)) continue;
    const mapping = mappingFor(mapDoc, tx.providerAccountId);
    if (sourceOnly) {
      if (mapping?.atlasRole !== EXTERNAL_LIVE_ROLE || !mappingExternalId(mapping) || tx.isIncome !== true
        || tx.excludeFromTotals === true || /transfer|refund|reversal|reimburs/i.test(tx.kind || '')
        || tx.isGroup || tx.parentId != null || tx.splitIdentity || tx.coverageCurrencyConflict
        || tx.date < window.startDate || tx.date > window.endDate || tx.date > input.asOf) continue;
    } else if (!mapping || !mapping.canonical || mapping.atlasRole !== 'household-cash') continue;
    if (!salaryDescriptionEligible(tx)) continue;
    if (others.some(rule => ruleMatchesTransactionIdentity(tx, rule))) continue;
    for (const rule of near) {
      if (sourceOnly) {
        if (ruleCounterpartExternalId(rule) !== mappingExternalId(mapping)) continue;
      } else if (mapping.canonical.id !== rule.atlasAccountId) continue;
      if (internalMove(tx, amount, rule.postingBusinessDays)) continue;
      if (transactionIsTransfer(tx) && !transferFromSalarySource(tx, amount, rule.postingBusinessDays, rule)) continue;
      if (rulePayeeExcludePatterns(rule).some(pattern => anyIdentityFieldMatches(identityPayeeFields(tx), pattern)
        || anyIdentityFieldMatches(identityOriginalNameFields(tx), pattern))) continue;
      // Positive sign of salary, beyond passing the exclusions (#1334 review, lead rulings): a TENNIS INCOME transfer
      // leg, or a payee matching the rule's salary aliases. A category is never enough: the household files non-pay
      // credits under a generic income category.
      const fromSalarySource = !sourceOnly && transferFromSalarySource(tx, amount, rule.postingBusinessDays, rule);
      const salaryEvidence = fromSalarySource || salaryPayee(tx, rule);
      if (!sourceOnly || salaryEvidence) candidates.push({ tx, amount, rule, mapping, salaryEvidence, fromSalarySource });
    }
  }
  return candidates;
}

// These receipts prove income only. Represented events continue to require a deposit into the destination.
function salarySourceReceipts(input, rules) {
  const window = input.transactionWindow;
  if (!input.accountMap || !parseIsoDate(input.asOf) || window?.hasMore || window?.truncated) return {};
  const hits = nearPaydaySalaryHits(input, rules, true);
  const receipts = {};
  for (const hit of hits) {
    const id = String(hit.providerTransactionId);
    const sameReceipt = hits.filter(other => String(other.providerTransactionId) === id);
    const sameOccurrence = hits.filter(other => other.id === hit.id && other.date === hit.date);
    const rawRows = input.transactions.filter(tx => tx?.providerTransactionId != null && String(tx.providerTransactionId) === id);
    if (sameReceipt.length !== 1 || sameOccurrence.length !== 1 || rawRows.length !== 1) continue;
    receipts[hit.id + '@' + hit.date] = { actual: hit.observedAmount, postedOn: hit.postingDate };
  }
  return receipts;
}

// A salary receipt and its uniquely paired transfer prove more than a generic
// transfer of the expected amount. Keep source-account business cash excluded:
// only configured employer payroll aliases, native CAD and a single scheduled
// salary occurrence bracketed by deposit and transfer can earn this identity.
function salaryReceiptTransferHits(input, rules) {
  const diagnostic = input.salaryDiagnostic;
  const window = input && input.transactionWindow;
  const covered = !!window && window.complete === true && !!parseIsoDate(window.startDate)
    && !!parseIsoDate(window.endDate) && !(window.startDate > window.endDate);
  diagnostic?.window(covered, covered ? undefined : window ? 'WINDOW_INCOMPLETE' : 'WINDOW_MISSING');
  if (!covered) return [];
  const salaryRules = (rules || []).filter(rule => {
    const eligible = rule
    && ['amandaSalary15', 'amandaSalaryMonthEnd'].includes(rule.eventId)
    && !nearPaydayRule(rule)
    && rule.transactionKind === 'transfer' && rule.direction === 'credit'
    && rule.atlasAccountId === 'chequing-a' && ruleCounterpartExternalId(rule)
    && Array.isArray(rule.salaryReceiptPayeePatterns) && rule.salaryReceiptPayeePatterns.length;
    diagnostic?.record(rule?.eventId, 'rule', !!eligible, eligible ? undefined : 'RULE_INELIGIBLE');
    return eligible;
  });
  if (!salaryRules.length) return [];
  const eligibleIds = new Set(salaryRules.map(rule => rule.eventId));
  // A native group header (isLedgerGroup) is none of the three evidence rows: not the credit, its counterpart or the payroll source.
  const nativePosted = tx => hasPostedReceipt(tx) && tx.isLedgerGroup !== true
    && tx.currencySettlementUnconfirmed !== true && tx.currency === 'cad'
    && parseIsoDate(tx.date) && tx.date >= window.startDate && tx.date <= window.endDate
    && tx.providerTransactionId != null;
  const hits = [];
  // Diagnostic attribution is separate from the native matcher below. A
  // candidate needs an explicitly mapped external income source and exactly
  // one native salary occurrence bracketed by that source and this household
  // transfer. No selected rule date, amount match or final outcome assigns it.
  // Pending/foreign evidence can be diagnosed only after this association;
  // absent, malformed or ambiguous association leaves candidate gates unknown.
  const diagnosticSources = diagnostic ? (input.transactions || []).filter(source => {
    if (!source || source.isIncome !== true || !(lunchMoneyDebitAmount(source.amount) < 0)
        || !parseIsoDate(source.date) || source.date < window.startDate || source.date > window.endDate) return false;
    const mapping = mappingFor(input.accountMap, source.providerAccountId);
    return !!mapping && (mapping.atlasRole === EXTERNAL_LIVE_ROLE || !!mappingExternalId(mapping));
  }) : [];
  const diagnosticBrackets = new Map();
  function diagnosticCandidate(credit) {
    if (!diagnostic || !credit || !parseIsoDate(credit.date)
        || credit.date < window.startDate || credit.date > window.endDate
        || !(lunchMoneyDebitAmount(credit.amount) < 0) || !transactionIsTransfer(credit)) return undefined;
    const mapping = mappingFor(input.accountMap, credit.providerAccountId);
    if (!mapping || mapping.atlasRole !== 'household-cash'
        || !mapping.canonical || mapping.canonical.id !== 'chequing-a') return undefined;
    const sources = new Map(), associations = new Map();
    for (const source of diagnosticSources) {
      if (source.date > credit.date) continue;
      const key = source.date + '@' + credit.date;
      if (!diagnosticBrackets.has(key)) diagnosticBrackets.set(key,
        scheduledEventsOnRange(input.plan, source.date, credit.date)
          .filter(event => event.kind === 'income' && eligibleIds.has(event.id)));
      const occurrences = diagnosticBrackets.get(key);
      if (occurrences.length !== 1) continue;
      const occurrence = occurrences[0];
      const recorder = diagnostic.forDate(source.date)?.forOccurrence(occurrence.id, occurrence.date);
      if (!recorder) continue;
      sources.set(source, recorder);
      associations.set(occurrence.id + '@' + occurrence.date, occurrence);
    }
    if (associations.size !== 1) return undefined;
    const occurrence = associations.values().next().value;
    return { attempt: diagnostic.forDate(credit.date)?.forOccurrence(occurrence.id, occurrence.date), sources };
  }
  for (const credit of input.transactions || []) {
    const candidate = diagnosticCandidate(credit);
    const attempt = candidate && candidate.attempt;
    const posted = !!nativePosted(credit);
    for (const rule of salaryRules) attempt?.record(rule.eventId, 'nativePostedCad', posted,
      posted ? undefined : 'CREDIT_UNQUALIFIED');
    if (!posted || !(lunchMoneyDebitAmount(credit.amount) < 0)) continue;
    const mapping = mappingFor(input.accountMap, credit.providerAccountId);
    const householdCredit = !!mapping && mapping.atlasRole === 'household-cash'
      && !!mapping.canonical && mapping.canonical.id === 'chequing-a';
    for (const rule of salaryRules) attempt?.record(rule.eventId, 'householdCredit', householdCredit);
    if (!householdCredit) continue;
    for (const rule of salaryRules) {
      const identityMatches = ruleMatchesTransactionIdentity(credit, rule);
      attempt?.record(rule.eventId, 'transferIdentity', !!identityMatches);
      if (!identityMatches) continue;
      const counterpart = uniqueTransferCounterpart(credit, rule, input, credit.amount, attempt);
      const counterpartPosted = !!nativePosted(counterpart);
      attempt?.record(rule.eventId, 'nativePostedCad', counterpartPosted,
        counterpart && !counterpartPosted ? 'CREDIT_UNQUALIFIED' : undefined);
      if (!counterpartPosted) continue;
      const sources = [];
      for (const source of input.transactions || []) {
        const sourceAttempt = candidate && candidate.sources.get(source);
        const sourcePosted = !!nativePosted(source);
        sourceAttempt?.record(rule.eventId, 'nativePostedCad', sourcePosted,
          sourcePosted ? undefined : 'CREDIT_UNQUALIFIED');
        if (!sourcePosted) continue;
        const sourceIncome = source.isIncome === true && lunchMoneyDebitAmount(source.amount) < 0;
        sourceAttempt?.record(rule.eventId, 'sourceIncome', sourceIncome);
        if (!sourceIncome) continue;
        const sourceTiming = !(source.date > credit.date);
        sourceAttempt?.record(rule.eventId, 'sourceTiming', sourceTiming);
        if (!sourceTiming) continue;
        const amountMatches = amountsMatchExactly(source.amount, credit.amount);
        sourceAttempt?.record(rule.eventId, 'amountGuard', amountMatches,
          amountMatches ? undefined : 'AMOUNT_GUARD_MISMATCH');
        if (!amountMatches) continue;
        const sourceMap = mappingFor(input.accountMap, source.providerAccountId);
        const roleMatches = !!sourceMap && sourceMap.atlasRole === EXTERNAL_LIVE_ROLE;
        sourceAttempt?.record(rule.eventId, 'externalRole', roleMatches,
          roleMatches ? undefined : 'SOURCE_ROLE_MISMATCH');
        if (!roleMatches) continue;
        const externalMatches = mappingExternalId(sourceMap) === ruleCounterpartExternalId(rule);
        sourceAttempt?.record(rule.eventId, 'externalIdentity', externalMatches,
          externalMatches ? undefined : 'EXTERNAL_ID_MISMATCH');
        if (!externalMatches) continue;
        const accountMatches = String(source.providerAccountId) === String(counterpart.providerAccountId);
        sourceAttempt?.record(rule.eventId, 'sourceAccount', accountMatches,
          accountMatches ? undefined : 'SOURCE_ACCOUNT_MISMATCH');
        if (!accountMatches) continue;
        const aliasMatches = payeeMatchesRule(source, { payeePatterns: rule.salaryReceiptPayeePatterns,
          payeeMatchMode: 'exact', payeeExcludePatterns: ['REFUND', 'REVERSAL', 'REIMBURSEMENT'] });
        sourceAttempt?.record(rule.eventId, 'payrollAlias', !!aliasMatches,
          aliasMatches ? undefined : 'PAYROLL_ALIAS_MISMATCH');
        if (!aliasMatches) continue;
        // The nominal date is bracketed by actual receipt and actual transfer.
        // Multiple eligible occurrences cannot borrow the same salary packet.
        const occurrences = scheduledEventsOnRange(input.plan, source.date, credit.date)
          .filter(event => event.kind === 'income' && eligibleIds.has(event.id));
        const occurrenceMatches = occurrences.length === 1 && occurrences[0].id === rule.eventId;
        sourceAttempt?.record(rule.eventId, 'occurrence', occurrenceMatches,
          occurrenceMatches ? undefined : occurrences.length > 1 ? 'OCCURRENCE_AMBIGUOUS' : 'OCCURRENCE_MISSING');
        if (!occurrenceMatches) continue;
        sources.push({ source, occurrence: occurrences[0] });
      }
      attempt?.record(rule.eventId, 'payrollReceipt', sources.length === 1,
        sources.length === 1 ? undefined : sources.length ? 'RECEIPT_AMBIGUOUS' : 'RECEIPT_MISSING');
      if (sources.length !== 1) continue;
      const { source, occurrence } = sources[0];
      hits.push({ id: rule.eventId, date: occurrence.date, postingDate: credit.date,
        postingDateRelation: 'salary-receipt-to-paired-transfer', direction: 'credit',
        providerTransactionId: credit.providerTransactionId,
        providerTransactionIds: [credit.providerTransactionId, counterpart.providerTransactionId, source.providerTransactionId],
        providerAccountId: credit.providerAccountId, payee: credit.payee,
        identity: 'employer-payroll+external-account+paired-transfer+occurrence',
        amountNotUsed: false, observedAmount: lunchMoneyDebitAmount(source.amount),
        atlasAccountId: 'chequing-a', settlesWhen: 'salary-receipt-and-paired-transfer' });
    }
  }
  return hits;
}

return {
  earlyPayrollNoteDate,
  explicitPayrollReceipt,
  nearPaydayRule,
  nearPaydaySalaryCandidates,
  nearPaydaySalaryHits,
  salaryDescriptionEligible,
  salaryReceiptTransferHits,
  salarySourceReceipts,
};
};
