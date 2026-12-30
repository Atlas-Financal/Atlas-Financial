'use strict';
/* What the cards and the line of credit take off Surplus: one walk, one answer per card and pay period.
   Money that leaves Bills or Weekly for a card lowers Surplus once, in the period it leaves, unless the Budget or Bills already counted what it
   repays. The rule in ten sentences, its arithmetic and its households: test/lib/cards-one-rule. Amounts are whole cents.
   Every card keeps a list of what earlier periods (`old`) and this one (`now`) counted and nobody has repaid. */
(function (root, factory) {
  factory.publicExports = ['cardRuleBooks', 'cardPaymentDoubtOnly'];
  if (typeof module !== 'undefined' && module.exports && typeof require === 'function') module.exports = factory;
  else root.ForecastCardRule = factory;
})(typeof window !== 'undefined' ? window : globalThis, function createForecastCardRule({
  BILLS_ACCOUNT_ID, CardPeriodMovement, DESIGNATED_RESERVE_ID, addDays, billAssignedAmount, calendarBillSections, calendarHouseholdBudget, capitalisingCashMinimumOccurrences, cardPeriodMovements, cardStatementDateForDue,
  cardMoneyCents, cardPaymentNoteEvidence, classifyCurrentPeriodTransaction, currentPeriodActualsPacket, householdCashLocationId, isRevolvingCardAccount, normalizeCategoryLabel, obligationOccurrences, payingSidePayment, recommendationCardAnswers,
  savingsCents, savingsDate, skipSplitParent, spendingCycle, statementPaymentsReflectedThrough, TRANSFER_CATEGORY_LABELS, utilisation,
}) {
  // Four questions that stand open for the owner. Each is answered here and nowhere else (test/lib/cards-one-rule/RULE.md).
  const QUESTIONS = Object.freeze({
    weeklyBeyondComesOff: false,       // 1. preserve incumbent Weekly excess treatment
    namedMinimumRepaysOlder: false,    // 2. explicit minimum purpose precedes other debt
    payDownCardIsLikeAnyCard: true,    // 3. a card being paid down: a payment first repays what was bought on it
    partPaidPlannedMinimumRolls: false, // 4. only part of a planned (not billed) minimum was paid: the rest does not roll over
  });
  // Interest lowers Surplus when it is paid (line of credit, December 30, 2026) or when it is charged (cards, D125; asked, not decided).
  const INTEREST_WHEN_PAID = Object.freeze({ heloc: true, payDown: false, everyday: false });
  const PERIODS_BACK = 6;

  // The walk itself: pure, over events of one kind of evidence. `periods`: oldest first, each { start, end, ended, charges, uncounted, goals, returns,
  // payments, unnamed }; `minimums`: { card, due, close, cents, planned, read }. Answers per period and card.
  function walkCards(periods, minimums, ask = QUESTIONS) {
    const cards = new Map(), book = id => { if (!cards.has(id)) cards.set(id, { old: 0, now: 0, away: 0, goal: 0, expected: 0 }); return cards.get(id); };
    // Several open statements of one minimum do not add up: a new one holds what the older left open, so the largest counts. Two separate rows of the
    // plan are two payments: they do (#2307).
    const open = minimums.map(row => ({ ...row, left: row.cents, purposeAssigned: 0 }));
    // Monthly plan guesses are distinct obligations. Only actual billed
    // statement occurrences may share a recurring family's outstanding amount.
    const groupKey = row => row.planned ? `${row.row}@${row.due}` : row.row;
    const groups = rows => [...new Set(rows.map(groupKey))].map(id => rows.filter(row => groupKey(row) === id));
    const asked = rows => groups(rows).reduce((sum, group) => sum + Math.max(0, ...group.map(row => row.left)), 0);
    return periods.map(period => {
      const out = new Map(), of = id => { if (!out.has(id)) out.set(id, { off: 0, held: 0, paidBack: 0, beyond: 0, beyondCount: 0, dueHere: 0 }); return out.get(id); };
      let unnamed = 0;
      for (const card of cards.values()) { card.old += card.now; card.now = 0; }
      // Before a period still to come, what is open now is paid, and repays what the card is owed first.
      if (period.future) for (const id of new Set(open.map(row => row.card))) {
        const before = open.filter(row => row.card === id && row.due < period.start), card = book(id);
        card.old = Math.max(0, card.old - asked(before));
        for (const row of before) row.left = 0;
      }
      // A charge the Budget or Bills counts stands on the list; one that neither counts comes off here as well.
      for (const row of period.charges) { const card = book(row.card); card.now += row.cents; if (row.uncharged) card.expected += row.cents; }
      for (const row of period.uncounted) { book(row.card).now += row.cents; of(row.card).off += row.cents; }
      // Exact excluded purchases have their own chronological open list.
      // An earlier payment cannot repay them, nor can later external money
      // repay a purchase already covered by household cash.
      const excluded = (period.excluded || []).map(row => ({ ...row, left: row.cents }));
      for (const row of excluded) of(row.card).off += row.cents;
      const takeExcluded = (pay, amount, external = false) => {
        let left = amount;
        for (const row of excluded) if (row.card === pay.card && row.date <= pay.date && (!external || row.proved)) {
          const part = Math.min(left, row.left); row.left -= part; left -= part;
        }
        return amount - left;
      };
      for (const row of period.goals) book(row.card).goal += row.cents;
      const lower = (card, cents) => { let left = cents; for (const key of ['now', 'old']) { const part = Math.min(left, card[key]); card[key] -= part; left -= part; } return cents - left; };
      for (const row of period.returns) {
        if (row.goal) { const card = book(row.card); card.goal = Math.max(0, card.goal - row.cents); continue; }
        const own = lower(book(row.card), row.cents);
        // On another card than the purchase: the credit repays what that card is owed, the purchase's own card stays owed whole.
        if (row.boughtOn && row.boughtOn !== row.card) { const bought = book(row.boughtOn); bought.away += lower(bought, row.cents - own); }
      }
      // Savings buys the goals: its money repays them first, whichever payment left first, and one that names no card may have repaid any of them.
      const goalPart = new Map();
      for (const pay of period.payments) if (pay.savings) for (const card of pay.card ? [book(pay.card)] : cards.values()) {
        const part = Math.min(pay.cents - (goalPart.get(pay) || 0), card.goal);
        card.goal -= part;
        goalPart.set(pay, (goalPart.get(pay) || 0) + part);
      }
      for (const pay of [...period.payments, ...(period.external || [])].sort((a,b) => a.date.localeCompare(b.date) || Number(!!a.external) - Number(!!b.external))) {
        // No minimum, purchase outside this category, Savings or cash
        // benefit from the excess. No external money enters the payer walk.
        if (pay.external) { of(pay.card).off -= takeExcluded(pay, pay.cents, true); continue; }
        let left = pay.cents - (goalPart.get(pay) || 0);
        if (!pay.card) { if (!pay.savings) unnamed += left; continue; }
        const card = book(pay.card), line = of(pay.card);
        if (pay.bounced) { if (!pay.savings) line.off += left; continue; } // the card sent it back and the bank has not returned it: gone, and it paid nothing
        if (!pay.savings) line.paidBack += left;
        // What was sent before a statement closed pays none of its minimum (3.8), nor does what is marked for a later one.
        const may = row => row.card === pay.card && row.left > 0 && !(row.close && pay.date <= row.close) && !(pay.statement && pay.statement >= row.due);
        // A newer statement holds what the older one left open: once it has closed, one payment pays both.
        const owed = open.filter(row => may(row) && row.due <= period.end), due = owed.concat(open.filter(row => may(row) && !row.planned && row.close && row.due > period.end && owed.some(one => !one.planned && one.row === row.row)));
        const named = pay.statement && open.filter(row => row.card === pay.card && row.close === pay.statement);
        const meets = named && (named.length || pay.olderStatement) ? named.filter(row => row.left > 0) : due.length ? due : open.filter(row => may(row) && row.close).slice(0, 1);
        const older = pay.olderStatement && !meets.length; // a newer statement has followed the one it names, and that one's minimum is met
        const take = key => { const part = Math.min(left, card[key]); card[key] -= part; left -= part; return part; };
        const repays = ask.payDownCardIsLikeAnyCard || !pay.payDown;
        const namedFirst = !ask.namedMinimumRepaysOlder && (pay.namesMinimum || !!pay.statement);
        // A minimum actually due in this period is the next purpose after
        // an explicit note. Current purchases can share that period's hold,
        // but an older counted purchase may not swallow its minimum.
        const currentDue = !namedFirst && !pay.savings && meets.some(row => row.due >= period.start && row.due <= period.end);
        // Issuer satisfaction and the payer's explicitly assigned minimum
        // cash are different facts. A generic old-purchase repayment may
        // satisfy a statement without charging its named purpose. A later
        // exact note still assigns that purpose, up to its original amount
        // less cash already allocated to this exact minimum.
        const exactNamed = namedFirst && pay.statement && named.length > 0 && !pay.disputed;
        const purposes = exactNamed ? named : meets;
        const capacity = rows => groups(rows).reduce((sum, group) => sum + Math.max(0, ...group.map(row => row.cents - row.purposeAssigned)), 0);
        let rest = namedFirst ? Math.min(left, exactNamed ? capacity(purposes) : asked(meets)) : 0;
        const assignedNamed = rest;
        left -= rest;
        // A named minimum of this very period and its counted purchases can
        // share that period's deduction (3.8). A named minimum of another
        // period does not spend the current purchases' dollars.
        const samePeriodNamed = namedFirst && purposes.length > 0 && purposes.every(row => row.due >= period.start && row.due <= period.end);
        if (samePeriodNamed && !pay.savings) {
          const overlap = Math.min(rest, card.now);
          card.now -= overlap; rest -= overlap;
        }
        if (!pay.savings) {
          if (!older) { if (repays) { take('now'); left -= takeExcluded(pay, left); } line.off += take('away'); }
          if (currentDue) {
            rest = Math.min(left, Math.max(0, asked(meets) - (pay.cents - left)));
            left -= rest;
          }
          if (repays) take('old');
        }
        if (!namedFirst && !currentDue) {
          rest = Math.min(left, Math.max(0, asked(meets) - (pay.cents - left)));
          left -= rest;
        }
        if (!pay.savings) {
          // A purpose already deducted (or shared with the current paid
          // purchase) may not be assigned again on another exact note.
          let assigned = namedFirst ? assignedNamed : rest;
          for (const group of groups(purposes)) {
            const cap = Math.max(0, ...group.map(row => row.cents - row.purposeAssigned));
            const part = Math.min(cap, assigned);
            for (const row of group) row.purposeAssigned += Math.min(part, row.cents - row.purposeAssigned);
            assigned -= part;
          }
          const before = line.beyond; line.off += rest; if (purposes.some(row => row.due <= period.end)) line.dueHere += rest; else line.beyond += rest; take('goal'); if (!pay.weekly || ask.weeklyBeyondComesOff) { line.off += left; line.beyond += left; } if (line.beyond > before) line.beyondCount += 1;
        }
        // What the issuer had already counted when it read the minimum settles nothing of it.
        let sent = pay.cents - (goalPart.get(pay) || 0); // what repaid a present pays no minimum as well
        for (const group of groups(meets.filter(row => !(row.read && pay.date <= row.read)))) {
          const most = Math.max(0, ...group.map(row => row.left));
          for (const row of group) row.left = Math.max(0, row.left - sent);
          sent = Math.max(0, sent - most);
        }
      }
      for (const row of excluded) book(row.card).now += row.left;
      for (const id of new Set(open.map(row => row.card))) {
        const card = book(id), most = asked(open.filter(row => row.card === id && row.due <= period.end));
        const line = of(id);
        line.open = most;
        // A credit nobody can explain may be a refund: the purchases it could take back do not stand against the minimum, nor does a bill the card has
        // not shown.
        const bought = period.charges.reduce((sum, row) => sum + (row.card === id ? row.cents : 0), 0);
        line.held = period.ended ? 0 : Math.max(0, most - Math.max(0, card.now - card.expected - Math.min(period.unclear?.get(id) || 0, bought)) - (period.covers?.get(id) || 0));
      }
      // What a card is over its limit today has to be paid back as well (OD-033): the larger of that and the minimum, less what was paid already.
      if (!period.ended) for (const [id, cents] of period.over || []) { const line = of(id), card = book(id); line.held = Math.max(line.held, cents - card.old - card.now - line.paidBack); }
      // Save exact occurrence evidence before the approved planned-minimum
      // partial carry rule changes the next period's reserve.
      const minimumFacts = open.filter(row => row.due >= period.start && row.due <= period.end)
        .map(row => ({ card: row.card, obligationId: row.obligationId, due: row.due, scheduled: row.scheduled, cents: row.cents, left: row.left }));
      if (period.ended && !ask.partPaidPlannedMinimumRolls) for (const row of open) if (row.planned && row.left < row.cents && row.due <= period.end) row.left = 0;
      for (const [id, card] of cards) Object.assign(of(id), { owed: card.old + card.now });
      const sum = key => [...out.values()].reduce((total, line) => total + line[key], 0);
      return { start: period.start, end: period.end, ended: period.ended, minimumFacts, crossPeriodReturns: period.crossPeriodReturns || new Set(), paymentCards: new Map(period.payments.map(pay => [pay.id, pay.card])), namedRefs: new Set(period.payments.filter(pay => pay.card && pay.ref).map(pay => pay.ref)), spent: period.spent || [], cards: out, unnamed, off: sum('off') + unnamed, held: sum('held'), dueHere: sum('dueHere') };
    });
  }

  // The events, from what Forecast already identified: the Budget's and Bills' own rows, each payment's proved card, each charge's kind.
  // Within one answer of Forecast a reading is walked once, whatever asks for it.
  const walked = new WeakMap();
  function cardRuleBooks(plan, asOf, debts, opts = {}) {
    const packet = currentPeriodActualsPacket(opts);
    if (!CardPeriodMovement || !packet || !Array.isArray(debts)) return null; // a harness without the Card module
    if (packet.transactionCoverage === 'incomplete') return null; // rows are missing: nothing can be said about what the cards took
    const run = recommendationCardAnswers(), mine = run && walked.get(run) || [];
    const same = mine.find(one => one.packet === packet && one.plan === plan && one.asOf === asOf && one.debts === debts);
    if (same) return same.books;
    const books = readBooks(plan, asOf, debts, opts, packet);
    if (run) walked.set(run, [...mine, { packet, plan, asOf, debts, books }]);
    return books;
  }
  // Doubts that change no figure: which receipt a payment belongs to, or whether the card has shown it. The debit names its card itself, or it
  // comes off whole. Anything else in doubt still holds.
  // Destination uncertainty is about what cash repaid, not just whether
  // an issuer acknowledgment matches. Keep the incumbent close hold.
  const PAYMENT_DOUBTS = new Set(['coverage-payment-pair-ambiguous']);
  const cardPaymentDoubtOnly = (coverage, packet, window, namedRefs) => {
    if (coverage?.status !== 'unavailable' || !Array.isArray(coverage.issues) || !coverage.issues.length
      || !coverage.issues.every(issue => PAYMENT_DOUBTS.has(issue?.code)) || !Array.isArray(packet?.transactions)) return false;
    const payers = packet.transactions.filter(tx => tx?.amount > 0 && tx.pending === false && tx.date >= window.start && tx.date <= window.end
      && ['household-cash', 'household-reserve'].includes(tx.accountRole) && !!payingSidePayment(tx));
    // If Weekly is among equal/competing payments, its old-debt part has no
    // proved deduction. The owner retained that rule, so the same-period
    // close must wait. A named Bills/Savings debit also needs actual rule
    // coverage of its exact reference, never amount-only destination proof.
    return payers.length > 0 && payers.every(tx => {
      const own = payingSidePayment(tx);
      return (householdCashLocationId(tx) === BILLS_ACCOUNT_ID || tx.accountRole === 'household-reserve')
        && !!own?.cardId && own.reason !== 'card-payment-destination-conflict' && !!tx.coverageRef && namedRefs?.has(tx.coverageRef);
    });
  };
  // One period's answer beside what its waterfall already took: `minimums` in the bills, `held` as unexplained cash.
  function cardRuleTerm(books, start, minimumCents, heldRows, actualBudget) {
    const period = books?.find(one => one.start === start);
    if (!period) return null;
    // A payment reversed after an earlier period can reopen a minimum
    // allocated in that earlier period. Until the one-rule walk explicitly
    // reallocates it, retain the incumbent minimum/return calculation for
    // this affected period, never release its reserve from gross history.
    if (period.minimumFacts.some(row => period.crossPeriodReturns.has(row.card))) return null;
    const byCard = new Map([...period.cards].map(([id, line]) => [id, line.off + line.held]));
    for (const row of heldRows || []) if (period.paymentCards.get(row.id)) { const id = period.paymentCards.get(row.id); byCard.set(id, (byCard.get(id) || 0) - row.cents); }
    const cents = [...byCard.values()].reduce((sum, value) => sum + value, 0);
    // This walk's budget may not be the one the waterfall actually deducted.
    // Only an exact row in the latter can suppress an otherwise unidentified
    // payment. Its amount/category/date resemblance is never sufficient.
    const namedRefs = new Set(period.namedRefs);
    for (const spent of period.spent || []) {
      const hits = (actualBudget?.items || []).flatMap(item => (item.recon || []).filter(row => row.id === spent.id)
        .map(row => ({ item, row })));
      if (hits.length === 1 && !hits[0].item.withheldReason && !hits[0].item.pendingAllocation
        && Number.isFinite(actualBudget.hold) && Number.isFinite(hits[0].item.hold)
        && savingsCents(hits[0].row.amount, true) === spent.cents && spent.ref) namedRefs.add(spent.ref);
    }
    // `beyond`: what went past everything the card asked for, its own line in the Balance After Deductions.
    const beyond = Math.max(0, Math.min(cents, [...period.cards.values()].reduce((sum, line) => sum + line.beyond, 0)));
    return { cents, adjustment: cents - minimumCents, beyond, namedRefs, byCard, beyondByCard: new Map([...period.cards].map(([id, line]) => [id, line.beyond])),
      beyondRows: [...period.cards].filter(([, line]) => line.beyond > 0).map(([account, line]) => ({ account, count: line.beyondCount, amount: line.beyond / 100 })).sort((a, b) => a.account.localeCompare(b.account)) };
  }
  function readBooks(plan, asOf, debts, opts, packet) {
    const txs = packet.transactions;
    if (!Array.isArray(txs)) return null;
    const known = [packet.transactionWindow?.startDate, plan?.cardPurchaseCoverage?.opening?.asOf].filter(savingsDate).sort().at(-1)
      ?? txs.map(tx => tx.date).filter(savingsDate).sort()[0] ?? asOf; // a reading that doesn't say where it starts knows nothing before its first row
    const payDown = new Set((plan?.cardPurchaseCoverage?.payDownOnly || []).map(String)), cents = value => savingsCents(value, true) || 0;
    const isCard = id => id != null && (id === 'heloc' || isRevolvingCardAccount({ account: id })), kind = id => (id === 'heloc' ? 'heloc' : payDown.has(id) ? 'payDown' : 'everyday');
    const cycles = [];
    for (let cycle = spendingCycle(plan, asOf); cycle && cycles.length <= PERIODS_BACK && (!known || cycle.start >= known); cycle = spendingCycle(plan, addDays(cycle.start, -1))) cycles.unshift(cycle);
    if (!cycles.length) return null;
    // A charge on a card that neither the Budget nor Bills counts (nobody can say what it is): the household owes it, so it comes off when it is charged.
    const bought = (row, tx) => row.kind === 'movement-unconfirmed' && !!tx && !CardPeriodMovement.returnedPayment(row);
    const fromSavings = tx => tx.accountRole === 'household-reserve' || accountOf(tx) === DESIGNATED_RESERVE_ID;
    const accountOf = tx => tx.atlasAccountId || tx.account, byId = new Map(txs.map(tx => [tx.id, tx])), sectionOf = new Map(), chargedAt = new Map();
    const posting = entry => (entry?.transactionIds || [entry?.transactionId]).map(id => byId.get(id)).find(tx => tx && isCard(accountOf(tx)));
    for (const cycle of cycles) {
      const window = { ...cycle, id: cycle.start, role: cycle.end < asOf ? 'lookback' : 'active' };
      sectionOf.set(cycle.start, calendarBillSections(plan, asOf, { ...opts, periodWindows: [window], cardCoverageReuse: undefined }).bills || []);
    }
    const over = new Map((utilisation(debts, opts.extraFacilities || opts.revolvingExtra, plan)?.rows || [])
      .filter(row => row && row.id !== 'heloc' && isCard(row.id) && cents(row.overLimitBy) > 0).map(row => [String(row.id), cents(row.overLimitBy)]));
    const periodOf = date => cycles.find(cycle => date >= cycle.start && date <= cycle.end)?.start ?? null;
    // A bill stands on its card's list from the day Bills counts it or the card shows it, whichever is first.
    for (const cycle of cycles) for (const row of sectionOf.get(cycle.start)) {
      const bill = row.kind === 'bill' && (plan.bills || []).find(one => one?.id === row.id), card = String(bill?.payingAccount ?? '');
      if (!bill || !isCard(card)) continue;
      const entry = (packet.representedActuals || []).find(one => one?.id === row.id && [row.date, row.scheduledDate].includes(one.date)), charge = entry && posting(entry);
      const shown = charge && periodOf(charge.date), at = shown && shown < cycle.start ? shown : cycle.start;
      if (!chargedAt.has(at)) chargedAt.set(at, []);
      chargedAt.get(at).push({ card, cents: cents(billAssignedAmount(row)), tx: charge?.id, uncharged: !charge });
    }
    const billTx = new Set([...chargedAt.values()].flat().map(row => row.tx).filter(Boolean));
    // A pending present for the cents of a posted purchase beside it may be that purchase, before its tag arrived: it repays nothing.
    const copied = tx => tx.pending === true && txs.some(row => row !== tx && !billTx.has(row.id) && row.pending === false && row.amount === tx.amount && accountOf(row) === accountOf(tx)
      && row.date >= addDays(tx.date, -5) && row.date <= addDays(tx.date, 5));
    const isGoal = tx => !!tx && !copied(tx) && classifyCurrentPeriodTransaction(tx, plan, { ...opts, packet, currentPeriodActuals: packet })?.tagged === true;
    // The minimum's own category names the card when nothing else on the row does and nothing disagrees.
    const categoryCard = tx => (tx.pending === false && packet.cardMinimumOwnership === 'available' && !tx.cardMinimumUnknown && !tx.cardMinimumDisagreement
      && (fromSavings(tx) || tx.cardMinimumOwned === true) && isCard(tx.minimumCategoryDebt)
      && [tx.cardPaymentDestination, tx.cardPaymentNoteDestination].every(id => !id || id === tx.minimumCategoryDebt) ? tx.minimumCategoryDebt : null);
    const records = (plan.obligations || []).filter(row => row?.effect === 'payment' && isCard(row.debtId)).flatMap(row => (Array.isArray(row.sentPayments) ? row.sentPayments : [])
      .filter(one => one?.confirmed === true && one.pending === false && one.intent === 'minimum' && savingsDate(one.postedOn) && cents(one.amount) > 0)
      .map(one => ({ card: String(row.debtId), date: one.postedOn, cents: cents(one.amount) })));
    const periods = cycles.map(cycle => {
      const ended = cycle.end < asOf, role = ended ? 'lookback' : 'active';
      const budget = calendarHouseholdBudget(plan, asOf, cycle.start, cycle.end, role, { ...opts, cardCoverageReuse: undefined });
      const counted = new Map((budget?.items || []).flatMap(item => item.recon || []).filter(row => isCard(row.account)).map(row => [row.id, row]));
      const movement = cardPeriodMovements(plan, debts, asOf, { start: cycle.start, end: cycle.end }, { currentPeriodActuals: opts.currentPeriodActuals,
        cardPeriodBalanceEvidence: opts.cardPeriodBalanceEvidence || null, liveOverlay: opts.cardLiveOverlay || null });
      const spentCash = new Set((budget?.items || []).filter(item => Number.isFinite(item.hold)).flatMap(item => item.recon || []).filter(row => !isCard(row.account) && row.amount > 0).map(row => row.id)), spent = [];
      const charges = (chargedAt.get(cycle.start) || []).filter(row => row.cents > 0), uncounted = [], excluded = [], goals = [], returns = [], unclear = new Map(), covers = new Map(), doubled = new Map();
      // A pending purchase that a posted one may be the settlement of is spending, but no sure debt: it stands on no list.
      const shop = tx => String(tx?.displayedPayee || tx?.originalMerchant || '').trim().toLowerCase();
      for (const card of movement?.cards || []) for (const row of ended ? [] : card.pending || []) {
        const tx = byId.get(row.id);
        if (!(row.amount > 0) || !counted.has(row.id)) continue;
        const near = txs.filter(other => other.pending === false && other.amount > 0 && accountOf(other) === accountOf(tx) && other.date >= addDays(tx.date, -3) && other.date <= addDays(tx.date, 3));
        // The larger amount of the same shop a day or more later is a tip; the same amount beside it may be a purchase of its own: enough for the minimum.
        if (CardPeriodMovement.lookalikeRow(row) || near.some(other => other.amount > tx.amount && other.date > tx.date && shop(tx) && shop(other) === shop(tx))) doubled.set(row.id, false);
        else if (near.some(other => other.amount === tx.amount)) doubled.set(row.id, true);
      }
      // What the ledger calls a transfer, a refund or income while the card shows a charge: nobody can say, so it comes off beside the Budget, also where
      // the Budget listed it.
      for (const card of movement?.cards || []) for (const row of [...(card.posted || []), ...(ended ? [] : card.pending || [])]) {
        if (row.kind === 'movement-unconfirmed' && !row.chargeCategoryUnconfirmed && counted.has(row.id) && counted.get(row.id).amount > 0 && bought(row, byId.get(row.id))) counted.delete(row.id);
      }
      // Nor does a row whose own evidence contradicts itself.
      for (const id of counted.keys()) { const tx = byId.get(id); if (tx?.isGroup === true || tx?.contradictoryEvidence === true) doubled.set(id, false); }
      for (const row of counted.values()) {
        if (doubled.has(row.id)) { if (doubled.get(row.id)) covers.set(String(row.account), (covers.get(String(row.account)) || 0) + cents(row.amount)); continue; }
        if (row.amount > 0) charges.push({ card: String(row.account), cents: cents(row.amount) });
        else returns.push({ card: String(row.account), cents: -cents(row.amount) });
      }
      const excludedLabel = tx => !!tx?.categoryLabel && (plan.budget?.excluded || []).some(row => normalizeCategoryLabel(row?.from || row?.label) === normalizeCategoryLabel(tx.categoryLabel));
      const clean = tx => tx.pending === false && tx.savingsPostingEvidence === 'posted'
        && !!tx.coverageRef && txs.filter(other => other.coverageRef === tx.coverageRef).length === 1
        && !skipSplitParent(tx, packet) && tx.isGroup !== true && tx.parentId == null
        && tx.contradictoryEvidence !== true && tx.pendingPostedAmbiguous !== true && tx.pendingPostedDuplicate !== true
        && tx.savingsSpendReviewUncertain !== true && cardMoneyCents(tx) !== null;
      for (const card of movement?.cards || []) for (const row of [...(card.posted || []), ...(ended ? [] : card.pending || [])]) {
        if (counted.has(row.id) || billTx.has(row.id)) continue;
        if (CardPeriodMovement.unclearCredit(row)) unclear.set(card.id, (unclear.get(card.id) || 0) - cents(row.amount));
        const tx = byId.get(row.id), goal = isGoal(tx);
        if (goal) (row.amount > 0 ? goals : returns).push({ card: card.id, cents: Math.abs(cents(row.amount)), goal: true });
        else if (row.amount > 0 && card.id !== 'heloc' && excludedLabel(tx)
          && row.kind === 'movement-unconfirmed' && !CardPeriodMovement.returnedPayment(row)
          && tx.isIncome !== true && tx.cardPaymentIdentity !== true && tx.internalTransferIdentity !== true
          && !['transfer','internal-transfer','refund','income','payment','card-payment','bill-payment','interest'].includes(tx.kindHint)) {
          excluded.push({ card: card.id, date: row.date, cents: cents(row.amount), proved: clean(tx) });
        }
        else if (row.amount > 0 && (row.kind === 'interest' ? !INTEREST_WHEN_PAID[kind(card.id)] : kind(card.id) !== 'heloc' && bought(row, tx))) uncounted.push({ card: card.id, cents: cents(row.amount) });
      }
      // The page of a finished period lists nothing pending, but a present still on its way is a present there too.
      if (ended) for (const tx of txs) if (tx.pending === true && tx.amount > 0 && tx.pendingPostedDuplicate !== true && isCard(accountOf(tx)) && tx.date >= cycle.start && tx.date <= cycle.end && isGoal(tx)) goals.push({ card: String(accountOf(tx)), cents: cents(tx.amount) });
      // Payments: who paid is the paying account's to say. One whose card only Forecast found (OD-044) stands in the card's own list of payments.
      const spare = (movement?.cards || []).flatMap(card => (card.payerActivity?.posted || []).map(row => ({ card: card.id, ref: CardPeriodMovement.payerCoverageRefOf(row), date: row.date, cents: cents(row.amount) })));
      const claim = (tx, id) => {
        if (!tx.coverageRef) return null;
        const hits = spare.filter(row => row.ref === tx.coverageRef && row.date === tx.date && row.cents === cents(tx.amount) && (!id || row.card === id));
        return hits.length !== 1 ? null : spare.splice(spare.indexOf(hits[0]), 1)[0].card;
      };
      const nameless = (movement?.unconfirmedPayments || []).map(row => ({ ref: CardPeriodMovement.payerCoverageRefOf(row), date: row.date, cents: cents(row.amount), savings: !!row.fromSavings }));
      const sent = txs.filter(tx => tx.amount > 0 && (tx.pending === false || !ended && tx.pending === true && tx.pendingPostedDuplicate !== true) && tx.date >= cycle.start && tx.date <= cycle.end && !isCard(accountOf(tx))
        && ['household-cash', 'household-reserve'].includes(tx.accountRole) && tx.representedBill !== true && !tx.helocRecurringBillOverlap).sort((a, b) => a.date.localeCompare(b.date));
      const cameBack = [], credits = new Set(), less = new Map(), bounced = new Map(), crossPeriodReturns = new Set(), open = tx => cents(tx.amount) - (less.get(tx) || 0) - (bounced.get(tx) || 0);
      const cardOf = tx => payingSidePayment(tx)?.cardId || (isCard(tx.minimumCategoryDebt) ? tx.minimumCategoryDebt : null), pays = tx => tx.cardPaymentIdentity === true || !!payingSidePayment(tx) || !!cardOf(tx);
      const disputedRow = tx => tx.parentId != null || tx.isGroup === true || tx.contradictoryEvidence === true; // evidence that contradicts itself gives nothing back
      const add = (map, tx, value) => map.set(tx, (map.get(tx) || 0) + value);
      // Money that came back in the same period never left: each credit takes back the last payment of its amount from that account to that card,
      // or that much of the last larger one.
      for (const back of txs.filter(tx => tx.amount < 0 && tx.pending === false && tx.date >= cycle.start && tx.date <= cycle.end && ['household-cash', 'household-reserve'].includes(tx.accountRole) && pays(tx) && !disputedRow(tx))) {
        const value = -cents(back.amount), could = sent.filter(tx => accountOf(tx) === accountOf(back) && tx.date <= back.date && pays(tx) && open(tx) >= value
          && (!cardOf(back) || !cardOf(tx) || cardOf(tx) === cardOf(back))), one = could.findLast(tx => open(tx) === value) || could.at(-1);
        if (one) { add(less, one, value); cameBack.push({ card: cardOf(one), cents: value, date: one.date }); credits.add(back); }
      }
      for (const card of movement?.cards || []) for (const row of card.posted || []) {
        if (!(row.amount > 0) || !CardPeriodMovement.returnedPayment(row)) continue;
        const value = cents(row.amount), back = cameBack.findIndex(one => one.cents === value && (!one.card || one.card === card.id) && one.date <= row.date);
        if (back >= 0) { cameBack.splice(back, 1); continue; }
        const could = sent.filter(tx => tx.date <= row.date && (cardOf(tx) === card.id || !cardOf(tx) && pays(tx)) && open(tx) >= value).reverse();
        // The bank's own credit may not say whose payment it gives back: beside the card's return, amount and account do.
        const creditOf = one => txs.find(tx => cents(tx.amount) === -value && accountOf(tx) === accountOf(one) && tx.pending === false && !disputedRow(tx) && !tx.isIncome && !tx.representedBill && !credits.has(tx)
          && tx.internalTransferIdentity !== true && tx.externalCashDeposit !== true && tx.date >= one.date && tx.date <= cycle.end && !cardOf(tx)
          && (pays(tx) || !tx.categoryLabel || TRANSFER_CATEGORY_LABELS.has(normalizeCategoryLabel(tx.categoryLabel))));
        const one = could.find(tx => cardOf(tx) && open(tx) === value) || could.find(creditOf), credit = one && creditOf(one);
        if (!one) { crossPeriodReturns.add(card.id); continue; }
        if (credit) credits.add(credit);
        add(credit ? less : bounced, one, value);
      }
      const named = new Map(sent.map(tx => [tx, payingSidePayment(tx)?.cardId || null]));
      for (const [tx, id] of named) if (id) claim(tx, id);
      const payments = [];
      for (const [tx, id] of named) {
        const savings = fromSavings(tx), found = id || (savings ? null : claim(tx, null)) || categoryCard(tx) || (!savings && isCard(payingSidePayment(tx)?.byAmountCard) ? payingSidePayment(tx).byAmountCard : null);
        if (!found && savings && payingSidePayment(tx)?.byAmountCard) continue; // Savings by amount only is a guess: it repays nothing
        const at = found ? -1 : nameless.findIndex(row => tx.coverageRef && row.ref === tx.coverageRef && row.date === tx.date && row.cents === cents(tx.amount) && row.savings === savings);
        if (!found && at < 0) continue;
        if (at >= 0) nameless.splice(at, 1);
        if (!found && spentCash.has(tx.id)) { spent.push({ id: tx.id, ref: tx.coverageRef, cents: cents(tx.amount) }); continue; } // the Budget counted it as spending: once is enough
        const payment = { id: tx.id, ref: tx.coverageRef, card: found, date: tx.date, cents: open(tx), savings, weekly: !savings && householdCashLocationId(tx) !== BILLS_ACCOUNT_ID, payDown: payDown.has(found),
          statement: tx.cardMinimumStatement || null, olderStatement: tx.cardMinimumOlderStatement === true, namesMinimum: tx.cardMinimumNamed === true, disputed: tx.cardMinimumDisagreement === true || tx.cardMinimumUnknown === true };
        if (payment.cents > 0) payments.push(payment);
        if (bounced.get(tx)) payments.push({ ...payment, cents: bounced.get(tx), bounced: true });
      }
      // A minimum the household itself recorded as sent (sentPayments): the ledger's debit of that amount where there is one, else the record.
      for (const record of records.filter(one => one.date >= cycle.start && one.date <= cycle.end)) {
        const own = payments.find(pay => !pay.savings && !pay.recorded && pay.cents === record.cents && (!pay.card || pay.card === record.card)
          && pay.date >= addDays(record.date, -3) && pay.date <= addDays(record.date, 3));
        if (own?.disputed) continue; // the ledger and the record disagree about it: neither minimum is met
        if (own) Object.assign(own, { card: record.card, recorded: true });
        else payments.push({ id: 'recorded ' + record.card + ' ' + record.date, card: record.card, date: record.date, cents: record.cents, savings: false, weekly: false, payDown: payDown.has(record.card), recorded: true });
      }
      // Read only the same proof as the card drawer's outside-account lane.
      // A reversal or contradictory leg leaves the original purchase held.
      const externalRows = txs.filter(tx => tx.accountRole === 'household-external' && tx.internalTransferIdentity === true
        && tx.date >= cycle.start && tx.date <= cycle.end && isCard(cardPaymentNoteEvidence(tx)?.destination));
      const external = externalRows.filter(tx => clean(tx) && cardMoneyCents(tx) > 0 && cardPaymentNoteEvidence(tx)?.byAmount === false
        && !externalRows.some(other => other.amount < 0 && cardPaymentNoteEvidence(other)?.destination === cardPaymentNoteEvidence(tx)?.destination)
        && [tx.cardPaymentDestination,tx.minimumCategoryDebt].every(id => !id || id === cardPaymentNoteEvidence(tx)?.destination))
        .map(tx => ({ card: cardPaymentNoteEvidence(tx).destination, date: tx.date, cents: cardMoneyCents(tx), external: true }));
      return { start: cycle.start, end: cycle.end, ended, charges, uncounted, excluded, external, goals, returns, payments, spent, unclear, covers, over, crossPeriodReturns };
    });
    // The periods still to come: the minimums that fall due in them, against what the cards will still be owed.
    for (let i = 0, end = cycles.at(-1).end; i < PERIODS_BACK; i++) {
      const next = spendingCycle(plan, addDays(end, 1));
      if (!next || !(next.end > end)) break;
      periods.push({ start: next.start, end: next.end, ended: false, future: true, charges: [], uncounted: [], goals: [], returns: [], payments: [] });
      end = next.end;
    }
    const first = cycles[0].start, last = addDays(periods.at(-1).end, 45);
    const family = row => { const older = row.continuesRow != null && (plan.obligations || []).find(one => one?.id === row.continuesRow); return older && older !== row ? family(older) : row.id; };
    // A line whose interest is added to the debt states its cash minimum beside it (nonCash, cashPayment).
    const minimums = (plan.obligations || []).filter(row => row && row.debtId != null && (row.nonCash || row.effect === 'payment') && isCard(row.debtId)).flatMap(row =>
      (row.nonCash ? capitalisingCashMinimumOccurrences(row, first, last) : obligationOccurrences(row, first, last, null, plan)).filter(one => one.amount > 0 && one.date >= first).map(one => {
        const scheduled = one.scheduledDate || one.date, read = statementPaymentsReflectedThrough(plan, row.id, scheduled);
        return { card: String(row.debtId), row: family(row), obligationId: row.id, scheduled, due: one.date, close: cardStatementDateForDue(debts, row.debtId, one.date), cents: cents(one.amount),
          planned: !(row.statementOccurrences || []).some(record => record?.scheduledDate === scheduled), read };
      })).sort((a, b) => a.due.localeCompare(b.due));
    return walkCards(periods, minimums);
  }
  return { cardRuleBooks, cardRuleTerm, cardPaymentDoubtOnly, walkCards, CARD_RULE_QUESTIONS: QUESTIONS };
});
