# One rule for what a card costs

Every figure here is invented. The sentences are the rule, `rule.js` is the same as arithmetic. It stands under the owner's words of December 21: money that leaves the account Surplus is judged on lowers it, once, unless the Budget already counts what it repays.

## The rule

1. For every card Atlas keeps a **list** of what Surplus already took off and the card is still owed: purchases counted in the Budget, bills from the day Bills counts them (or the card shows them, if that is earlier), interest. A return takes its purchase off the list.
2. What Bills or Weekly pays a card repays the list first, earlier periods before this one. That takes nothing off a second time.
3. What goes beyond the list comes off once, in the period the money left: what the card is still owed after a return that landed elsewhere (#2785), what is missing to its minimum, and older debt. Only a purchase for a Savings goal comes off nowhere; it is repaid after the minimum and before older debt.
4. What Weekly pays on older debt, beyond all of that, takes nothing off, as today. (Question 1.)
5. Money from Savings takes nothing off. It pays the goal, the minimum and older debt, and never the list: that stays for Bills and Weekly.
6. While a period runs, a card also holds the part of its open minimum that is larger than its list. Never both.
7. A finished period holds nothing and is saved. An open minimum goes on into the next period, once, until it is paid. Several open minimums of one card do not add up: the largest counts, a payment lowers all that are due by then, and only when none is open does it meet the next one whose statement has closed.
8. The note says which card. A posted payment with such a note is enough; what the card shows later only confirms it. If the note names an older statement, the money repays earlier periods and older debt, not this period's purchases. If it names the current minimum, it repays nothing of earlier periods. (Question 2.)
9. A card payment whose card nobody knows comes off whole, once, and meets no minimum.
10. A saved period is never changed. What it did not take off counts in the running one. "Paid back" on a card is everything that left for it in the period, equal to its own list of payments.

**A check for every household:** over all periods, what cards took off = the money that left Bills and Weekly for them + what is still on their lists, less what Weekly paid under sentence 4 and what was paid for goals. The order in sentences 2 and 3 only decides the period, never the total.

## Questions, one sentence each

| | Question | Today | Recommended |
|---|---|---|---|
| 1 | Weekly pays a card more than was bought on it: does the rest lower Surplus? (`payer b`: 700 or 640) | no | yes, it is household cash like any other; sentence 4 then goes |
| 2 | The note names this month's minimum, but a purchase of last period is still unpaid: does the money repay that purchase? (`2525 e`: 740 or 800) | no, a tech lead decision (#2656, case 48) | yes, the Budget already counted it; the end of sentence 8 then goes |
| 3 | On a card you are only paying down, does a payment first repay what was bought or charged on it? (`2605 g`, `2525 i`) | running yes, finished no | yes, one rule for all cards. The card rule of December 22 and the sheet of December 23 pull apart here (#2656, case 52) |
| 4 | Only part of a minimum that is planned, not billed, was paid: does the rest roll over? | not at all saved | no: draft #2736 built it so from the owner's words (#821, 7551918654). Ruling B on #2719 would roll both. One never paid at all rolls (OD-055) |

Question 1: as on main, not decided. The bench oracle uses no for Q1 (Weekly excess is excluded from Surplus and from the conservation check), while the other experimental switches remain as before. An explicit settled case is recorded separately when its owner/lead decision overrides a recommendation.

Not a question for the owner: does a new statement's minimum already contain the unpaid older one? Sentence 7 says yes; main holds the larger one too (#2440).

## What it would replace

One walk per card with one answer (list, taken off, held, open minimum, paid back); the pages below only read it.

- `public/forecast-card-purchase-matching.js`, `reconcileCardLedger`: the walk stays the only owner. `payDownBeyond`, `payDownPaid`, `payDownEarly`, `olderMet`, `earlyMet`, `meetNextMinimum`, `cashNotBack` and the offsets of a minimum against purchases become that one answer. The special way of a card that is being paid down goes (after question 3).
- `public/forecast-period-waterfall.js`: `closedMinimumOffset`, `earlierMinimumCents`, `closedCardInterest`, `payDownCash` and `withEarlyPaid` go. Today a finished period takes the whole minimum off as a bill and then tries to give the overlap back; most rows wrong on main are an overlap it did not find.
- `public/forecast-card-period.js`: `deductionOf` reads "held" and "taken off"; `earlyMinimumPayments` goes. The Credit row reads "paid back".
- `public/forecast.js`: `manualCardBeyondMinimumCycle` and `cardTargetBeyondMinimum`. `public/forecast-bills.js`: `coveredCardMinimum` and `helocPayingSideCoverage` ask the walk whether a minimum is met.
- `public/forecast-recommend.js`: `unpaidBill` lets a period close with a minimum still open.

This list comes from reading the code. Nothing of it has been tried.
