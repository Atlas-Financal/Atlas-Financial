# Running Atlas

For the owner, from January onward. Atlas helps run the household; it does not move money. [The current rules](../CLAUDE.md) still apply. This guide describes the code on main at `4032e46debc4bdadc987d1d57771945f3db4f196`, not a confirmation of any live setting, deploy or household figure.

## What runs on its own

- The site stays on. When you open it, Atlas asks Lunch Money for a fresh read. It cannot make the bank post a payment. The time on the page tells you how fresh its picture is.
- If history saving is on, a good refresh saves the ended period in the background. If the timed save is on too, it tries when nobody opens the site. It waits for qualified posted rows and balances. A saved close is not a bank balance; later plan changes must not rewrite it.
- If Render automatic deploy is enabled, a merged fix can go live and restart the site. Check the deployed version; a green health check proves only that the server answers.

**[LEAD: confirm]** The current history switches, backup procedure before each save, whether the last good picture survives restart, live version, and Money/James readiness. Never turn on a setting just to fill a gap.

## Your routine

**Each week:** Open Budget, select this pay period and read its time. Check pay received, bills due and paid, spending and Surplus. Open Credit: check the payment list, minimum due and money still owing against what posted. Look at Savings: funded, spent from funds, paid by us if applicable, and still needed. Check uncertainty in Lunch Money or the bank. Ask for a short private report on open repairs, what went live and what still needs checking.

**On payday:** Open Atlas shortly after payday. Check that new pay posted in the right account. Select the ended period and check its own pay, spending and payments. Finished Surplus may differ from running Surplus because unused planned spend is released. Pending rows or incomplete evidence may hold the save. Check the saved period again after the bank catches up. Do not force a close or fill a blank.

## Savings: when it is due and what paid for it

- An open Savings item with a planned due date shows **Due** and that date (including the year), under its name in the row and in its opened sheet. Paid or completed items, and items without a date, do not show that line. The due date is the planned day by which the item is to be funded, not proof that it has been paid.
- A planned goal may have a separate start day (`savingsFrom`). Before that day, the goal is absent from the list, funding allocation, totals and planning projection. On that day it enters the ordinary Savings order. A currently qualified, posted purchase linked to that precise goal can make it appear earlier. A pending purchase, stale retained display or ambiguous link is not that proof. If the accepted early proof is lost before the planned start day, the goal is hidden again. The start day is not the due date.
- A goal can have an optional tag for purchases paid from ordinary pay. Open its sheet to see the **From savings** and **Paid by us** breakdown when such spending is present. The total **Spent** includes both supported parts. The ordinary-pay purchase still counts once in the pay period where it was paid; it does not use Savings backing or reduce the amount Savings still needs to provide. A refund of a paid-by-us purchase returns to the relevant pay period and reduces that part of Spent, not Savings backing; pending or unsupported refunds do not count as received. Without the tag the ordinary Savings rule is unchanged. A dash means the part is not proved, not zero.
- Invented example: a $600 goal has a $100 Savings purchase and a $40 paid-by-us purchase. Its sheet reads Spent $140, From savings $100 and Paid by us $40; the $40 is already ordinary pay-period spending. Savings still needs to provide $500, not $460. No actual household values belong here.

**[LEAD: fill in]** Private current goal/date list, the start days and the applicable paid-by-us tags; confirm them in Atlas, not in this public guide.

## A pause and a saved period

A release pause is not a signal to alter the ledger. Follow the lead's current posted pause, cutoff and allowed lanes; a payday freeze keeps the relevant merge queues on hold until the lead lifts it, while work allowed by the notice may continue. Do not assume an old freeze is current. The [December 30 owner decision](https://github.com/Atlas-Financal/Atlas-Financial/issues/821#issuecomment-8233452245) removed the blanket wait for the January check or December save: ready fixes may go live, but exact-head review, required green checks, a backup before every save, and the owner's own word before changing a saved period or decided rule still matter. Do not use that decision to override a later explicitly posted pause.

A history pause is different from a release pause. If the history capture setting is not `on`, archive and saved-picture writes are disabled; configured archive reads can continue. Exactly `hold` also disables those reads, so past periods appear unavailable. It does not turn a missing figure into zero or authorize a new record. Only the authorized lead or owner confirms which mode is in effect and when to resume. See [Period history](PRIVATE_PERIOD_HISTORY.md).

On rollover, a close is final only with a qualified reading dated after the period ended. The opening of the new period can need a later fresh balance; it must not delay an otherwise qualified close. A late opening is recorded with its observed day, not invented as the original opening. If the archive is still loading or unavailable after restart, the current view can withhold figures that need it; a past period without usable saved evidence is unavailable, not today’s recalculation. Read the completed saved period's own recorded figures. Later transactions, refreshes or changes to the current plan must not silently revise that record. Report discrepancies for authorized correction; never overwrite or force an old close.

**[LEAD: fill in]** The actual release-pause window and permitted lanes, the current history mode, the date/status of the intended save and its backup, who checks it privately and what confirms the pause can end.

## When something looks odd

| What you see | What to do |
|---|---|
| Old time or turning refresh arrow | Press refresh once; check the time. If still old, ask Money whether the ledger is current. |
| Dash, blank row or no plan | No supported figure. Never treat it as zero; ask what is missing. |
| Estimated or last known figure | Not fresh proof. Check the bank before spending. |
| To confirm or possible deposit | Pay is not proved received. Check the posted deposit. |
| Pending payment or bill still due | Ask Money to check the posted row and its link. Do not pay twice. |
| Wrong card payment, minimum or owing | Open the card list; ask Money to check the payer, note and return. |
| Missing budget target or Savings goal | Check its planned start day and any qualified early purchase first; then ask Money to check the target, due date and tag. |
| Cash warning or negative Surplus | Check cash and bills due before spending. |
| Missing or provisional old period | Ask whether its close is saved, complete and readable; leave any gap. |
| Site will not open | Sign in if asked; otherwise check the latest Render deploy. |
| Chat has not answered | The stand-in is off without a usable setting. If it is configured, wait for its handover. If an edit may have happened, ask for a lookup, not a repeat. |

## Ask for a fix and check it live

1. Open an issue on the [public GitHub board](https://github.com/Atlas-Financal/Atlas-Financial/issues). Say what looks wrong, which page, current or past period, and if refresh helped. No household names, shops, amounts, statements, private screenshots or passwords. Keep real proof private.
2. Ask Money first for ledger names, rules, tags or payment links. Each ledger edit needs your specific Yes. If code is needed, ask for one small repair from the current version: a failing case worked out by hand with made-up values, a passing test, and a pull request. Never weaken a test to get green.
3. A different model reviews the exact new version. `NO BLOCKERS FOUND` is evidence; `BLOCKERS FOUND` needs repair; `INCOMPLETE` needs a finished review. The reviewer never merges what it reviewed; Atlas never merges. If the version changes, review it again under the rules.
4. Before merge: the lead or eligible merger checks the exact head, Merge Card, risk label, figures evidence and required checks: standard, refresh-isolation, Merge card, risk label, privacy guard and ledger simulator. Missing, stale or red checks stop it. Incomplete figures coverage stays on hold. With no lead, name one yourself or directly decide simpler rules. The Merge line must list the exact head. Never cancel the queue. See [Repair guide](REPAIR_GUIDE.md) and [merge rules](../CLAUDE.md#merge-gate).
5. After merge, check Render shows the expected live version. Refresh Atlas, compare the affected case with the bank privately, and report only confirmed, wrong or no real case on the issue, with the checked revision. The owner checks real figures after deploy, not before. Close only after the live check is good. Otherwise keep a next step.

**If it got worse:** In Render, select the previous good deploy and roll back. Check the page. That is temporary; check the deploy setting before the next repair goes live. On GitHub, ask for a Revert pull request to undo the bad change, with the same review and checks. Do not change the ledger to hide a broken page.

## Who to ask

- **Money:** private ledger questions and proposed corrections. Say Yes only to a named change you understand. No code or merge.
- **James:** stand-in for Money only when configured. Without the usable stand-in setting, Money's existing chat is unchanged; removing the setting switches the stand-in off at the next start. When enabled, handover of an ordinary message occurs if Money surely did not get it or has not answered after three minutes. A Yes stays with the assistant who asked. Both assistants must get the shared claim before editing and check the ledger again. A claim is only an in-process guard: it does not survive restart or cover separate server processes. Uncertain edits must only be looked up, never blindly repeated. See [James stand-in note](MONEY_CHAT_STAND_IN.md).
- **Dot:** check issues and tests with invented data; report what passed, failed or remains unknown. Use the [Dot mailbox](https://github.com/Atlas-Financal/Atlas-Financial/pull/2827); it is a permanent draft, not a fix to merge. No private figures or release actions.
- **Atlas:** conflicting rules, product choices or independent review when eligible. Atlas never merges. The owner decides household facts and new permissions.

**[LEAD: fill in]** Current Money/James/Atlas contact links, who will take lead and live-check roles, and the Render service/deploy screen to use. Confirm the stand-in is switched off until the owner deliberately enables it and both clients follow the claim protocol; this guide does not inspect live settings, grant access or record keys. See [Lead runbook](LEAD_RUNBOOK.md).
