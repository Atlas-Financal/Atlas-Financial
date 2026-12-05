# Atlas North Star (draft for Dale's edits, 2026-12-04)

## What Atlas is for

Atlas tells the household, at a glance, where the money stands this pay period
and what is safe to spend. Above everything else, it always works.

## Ten principles

1. **It always works.** A page that is nearly right and moving beats a page that
   is exactly right and frozen. Nothing may freeze the page or the refresh. If
   one figure cannot be confirmed, only that figure is left out.
2. **The calendar leads.** The pay period rolls on the pay calendar. It never
   waits for a transaction to prove it (OD-092).
3. **Steady things are deterministic.** Salary, mortgage and bills that land on
   the same day each month, give or take a day or two, are expected on that
   schedule (OD-093).
4. **First proof is the proof.** The first sign that a payment happened (a
   pending row, a debit from Bills, a note naming the card) counts it once,
   immediately. Everything that follows is background (OD-094).
5. **Lunch Money checks; it does not gate.** It confirms and corrects as real
   rows arrive. It never stops the page from updating. Sorting, naming, notes
   and rules on the ledger belong to Grok Bot; Atlas reads them.
6. **Savings are set aside, not spent.** Set-asides count when the money leaves
   Bills. Savings balances are never spending money. Insurance and property tax
   stay savings pairs.
7. **One page, plain words.** The Budget page: income in, bills, budget,
   mortgage, credit, and what is left. Credit shows paid / total. No jargon on
   the page.
8. **Honest about what it does not know.** A figure with no evidence is
   withheld or unknown, never invented. Nothing is presented as verified that
   is not.
9. **Private and read-only.** Atlas never moves money, never holds a bank
   credential, and keeps household details off GitHub and Slack.
10. **Simple beats clever.** A new check is added only to stop a real failure the
    household would feel. A check that freezes the page is a defect.

## How we know it works (the morning walk)

Each morning the live page is checked, line by line, with pass or fail and no
figures:

1. It shows the current pay period.
2. It matches the bank for that period.
3. The credit dropdown shows each card as paid / total.
4. Pending charges count once and count right away.
5. A card minimum counts until a real payment lands.
6. The refresh is not stuck, and its "as of" time is under a day old.
7. Budgets live in Lunch Money, and new categories appear without a code change.
8. No trust-tag words (such as "estimated" or "calculated") on the page. The
   label "Surplus after deductions" stays.

## Who decides

The owner decides what Atlas is for and what "works" means. The lead keeps the
work moving toward this page and records each owner decision. A change is good
when it moves a line above toward pass.

*Draft. Not yet adopted. Owner decisions OD-092 to OD-094 are recorded on #821.*
