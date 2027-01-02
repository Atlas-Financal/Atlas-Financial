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
  BILLS_ACCOUNT_ID, CardPeriodMovement, DESIGNATED_RESERVE_ID, addDays, billAssignedAmount, cardCoverageHolderFor, withPacketReads, cardPaymentDestinationConflict, calendarBillSections, calendarHouseholdBudget, capitalisingCashMinimumOccurrences, cardPeriodMovements, cardStatementDateForDue,
  cardMoneyCents, cardMinimumState, cardPaymentNoteEvidence, classifyCurrentPeriodTransaction, currentPeriodActualsPacket, householdCashLocationId, isRevolvingCardAccount, moneyBackShare, normalizeCategoryLabel, obligationOccurrences, payingSidePayment, recommendationCardAnswers, reconcileCardPurchases,
  provedPostedPaymentSuccessor, savedLinesTaken, savingsCents, savingsDate, skipSplitParent, spendingCycle, statementPaymentsReflectedThrough, TRANSFER_CATEGORY_LABELS, utilisation,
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
    const cards = new Map(), book = id => { if (!cards.has(id)) cards.set(id, { old: 0, now: 0, oldProved: 0, nowProved: 0, away: 0, goal: 0, carriedGoal: 0, expected: 0, savingsOld: 0, savingsNow: 0, nowConsumed: 0, doubt: 0 }); return cards.get(id); };
    // Several open statements of one minimum do not add up: a new one holds what the older left open, so the largest counts. Two separate rows of the
    // plan are two payments: they do (#2307).
    const open = minimums.map(row => ({ ...row, left: row.cents, kept: 0, purposeAssigned: 0, provedSends: [] }));
    // `kept`: the part of it that an ended period took off for a payment it waited for and that then left in a later period. It is never held or
    // taken again; the first household cash that reaches the card is that money.
    const unkept = row => Math.max(0, row.left - row.kept);
    // A recurring minimum family is one outstanding reserve. Separate plan rows remain independent.
    const groupKey = row => row.row;
    const groups = rows => [...new Set(rows.map(groupKey))].map(id => rows.filter(row => groupKey(row) === id));
    const asked = rows => groups(rows).reduce((sum, group) => sum + Math.max(0, ...group.map(unkept)), 0);
    // The held remainder uses the same recurring family maximum.
    const heldAsked = rows => [...new Set(rows.map(row=>row.row))].reduce((sum,key)=>sum+Math.max(0,...rows.filter(row=>row.row===key).map(unkept)),0);

    return periods.map(period => {
      const out = new Map(), of = id => { if (!out.has(id)) out.set(id, { off: 0, held: 0, paidBack: 0, beyond: 0, beyondCount: 0, dueHere: 0 }); return out.get(id); };
      let unnamed = 0;
      const goalDue = new Map(period.olderGoalDues || []);
      const provenOlder=(period.olderMetMinimum||[]).map(row=>({...row,left:row.cents}));
      // A real later statement of the same recurring family supersedes
      // older unbilled plan guesses once its issuer close is observable.
      // Do not accumulate guessed past amounts beside that actual statement;
      // distinct occurrences or earlier actual bills stay independently due.
      const through = period.through || period.end;
      for (const row of open) if (row.planned && row.due < period.start
        && open.some(next => !next.planned && next.row === row.row && next.card === row.card
          && next.due > row.due && next.close && next.close <= through)) row.left = 0;
      for (const card of cards.values()) {
        // Interest its saved close cannot be shown to have taken stands on no list: what repays it comes off.
        card.now = Math.max(0, card.now - card.doubt); card.doubt = 0;
        // The period's expected card bill is already reserved within its own
        // Bills term, but any uncharged remainder is not debt in a later period.
        card.old += Math.max(0,card.now-card.expected); card.oldProved+=Math.min(card.nowProved,Math.max(0,card.now-card.expected)); card.now = 0; card.expected=0; card.nowProved=0;
        // The purchase that an unpaid minimum may share is counted there for certain: a payment repays it here, and comes off no second time.
        const shared=card.carriedPurchaseMinimum;
        if(shared&&!period.future&&period.start===addDays(shared.end,1))card.oldProved=Math.max(card.oldProved,Math.min(card.old,shared.cents));
        card.carriedGoal=card.goal; card.savingsOld+=card.savingsNow; card.savingsNow=0; card.nowConsumed=0;
      }
      // Before a period still to come, what is open now is paid, and repays what the card is owed first.
      if (period.future) for (const id of new Set(open.map(row => row.card))) {
        const before = open.filter(row => row.card === id && row.due < period.start), card = book(id);
        card.old = Math.max(0, card.old - asked(before)); card.oldProved=Math.min(card.oldProved,card.old); card.savingsOld=Math.min(card.savingsOld,card.old);
        for (const row of before) row.left = 0;
      }
      // A bill the card showed before this period, and that Bills counts here: what is still owed of it is this period's, so its minimum lies inside it (6).
      for (const row of period.billedHere || []) { const card = book(row.card), part = Math.min(row.cents, card.old), proved = Math.min(part, card.oldProved);
        card.old -= part; card.now += part; card.oldProved -= proved; card.nowProved += proved; card.savingsOld = Math.min(card.savingsOld, card.old); }
      // A charge the Budget or Bills counts stands on the list; one that neither counts comes off here as well.
      for (const row of period.charges) { const card = book(row.card); card.now += row.cents; if (row.uncharged) card.expected += row.cents; else if(row.deductionProved)card.nowProved+=row.cents; }
      for (const row of period.uncounted) { const card=book(row.card); card.now += row.cents; if(row.deductionProved)card.nowProved+=row.cents; if(row.doubt)card.doubt+=row.cents; of(row.card).off += row.cents; }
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
      const savingsKey=key=>key==='now'?'savingsNow':'savingsOld';
      const lower = (card, cents, late=false, crossReceipt=false) => {
        let left = cents;
        for (const key of late ? ['old'] : ['now', 'old']) {
          const shadow=savingsKey(key), available=card[key]-(key==='now'?card.expected:0)-(crossReceipt?card[shadow]:0);
          const part=Math.min(left,Math.max(0,available));
          card[key]-=part; card[key+'Proved']=Math.max(0,card[key+'Proved']-part); card[shadow]=Math.min(card[shadow],Math.max(0,card[key]-(key==='now'?card.expected:0))); left-=part;
        }
        return cents-left;
      };
      for (const row of period.returns) {
        if (row.goal) { const card = book(row.card); card.goal = Math.max(0, card.goal - row.cents); card.carriedGoal=Math.max(0,card.carriedGoal-row.cents); continue; }
        const own = lower(book(row.card), row.cents,row.late,!!row.boughtOn&&row.boughtOn!==row.card);
        // On another card than the purchase: the credit repays what that card is owed, the purchase's own card stays owed whole.
        if (row.boughtOn && row.boughtOn !== row.card) { const bought = book(row.boughtOn); bought.away += lower(bought, row.cents - own,row.late); }
      }
      // Savings buys the goals: its money repays them first, whichever payment left first, and one that names no card may have repaid any of them.
      const goalPart = new Map(), deferredGoalMinimums = [];
      for (const pay of period.payments) if (pay.savings && !pay.pending) for (const card of pay.card ? [book(pay.card)] : cards.values()) {
        const part = Math.min(pay.cents - (goalPart.get(pay) || 0), card.goal);
        card.goal -= part; card.carriedGoal=Math.max(0,card.carriedGoal-part);
        goalPart.set(pay, (goalPart.get(pay) || 0) + part);
      }
      // What an ended period took off for a payment that left later. `cents` per card and minimum: the rows due by then, oldest first.
      const keep = (card, rows, cents) => {
        let left = cents;
        for (const group of groups([...rows].sort((a,b) => a.due.localeCompare(b.due)))) {
          const part = Math.min(left, Math.max(0, ...group.map(unkept)));
          for (const row of group) { const own = Math.min(part, unkept(row)); row.kept += own; row.purposeAssigned = Math.min(row.cents, row.purposeAssigned + own); }
          left -= part;
        }
        const line = of(card), taken = cents - left; line.off += taken; line.dueHere += taken;
        return taken;
      };
      // One payment tried on this period's state, which stays as it was: what it takes for a minimum due by the period's end.
      const tried = pay => {
        const card = book(pay.card), line = of(pay.card), was = { card: { ...card }, line: { ...line }, open: open.map(row => ({ ...row, provedSends: row.provedSends.slice() })),
          goalDue: new Map(goalDue), older: provenOlder.map(row => row.left), excluded: excluded.map(row => row.left) };
        walkPayment({ ...pay, state: 'waited' });
        const cents = line.dueHere - was.line.dueHere;
        Object.assign(card, was.card); Object.assign(line, was.line); open.forEach((row, i) => { for (const key of Object.keys(row)) delete row[key]; Object.assign(row, was.open[i]); });
        goalDue.clear(); for (const [id, value] of was.goalDue) goalDue.set(id, value);
        provenOlder.forEach((row, i) => { row.left = was.older[i]; }); excluded.forEach((row, i) => { row.left = was.excluded[i]; });
        return { cents, rows: open.filter(row => row.card === pay.card && row.due <= period.end && row.left > 0 && !(row.close && pay.date <= row.close)) };
      };
      const walkPayment = pay => {
        // No minimum, purchase outside this category, Savings or cash
        // benefit from the excess. No external money enters the payer walk.
        if (pay.external) { of(pay.card).off -= takeExcluded(pay, pay.cents, true); return; }
        // The bank dated the money this ended period waited for in a later one. It stays the later period's payment; this one keeps only what it
        // would have taken here for a minimum due by its end.
        if (pay.state === 'later') { const kept = tried(pay); if (kept.cents > 0) keep(pay.card, kept.rows, kept.cents); return; }
        const keptRows = pay.card && !pay.savings && !pay.bounced && !pay.guessedOnly ? open.filter(row => row.card === pay.card && row.kept > 0 && row.due < period.start) : [];
        if (keptRows.length) {
          let left = pay.cents, parts = Array.isArray(pay.exactMinimumParts) ? pay.exactMinimumParts.map(part => ({ ...part, cents: savingsCents(part.amount) || 0 })) : null;
          for (const group of groups(keptRows)) {
            const part = Math.min(left, Math.max(0, ...group.map(row => row.kept)));
            for (const row of group) {
              row.kept = Math.max(0, row.kept - part); row.left = Math.max(0, row.left - part); row.directPaid = true;
              const own = parts?.find(one => one.obligationId === row.obligationId && one.scheduledDate === row.scheduled);
              if (own) own.cents = Math.max(0, own.cents - part);
            }
            // One payment pays every open statement of the same minimum that is due by now or has closed, this part of it as well.
            for (const row of open) if (part > 0 && row.row === group[0].row && row.card === pay.card && !group.includes(row) && row.left > 0 && !(row.read && pay.date <= row.read)
              && !(row.close && pay.date <= row.close) && (row.due <= period.end || !row.planned && row.close)) {
              const met = Math.min(row.left, part); row.left -= met; row.directPaid = true;
              if (pay.pairedPosted && !pay.disputed) row.provedSends.push({ date: pay.date, cents: met });
            }
            left -= part;
          }
          of(pay.card).paidBack += pay.cents - left;
          if (!(left > 0)) return;
          if (parts) parts = parts.filter(part => part.cents > 0).map(({ cents, ...part }) => ({ ...part, amount: cents / 100 }));
          pay = { ...pay, cents: left, ...(parts ? { exactMinimumParts: parts } : {}) };
        }
        let left = pay.cents - (goalPart.get(pay) || 0);
        if (!pay.card) { if (!pay.savings) unnamed += left; return; }
        const card = book(pay.card), line = of(pay.card);
        const unprovedEarly=pay.earlyUnproved && open.some(row=>row.card===pay.card&&row.left>0&&row.due>period.end)
          && !open.some(row=>row.card===pay.card&&row.left>0&&row.due<=period.end);
        if (pay.guessedOnly || unprovedEarly) { if (!pay.savings) { line.off += left; line.beyond += left; line.beyondCount += 1; } return; }
        if (pay.bounced) { if (!pay.savings) line.off += left; return; } // the card sent it back and the bank has not returned it: gone, and it paid nothing
        if (!pay.savings) line.paidBack += left;
        // What was sent before a statement closed pays none of its minimum (3.8), nor does what is marked for a later one.
        const settlesNothing=Array.isArray(pay.exactMinimumParts)&&pay.exactMinimumParts.length===0;
        const may = row => !settlesNothing && !pay.minimumHeld && !pay.guessedOnly && !(pay.savings && pay.pending) && row.card === pay.card && row.left > 0 && (!pay.earlyUnproved || row.due<=period.end) && !(row.read && pay.date <= row.read) && !(row.close && pay.date <= row.close) && !(pay.statement && pay.statement >= row.due);
        // A newer statement holds what the older one left open: once it has closed, one payment pays both.
        const owed = open.filter(row => may(row) && row.due <= period.end), due = owed.concat(open.filter(row => may(row) && !row.planned && row.close && row.due > period.end && owed.some(one => !one.planned && one.row === row.row)));
        const named = !settlesNothing && !pay.minimumHeld && !pay.guessedOnly && !(pay.savings && pay.pending) && pay.statement && open.filter(row => row.card === pay.card && row.close === pay.statement);
        let meets = named && (named.length || pay.olderStatement) ? named.filter(row => row.left > 0) : due.length ? due : open.filter(row => may(row) && row.close).slice(0, 1);
        const older = pay.olderStatement && !meets.length; // a newer statement has followed the one it names, and that one's minimum is met
        const take = key => {
          const part=Math.min(left,card[key]); if(key==='now')card.expected=Math.max(0,card.expected-Math.max(0,part-Math.max(0,card.now-card.expected))); card[key]-=part; left-=part;
          if(key==='now'||key==='old') {
            const shadow=savingsKey(key);card[shadow]=Math.max(0,card[shadow]-part);
            card[key+'Proved']=Math.max(0,card[key+'Proved']-part); if(key==='now')card.nowConsumed+=part;
          }
          return part;
        };
        const lowerMinimum = (row, cents) => { const part=Math.min(row.left,cents); row.left-=part; if(part>0) {
          if(pay.directPurpose) row.directPaid=true; else row.receiptOnlyPaid=true;
          if(pay.pairedPosted && !pay.disputed && !pay.guessedOnly && !pay.bounced) row.provedSends.push({date:pay.date,cents:part});
        } };
        const repays = ask.payDownCardIsLikeAnyCard || !pay.payDown;
        const namedFirst = !ask.namedMinimumRepaysOlder && (pay.namesMinimum || !!pay.statement);
        // A minimum actually due in this period is the next purpose after
        // an explicit note. Current purchases can share that period's hold,
        // but an older counted purchase may not swallow its minimum.
        // Matcher's per-payer occurrence proof, not a reconstructed date or
        // amount. It may assign a carried confirmed statement or an early
        // payment split across two actual obligations.
        const exact = !namedFirst && !pay.minimumHeld && !pay.disputed && !pay.guessedOnly && !(pay.savings && pay.pending) && Array.isArray(pay.exactMinimumParts)
          ? pay.exactMinimumParts.flatMap(part => open.filter(row => row.card === pay.card && row.obligationId === part.obligationId
            && row.scheduled === part.scheduledDate && (!pay.earlyUnproved || row.due<=period.end) && !(row.read && pay.date <= row.read)).map(row => ({ row, cents: savingsCents(part.amount) }))) : [];
        let exactSet = exact.length && exact.length===pay.exactMinimumParts.length && exact.every(one => one.cents > 0) && new Set(exact.map(one=>one.row)).size === exact.length
          && exact.reduce((sum,one)=>sum+one.cents,0) <= pay.cents ? exact : null;
        if(exactSet && pay.pairedPosted && exactSet.every(one=>!one.row.planned) && exactSet.some(one=>one.row.due<period.start&&one.row.left>0)
          && exactSet.some(one=>one.row.due>period.end)) {
          let available=exactSet.reduce((sum,one)=>sum+one.cents,0);
          const oldest=[];
          for(const one of [...exactSet].sort((a,b)=>a.row.due.localeCompare(b.row.due))) {
            const part=Math.min(available,one.row.left);if(part>0)oldest.push({row:one.row,cents:part});available-=part;
          }
          if(!available){
            if(oldest.some(one=>!exactSet.some(old=>old.row===one.row&&old.cents===one.cents)))
              for(const one of exactSet)one.row.reorderedAt=period.start;
            exactSet=oldest;
          }
        }
        if (exactSet) meets = exactSet.map(one=>one.row);
        // Weekly cash never funds a later period’s minimum early. Its current
        // purchase and debt allocation remains governed by the existing rule.
        if (pay.weekly) {
          meets = meets.filter(row => row.due <= period.end);
          if (exactSet) exactSet=exactSet.filter(one=>one.row.due<=period.end);
        }
        const currentDue = !namedFirst && !pay.savings
          // The ordinary Bills debit can repay already-counted earlier purchases and satisfy the issuer's minimum,
          // without charging those same dollars again (Bills or Weekly). An explicit minimum purpose stays first.
          && (meets.some(row => row.due >= period.start && row.due <= period.end)
          || !!exactSet?.some(one => !one.row.planned && one.row.due <= period.end));
        // Issuer satisfaction and the payer's explicitly assigned minimum
        // cash are different facts. A generic old-purchase repayment may
        // satisfy a statement without charging its named purpose. A later
        // exact note still assigns that purpose, up to its original amount
        // less cash already allocated to this exact minimum.
        const exactNamed = namedFirst && !older && pay.statement && named.length > 0 && !pay.disputed;
        const purposes = exactNamed ? named.filter(row=>!pay.weekly || row.due<=period.end) : meets;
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
          card.expected=Math.max(0,card.expected-Math.max(0,overlap-Math.max(0,card.now-card.expected))); card.now -= overlap; card.nowProved=Math.max(0,card.nowProved-overlap); card.savingsNow=Math.max(0,card.savingsNow-overlap); card.nowConsumed+=overlap; rest -= overlap;
        }
        let consumedCurrent = 0, goalMinRest = 0;
        if (!pay.savings) {
          if (!older) { if (repays) { consumedCurrent += take('now'); const part = takeExcluded(pay,left); consumedCurrent += part; left -= part; } line.off += take('away'); }
          if (currentDue) {
            // The reconciler's exact olderMetMinimum is the same proof the
            // incumbent uses to give back a counted earlier purchase, never
            // an undated old card balance. Consume only its cents once.
            if(repays&&!pay.minimumMentioned) {
              const proofs=pay.plainNote&&pay.pairedPosted&&!pay.weekly&&!pay.disputed?provenOlder.filter(row=>row.account===pay.card&&pay.date<=row.date&&meets.some(min=>min.due===row.due)):[];
              const proved=proofs.reduce((sum,row)=>sum+row.left,0);
              // A previously named statement or a returned attempted minimum
              // is not proof that this later minimum repays a Budget purchase.
              // Keep exact reconciler overlap, but do not substitute a saved
              // category total for the missing purpose/receipt allocation.
              const namedReserve=Math.max(0,...meets.map(row=>row.purposeAssigned>0?row.left:0));
              const returnedReserve=Math.max(0,...meets.map(row=>row.returnedPurposeCents||0));
              const savedOverlap=pay.plainNote&&pay.pairedPosted&&!pay.weekly&&!pay.disputed&&!pay.pending&&!pay.guessedOnly
                ? Math.min(Math.max(0,card.oldProved-returnedReserve),Math.max(0,left-namedReserve)):0;
              const part=Math.min(left,card.old,Math.max(savedOverlap,proved,pay.weekly?pay.weeklyOlderCounted||0:0));
              card.old-=part;card.oldProved=Math.max(0,card.oldProved-part);card.savingsOld=Math.max(0,card.savingsOld-part);left-=part;
              let used=part;for(const row of proofs){const n=Math.min(used,row.left);row.left-=n;used-=n;}
            }
            const need = exactSet ? [...new Set(exactSet.filter(one=>one.row.due<=period.end).map(one=>one.row.row))].reduce((sum,key)=>sum+Math.max(0,...exactSet.filter(one=>one.row.row===key && one.row.due<=period.end).map(one=>Math.min(one.cents,one.row.left))),0) : heldAsked(meets);
            rest = Math.min(left, Math.max(0, need - (pay.cents - left)));
            left -= rest;
          }
          if (repays) take('old');
        }
        if (!namedFirst && !currentDue) {
          rest = Math.min(left, Math.max(0, asked(meets) - (pay.cents - left)));
          left -= rest;
        }
        // Savings never takes from the Budget list (sentence 5). Remember only
        // the independently proved already-paid recipient debt for a later
        // exact cross-card return. The ordinary payer walk remains unchanged.
        // With earlier actual debt or a goal/minimum we cannot allocate that
        // repayment to this period's proved purchases, so remember nothing.
        if(pay.savings && pay.provedSavingsPurchase && !goalPart.get(pay) && !pay.minimumHeld && !pay.disputed && !meets.length && !pay.bounced && card.old===card.savingsOld) {
          const prior=period.charges.filter(row=>row.card===pay.card&&row.postedPurchase===true&&row.date<=pay.date).reduce((n,row)=>n+row.cents,0);
          const refunds=period.returns.filter(row=>!row.goal&&(row.boughtOn||row.card)===pay.card).reduce((n,row)=>n+row.cents,0);
          const part=Math.min(left,Math.max(0,card.now-card.savingsNow),Math.max(0,prior-refunds-card.nowConsumed-card.savingsNow));
          card.savingsNow+=part;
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
          const before = line.beyond; line.off += rest; if (purposes.some(row => row.due <= period.end)) line.dueHere += rest; else line.beyond += rest; const goalPaid = take('goal');
          const paidCarriedGoal=Math.min(goalPaid,card.carriedGoal); card.carriedGoal-=paidCarriedGoal;
          // Main #2837: exact proved older goal cash beside a named minimum
          // is not an already-counted purchase. Charge only that proved
          // portion, once, after existing current/older purchase allocation.
          if (!pay.weekly) { const proved = goalDue.get(pay.card) || 0;
            const part = Math.min(paidCarriedGoal, pay.payDown && (namedFirst || pay.minimumMentioned) && (samePeriodNamed || exactSet?.some(one=>one.row.due>=period.start && one.row.due<=period.end)) && !pay.pending && !pay.disputed ? paidCarriedGoal : proved);
            goalDue.set(pay.card, Math.max(0,proved-part)); line.off += part; line.beyond += part; }
          if (!pay.weekly || ask.weeklyBeyondComesOff) { line.off += left; line.beyond += left; }
          if (!pay.weekly && !pay.pending && !pay.disputed && !pay.guessedOnly && (namedFirst || pay.minimumMentioned) && paidCarriedGoal > 0 && exactSet?.some(one=>one.row.due>=period.start && one.row.due<=period.end)) goalMinRest=left; if (line.beyond > before) line.beyondCount += 1;
        }
        // What the issuer had already counted when it read the minimum settles nothing of it.
        let sent = pay.cents - (goalPart.get(pay) || 0);
        // A guessed rival can be the apparent early payment. When the
        // proved payer has already repaid this period's purchases, none of
        // those cents may be inferred a second time as early-minimum proof.
        if (!exactSet && meets.length && meets.every(row=>row.due>period.end)
          && period.payments.some(other=>other.card===pay.card && (other.guessedOnly || other.earlyUnproved))) sent=Math.max(0,sent-consumedCurrent);
 // what repaid a present pays no minimum as well
        if (exactSet) {
          const paidFamilies=new Set();
          for (const {row,cents} of exactSet) if (!(row.read && pay.date <= row.read)) {
            // The issuer's exact allocation lowers every eligible current-due member of this recurring family once.
            if (row.due<=period.end && !paidFamilies.has(row.row)) {
              const part=Math.max(...exactSet.filter(one=>one.row.row===row.row && one.row.due<=period.end).map(one=>one.cents));
              for(const peer of open) if(peer.row===row.row && peer.card===row.card && peer.due<=period.end && (peer===row || may(peer))) lowerMinimum(peer,part);
              paidFamilies.add(row.row);
            } else if(row.due>period.end) lowerMinimum(row,cents);
            // If an earlier Savings goal used part of the issuer’s reported
            // minimum allocation, the proved current named cash remainder
            // already charged above may cover the same current minimum.
            // Reclassify, never release more than charged cash or the left minimum.
            if (row.due >= period.start && row.due <= period.end && goalMinRest>0) {
              const part=Math.min(goalMinRest,row.left); lowerMinimum(row,part); goalMinRest-=part; line.beyond-=part; line.dueHere+=part;
            }
          }
        } else for (const group of groups(meets.filter(row => !(row.read && pay.date <= row.read)))) {
          const most = Math.max(0, ...group.map(row => row.left));
          for (const row of group) lowerMinimum(row,sent);
          sent = Math.max(0, sent - most);
        }
        // A proved posted Savings payment buys the goal and, by the same
        // actual issuer credit, may meet this period's statement minimum.
        // Goal allocation never releases a projected future minimum or alters
        // the Budget purchase list. Count only the cash not already applied
        // to an occurrence above; an unpaired or disputed payer is no proof.
        const goalCash=goalPart.get(pay)||0;
        if(pay.savings && goalCash>0 && pay.pairedPosted && !pay.minimumHeld && !pay.pending && !pay.disputed && !pay.guessedOnly && !pay.bounced) {
          let sameCash=Math.min(goalCash, Math.max(0,pay.cents-(exactSet ? exactSet.reduce((sum,one)=>sum+one.cents,0) : pay.cents-goalCash)));
          // Also honor a unique actually issued statement already closed
          // before this paired Savings debit, even when its due day comes
          // after payday. A projected/unbilled minimum is not this proof.
          const issued=meets.length===1&&pay.directPurpose&&!meets[0].planned&&meets[0].close&&meets[0].close<pay.date&&meets[0].due>period.end
            && pay.earlySavingsProof?.some(row=>row.due===meets[0].due&&row.cents>0) ? meets[0] : null;
          if(issued)sameCash=Math.min(sameCash,pay.earlySavingsProof.reduce((sum,row)=>sum+(row.due===issued.due?row.cents:0),0));
          // Savings first repays its goal. Its extra issuer-minimum overlap
          // is only the part Bills has left open after the period's payments.
          deferredGoalMinimums.push(()=>{
            for(const group of groups(meets.filter(row=>(row===issued||row.due>=period.start&&row.due<=period.end)&&may(row)))) {
              const cap=row=>row.planned?Math.min(row.left,(pay.savingsMinimumParts||[]).filter(part=>part.obligationId===row.obligationId&&part.scheduledDate===row.scheduled).reduce((sum,part)=>sum+part.cents,0)):row.left;
              const part=Math.min(sameCash,Math.max(0,...group.map(cap))); for(const row of group) lowerMinimum(row,Math.min(part,cap(row))); sameCash-=part;
            }
          });
        }
        // Posted Savings cash left after extinguishing a carried prior
        // minimum may meet the next eligible one; excess over an actual
        // minimum of this period cannot be applied to a second occurrence.
        if (!exactSet && pay.savings && !pay.minimumHeld && !pay.pending && !pay.disputed && !pay.guessedOnly && sent>0
          && meets.length && meets.every(row=>row.due<period.start && row.left===0)
          && !open.some(row=>row.card===pay.card && row.due>=period.start && row.due<=period.end)) {
          const next=open.find(row=>may(row) && row.due>period.end && row.close && !(row.read && pay.date<=row.read));
          if(next) lowerMinimum(next,sent);
        }
      };
      for (const pay of [...period.payments, ...(period.external || [])].sort((a,b) => a.date.localeCompare(b.date) || Number(!!a.external) - Number(!!b.external) || Number(!!a.guessedOnly) - Number(!!b.guessedOnly) || Number(!!a.weekly) - Number(!!b.weekly))) walkPayment(pay);
      // A saved close names no card. Where its cards took more than what left for them, it kept minimums: for a payment it had waited for and that left
      // later (the bank's own row says how much), or, by an older program, every minimum nobody had paid. Those are off already. Only one reading of
      // the difference may fit; where more or none do, nothing is kept and the later period takes it again: too low, never too high.
      if (period.ended && Number.isSafeInteger(period.sealedCredit)) {
        const over = period.sealedCredit - unnamed - [...out.values()].reduce((sum, line) => sum + line.off, 0);
        const unpaid = open.filter(row => row.left === row.cents && row.due >= period.start && row.due <= period.end && period.sealedUnpaidMinimums.some(saved => saved.id === row.obligationId && saved.date === row.due && savingsCents(saved.planned) === row.cents));
        // Also one paid in part: what the close shows as settled is out.
        const owing = open.filter(row => row.left > 0 && row.due >= period.start && row.due <= period.end && !period.sealedMinimums?.some(saved => saved.id === row.obligationId && saved.date === row.due));
        const choices = over > 0 ? [...new Set(owing.map(row => row.card))].map(card => {
          const rows = owing.filter(row => row.card === card), whole = rows.reduce((sum, row) => sum + row.left, 0), own = [];
          const later = (period.sentAfter || []).filter(pay => pay.card === card);
          for (let count = 1; count <= later.length && count <= 3; count++) {
            const cents = Math.min(whole, tried({ ...later[0], cents: later.slice(0, count).reduce((sum, pay) => sum + pay.cents, 0) }).cents);
            if (cents > 0 && !own.some(one => one.cents === cents)) own.push({ card, rows, cents });
          }
          return own;
        }) : [];
        const sum = list => list.reduce((total, one) => total + one.cents, 0), all = over > 0 ? unpaid.map(row => ({ card: row.card, rows: [row], cents: row.cents })) : [];
        let fits = [];
        if (all.length && sum(all) === over) fits = [all];
        else if (choices.length <= 6) {
          const pick = (i, list) => { if (sum(list) > over) return; if (i === choices.length) { if (sum(list) === over) fits.push(list); return; } pick(i + 1, list); for (const one of choices[i]) pick(i + 1, [...list, one]); };
          pick(0, []);
        }
        if (fits.length === 1) for (const one of fits[0]) keep(one.card, one.rows, one.cents);
      }
      for (const settle of deferredGoalMinimums) settle();
      // A canceled payer is no prior repayment of a later due occurrence.
      // Preserve its counted purchase, but require exact matcher overlap
      // before taking the canceled amount off the next minimum.
      for(const returned of period.cancelledPayments||[]) for(const row of open)
        if(row.card===returned.card&&row.due>period.end&&row.close&&returned.date>row.close&&returned.date<row.due)
          row.returnedPurposeCents=Math.min(row.cents,(row.returnedPurposeCents||0)+returned.cents);
      for (const row of excluded) book(row.card).now += row.left;
      for (const id of new Set(open.map(row => row.card))) {
        const card = book(id), most = heldAsked(open.filter(row => row.card === id && row.due <= period.end));
        const line = of(id);
        line.open = most;
        // A credit nobody can explain may be a refund: the purchases it could take back do not stand against the minimum, nor does a bill the card has
        // not shown.
        const bought = period.charges.reduce((sum, row) => sum + (row.card === id ? row.cents : 0), 0);
        const openRows = open.filter(row => row.card === id && row.due <= period.end && unkept(row) > 0);
        const overlap = card.carriedPurchaseMinimum;
        const carriedOverlap = !period.ended && !period.future && overlap && period.start === addDays(overlap.end, 1)
          && openRows.length === 1 && openRows[0].obligationId === overlap.obligationId && openRows[0].scheduled === overlap.scheduled
          && openRows[0].due === overlap.due && openRows[0].left === overlap.left
          && !period.payments.some(pay => !pay.card || pay.card === id)
          && !(period.external || []).some(pay => pay.card === id)
          && !period.returns.some(row => row.card === id || row.boughtOn === id)
          && !(period.unclear?.get(id) > 0) ? Math.min(unkept(openRows[0]), overlap.cents, card.old) : 0;
        line.held = period.ended ? 0 : Math.max(0, most - carriedOverlap - Math.max(0, card.now - card.expected - Math.min(period.unclear?.get(id) || 0, bought)) - (period.covers?.get(id) || 0));
        // A pay-down-only issuer credit of unknown purpose is not a
        // repayment. With no independently proved payer, hold the whole
        // uncertain purchase portion or the unpaid minimum, whichever is
        // larger. A filed receipt and actual merchant refund stay separate.
        if (!period.ended && period.payDown?.has(id) && line.paidBack===0 && period.unclear?.get(id)>0)
          line.held=Math.max(line.held,most,Math.min(bought,period.unclear.get(id)));
        // The same card's unresolved purchase may be what Savings repaid.
        // Its minimum cannot be released by uncertainty about that purpose.
        if (!period.ended && period.payments.some(pay=>pay.card===id && pay.savings && pay.minimumHeld))
          line.held=Math.max(line.held,most);
      }
      // What a card is over its limit today has to be paid back as well (OD-033): the larger of that and the minimum, less what was paid already.
      if (!period.ended) for (const [id, cents] of period.over || []) { const line = of(id), card = book(id); line.held = Math.max(line.held, cents - card.old - card.now - line.paidBack); }
      // Save exact occurrence evidence before the approved planned-minimum
      // partial carry rule changes the next period's reserve.
      const minimumFacts = open.filter(row => row.due >= period.start && row.due <= period.end)
        .map(row => ({ card: row.card, obligationId: row.obligationId, due: row.due, scheduled: row.scheduled, cents: row.cents, left: row.left, provedSends: row.provedSends.slice(),
          ...(period.payments.some(pay => pay.card === row.card && ['waited', 'later'].includes(pay.state)) ? { waited: true } : {}) }));
      // A minimum due here that an earlier period's proved payment met, in all or in part, is published the same way: the page shows what this walk holds.
      const reorderedFacts=open.filter(row=>row.reorderedAt&&(row.reorderedAt===period.start||row.due>=period.start&&row.due<=period.end)
          ||!period.ended&&!row.reorderedAt&&row.due>=period.start&&row.due<=period.end&&row.provedSends.some(send=>send.date<period.start))
        .map(row=>({card:row.card,obligationId:row.obligationId,due:row.due,scheduled:row.scheduled,cents:row.cents,left:row.left,reorderedAt:row.reorderedAt,provedSends:row.provedSends.slice()}));

      if (period.ended) for (const row of open) if (row.planned && row.due<=period.end) {
        // Q4: a partly paid plan alone cannot create a carried liability.
        // A whole prior plan stays open only when that exact saved close proves it unpaid, or while the server knows the period has ended and has no
        // close yet: it was read while it ran, and nothing in it paid this one. Else it would be held in neither period from payday to the save.
        const unpaid = period.awaited || period.sealedUnpaidMinimums?.some(saved=>saved.id===row.obligationId && saved.date===row.due
          && (!saved.scheduledDate||saved.scheduledDate===row.scheduled) && savingsCents(saved.planned)===row.cents && savingsCents(saved.remaining)===row.cents);
        if ((!ask.partPaidPlannedMinimumRolls && row.left<row.cents) || !unpaid) row.left=0;
      }
      // An inferred unnamed receipt alone is not the incumbent proof of a partial carry.
      if(period.ended) for(const row of open) if(!row.planned && row.due<=period.end && row.left>0 && row.left<row.cents && row.receiptOnlyPaid && !row.directPaid && !row.read) row.left=0;
      // A complete saved close's own exact paid obligation remains paid.
      // A later ledger note refile is not a second proof that the original
      // statement reopened. Apply after this period's own arithmetic; do
      // not rewrite the saved record or suppress a proved later reversal.
      if(period.ended)for(const row of open)if(row.due>=period.start&&row.due<=period.end
        && period.sealedMinimums?.some(saved=>saved.id===row.obligationId && saved.date===row.due
          && (!saved.scheduledDate||saved.scheduledDate===row.scheduled) && savingsCents(saved.planned)===row.cents))row.left=0;
      // Only the immediately preceding ended period's remaining minimum can share
      // its reserve with a purchase already counted there; not proof of paid cash.
      // If paid in part, the actual matched payer must have consumed only that
      // period's proved purchases and met exactly this statement, once.
      for (const [id, card] of cards) {
        card.carriedPurchaseMinimum = null;
        if (!period.ended || period.future || card.old > 0 || card.now <= 0 || card.expected > 0
          || period.payments.some(pay => !pay.card)
          || (period.external || []).some(pay => pay.card === id)
          || period.returns.some(row => row.card === id || row.boughtOn === id)
          || period.unclear?.get(id) > 0) continue;
        const rows = open.filter(row => row.card === id && row.due <= period.end && unkept(row) > 0);
        if (rows.length !== 1) continue;
        const row = rows[0];
        if (row.due < period.start || row.kept > 0) continue;
        if (row.planned && !period.awaited && !period.sealedUnpaidMinimums?.some(saved =>
          saved.id === row.obligationId && saved.date === row.due &&
          (!saved.scheduledDate || saved.scheduledDate === row.scheduled) && savingsCents(saved.planned) === row.cents
          && savingsCents(saved.remaining) === row.cents)) continue;
        const purchases = period.charges.filter(charge => charge.card === id);
        const proved = purchases.filter(charge => charge.carryOverlapProof).reduce((sum,charge)=>sum+charge.cents,0);
        const paid = row.cents - row.left, payments = period.payments.filter(pay => pay.card === id);
        if (paid > 0) {
          if (row.planned || !row.directPaid || !payments.length || of(id).off !== 0
            || !purchases.every(charge => charge.carryOverlapProof && savingsDate(charge.date))
            || !payments.every(pay => pay.pairedPosted && pay.plainNote && !pay.pending && !pay.savings && !pay.weekly
              && !pay.disputed && !pay.bounced && !pay.guessedOnly && !pay.minimumHeld && !pay.state
              && savingsDate(pay.date) && purchases.every(charge => charge.date <= pay.date))
            || paid !== payments.reduce((sum,pay)=>sum+pay.cents,0) || paid !== card.nowConsumed
            || paid !== row.provedSends.reduce((sum,send)=>sum+send.cents,0)) continue;
        } else if (payments.length) continue;
        if (proved !== card.now + paid) continue;
        card.carriedPurchaseMinimum = { obligationId: row.obligationId, scheduled: row.scheduled, due: row.due, end: period.end, left: row.left, cents: card.now };
      }
      // A posted pay-down interest charge is inside a physical Bills
      // payment, not another payment purpose. Preserve the published
      // beyond-minimum split while leaving the total cash cost unchanged.
      for (const id of new Set(period.uncounted.filter(row => row.payDownInterest).map(row => row.card))) {
        const line = of(id), due = open.filter(row => row.card === id && row.due >= period.start && row.due <= period.end);
        if (due.length !== 1) continue;
        const sent = period.payments.filter(pay => pay.card === id && !pay.savings && !pay.weekly && !pay.bounced && !pay.disputed)
          .reduce((sum,pay)=>sum+pay.cents,0);
        const beyond = Math.min(line.off, Math.max(0, sent - due[0].cents));
        if (beyond > line.beyond) { line.beyond = beyond; line.beyondCount = Math.max(1,line.beyondCount); }
      }
      for (const [id, card] of cards) Object.assign(of(id), { owed: card.old + card.now });
      const sum = key => [...out.values()].reduce((total, line) => total + line[key], 0);
      const unexplained = period.ended && Number.isSafeInteger(period.sealedCredit) ? period.sealedCredit - sum('off') - unnamed : null;
      return { unexplained, start: period.start, end: period.end, ended: period.ended, minimumFacts, reorderedFacts, crossPeriodReturns: period.crossPeriodReturns || new Set(), paymentCards: new Map(period.payments.map(pay => [pay.id, pay.card])), namedRefs: new Set(period.payments.filter(pay => pay.card && pay.ref).map(pay => pay.ref)), spent: period.spent || [], cards: out, unnamed, off: sum('off') + unnamed, held: sum('held'), dueHere: sum('dueHere') };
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
    const books = withPacketReads(plan,packet,()=>readBooks(plan,asOf,debts,opts,packet));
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
    if (period.crossPeriodReturns.size) return null;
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
    return { cents, adjustment: cents - minimumCents, beyond, reorderedFacts:period.reorderedFacts, namedRefs, unidentifiedCents: period.unnamed, byCard, beyondByCard: new Map([...period.cards].map(([id, line]) => [id, line.beyond])),
      beyondRows: [...period.cards].filter(([, line]) => line.beyond > 0).map(([account, line]) => ({ account, count: line.beyondCount, amount: line.beyond / 100 })).sort((a, b) => a.account.localeCompare(b.account)) };
  }
  function readBooks(plan, asOf, debts, opts, packet) {
    const txs = packet.transactions;
    if (!Array.isArray(txs)) return null;
    const minimumRecon = reconcileCardPurchases(txs, { plan, debts, asOf, packet, paymentDiagnostics: true });
    const minimumProof=minimumRecon?.paymentAllocations;

    const known = [packet.transactionWindow?.startDate, plan?.cardPurchaseCoverage?.opening?.asOf].filter(savingsDate).sort().at(-1)
      ?? txs.map(tx => tx.date).filter(savingsDate).sort()[0] ?? asOf; // a reading that doesn't say where it starts knows nothing before its first row
    const payDown = new Set((plan?.cardPurchaseCoverage?.payDownOnly || []).map(String)), cents = value => savingsCents(value, true) || 0;
    const isCard = id => id != null && (id === 'heloc' || isRevolvingCardAccount({ account: id })), kind = id => (id === 'heloc' ? 'heloc' : payDown.has(id) ? 'payDown' : 'everyday');
    const cycles = [];
    for (let cycle = spendingCycle(plan, asOf); cycle && cycles.length <= PERIODS_BACK && (!known || cycle.start >= known); cycle = spendingCycle(plan, addDays(cycle.start, -1))) cycles.unshift(cycle);
    if (!cycles.length) return null;
    // A charge on a card that neither the Budget nor Bills counts (nobody can say what it is): the household owes it, so it comes off when it is charged.
    const bought = (row, tx) => row.kind === 'movement-unconfirmed' && !!tx && !CardPeriodMovement.returnedPayment(row);
    // Out of pay that is income already, before it reached Bills (provider-observe keptBackLinePayments): it leaves the household as Bills' own money does.
    const keptBack = tx => tx.keptBackLinePayment === true && tx.accountRole === 'household-external';
    const fromSavings = tx => tx.accountRole === 'household-reserve' || accountOf(tx) === DESIGNATED_RESERVE_ID;
    const accountOf = tx => tx.atlasAccountId || tx.account, byId = new Map(txs.map(tx => [tx.id, tx])), sectionOf = new Map(), chargedAt = new Map(), billedHere = new Map();
    // Reconciler-accepted posted two-sided payer ref, not a guess or a single-sided note.
    const provedSavingsPairs = new Map(), txByRef = new Map(txs.map(tx=>[tx.coverageRef,tx]));
    for (const [ref, proof] of minimumProof || []) {
      const payer=minimumProof.payerRefFor?.(ref), issuer=txByRef.get(ref);
      if (payer && proof?.kind==='payment' && proof.status==='reconciled' && issuer?.pending===false && issuer.savingsPostingEvidence==='posted' && issuer.amount<0 && isCard(accountOf(issuer)))
        provedSavingsPairs.set(payer,accountOf(issuer));
    }
    // OD-042/044/056: reuse the incumbent payer/issuer predicates and the reconciler's exact receipt ownership.
    // A single explicit amount note can estimate its one destination until the receipt posts. Competing evidence never does.
    // The line of credit uses its own two-sided transfer proof, not the revolving-card allocator.
    const locLeg=tx=>!!tx?.coverageRef&&tx.pending===false&&tx.savingsPostingEvidence==='posted'&&tx.originalDescriptionKnown===true
      && tx.internalTransferIdentity===true&&!!tx.tfrReference&&!tx.contradictoryEvidence&&!tx.pendingPostedAmbiguous&&!tx.pendingPostedDuplicate&&!tx.isGroup;
    for(const payer of txs) if(locLeg(payer)&&payer.tfrDirection==='TO'&&payer.amount>0&&payer.accountRole==='household-cash'&&payingSidePayment(payer)?.cardId==='heloc') {
      const receipts=txs.filter(row=>locLeg(row)&&row.accountRole==='heloc'&&row.bankTfrReceipt===true&&row.tfrDirection==='FR'&&row.date===payer.date&&row.tfrReference===payer.tfrReference&&cardMoneyCents(row)===-cardMoneyCents(payer));
      const rivals=txs.filter(row=>locLeg(row)&&row.tfrDirection==='TO'&&row.accountRole==='household-cash'&&row.date===payer.date&&row.tfrReference===payer.tfrReference&&cardMoneyCents(row)===cardMoneyCents(payer));
      if(receipts.length===1&&rivals.length===1)provedSavingsPairs.set(payer.coverageRef,'heloc');
    }
    const payerEvidence = minimumRecon?.payerEvidence;
    const compatibleAmount = (tx, card) => {
      if(!payerEvidence || fromSavings(tx) || !card || !tx.coverageRef || tx.cardPaymentNoteByAmount!==true || tx.contradictoryEvidence || tx.pendingPostedAmbiguous || tx.pendingPostedDuplicate) return false;
      if(minimumProof?.minimumPartsFor?.(tx.coverageRef)?.some(part=>part.amount>0)) return true;
      const amount=cardMoneyCents(tx), near=other=>other.date>=addDays(tx.date,-3)&&other.date<=addDays(tx.date,3);
      const candidates=txs.filter(other=>other!==tx && near(other) && ['household-cash','household-reserve'].includes(other.accountRole)
        && cardMoneyCents(other)===amount && !other.isGroup && !skipSplitParent(other,packet) && !other.pendingPostedDuplicate && !!payingSidePayment(other));
      const receipts=txs.filter(other=>near(other)&&isCard(accountOf(other))&&cardMoneyCents(other)===-amount
        && payerEvidence.cardPaymentLanding(other)&&!other.isGroup&&!skipSplitParent(other,packet)&&!other.pendingPostedDuplicate);
      if(receipts.some(other=>accountOf(other)!==card||other.contradictoryEvidence||other.pendingPostedAmbiguous
        || minimumProof?.payerRefFor?.(other.coverageRef)&&minimumProof.payerRefFor(other.coverageRef)!==tx.coverageRef)) return false;
      if(candidates.length===0) {
        const expected=payerEvidence.expectedMinimumCents(addDays(tx.date,-3),addDays(tx.date,3));
        if([...expected].some(([id,values])=>id!==card&&values.includes(amount))) return false;
        return receipts.length<=1;
      }
      // Two or more separately posted equal payments and receipts can be counted as a same-card same-day cohort, not matched by row id.
      return [tx,...candidates].every(other=>other.pending===false&&other.date===tx.date&&other.cardPaymentNoteByAmount===true&&payingSidePayment(other)?.byAmountCard===card)
        && receipts.length===candidates.length+1&&receipts.every(other=>other.pending===false&&other.date===tx.date&&other.coverageRef)
        && new Set(receipts.map(other=>other.coverageRef)).size===receipts.length;
    };
    const posting = entry => (entry?.transactionIds || [entry?.transactionId]).map(id => byId.get(id)).find(tx => tx && isCard(accountOf(tx)));
    const cardBillPlan=(plan.bills||[]).some(bill=>isCard(String(bill?.payingAccount??'')));
    const cardCoverageReuse=cardCoverageHolderFor(plan,asOf,opts);
    for (const cycle of cycles) {
      const window = { ...cycle, id: cycle.start, role: cycle.end < asOf ? 'lookback' : 'active' };
      sectionOf.set(cycle.start, cardBillPlan ? calendarBillSections(plan, asOf, { ...opts, periodWindows: [window], cardCoverageReuse }).bills || [] : []);
    }
    const over = new Map((utilisation(debts, opts.extraFacilities || opts.revolvingExtra, plan)?.rows || [])
      .filter(row => row && row.id !== 'heloc' && isCard(row.id) && cents(row.overLimitBy) > 0).map(row => [String(row.id), cents(row.overLimitBy)]));
    // Card payments an ended period waited or waits for (scripts/period-open-rows.js cardWaits): still `listed` as pending there (`by`: the row),
    // `waited` for though no longer listed, or `later`: the bank has dated the money in a later period. Proved gone, it is not here.
    const waits = (opts.cardWaits || opts.closedPeriods?.cardWaits || []).filter(row => row && savingsDate(row.end) && savingsDate(row.date) && row.date <= row.end
      && isCard(row.card) && Number.isSafeInteger(row.cents) && row.cents > 0);
    const periodOf = date => cycles.find(cycle => date >= cycle.start && date <= cycle.end)?.start ?? null;
    // A bill stands on its card's list from the day Bills counts it or the card shows it, whichever is first.
    for (const cycle of cycles) for (const row of sectionOf.get(cycle.start)) {
      const bill = row.kind === 'bill' && (plan.bills || []).find(one => one?.id === row.id), card = String(bill?.payingAccount ?? '');
      if (!bill || !isCard(card)) continue;
      const entry = (packet.representedActuals || []).find(one => one?.id === row.id && [row.date, row.scheduledDate].includes(one.date)), charge = entry && posting(entry);
      const shown = charge && periodOf(charge.date), at = shown && shown < cycle.start ? shown : cycle.start;
      if (!chargedAt.has(at)) chargedAt.set(at, []);
      chargedAt.get(at).push({ card, cents: cents(billAssignedAmount(row)), tx: charge?.id, uncharged: !charge });
      if (at < cycle.start) billedHere.set(cycle.start, [...(billedHere.get(cycle.start) || []), { card, cents: cents(billAssignedAmount(row)) }]);
    }
    const billTx = new Set([...chargedAt.values()].flat().map(row => row.tx).filter(Boolean));
    // A pending present for the cents of a posted purchase beside it may be that purchase, before its tag arrived: it repays nothing.
    const copied = tx => tx.pending === true && txs.some(row => row !== tx && !billTx.has(row.id) && row.pending === false && row.amount === tx.amount && accountOf(row) === accountOf(tx)
      && row.date >= addDays(tx.date, -5) && row.date <= addDays(tx.date, 5));
    const isGoal = tx => !!tx && !copied(tx) && classifyCurrentPeriodTransaction(tx, plan, { ...opts, packet, currentPeriodActuals: packet })?.tagged === true;
    // The minimum's own category names the card when nothing else on the row does and nothing disagrees.
    const categoryCard = tx => (tx.pending === false && tx.cardPaymentNoteByAmount!==true && packet.cardMinimumOwnership === 'available' && !tx.cardMinimumUnknown && !tx.cardMinimumDisagreement
      && (fromSavings(tx) || tx.cardMinimumOwned === true) && isCard(tx.minimumCategoryDebt)
      && [tx.cardPaymentDestination, tx.cardPaymentNoteDestination].every(id => !id || id === tx.minimumCategoryDebt) ? tx.minimumCategoryDebt : null);
    const ownerMinimum = cardMinimumState(plan,asOf,opts);
    // Only occurrence-specific, independently satisfied and included owner
    // records may stand in place of a ledger debit. Unresolved owner
    // evidence uses the incumbent withholding path.
    if (ownerMinimum.status === 'unavailable' && ownerMinimum.payments.some(row => !row.minimumConfirmationSource)) return null;
    const records = ownerMinimum.payments.filter(row=>!row.minimumConfirmationSource && row.issuerMinimumStatus==='satisfied'
      && row.cashInclusionStatus==='included' && row.additionalCashRequired===0 && !row.householdPaymentEvidence).flatMap(row=>{
      const ob=(plan.obligations || []).find(item=>item.id===row.id && isCard(item.debtId));
      return ob ? [{card:String(ob.debtId),date:row.cashSentOn,cents:cents(row.cashPaid),exactMinimumParts:[{obligationId:row.id,scheduledDate:row.scheduledDate,amount:row.cashPaid}]}] : [];
    });
    const budgetQuestion={plan,asOf,packet,debts:opts.debts,observedCash:opts.observedCash,cardLiveOverlay:opts.cardLiveOverlay};
    const budgetAnswer={...budgetQuestion,answer:reconcileCardPurchases(txs,budgetQuestion)};
    const oldCountedByRef=new Map(), savedDue=new Map();
    const periods = cycles.map(cycle => {
      const ended = cycle.end < asOf, role = ended ? 'lookback' : 'active';
      const budget = calendarHouseholdBudget(plan, asOf, cycle.start, cycle.end, role, { ...opts, cardCoverageReuse },budgetAnswer);
      const sealed = ended && (opts.periodHistory || opts.earlierCloses || []).map(record=>record?.content)
        .filter(content=>content?.kind==='closing' && content.closingState==='complete-at-capture' && content.period?.start===cycle.start&&content.period?.end===cycle.end);
      // A minimum of a saved period is what it was there, whatever the plan says of that row today. (The plan's own dated change is in its occurrences.)
      for(const row of sealed?.length===1?sealed[0].publication?.bills||[]:[])if(row?.kind==='obligation'&&savingsCents(row.planned,true)>0)savedDue.set(row.id+'@'+row.date,savingsCents(row.planned,true));
      const saved=sealed?.length===1?sealed[0]:null,savedSurplus=saved?.publication?.closeStackSurplus;
      const savedKnown=Number.isFinite(savedSurplus?.amount)&&['period-formula','posted-payday-transfer'].includes(savedSurplus.basis)&&['calculated','estimated'].includes(savedSurplus.trust);
      const countedProof=(row,tx)=>savedKnown&&!(minimumRecon?.publication?.unconfirmedCards||[]).some(card=>card.cardId===String(row.account)&&(card.carried||card.periods?.includes(null)||card.periods?.includes(cycle.start)))
        &&(budget?.items||[]).some(item=>(item.recon||[]).some(piece=>piece.id===row.id&&String(piece.account)===String(row.account)&&cents(piece.amount)===cents(row.amount))&&!item.withheldReason&&!item.pendingAllocation
          &&saved.publication.householdBudget?.some(old=>old.id===item.id&&Number.isFinite(old.spent)&&cents(old.spent)===cents(item.spent))
          &&(!tx?.firstListedAt||saved.provenance?.fetchedAt&&tx.firstListedAt<=saved.provenance.fetchedAt));

      const priorMinimumUnsettled=ended&&(minimumRecon?.publication?.minimumCoverage||[]).some(row=>row.date>=cycle.start&&row.date<=cycle.end
        && (!Number.isFinite(row.due)||!Number.isFinite(row.covered)||row.covered<row.due));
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
      // A period that has ended and is not saved counts what its cards still list as pending as the save will once it has posted. Each of these rows
      // holds that save open (scripts/period-open-rows.js openRows), so none is ever in a record. Presents are counted below.
      const pendingOf = card => (!ended ? card.pending || [] : saved ? [] : (CardPeriodMovement.endedPending.get(card) || []).filter(row => {
        const tx = byId.get(row.id);
        return tx && !tx.pendingPostedDuplicate && !tx.cardPendingExcess && !provedPostedPaymentSuccessor(tx, packet) && !isGoal(tx);
      }));
      // What the ledger calls a transfer, a refund or income while the card shows a charge: nobody can say, so it comes off beside the Budget, also where
      // the Budget listed it.
      for (const card of movement?.cards || []) for (const row of [...(card.posted || []), ...pendingOf(card)]) {
        if (row.kind === 'movement-unconfirmed' && !row.chargeCategoryUnconfirmed && counted.has(row.id) && counted.get(row.id).amount > 0 && bought(row, byId.get(row.id))) counted.delete(row.id);
      }
      // Nor does a row whose own evidence contradicts itself.
      for (const id of counted.keys()) { const tx = byId.get(id); if (tx?.isGroup === true || tx?.contradictoryEvidence === true) doubled.set(id, false); }
      // A genuine grouped purchase/return has a child reference, not an
      // independent group-heading debit. Use only the exact already resolved
      // same-card share of a posted credit to prove such a purchase.
      const shares=new Map(), groupedPurchases=new Set();
      for(const row of counted.values())if(row.amount<0&&!doubled.has(row.id)){
        const tx=byId.get(row.id), share=tx&&moneyBackShare(tx,packet,plan,opts,cycle.start,ended?cycle.end:asOf);
        shares.set(row.id,share);
        if(tx?.pending===false&&tx.savingsPostingEvidence==='posted'&&!tx.contradictoryEvidence&&!tx.pendingPostedAmbiguous&&!tx.pendingPostedDuplicate)
          for(const part of share?.purchases||[])if(part.ref&&part.account===String(row.account)&&part.cents>0)groupedPurchases.add(part.ref);
      }
      for (const row of counted.values()) {
        if (doubled.has(row.id)) { if (doubled.get(row.id)) covers.set(String(row.account), (covers.get(String(row.account)) || 0) + cents(row.amount)); continue; }
        if (row.amount > 0) {
          const tx=byId.get(row.id), postedPurchase=!!tx&&tx.pending===false&&tx.savingsPostingEvidence==='posted'&&!!tx.coverageRef
            && !tx.contradictoryEvidence&&!tx.pendingPostedAmbiguous&&!tx.pendingPostedDuplicate&&!tx.isGroup&&(tx.parentId==null||groupedPurchases.has(tx.coverageRef));
          // Did the Budget take it off for certain? Its saved close says so, or, while there is none, the period's own settled reading.
          const counts=postedPurchase&&(saved?countedProof(row,tx):!priorMinimumUnsettled)&&Number.isFinite(budget?.hold)&&(budget.items||[]).some(item=>!item.withheldReason&&!item.pendingAllocation&&Number.isFinite(item.hold)
            && (item.recon||[]).some(piece=>piece.id===row.id&&piece.amount===row.amount&&piece.account===row.account));
          // Minimum uncertainty does not erase independent exact prior Budget inclusion.
          const carryOverlapProof = ended && postedPurchase && Number.isFinite(budget?.hold) &&
            (budget.items || []).some(item => !item.withheldReason && !item.pendingAllocation && Number.isFinite(item.hold)
              && (item.recon || []).some(piece => piece.id === row.id && String(piece.account) === String(row.account) && cents(piece.amount) === cents(row.amount))
              && (!saved || savedKnown && saved.publication.householdBudget?.some(old => old.id === item.id && Number.isFinite(old.spent) && cents(old.spent) === cents(item.spent))
                && (!tx?.firstListedAt || saved.provenance?.fetchedAt && tx.firstListedAt <= saved.provenance.fetchedAt)));
          charges.push({card:String(row.account),cents:cents(row.amount),date:tx?.date,postedPurchase,carryOverlapProof,deductionProved:saved?postedPurchase&&countedProof(row,tx):ended&&counts});
          if(counts)
            oldCountedByRef.set(tx.coverageRef,{card:String(row.account),date:tx.date,cents:cents(row.amount)});

        }
        else {
          // Read only the exact existing Budget refund's proved shares.
          // A credit on another card cannot settle its original's debt.
          let left=-cents(row.amount);
          const share=shares.get(row.id);
          for(const part of share?.purchases || []) {
            if(!isCard(part.account)||!(part.cents>0))continue;
            const amount=Math.min(left,part.cents);
            if(amount>0)returns.push({card:String(row.account),boughtOn:part.account,cents:amount,late:!!part.late});
            left-=amount;
          }
          if(left>0)returns.push({card:String(row.account),cents:left});
        }
      }
      // An issuer may reverse an old payment with positive signed
      // payment wording, not its separate reversal flag. Qualify it only
      // beside the bank's own exact posted return and an earlier proved
      // same-card payer, never by amount alone or an unknown deposit.
      const lateReversed = new Set();
      const exactLateReturn=(card,tx)=>{
        if(!tx || tx.pending!==false || tx.savingsPostingEvidence!=='posted' || tx.issuerPositivePaymentWords!==true
          || !tx.coverageRef || tx.contradictoryEvidence || tx.pendingPostedAmbiguous || tx.pendingPostedDuplicate) return false;
        const n=cardMoneyCents(tx);
        if(!(n>0))return false;
        const backs=txs.filter(other=>other.date===tx.date && other.pending===false && other.savingsPostingEvidence==='posted'
          && ['household-cash','household-reserve'].includes(other.accountRole) && other.internalTransferIdentity===true
          && !other.externalCashDeposit && !other.isIncome && !other.contradictoryEvidence && !other.pendingPostedAmbiguous
          && !other.pendingPostedDuplicate && !other.isGroup && !!other.coverageRef && cardMoneyCents(other)===-n
          && payingSidePayment(other)?.cardId===card);
        if(backs.length!==1 || txs.filter(other=>accountOf(other)===card && other.date===tx.date && cardMoneyCents(other)===n
          && other.issuerPositivePaymentWords===true).length!==1)return false;
        return txs.some(other=>other.date<cycle.start && other.pending===false && other.savingsPostingEvidence==='posted'
          && other.accountRole==='household-cash' && payingSidePayment(other)?.cardId===card && cardMoneyCents(other)>=n
          && !other.contradictoryEvidence && !other.pendingPostedAmbiguous && !other.pendingPostedDuplicate && !!other.coverageRef);
      };
      const excludedLabel = tx => !!tx?.categoryLabel && (plan.budget?.excluded || []).some(row => normalizeCategoryLabel(row?.from || row?.label) === normalizeCategoryLabel(tx.categoryLabel));
      const clean = tx => !!tx && tx.pending === false && tx.savingsPostingEvidence === 'posted'
        && !!tx.coverageRef && txs.filter(other => other.coverageRef === tx.coverageRef).length === 1
        && !skipSplitParent(tx, packet) && tx.isGroup !== true && tx.parentId == null
        && tx.contradictoryEvidence !== true && tx.pendingPostedAmbiguous !== true && tx.pendingPostedDuplicate !== true
        && tx.savingsSpendReviewUncertain !== true && cardMoneyCents(tx) !== null;
      for (const card of movement?.cards || []) for (const row of [...(card.posted || []), ...pendingOf(card)]) {
        if (counted.has(row.id) || billTx.has(row.id)) continue;
        if (CardPeriodMovement.unclearCredit(row)) unclear.set(card.id, (unclear.get(card.id) || 0) - cents(row.amount));
        const tx = byId.get(row.id), goal = isGoal(tx);
        if(row.amount>0 && row.kind==='movement-unconfirmed' && exactLateReturn(card.id,tx)){lateReversed.add(card.id);continue;}
        if (goal) (row.amount > 0 ? goals : returns).push({ card: card.id, cents: Math.abs(cents(row.amount)), goal: true });
        else if (row.amount > 0 && card.id !== 'heloc' && excludedLabel(tx)
          && row.kind === 'movement-unconfirmed' && !CardPeriodMovement.returnedPayment(row)
          && tx.isIncome !== true && tx.cardPaymentIdentity !== true && tx.internalTransferIdentity !== true
          && !['transfer','internal-transfer','refund','income','payment','card-payment','bill-payment','interest'].includes(tx.kindHint)) {
          excluded.push({ card: card.id, date: row.date, cents: cents(row.amount), proved: clean(tx) });
        }
        else if (row.amount > 0 && (row.kind === 'interest' ? !INTEREST_WHEN_PAID[kind(card.id)] : kind(card.id) !== 'heloc' && bought(row, tx))) uncounted.push({ card: card.id, cents: cents(row.amount), payDownInterest: row.kind === 'interest' && kind(card.id) === 'payDown',
          exactInterest:row.kind==='interest'&&clean(tx)&&(!tx.firstListedAt||saved?.provenance?.fetchedAt&&tx.firstListedAt<=saved.provenance.fetchedAt)
            && !(minimumRecon?.publication?.unconfirmedCards||[]).some(one=>one.cardId===card.id&&(one.carried||one.periods?.includes(null)||one.periods?.includes(cycle.start))) });
      }
      // A later correction of the close (the payday transfer) does not repeat its terms: the close's own stand.
      const savedTerms=saved&&(saved.publication.predictedEndingBalanceTerms||saved.publication.originalClose?.predictedEndingBalanceTerms);
      const interestExact=savedKnown&&uncounted.length>0&&uncounted.every(row=>row.exactInterest), interestTotal=interestExact?cents(savedTerms?.manualCardPaymentBeyondMinimum):0;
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
      const awaited = ended && !saved && [...waits, ...(opts.closedPeriods?.waitingPaymentFigures || [])].some(row => row?.end === cycle.end) || ended && !saved && [...(opts.closedPeriods?.unsavedEnds || []), ...(opts.closedPeriods?.waitsOver || []), ...(opts.waitingEstimateEnds || [])].includes(cycle.end);
      const waiting = ended && !saved ? waits.filter(row => row.end === cycle.end) : [], listed = new Set(waiting.filter(row => row.state === 'listed').map(row => row.by));
      const sent = txs.filter(tx => tx.amount > 0 && (tx.pending === false || tx.pending === true && listed.has(tx.id) && !provedPostedPaymentSuccessor(tx, packet) || !ended && tx.pending === true && tx.pendingPostedDuplicate !== true && (fromSavings(tx)||householdCashLocationId(tx)===BILLS_ACCOUNT_ID)) && tx.date >= cycle.start && tx.date <= cycle.end && !isCard(accountOf(tx))
        && (['household-cash', 'household-reserve'].includes(tx.accountRole) || keptBack(tx)) && tx.isGroup !== true && !skipSplitParent(tx,packet) && tx.representedBill !== true && !tx.helocRecurringBillOverlap).sort((a, b) => a.date.localeCompare(b.date));
      // Preserve the incumbent pending Bills-copy rule: each matching posted
      // payer can replace one pending estimate, not another card's debit.
      const copies=new Set();
      for(let i=0;i<sent.length;i++) {
        const tx=sent[i], destination=cardPaymentNoteEvidence(tx)?.destination;
        if(tx.pending!==true || householdCashLocationId(tx)!==BILLS_ACCOUNT_ID || !destination)continue;
        const copy=sent.find(row=>!copies.has(row)&&row.pending===false&&row.savingsPostingEvidence==='posted'
          && householdCashLocationId(row)===BILLS_ACCOUNT_ID&&cardMoneyCents(row)===cardMoneyCents(tx)
          && row.date>=tx.date&&row.date<=addDays(tx.date,3)
          && ![payingSidePayment(row)?.cardId,payingSidePayment(row)?.byAmountCard].some(id=>id&&id!==destination));
        if(copy){copies.add(copy);sent.splice(i--,1);}
      }
      const cameBack = [], credits = new Set(), less = new Map(), bounced = new Map(), crossPeriodReturns = new Set(lateReversed), open = tx => cents(tx.amount) - (less.get(tx) || 0) - (bounced.get(tx) || 0);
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
        if (!(row.amount > 0) || !CardPeriodMovement.returnedPayment(row) || row.kind === 'payment-return-conflict') continue;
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
      const cancelledPayments=[...less,...bounced].filter(([tx,amount])=>amount>0&&cardOf(tx)).map(([tx,amount])=>({card:cardOf(tx),date:tx.date,cents:amount}));
      const returnedOn = new Set([...cancelledPayments.map(back => back.card), ...(movement?.cards || []).filter(card => (card.posted || []).some(row => row.amount > 0 && CardPeriodMovement.returnedPayment(row))).map(card => card.id)]);
      const named = new Map(sent.map(tx => [tx, fromSavings(tx) && tx.cardPaymentNoteByAmount===true ? null : payingSidePayment(tx)?.cardId || null]));
      for (const [tx, id] of named) if (id) claim(tx, id);
      const payments = [];
      for (const [tx, id] of named) {
        const bankNamed=tx.pending===false&&householdCashLocationId(tx)===BILLS_ACCOUNT_ID&&!tx.payeeNamesTwoCards&&!cardPaymentNoteEvidence(tx)&&['mbna','triangle'].includes(tx.cardPaymentDestination)&&!tx.contradictoryEvidence&&!tx.pendingPostedAmbiguous&&!tx.pendingPostedDuplicate&&!cardPaymentDestinationConflict(tx)
          && (tx.merchantKnown===true||tx.originalDescriptionKnown===true)
          // The incumbent paying-side walk owns a current minimum's part
          // payment, including multiple/estimated/recorded-due refusals.
          // A bank-name fallback can only cover its earlier-payment lane.
          && !(plan.obligations||[]).some(row=>row.debtId===tx.cardPaymentDestination&&row.effect==='payment'&&obligationOccurrences(row,cycle.start,cycle.end,null,plan).length)
          ? tx.cardPaymentDestination : null;
        const savings = fromSavings(tx), proved = id || bankNamed || (savings ? null : claim(tx, null)) || categoryCard(tx);
        const suggestion = !proved && !savings && payingSidePayment(tx)?.byAmountCard;
        const guessedOnly = !!suggestion && !compatibleAmount(tx,suggestion);
        const found = proved || suggestion || null;
        if (!found && savings && payingSidePayment(tx)?.byAmountCard) continue; // Savings by amount only is a guess: it repays nothing
        const at = found ? -1 : nameless.findIndex(row => tx.coverageRef && row.ref === tx.coverageRef && row.date === tx.date && row.cents === cents(tx.amount) && row.savings === savings);
        if (!found && at < 0) continue;
        if (at >= 0) nameless.splice(at, 1);
        if (!found && spentCash.has(tx.id)) { spent.push({ id: tx.id, ref: tx.coverageRef, cents: cents(tx.amount) }); continue; } // the Budget counted it as spending: once is enough
        const weekly=!savings&&!keptBack(tx)&&householdCashLocationId(tx)!==BILLS_ACCOUNT_ID;
        const sync=weekly?(packet.syncEvidence||[]).filter(row=>row.id===found):[];
        // A generic Weekly debit can overlap this minimum with an earlier
        // Budget purchase only for its exact accepted payer/receipt's actual
        // prior purchase allocation, never an arbitrary old card balance.
        const weeklyOlderCounted=weekly&&sync.length===1&&sync[0].syncEvidence==='proven'&&sync[0].transactionSyncDay>=asOf&&!(sync[0].cardLagDays>0)
          &&tx.pending===false&&provedSavingsPairs.get(tx.coverageRef)===found&&cardPaymentNoteEvidence(tx)?.destination===found&&cardPaymentNoteEvidence(tx)?.byAmount===false
          &&!tx.cardMinimumNamed&&!tx.cardMinimumMentioned&&!tx.minimumCategoryDebt&&!tx.cardMinimumDisagreement&&!tx.contradictoryEvidence&&!tx.pendingPostedAmbiguous&&!tx.pendingPostedDuplicate
          ? (minimumProof?.purchasePartsFor?.(tx.coverageRef)||[]).reduce((sum,part)=>{
            const old=oldCountedByRef.get(part.ref);return sum+(old&&old.card===found&&old.date===part.date&&old.date<cycle.start?Math.min(old.cents,part.cents):0);
          },0):0;
        const payment = { id: tx.id, ref: tx.coverageRef, card: found, date: tx.date, cents: open(tx), savings, pending: tx.pending === true, guessedOnly, weeklyOlderCounted,
          late: !!tx.firstListedAt && Date.parse(tx.firstListedAt) > Date.parse(saved?.publication?.budgetCloseReadAt ?? saved?.publication?.paydayTransferReadAt ?? saved?.provenance?.fetchedAt),
          directPurpose: !!id || !!bankNamed || !!suggestion && !guessedOnly || tx.cardMinimumOwned===true,
          plainNote: cardPaymentNoteEvidence(tx)?.destination===found&&cardPaymentNoteEvidence(tx)?.byAmount===false,
          earlySavingsProof:savings?(minimumRecon?.publication?.payDownEarlyMinimum||[]).filter(row=>row.savings===true&&row.ref===tx.coverageRef&&row.account===found&&row.date===tx.date).map(row=>({due:row.due,cents:cents(row.amount)})):undefined,
          earlyUnproved: !!suggestion && provedSavingsPairs.get(tx.coverageRef)!==suggestion,
          pairedPosted: tx.pending===false && tx.savingsPostingEvidence==='posted' && provedSavingsPairs.get(tx.coverageRef)===found && !tx.contradictoryEvidence && !tx.pendingPostedAmbiguous && !tx.pendingPostedDuplicate,
          provedSavingsPurchase: savings && !!id && id===found && tx.pending===false && tx.savingsPostingEvidence==='posted' && provedSavingsPairs.get(tx.coverageRef)===found && !tx.contradictoryEvidence && !tx.pendingPostedAmbiguous && !tx.pendingPostedDuplicate,
          minimumHeld: savings && (minimumRecon?.publication?.unconfirmedCards || []).some(card=>card.cardId===found
            && (card.carried || card.periods?.includes(cycle.start) || card.periods?.includes(null))),
          weekly, payDown: payDown.has(found),
          // Of a payment that came back in part, what stayed pays the minimum here: the matcher speaks of the whole payment. And where a payment to this
          // card came back, or may have, its empty answer is a refusal to say which one, not a proof that this one pays no minimum.
          exactMinimumParts: less.get(tx) || returnedOn.has(found) && !minimumProof?.minimumPartsFor?.(tx.coverageRef)?.length ? undefined : minimumProof?.minimumPartsFor?.(tx.coverageRef),
          savingsMinimumParts:savings?minimumProof?.savingsMinimumPartsFor?.(tx.coverageRef):undefined,
          statement: tx.cardMinimumStatement || null, olderStatement: tx.cardMinimumOlderStatement === true, namesMinimum: tx.cardMinimumNamed === true || (tx.pending===false&&tx.minimumCategoryDebt===found&&!!found&&typeof tx.categoryLabel==='string'&&/^Minimum payment - /.test(tx.categoryLabel)&&!tx.cardMinimumDisagreement&&!cardPaymentDestinationConflict(tx)), minimumMentioned: tx.cardMinimumMentioned === true, disputed: tx.cardMinimumDisagreement === true || tx.cardMinimumUnknown === true };
        if (payment.cents > 0) payments.push(payment);
        if (bounced.get(tx)) payments.push({ ...payment, cents: bounced.get(tx), bounced: true });
      }
      // One the bank no longer lists, or has dated later, has no row here: what its period knew of it stands in its place.
      waiting.filter(row => ['waited', 'later'].includes(row.state)).forEach((row, i) => payments.push({ id: 'waiting ' + cycle.start + ' ' + i, ref: null, card: row.card, date: row.date,
        cents: row.cents, savings: false, pending: true, state: row.state, guessedOnly: false, weeklyOlderCounted: 0, directPurpose: true, plainNote: true, earlyUnproved: row.guess === true,
        weekly: row.account !== BILLS_ACCOUNT_ID, payDown: payDown.has(row.card), statement: row.statement || null, olderStatement: row.older === true, namesMinimum: row.names === true, minimumMentioned: row.mentions === true, disputed: false }));
      // A minimum the household itself recorded as sent (sentPayments): the ledger's debit of that amount where there is one, else the record.
      for (const record of records.filter(one => one.date >= cycle.start && one.date <= cycle.end)) {
        const own = payments.find(pay => !pay.savings && !pay.recorded && pay.cents === record.cents && (!pay.card || pay.card === record.card)
          && pay.date >= addDays(record.date, -3) && pay.date <= addDays(record.date, 3));
        if (own?.disputed) continue; // the ledger and the record disagree about it: neither minimum is met
        if (own) Object.assign(own, { card: record.card, recorded: true, exactMinimumParts: record.exactMinimumParts });
        else payments.push({ id: 'recorded ' + record.card + ' ' + record.date, card: record.card, date: record.date, cents: record.cents, savings: false, weekly: false, payDown: payDown.has(record.card), recorded: true, exactMinimumParts: record.exactMinimumParts });
      }
      // Read only the same proof as the card drawer's outside-account lane.
      // A reversal or contradictory leg leaves the original purchase held.
      const externalRows = txs.filter(tx => tx.accountRole === 'household-external' && tx.internalTransferIdentity === true
        && tx.date >= cycle.start && tx.date <= cycle.end && isCard(cardPaymentNoteEvidence(tx)?.destination));
      const external = externalRows.filter(tx => clean(tx) && cardMoneyCents(tx) > 0 && cardPaymentNoteEvidence(tx)?.byAmount === false
        && !externalRows.some(other => other.amount < 0 && cardPaymentNoteEvidence(other)?.destination === cardPaymentNoteEvidence(tx)?.destination)
        && [tx.cardPaymentDestination,tx.minimumCategoryDebt].every(id => !id || id === cardPaymentNoteEvidence(tx)?.destination))
        .map(tx => ({ card: cardPaymentNoteEvidence(tx).destination, date: tx.date, cents: cardMoneyCents(tx), external: true }));
      const sealedMinimums=sealed?.length===1 ? (sealed[0].publication?.bills||[]).filter(row=>row.kind==='obligation'
        && row.status==='PAID' && row.settlement==='represented' && row.remaining===0 && row.confidence==='confirmed') : [];
      const sealedUnpaidMinimums=sealed?.length===1 ? (sealed[0].publication?.bills||[]).filter(row=>row.kind==='obligation' && row.confidence==='confirmed' && row.remaining>0 && row.remaining===row.planned && ['planned','still due','unpaid'].includes(String(row.status).toLowerCase())) : [];
      // What a saved close took off for its cards in all, minimums included. Payments on the line of credit stand in its held cash.
      const sealedLines = savedKnown ? savedLinesTaken({ ...saved.publication, predictedEndingBalanceTerms: savedTerms }, plan) : null;
      const sealedCredit = Number.isSafeInteger(sealedLines?.credit) ? sealedLines.credit + Math.min(sealedLines.held, payments.reduce((sum, pay) => sum + (pay.card === 'heloc' && !pay.savings && !pay.bounced ? pay.cents : 0), 0)) : null;
      return { start: cycle.start, end: cycle.end, through: ended ? cycle.end : asOf, ended, awaited, sealedMinimums, sealedUnpaidMinimums, billedHere: billedHere.get(cycle.start) || [], sealedCredit, interestExact, interestTotal,
        lateCents: payments.reduce((sum, pay) => sum + (pay.late && !pay.savings ? pay.cents : 0), 0), olderMetMinimum:(minimumRecon?.publication?.olderMetMinimum||[]).filter(row=>row.start===cycle.start).map(row=>({...row,cents:cents(row.amount)})), olderGoalDues: [...new Set(payments.map(pay=>pay.card).filter(Boolean))].map(id=>[id,minimumProof?.olderGoalDueFor?.(id,cycle.start)||0]), charges, uncounted, excluded, external, goals, returns, payments, spent, unclear, covers, over, payDown, crossPeriodReturns, cancelledPayments };
    });
    // The periods still to come: the minimums that fall due in them, against what the cards will still be owed.
    for (let i = 0, end = cycles.at(-1).end; i < PERIODS_BACK; i++) {
      const next = spendingCycle(plan, addDays(end, 1));
      if (!next || !(next.end > end)) break;
      periods.push({ start: next.start, end: next.end, ended: false, future: true, through: asOf, charges: [], uncounted: [], goals: [], returns: [], payments: [] });
      end = next.end;
    }
    const first = cycles[0].start, last = addDays(periods.at(-1).end, 45);
    const family = row => { const older = row.continuesRow != null && (plan.obligations || []).find(one => one?.id === row.continuesRow); return older && older !== row ? family(older) : row.id; };
    // A line whose interest is added to the debt states its cash minimum beside it (nonCash, cashPayment).
    const minimums = (plan.obligations || []).filter(row => row && row.debtId != null && (row.nonCash || row.effect === 'payment') && isCard(row.debtId)).flatMap(row =>
      (row.nonCash ? capitalisingCashMinimumOccurrences(row, first, last) : obligationOccurrences(row, first, last, null, plan)).filter(one => one.amount > 0 && one.date >= first).map(one => {
        const scheduled = one.scheduledDate || one.date, read = statementPaymentsReflectedThrough(plan, row.id, scheduled);
        return { card: String(row.debtId), row: family(row), obligationId: row.id, scheduled, due: one.date, close: cardStatementDateForDue(debts, row.debtId, one.date), cents: savedDue.get(row.id + '@' + one.date) ?? cents(one.amount),
          planned: !(row.statementOccurrences || []).some(record => record?.scheduledDate === scheduled), read };
      })).sort((a, b) => a.due.localeCompare(b.due));
    // What household cash sent to a card soon after a period: the only money a minimum kept there can have waited for.
    for (const period of periods) if (Number.isSafeInteger(period.sealedCredit)) period.sentAfter = periods.flatMap(later => later.start > period.end ? later.payments : [])
      .filter(pay => pay.card && !pay.savings && !pay.bounced && !pay.guessedOnly && !pay.pending && pay.date <= addDays(period.end, 14)).sort((a, b) => a.date.localeCompare(b.date));
    // Did the interest of a saved period come off there? Its close names no card, so the walk is asked first: `unexplained` is what the close took off
    // for its cards beyond everything the walk finds for all of them together. Nothing missing: nobody's interest was left out. Less than that: somebody's
    // was, and nobody can say whose, so none of it stands on a list. Where the close's lines do not add up to say so, its total beyond the minimums
    // proves the interest of one card only: where no other card, and no payment nobody named, can have made it.
    const books = walkCards(periods, minimums);
    let read = false;
    for (const [i, period] of periods.entries()) {
      if (!(period.uncounted?.length > 0) || !period.interestExact) continue;
      const { unexplained, unnamed, cards } = books[i], card = period.uncounted[0].card;
      const proved = Number.isSafeInteger(unexplained) ? unexplained === 0 || unexplained === -period.lateCents || unexplained > 0 && !period.sealedUnpaidMinimums.length
        : period.interestTotal > 0 && !unnamed && period.uncounted.every(row => row.card === card)
          && [...cards].every(([id, line]) => id === card ? period.interestTotal >= line.off - line.dueHere : line.off === line.dueHere && !line.beyond);
      const doubt = !proved && (unexplained < 0 || !Number.isSafeInteger(unexplained) && period.interestTotal > 0);
      for (const row of period.uncounted) Object.assign(row, proved ? { deductionProved: true } : doubt ? { doubt: true } : {});
      read ||= proved || doubt;
    }
    return read ? walkCards(periods, minimums) : books;
  }
  return { cardRuleBooks, cardRuleTerm, cardPaymentDoubtOnly, walkCards, CARD_RULE_QUESTIONS: QUESTIONS };
});
