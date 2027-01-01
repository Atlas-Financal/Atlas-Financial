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

// The wait for the second pay: business days between its payday and a deposit, January 1 being none (owner, 2026-12-24).
// Forecast counts the same days when it lets the plan go.
function payWaitDays(left, right) {
  return left <= right ? Forecast.businessDaysAfter(left, right, true) : Forecast.businessDaysAfter(right, left, true);
}

// How the second pay is read from the ledger. This one function is the whole reading rule; its callers only pass results on.
// Proven payer money is a deposit into Bills that carries the payer's own name (salaryPayee), or a transfer from the rule's
// salary source account that matches, to the cent, a deposit there with that name on or before its date and shares one bank
// reference with the debit that left there. Each source deposit proves one transfer at most.
// 1. The owner's rule (#821 6967081727), whoever paid: one deposit within amountToleranceDollars of the plan and the rule's
//    business days is the pay. Two such deposits, or one that fits two paydays, settle nothing.
// 2. Added on 2026-12-21: a proven deposit further from the plan than that is the pay too, at whatever amount it really was,
//    when it is the only one and strictly between half and twice the plan.
// 3. Where a proven deposit is off plan, every other proven one is money received too: each counts once, and only the rest of
//    the plan stays planned. Set REST_STAYS_PLANNED to false to plan nothing more once any proven deposit has landed.
// 4. Added on 2026-12-22: a deposit still at the source counts at the amount deposited when it is the payday's only one there and
//    the bank's own text says it is pay (bankSaysPay), within the bounds of 2. Taken back by the payer, it is no pay, on plan or off.
// 5. Added on 2026-12-22 (D175): such a deposit in its payday's own period keeps that period, also when it is moved to Bills in a later one,
//    and also when the read no longer reaches back to the deposit.
// Any other pay counts in the pay period it lands in. Only a pay that lands in its payday's own period is linked to that payday
// (hits); every other deposit above is returned in `landed`, with the payday it uses up. Where two rows could be the same
// money in two different periods, neither is proven, and it is left as an unproven credit.
// 6. Added on 2026-12-27 (#2509, tech lead's ruling of 2026-12-23, 8019363974; the days are the owner's, #821 8046269845): a proven deposit inside the wait, the rule's business
//    days with January 1 as none, counts in its payday's period on whichever side of a period edge it lands. This wins over "the period
//    it lands in" above.
// 7. Same day (the tenth is the tech lead's, 8049339956; waiting for the rest is the owner's): inside the wait a proven deposit more than a tenth under the plan is a first part, and the rest of the plan stays planned
//    until the parts reach it. After the wait Forecast plans no rest any more, and what has come is what counts.
// 8. Same day, owner: pay that lands after the wait counts once, where it lands.
// 9. The owner's rule in 1 stands (tech lead, 2026-12-27): one amount within its dollars and days is the pay whoever sent it, and it counts
//    with its planned payday too. The payer's own deposit beats a stranger's. Further off plan, half to twice, an unknown sender proves
//    nothing: the plan stands while the wait runs, and after it the amount counts nowhere and holds no close (owner, 2026-12-24, no. 4).
// 10. Added on 2026-12-27 (#2621, 8129374657): a payday not settled in Bills or in the pay account also takes what its payer put straight
//     into another account of the household, by name. It counts with that payday, never beside a plan that still holds it, and links nothing.
// 11. Added on 2026-12-27 (owner, 2026-11-18, #821 6967081727: "Reimbursements, coaching, card refunds and pending rows never qualify"):
//     a deposit the bank says is the employer's but not its pay (bankSaysPay false, an expense repaid) is never the pay, at any amount or
//     date. It is marked so, and Forecast counts it as the other income it is, in the period it lands, without holding it for a payday.
const PAYER_AMOUNT_FLOOR = 0.5;
const PAYER_AMOUNT_CEILING = 2;
const WHOLE_PAY_SHARE = 0.9;
const REST_STAYS_PLANNED = true;
function readSecondPay(input, rules) {
  const read = { hits: [], landed: new Map(), receipts: [] };
  const bills = nearPaydaySalaryCandidates(input, rules), others = nearPaydaySalaryCandidates(input, rules, false, true);
  const repaid = row => bankSaysPay(row.tx, row.rule) === false;
  for (const row of bills.concat(others).filter(repaid)) read.landed.set(row.tx, { repaid: true });
  const inBills = bills.filter(row => !repaid(row));
  const atSource = nearPaydaySalaryCandidates(input, rules, true);
  const elsewhere = others.filter(row => !repaid(row) && salaryPayee(row.tx, row.rule));
  const rows = inBills.concat(atSource, elsewhere);
  if (!rows.length) return read;
  const idCount = new Map();
  for (const tx of input.transactions) {
    const id = String(tx?.providerTransactionId);
    if (tx && hasPostedReceipt(tx)) idCount.set(id, (idCount.get(id) || 0) + 1);
  }
  const period = date => Forecast.spendingCycle(input.plan, date)?.start;
  const paydays = [];
  for (const rule of new Set(rows.map(row => row.rule))) {
    // Read from the income's own schedule: every payday within reach, and the ones before and after it, up to a month away (rule 8).
    const reach = rule.postingBusinessDays + 2 * Math.ceil((rule.postingBusinessDays + 1) / 5) + 32;
    const dates = rows.filter(row => row.rule === rule).map(row => row.tx.date).sort();
    for (const event of scheduledEventsOnRange(input.plan, Forecast.addDays(dates[0], -reach), Forecast.addDays(dates[dates.length - 1], reach))) {
      if (event && event.id === rule.eventId && event.kind === 'income' && event.amount > 0
        && scheduledOccurrence(input.plan, rule.eventId, event.date).length === 1) paydays.push({ rule, event });
    }
  }
  const inReach = (row, payday) => payWaitDays(row.tx.date, payday.event.date) <= payday.rule.postingBusinessDays;
  const near = (row, payday) => row.rule === payday.rule && inReach(row, payday);
  const onPlan = (row, { rule, event }) => Math.abs(Math.abs(row.amount) - Math.abs(Number(event.amount)))
    <= rule.amountToleranceDollars + IDENTITY_AMOUNT_EPSILON;
  // A deposit that fits two paydays proves neither, and neither does one with an equal deposit from someone else beside it.
  const onlyPayday = (row, payday) => near(row, payday) && !paydays.some(other => other !== payday && inReach(row, other));
  const alone = ({ tx, rule }) => !input.transactions.some(other => other && other !== tx && hasPostedReceipt(other)
    && String(other.providerAccountId) === String(tx.providerAccountId) && lunchMoneyDebitAmount(other.amount) < 0
    && amountsMatchExactly(other.amount, tx.amount) && !salaryPayee(other, rule)
    && businessDaysApart(other.date, tx.date) <= rule.postingBusinessDays);
  const total = list => list.reduce((sum, row) => sum + Math.abs(row.amount), 0);
  // The deposits at the source that no equal, later deposit in Bills stands for.
  const uncarried = (deposits, arrived) => {
    const left = arrived.slice();
    return deposits.filter(row => {
      const same = left.findIndex(other => other.tx.date >= row.tx.date && amountsMatchExactly(other.amount, row.amount));
      return same < 0 || !left.splice(same, 1);
    });
  };
  // One receipt for a payday's deposits at the source, dated by the last of them.
  const sourceReceipt = (list, event) => ({ ...secondPayHit(list.reduce((left, row) => (row.tx.date > left.tx.date ? row : left)), event),
    observedAmount: -Math.round(total(list) * 100) / 100,
    sourceParts: list.map(row => ({ amount: Math.abs(row.amount), date: row.tx.date, listedAt: row.tx.createdAt })) });
  const payProvenAtSource = (row, payday) => wholeDeposit(row.tx, payday) && bankSaysPay(row.tx, row.rule) === true
    && idCount.get(String(row.tx.providerTransactionId)) === 1 && !reversed(row);
  // Taken back: the same amount out of the same account later, by the payer or named a refund or reversal. A move is neither.
  const reversed = ({ tx, amount, rule }) => input.transactions.some(other => other && hasPostedReceipt(other) && other.date >= tx.date
    && String(other.providerAccountId) === String(tx.providerAccountId) && lunchMoneyDebitAmount(other.amount) > 0
    && amountsMatchExactly(other.amount, amount) && (bankSaysPay(other, rule) !== undefined || !salaryDescriptionEligible(other)));
  // The read starts at a period's first day and drops what came before. A move out of the pay account for a payday before
  // it, with no pay in that account since the read began, carries a deposit from before it: the older period had it.
  const dayBefore = Forecast.addDays(input.transactionWindow.startDate, -1);
  const depositedBeforeRead = ({ tx, amount, fromSalarySource, rule }, { event }) => {
    if (!fromSalarySource || period(event.date) !== period(dayBefore) || period(dayBefore) === period(tx.date)) return false;
    const paidIn = input.transactions.filter(other => other && other.date <= tx.date && lunchMoneyDebitAmount(other.amount) < 0
      && mappingExternalId(mappingFor(input.accountMap, other.providerAccountId)) === ruleCounterpartExternalId(rule));
    return !paidIn.some(other => amountsMatchExactly(other.amount, amount) || bankSaysPay(other, rule) || salaryPayee(other, rule));
  };
  const presumed = new Set(); // read as the pay by amount and day alone
  const provenByPayday = new Map(paydays.map(payday => {
    const whole = row => onlyPayday(row, payday) && wholeDeposit(row.tx, payday.event.date)
      && idCount.get(String(row.tx.providerTransactionId)) === 1;
    const byDate = (left, right) => left.tx.date.localeCompare(right.tx.date);
    const open = atSource.filter(row => whole(row) && alone(row)).sort(byDate);
    const take = row => {
      const index = open.findIndex(deposit => deposit.tx.date <= row.tx.date && amountsMatchExactly(deposit.amount, row.amount));
      return index >= 0 && open.splice(index, 1).length === 1;
    };
    const bills = inBills.filter(whole).sort(byDate);
    const proven = bills.filter(row => salaryPayee(row.tx, row.rule));
    proven.forEach(take);
    const moves = bills.filter(row => row.sharedReference && !proven.includes(row)
      && open.some(deposit => deposit.tx.date <= row.tx.date && amountsMatchExactly(deposit.amount, row.amount)));
    for (const amount of new Set(moves.map(row => row.amount))) {
      const same = moves.filter(row => row.amount === amount), carried = same.filter(take);
      if (carried.length === same.length || new Set(same.map(row => period(row.tx.date))).size === 1) proven.push(...carried);
    }
    const enough = Math.abs(Number(payday.event.amount)) * WHOLE_PAY_SHARE - IDENTITY_AMOUNT_EPSILON;
    const settled = inBills.filter(row => near(row, payday) && onPlan(row, payday)).concat(proven, atSource.filter(row => near(row, payday)))
      .some(row => onPlan(row, payday) || Math.abs(row.amount) >= enough);
    const beside = settled ? [] : elsewhere.filter(whole);
    if (beside.length) return [payday, proven.concat(beside)];
    // One deposit on plan follows the owner's near-amount rule. Several from the payer are all money received.
    return [payday, proven.length > 1 || proven.some(row => !onPlan(row, payday)) ? proven : []];
  }));
  const provenTx = new Set([...provenByPayday.values()].flat().map(row => row.tx));
  for (const [payday, proven] of provenByPayday) {
    const { rule, event } = payday, planned = Math.abs(Number(event.amount));
    const waitOpen = payWaitDays(event.date, input.asOf) <= rule.postingBusinessDays;
    const settles = amount => amount >= planned * WHOLE_PAY_SHARE - IDENTITY_AMOUNT_EPSILON;
    const onePay = row => onPlan(row, payday) || (Math.abs(row.amount) > planned * PAYER_AMOUNT_FLOOR
      && (!waitOpen || settles(Math.abs(row.amount))) && Math.abs(row.amount) < planned * PAYER_AMOUNT_CEILING);
    // Known at the source: on plan as before. Off plan, the amount deposited replaces the plan's when it is the
    // payday's only deposit and the bank's own text says it is pay.
    const waiting = atSource.filter(row => near(row, payday)), expected = waiting.filter(row => onPlan(row, payday) && !reversed(row));
    const paid = waiting.filter(row => onlyPayday(row, payday) && payProvenAtSource(row, event.date));
    const known = expected.length || waiting.length !== 1 ? expected : paid.filter(onePay);
    // First parts: more than one deposit, each at the source more than a tenth under the plan. The ones not yet in Bills count at the
    // source once all together reach the plan. Before that the plan holds them. After the wait every proven deposit counts there.
    const parts = !waitOpen && known.length !== 1 || waiting.length + proven.length > 1 && paid.length === waiting.length
      && !waiting.some(row => settles(Math.abs(row.amount))) ? paid : [];
    const stillThere = uncarried(parts, proven.filter(row => !elsewhere.includes(row))), reached = total(proven) + total(stillThere) >= planned - IDENTITY_AMOUNT_EPSILON;
    const whole = row => proven.length === 1 && !elsewhere.includes(row) && onePay(row) && (settles(Math.abs(row.amount)) || !stillThere.length);
    const nearPlan = inBills.filter(row => near(row, payday) && !provenTx.has(row.tx) && onPlan(row, payday));
    const fits = proven.length ? proven.filter(whole) : nearPlan.some(row => row.salaryEvidence) ? nearPlan.filter(row => row.salaryEvidence) : nearPlan;
    const fitsAnother = row => paydays.some(other => other !== payday && inReach(row, other) && onPlan(row, other));
    const pay = fits.length === 1 && idCount.get(String(fits[0].tx.providerTransactionId)) === 1 && !fitsAnother(fits[0]) ? fits[0] : null;
    // Rules 5 and 6: the deposit at the source keeps its payday's own period, and so do parts moved on together. The same amount that
    // reaches Bills in another period, not deposited there by the payer, is the same money and counts nothing there.
    const before = parts.length ? parts : known.length === 1 ? known : [];
    // Moved on before its payday, it is in Bills already: there it is marked itself (landed, below), so no close adds it to that cash.
    const movedOn = !!pay && !(pay.payerNamed && !pay.fromSalarySource) && before.length > 0
      && before.every(row => row.tx.date <= pay.tx.date) && amountsMatchExactly(total(before), Math.abs(pay.amount));
    if (movedOn && pay.tx.date > event.date && period(pay.tx.date) !== period(event.date)) {
      read.receipts.push(sourceReceipt(before, event)); continue;
    }
    if (pay && depositedBeforeRead(pay, payday)) { read.receipts.push({ ...secondPayHit(pay, event), postingDate: dayBefore }); continue; }
    if (pay && period(pay.tx.date) !== period(event.date)) read.landed.set(pay.tx, { event, whole: true, covered: true, atPayday: true, lateListingPayerProved: lateListingPayerProved(pay) });
    else for (const row of fits) read.hits.push(secondPayHit(row, event));
    if (pay && !pay.salaryEvidence) presumed.add(pay.tx);
    // Nobody has paid this payday: after the wait what could be its pay counts nowhere until its sender is proven.
    const looksLikePay = row => near(row, payday) && !row.salaryEvidence && onePay(row);
    if (!waitOpen && !proven.length && !fits.length && !known.length && !paid.length) for (const row of inBills.filter(looksLikePay)) {
      if (!read.landed.has(row.tx)) read.landed.set(row.tx, { event, whole: true, covered: false, unproven: true });
    }
    const covered = !REST_STAYS_PLANNED || total(proven) >= planned - IDENTITY_AMOUNT_EPSILON
      || proven.length === 1 && !stillThere.length && settles(total(proven));
    if (!fits.length) for (const row of proven) read.landed.set(row.tx, { event, whole: false, covered, atPayday: true, lateListingPayerProved: lateListingPayerProved(row) });
    // Known at the source and not proven in Bills: income only. A later move into Bills that proves nothing changes nothing:
    // the deposit at the source still stands. One already carried into Bills is never read again here.
    const source = expected.length || (!proven.length && !fits.length) ? known : [];
    if (stillThere.length && !fits.length && (reached || !waitOpen)) read.receipts.push(sourceReceipt(stillThere, event));
    else if (source.length === 1 && ![...read.landed.values()].some(row => row.event === event)
      && (!proven.length || amountsMatchExactly(proven[0].amount, source[0].amount))) read.receipts.push(secondPayHit(source[0], event));
  }
  readLatePay();
  return read;

  // Rule 8. Pay is late when it lands after a payday's wait, before any other payday's reach, and nearer to that payday than to the next.
  function readLatePay() {
    const dates = [...new Set(paydays.map(payday => payday.event.date))].sort();
    const latePayday = row => {
      const before = dates.filter(date => date < row.tx.date).pop(), next = dates.find(date => date >= row.tx.date);
      const payday = paydays.find(item => item.rule === row.rule && item.event.date === before);
      return payday && !paydays.some(item => inReach(row, item))
        && (!next || Forecast.diffDays(before, row.tx.date) < Forecast.diffDays(row.tx.date, next)) ? payday : null;
    };
    const once = row => idCount.get(String(row.tx.providerTransactionId)) === 1;
    const inBillsLate = inBills.filter(row => !row.fromSalarySource && salaryPayee(row.tx, row.rule) && latePayday(row)
      && wholeDeposit(row.tx, latePayday(row).event.date) && once(row));
    const late = uncarried(atSource.filter(row => latePayday(row) && payProvenAtSource(row, latePayday(row).event.date)), inBillsLate);
    // A payday that has its pay from the payer: another of more than half a pay may be the next one early, and is left out as before.
    const presumedIds = new Set([...presumed].map(tx => String(tx.providerTransactionId)));
    const extra = row => {
      const { event } = latePayday(row), planned = Math.abs(Number(event.amount)), sum = list => list.reduce((left, amount) => left + Math.abs(amount), 0);
      const has = sum(read.hits.concat(read.receipts).filter(hit => hit.id === event.id && hit.date === event.date && !presumedIds.has(String(hit.providerTransactionId))).map(hit => hit.observedAmount))
        + sum([...read.landed].filter(([tx, mark]) => mark.event === event && !mark.unproven && !presumed.has(tx)).map(([tx]) => lunchMoneyDebitAmount(tx.amount)));
      return has >= planned * WHOLE_PAY_SHARE - IDENTITY_AMOUNT_EPSILON && Math.abs(row.amount) > planned * PAYER_AMOUNT_FLOOR;
    };
    const counted = inBillsLate.filter(row => !extra(row)), byDay = new Map();
    for (const row of late.filter(row => !extra(row))) {
      const day = row.rule.eventId + '@' + row.tx.date;
      byDay.set(day, (byDay.get(day) || []).concat(row));
    }
    for (const row of counted) read.landed.set(row.tx, { event: latePayday(row).event, whole: false, covered: false, atPayday: false });
    // At the source: received under the day it landed.
    for (const rows of byDay.values()) read.receipts.push(sourceReceipt(rows, { ...latePayday(rows[0]).event, date: rows[0].tx.date }));
  }
}

// A lone plausible amount can still identify an ordinary payday under its existing rule. Releasing it
// after the archive cutoff takes a positive bank-payer identity or a referenced move from the mapped pay source.
function lateListingPayerProved(row) {
  return (row.tx.isIncome === true && bankSaysPay(row.tx, row.rule) === true)
    || (row.fromSalarySource === true && row.sharedReference === true);
}
function secondPayHit(row, event) {
  const { tx, amount, rule, mapping } = row;
  return {
    ...(lateListingPayerProved(row) ? { lateListingPayerProved: true } : {}),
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
  };
}

// The payer's name on a deposit: exactly one of the rule's salary names.
function salaryPayee(tx, rule) {
  return Array.isArray(rule.salaryReceiptPayeePatterns) && rule.salaryReceiptPayeePatterns.length > 0
    && payeeMatchesRule(tx, { payeePatterns: rule.salaryReceiptPayeePatterns, payeeMatchMode: 'exact',
      payeeExcludePatterns: ['REFUND', 'REVERSAL', 'REIMBURSEMENT'] });
}

// The bank's own text on a deposit against the rule's salary names, each the employer and then the bank's word for pay: true is
// the pay, false is the same employer with another word (an expense repayment), undefined is no text or an unclear one. The name
// shown in the ledger can be edited, so it is read only on a row that has no field for the bank's text.
function bankSaysPay(tx, rule) {
  const plain = text => String(text || '').trim().toLowerCase().replace(/\s+/g, ' ').replace(/ \d+$/, '');
  const text = plain(tx.originalName === undefined ? tx.payee : tx.originalName);
  const names = (Array.isArray(rule.salaryReceiptPayeePatterns) ? rule.salaryReceiptPayeePatterns : []).map(plain).filter(Boolean);
  if (names.includes(text)) return true;
  return names.some(name => name.includes(' ') && text.startsWith(name.slice(0, name.lastIndexOf(' ') + 1))) ? false : undefined;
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
// The returned list also carries `landed`: the deposits readSecondPay counts by themselves, as the marks Forecast reads on the
// transaction: which income, which payday's plan it uses up, whether it counts in that payday's period (or where it landed), whether
// it is that payday's whole pay, and whether nothing of the plan is left. An expense repaid by the employer carries one word of its own.
function nearPaydaySalaryHits(input, rules) {
  const { hits, landed } = readSecondPay(input, rules);
  return Object.assign(hits, { landed: new Map([...landed].map(([tx, { event, whole, covered, atPayday, unproven, repaid, lateListingPayerProved }]) => [tx, repaid ? { repaidByEmployer: true } :
    { salaryDepositStream: event.id, salaryDepositPayday: event.date,
      ...(lateListingPayerProved ? { lateListingPayerProved: true } : {}),
      ...(unproven ? { salaryDepositUnproven: true, unprovenSecondPay: true } : {}), ...(atPayday ? { salaryDepositAtPayday: true } : {}), ...(whole ? { salaryDepositWhole: true } : {}), ...(covered ? { salaryDepositCovered: true } : {}) }])) });
}

function salaryDescriptionEligible(tx) {
  const fields = identityPayeeFields(tx).concat(identityOriginalNameFields(tx),
    [tx.categoryLabel, tx.notes], (Array.isArray(tx.tags) ? tx.tags : []).map(tag => tag && typeof tag === 'object' ? tag.name : tag));
  return !(tx.isIncome === true && !NEAR_PAYDAY_SALARY_CATEGORY.test(String(tx.categoryLabel || '')))
    && !fields.some(text => typeof text === 'string' && NEAR_PAYDAY_EXCLUDED_WORDS.some(word => word.test(text)));
}

// The posted debits of one amount on another account than the credit's, within so many business days of it, in row order.
// The rows are read once and kept by the cent. amountsMatchExactly still decides: it allows half a cent, so two equal amounts
// can round to neighbouring cents, and those are asked too.
function equalDebitLookup(transactions, posted) {
  let byCents = null;
  const calendarDays = new Map();
  const calendarDay = date => {
    if (calendarDays.has(date)) return calendarDays.get(date);
    let day = NaN;
    // Forecast's Date.UTC treats years 00 through 99 as 1900 through 1999.
    if (typeof date === 'string' && /^(?!00)\d{4}-\d{2}-\d{2}$/.test(date)) {
      const time = Date.parse(date + 'T00:00:00Z');
      if (Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === date) day = time / 86400000;
    }
    calendarDays.set(date, day);
    return day;
  };
  const read = () => {
    byCents = new Map();
    (transactions || []).forEach((row, index) => {
      const debit = posted(row) ? lunchMoneyDebitAmount(row.amount) : null;
      if (!(debit > 0)) return;
      const cents = Math.round(debit * 100);
      if (!byCents.has(cents)) byCents.set(cents, []);
      byCents.get(cents).push({ row, index, debit });
    });
  };
  return (tx, amount, days) => {
    if (!byCents) read();
    const wanted = Math.abs(amount), cents = Math.round(wanted * 100);
    // The interval excludes the first date. Every full week contains five weekdays;
    // the remaining interval can have at most two weekend days (even for zero weekdays).
    // Only reject if the exact counter would reach the bound before its 62-day cap.
    const maxSpan = Number.isSafeInteger(days) && days >= 0 ? days + 2 * (Math.floor(days / 5) + 1) : Infinity;
    let creditDay;
    return [...new Set([cents - 1, cents, cents + 1])].flatMap(key => byCents.get(key) || [])
      .filter(({ row, debit }) => row !== tx && String(row.providerAccountId) !== String(tx.providerAccountId)
        && amountsMatchExactly(debit, wanted)
        // Invalid or missing dates fall through to the original counter.
        && !(maxSpan < 62 && Math.abs(calendarDay(row.date) - (creditDay ??= calendarDay(tx.date))) > maxSpan)
        && businessDaysApart(row.date, tx.date) <= days)
      .sort((left, right) => left.index - right.index).map(({ row }) => row);
  };
}

// Every posted credit that could be her pay under a near-amount-and-payday rule, before timing and amount: each
// exclusion nearPaydaySalaryHits applies (posted native CAD money in on the rule's account; no refund, reversal,
// reimbursement, coaching or business mark; no non-salary income category; no other credit rule's identity; no
// internal household move; a transfer only from the rule's salary source). One home for those exclusions: the
// matcher adds the owner's window, and the early plain-credit hold (futureIncomeUncertainty) reads the same pairs.
// `elsewhere` reads the same credits on the household's other own accounts instead.
function nearPaydaySalaryCandidates(input, rules, sourceOnly = false, elsewhere = false) {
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
  const equalDebitsNear = equalDebitLookup(input.transactions, posted);
  // An internal household move: an equal debit on another household account within the window, the same day or
  // posted days apart (#1294 review).
  const internalMove = (tx, amount, days) => equalDebitsNear(tx, amount, days)
    .some(other => householdRole(mappingFor(mapDoc, other.providerAccountId)));
  // A credit Lunch Money marks as a transfer (excluded from totals, or a transfer category) is her pay only when its
  // counterpart is the rule's own salary source account (TENNIS INCOME, the owner-confirmed path): an equal debit there
  // within the window. Any other transfer is not her pay (#1294 review).
  const debitsAtSalarySource = (tx, amount, days, rule) => {
    const source = ruleCounterpartExternalId(rule);
    return !source ? [] : equalDebitsNear(tx, amount, days).filter(other => {
      const mapping = mappingFor(mapDoc, other.providerAccountId);
      return !!mapping && mapping.atlasRole === EXTERNAL_LIVE_ROLE && mappingExternalId(mapping) === source;
    });
  };
  const transferFromSalarySource = (...move) => debitsAtSalarySource(...move).length > 0;
  // The reference the bank prints on both sides of one move: "TO" on the debit, "FR" on the credit.
  const reference = (tx, direction) => {
    const flags = Forecast.classifyCurrentPeriodTransaction.derivedFlags({ payee: tx.payee, originalName: tx.originalName });
    return flags.tfrDirection === direction ? flags.tfrReference : null;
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
    } else if (!mapping?.canonical || !(elsewhere ? householdRole(mapping) : mapping.atlasRole === 'household-cash')) continue;
    if (!salaryDescriptionEligible(tx)) continue;
    if (others.some(rule => ruleMatchesTransactionIdentity(tx, rule))) continue;
    for (const rule of near) {
      if (sourceOnly) {
        if (ruleCounterpartExternalId(rule) !== mappingExternalId(mapping)) continue;
      } else if ((mapping.canonical.id === rule.atlasAccountId) === elsewhere) continue;
      if (internalMove(tx, amount, rule.postingBusinessDays)) continue;
      if (transactionIsTransfer(tx) && !transferFromSalarySource(tx, amount, rule.postingBusinessDays, rule)) continue;
      if (rulePayeeExcludePatterns(rule).some(pattern => anyIdentityFieldMatches(identityPayeeFields(tx), pattern)
        || anyIdentityFieldMatches(identityOriginalNameFields(tx), pattern))) continue;
      // Positive sign of salary, beyond passing the exclusions (#1334 review, lead rulings): a TENNIS INCOME transfer
      // leg, or a payee matching the rule's salary aliases. A category is never enough: the household files non-pay
      // credits under a generic income category.
      const fromSalarySource = !sourceOnly && transferFromSalarySource(tx, amount, rule.postingBusinessDays, rule);
      const received = fromSalarySource && reference(tx, 'FR');
      const sharedReference = !!received && debitsAtSalarySource(tx, amount, rule.postingBusinessDays, rule).some(other => reference(other, 'TO') === received);
      // At the source the bank's text decides: another word from the same employer is no pay and no second candidate either.
      const bank = sourceOnly ? bankSaysPay(tx, rule) : undefined;
      const payerNamed = bank ?? salaryPayee(tx, rule), salaryEvidence = fromSalarySource || payerNamed;
      if (!sourceOnly || salaryEvidence) candidates.push({ tx, amount, rule, mapping, salaryEvidence, fromSalarySource, sharedReference, payerNamed });
    }
  }
  return candidates;
}

// These receipts prove income only. Represented events continue to require a deposit into the destination.
function salarySourceReceipts(input, rules) {
  const window = input.transactionWindow;
  if (!input.accountMap || !parseIsoDate(input.asOf) || window?.hasMore || window?.truncated) return {};
  const hits = readSecondPay(input, rules).receipts;
  const receipts = {};
  for (const hit of hits) {
    const id = String(hit.providerTransactionId);
    const sameReceipt = hits.filter(other => String(other.providerTransactionId) === id);
    const sameOccurrence = hits.filter(other => other.id === hit.id && other.date === hit.date);
    const rawRows = input.transactions.filter(tx => tx?.providerTransactionId != null && String(tx.providerTransactionId) === id);
    if (sameReceipt.length !== 1 || sameOccurrence.length !== 1 || rawRows.length !== 1) continue;
    // Use the payer's own qualified receipt pieces, never a later move assumed to carry a deposit before the read.
    const parts = hit.sourceParts || (rawRows[0].date === hit.postingDate ? [{ amount: -hit.observedAmount, date: rawRows[0].date, listedAt: rawRows[0].createdAt }] : []);
    const end = Forecast.spendingCycle(input.plan, hit.date)?.end;
    const lateListedParts = parts.filter(part => end && typeof part.listedAt === 'string' && Number.isFinite(Date.parse(part.listedAt))
      && Forecast.financialDate(part.listedAt) > end && Forecast.financialDate(part.listedAt) >= part.date
      && Number.isFinite(part.amount) && part.amount > 0).map(({ amount, listedAt }) => ({ amount, listedAt }));
    receipts[hit.id + '@' + hit.date] = { actual: hit.observedAmount, postedOn: hit.postingDate,
      ...(lateListedParts.length && Math.round(lateListedParts.reduce((sum, part) => sum + part.amount, 0) * 100) <= Math.round(-hit.observedAmount * 100) ? { lateListedParts } : {}) };
  }
  return receipts;
}

// Owner, 2027-01-01: money from an account outside the household (the earner's own) that the ledger files under an income category other
// than pay is Other income where it lands. Proof is the bank's reference on both sides: one debit in the outside account and, on one
// household cash account, receipts that add up to it (several when the ledger split it). A filed amount that could hold the pay itself is
// left a transfer: as large as a pay at the source that no transfer of its own has moved on, or near a payday whose pay this read does
// not show. Returns the filed receipts.
function outsideIncomeMoves(input, rules) {
  const flags = tx => Forecast.classifyCurrentPeriodTransaction.derivedFlags({ originalName: tx.originalName });
  const cents = tx => Math.round(lunchMoneyDebitAmount(tx.amount) * 100), sum = list => list.reduce((total, tx) => total + cents(tx), 0);
  const role = tx => mappingFor(input.accountMap, tx.providerAccountId)?.atlasRole, account = tx => String(tx.providerAccountId);
  const rows = (input.transactions || []).filter(tx => tx && hasPostedReceipt(tx) && parseIsoDate(tx.date) && tx.currency === 'cad'
    && !tx.isGroup && !tx.coverageCurrencyConflict && !tx.pendingPostedAmbiguous);
  const receipt = tx => cents(tx) < 0 && role(tx) === 'household-cash' && flags(tx).bankTfrReceipt === true;
  const filed = tx => tx.isIncome === true && !NEAR_PAYDAY_SALARY_CATEGORY.test(String(tx.categoryLabel || '')) && receipt(tx);
  const pays = (rules || []).filter(rule => Array.isArray(rule?.salaryReceiptPayeePatterns));
  return new Set(rows.filter(filed).filter(tx => {
    const sides = rows.filter(other => businessDaysApart(other.date, tx.date) <= 1 && flags(other).tfrReference === flags(tx).tfrReference);
    const debits = sides.filter(other => cents(other) > 0), credits = sides.filter(other => cents(other) < 0), [debit] = debits;
    if (debits.length !== 1 || role(debit) !== EXTERNAL_LIVE_ROLE || flags(debit).tfrDirection !== 'TO' || sum(sides) !== 0
      || !credits.every(other => receipt(other) && account(other) === account(tx))) return false;
    const amount = -sum(credits.filter(filed)), from = Forecast.addDays(tx.date, -31);
    const deposits = rows.filter(other => cents(other) < 0 && account(other) === account(debit) && other.date >= from && other.date <= tx.date
      && pays.some(rule => salaryPayee(other, rule) || bankSaysPay(other, rule)));
    const movedOn = pay => rows.some(other => cents(other) === cents(pay) && other.date >= pay.date && receipt(other) && !filed(other));
    return !deposits.some(pay => -cents(pay) <= amount && !movedOn(pay)) && !pays.some(rule => {
      const near = (left, right) => payWaitDays(left, right) <= rule.postingBusinessDays;
      return scheduledEventsOnRange(input.plan, from, Forecast.addDays(tx.date, 31)).some(event => event.id === rule.eventId && near(event.date, tx.date)
        && amount >= Math.abs(Number(event.amount)) * WHOLE_PAY_SHARE * 100 && !deposits.some(pay => near(event.date, pay.date)));
    });
  }));
}

// The earner's own account pays the household's line of credit and only the rest of the pay is moved to Bills. The whole pay is
// income already (salarySourceReceipts), so that payment is the household's: it settles the line's minimum and comes off, never one
// without the other. Read only from an exact picture, all of it in one pay period: one posted debit of the pay account and one posted
// receipt on the line for the same cents, close in date, no other row of that amount that could be either side, and at least that
// much of the pay not moved to Bills. Returns the debits' provider ids. Anything else stays as it was.
const LINE_PAIR_DAYS = 3;
function keptBackLinePayments(input, rules, receipts) {
  const window = input.transactionWindow, paid = [];
  if (!input.accountMap || window?.complete !== true || window.hasMore || window.truncated) return paid;
  const accountOf = tx => mappingFor(input.accountMap, tx.providerAccountId), cents = tx => Math.round(lunchMoneyDebitAmount(tx.amount) * 100);
  const rows = (input.transactions || []).filter(tx => tx && parseIsoDate(tx.date) && Number.isFinite(cents(tx)) && cents(tx) !== 0);
  const clean = tx => hasPostedReceipt(tx) && tx.currency === 'cad' && !tx.isGroup && !tx.isLedgerGroup && tx.parentId == null && !tx.splitIdentity
    && !tx.contradictoryEvidence && !tx.pendingPostedAmbiguous && !tx.coverageCurrencyConflict && !tx.currencySettlementUnconfirmed
    && rows.filter(other => String(other.providerTransactionId) === String(tx.providerTransactionId)).length === 1;
  const flags = tx => Forecast.classifyCurrentPeriodTransaction.derivedFlags({ payee: tx.payee, originalName: tx.originalName, notes: tx.notes });
  const near = (left, right) => Math.abs(Forecast.diffDays(left.date, right.date)) <= LINE_PAIR_DAYS;
  for (const rule of (rules || []).filter(nearPaydayRule)) {
    const source = ruleCounterpartExternalId(rule);
    if (!source) continue;
    const inSource = tx => accountOf(tx)?.atlasRole === EXTERNAL_LIVE_ROLE && mappingExternalId(accountOf(tx)) === source;
    const onLine = tx => accountOf(tx)?.atlasRole === 'heloc', inBills = tx => accountOf(tx)?.canonical?.id === rule.atlasAccountId;
    for (const [key, receipt] of Object.entries(receipts || {})) {
      const [id, payday] = key.split('@'), period = Forecast.spendingCycle(input.plan, payday);
      if (id !== rule.eventId || !period) continue;
      const inside = tx => tx.date >= period.start && tx.date <= period.end;
      if (!inside({ date: receipt.postedOn })) continue;
      // What of the pay reached Bills: each credit there with its own equal debit in the pay account.
      const sent = rows.filter(tx => inSource(tx) && clean(tx) && cents(tx) > 0 && tx.date >= receipt.postedOn);
      const moved = rows.filter(tx => inBills(tx) && clean(tx) && cents(tx) < 0 && inside(tx) && sent.some(out => cents(out) === -cents(tx) && near(out, tx)));
      const keptBack = Math.round(-receipt.actual * 100) + moved.reduce((sum, tx) => sum + cents(tx), 0);
      if (!moved.length) continue;
      const debits = rows.filter(tx => inSource(tx) && clean(tx) && cents(tx) > 0 && inside(tx) && rows.some(other => onLine(other) && cents(other) === -cents(tx)));
      const pairs = debits.filter(debit => {
        const same = rows.filter(tx => tx !== debit && Math.abs(cents(tx)) === cents(debit) && near(debit, tx));
        const [other] = same, to = flags(debit), from = other && flags(other);
        // Exactly one other row of this amount near it, and that is the receipt: a return, a second payer or a repayment is doubt.
        return same.length === 1 && onLine(other) && clean(other) && cents(other) < 0 && inside(other)
          && !(to.tfrReference && from.tfrReference && to.tfrReference !== from.tfrReference) && to.tfrDirection !== 'FR' && from.tfrDirection !== 'TO'
          && (to.cardPaymentNoteDestination == null || to.cardPaymentNoteDestination === 'heloc') && input.namesCard(debit) === false // its bank text or name says a card: not the line's
          && !rows.some(tx => tx !== debit && inSource(tx) && inside(tx) && cents(tx) === -cents(debit));
      });
      if (pairs.length === 1 && debits.length === 1 && keptBack >= cents(pairs[0])) paid.push(String(pairs[0].providerTransactionId));
    }
  }
  return [...new Set(paid)];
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
  equalDebitLookup,
  explicitPayrollReceipt,
  nearPaydayRule,
  nearPaydaySalaryCandidates,
  nearPaydaySalaryHits,
  salaryDescriptionEligible,
  salaryReceiptTransferHits,
  salarySourceReceipts,
  keptBackLinePayments,
  outsideIncomeMoves,
};
};
