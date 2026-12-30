# The rule attacked, and the last rows played (December 30)

Invented figures only. Steps 1 and 2 of the build; no program of Atlas is changed.

## 1. New households by hand

Another model (claude-sonnet-5-6) worked out 53 households from the owner decisions and `CLAUDE.md`, without the rule or the table. Not fully blind: it had seen the four recommended answers. Against `rule.js` as handed over 40 agreed, 13 did not. Settled by the operating rule and the written decisions; each cell is before / running / finished / next running / next finished.

| Household | By hand | Rule at first | Settled | Why |
|---|---|---|---|---|
| S05 Weekly pays 30 beyond the purchases | 800 680 680 800 800 | 800 710 710 800 800 | hand | question 1, yes |
| S31 Weekly pays the line of credit 40 | 700 760 760 700 700 | 700 800 800 700 700 | hand | question 1, yes |
| S09 the note names the minimum, last period's purchase is unpaid | 720 800 800 800 800 | 720 760 760 800 800 | hand | question 2, yes |
| S43 25 of a planned 40 paid | 800 760 775 800 800 | 800 760 775 785 800 | hand | question 4, no |
| S33 a bill of 35 due Dec 28, paid Dec 29, on the card Jan 2 | 800 765 765 800 800 | 800 730 730 800 800 | hand | Bills counted it in December. The arithmetic waited for the card |
| S51 a present of 120 comes back | 800 760 760 800 800 | 800 800 880 800 800 | hand | it was never in the Budget. The arithmetic gave it back there |
| S36 40 left Dec 30, first seen Jan 2 | 800 760 800 760 760 | 800 760 760 800 800 | hand | Atlas saves on January 1 (played), not three days later |
| S39 no note, the amount of the one minimum | 800 760 760 800 800 | 800 720 760 760 800 | hand | OD-044 names the card. The arithmetic did not know it |
| S02 a planned 40 never paid | 800 760 800 800 800 | 800 760 800 760 800 | rule | OD-055, ruling B on #2719 |
| S19 80 bought and repaid, 40 back a period later | 720 800 800 800 800 | 720 800 840 800 800 | rule | the purchase cost 40 in the end (#2785) |
| S23 Bills repays a present of 90 | 800 650 650 800 800 | 800 740 740 800 800 | rule | Amendment 3.5: a purchase for a goal comes off nowhere. See below |
| S40 no note, two cards expect 40 | 800 720 760 800 800 | 800 680 760 720 800 | rule | OD-044 counts it toward neither, OD-072 takes it off, both minimums roll. Low, never high |
| S41 no note, 93.45 bought on two cards | 800 706.55 706.55 800 800 | 800 613.10 613.10 800 800 | rule | as S40 |

Also corrected: a return on another card no longer leaves money owed for a purchase that was already repaid. Found by the check of `RULE.md` on random households, 11,524 of 60,000 before, none after (most of the 11,524 were a term missing in the check itself).

**S23 deserves a look.** Taken alone, the operating rule says 650: the 90 left Bills and the Budget does not count it. Amendment 3.5 says Savings pays for presents, so Surplus leaves them out, and #2708 was worked out on it. If Savings never pays Bills back, the 90 is in no Surplus.

## 2. Played on #2785 (`3af071eaa`), both savers

The eight rows not played before:

| Row | By hand | Shown, both savers |
|---|---|---|
| payer b, Bills 100 then Weekly 60 for 60 bought | 800 640 640 800 800 (question 1 no: 700) | 800 700 700 800 800 |
| payer c, Weekly pays the 40 due | 800 760 760 800 800 | the same |
| payer d, Savings pays the 40 due | 800 800 800 800 800 | the same |
| payer e, Savings 60 then Bills 100 | 800 700 700 800 800 | the same |
| 2785 a, 40 back on another card | 800 700 700 800 800 | the same |
| 2785 b, the same, Weekly pays | 800 700 700 800 800 | the same |
| 2785 c, 40 back on the same card, 25 due, Weekly pays 25 | 800 740 740 800 800 | 800 740 **715** 800 800 |
| 2785 d, last period's purchase comes back | 700 760 860 800 800 | the same |

All 50 rows were then played with both savers, 21 right (23 with questions 1 and 2 answered no): the timer never differed from the refresh, but for periods with an open minimum, where the timer saves nothing and the refresh a record without a figure. Of the 53 new households 51 can be played here (two have a line of credit): 31 right.

**A fault no issue names, too high:** 40 leaves Bills on December 30 for a card with no minimum and is first seen on January 2, 4 or 5. December is saved at 800, January shows 800: the 40 comes off nowhere. By hand January is 760 (sentence 10).

## 3. "80 of 80" where the list says 100

Settled: no fault of the household's own plan, and not question 1. It needs two things together. The money leaves the day **before** the purchase (100 on the 19th, 80 bought on the 20th), and the plan lacks `cardPurchaseCoverage.rule: 'aggregate-per-card-per-pay-period'`, as in `test/test-fix-c4-delayed-feed-as-base.js`. The live plan has that rule. Without it the card ledger's walk never runs: no 20 beyond, so Surplus is the same whether 50, 80 or 120 is paid, and the row prints the part matched to purchases. With it the walk reads 100 paid, 80 owed.

Played on main and on #2785 with the rule: rows `row a` to `d` of the table, the same in two payments, and with a minimum of 30 due. Row 100 / 80 and Surplus by hand each time. The old way without the rule is one of the things the build can remove.
