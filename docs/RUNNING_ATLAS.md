# Running Atlas

For the owner, from January onward. Atlas helps run the household; it does not move money. [The current rules](../CLAUDE.md) still apply.

## What runs on its own

- The site stays on. When you open it, Atlas asks Lunch Money for a fresh read. It cannot make the bank post a payment. The time on the page tells you how fresh its picture is.
- If history saving is on, a good refresh saves the ended period in the background. If the timed save is on too, it tries when nobody opens the site. It waits for the bank to finish pending rows. A saved close is not a bank balance; later plan changes must not rewrite it.
- A merged fix goes live through Render's automatic deploy. The site restarts. A green health check proves only that the server answers.

**[LEAD: confirm]** Which history switches are on, whether the last good picture survives restart, and whether Money and James are ready. Never turn on a new setting just to fill a gap.

## Your routine

**Each week:** Open Budget, select this pay period and read its time. Check pay received, bills due and paid, spending and Surplus. Open Credit: check the payment list, minimum due and money still owing against what posted. Look at Savings: funded, spent from funds, and still needed. Check uncertainty in Lunch Money or the bank. Ask for a short private report on open repairs, what went live and what still needs checking.

**On payday:** Open Atlas shortly after payday. Check that new pay posted in the right account. Select the ended period and check its own pay, spending and payments. Finished Surplus may differ from running Surplus because unused planned spend is released. Pending rows may hold the save. Check the saved period again after the bank catches up. Do not force a close or fill a blank.

## When something looks odd

| What you see | What to do |
|---|---|
| Old time or turning refresh arrow | Press refresh once; check the time. If still old, ask Money whether the ledger is current. |
| Dash, blank row or no plan | No supported figure. Never treat it as zero; ask what is missing. |
| Estimated or last known figure | Not fresh proof. Check the bank before spending. |
| To confirm or possible deposit | Pay is not proved received. Check the posted deposit. |
| Pending payment or bill still due | Ask Money to check the posted row and its link. Do not pay twice. |
| Wrong card payment, minimum or owing | Open the card list; ask Money to check the payer, note and return. |
| Missing budget target or Savings goal | Ask Money to check the target, date and tag. |
| Cash warning or negative Surplus | Check cash and bills due before spending. |
| Missing or provisional old period | Ask whether its close is saved and complete; leave any gap. |
| Site will not open | Sign in if asked; otherwise check the latest Render deploy. |
| Chat has not answered | Let the stand-in take over if enabled. If an edit may have happened, ask for a lookup, not a repeat. |

## Ask for a fix and check it live

1. Open an issue on the [public GitHub board](https://github.com/Atlas-Financal/Atlas-Financial/issues). Say what looks wrong, which page, current or past period, and if refresh helped. No household names, shops, amounts, statements, private screenshots or passwords. Keep real proof private.
2. Ask Money first for ledger names, rules, tags or payment links. Each ledger edit needs your specific Yes. If code is needed, ask for one small repair from the current version: a failing case worked out by hand with made-up values, a passing test, and a pull request. Never weaken a test to get green.
3. A different model reviews the exact new version. `NO BLOCKERS FOUND` is evidence; `BLOCKERS FOUND` needs repair; `INCOMPLETE` needs a finished review. The reviewer never merges what it reviewed; Atlas never merges. If the version changes, review it again under the rules.
4. Before merge: the lead or eligible merger checks the exact head, Merge Card, risk label, figures evidence and required checks: standard, refresh-isolation, Merge card, risk label, privacy guard and ledger simulator. Missing, stale or red checks stop it. Incomplete figures coverage stays on hold. With no lead, name one yourself or directly decide simpler rules. The Merge line must list the exact head. Never cancel the queue. See [Repair guide](REPAIR_GUIDE.md) and [merge rules](../CLAUDE.md#merge-gate).
5. After merge, check Render shows the expected live version. Refresh Atlas, compare the affected case with the bank privately, and report only confirmed, wrong or no real case on the issue, with the checked revision. The owner checks real figures after deploy, not before. Close only after the live check is good. Otherwise keep a next step.

**If it got worse:** In Render, select the previous good deploy and roll back. Check the page. That is temporary; check the deploy setting before the next repair goes live. On GitHub, ask for a Revert pull request to undo the bad change, with the same review and checks. Do not change the ledger to hide a broken page.

## Who to ask

- **Money:** private ledger questions and proposed corrections. Say Yes only to a named change you understand. No code or merge.
- **James:** stand-in for Money when enabled. A new Yes must name his change. A claim does not survive a restart; uncertain edits must only be looked up, never repeated by the other assistant.
- **Dot:** check issues and tests with invented data; report what passed, failed or remains unknown. Use the [Dot mailbox](https://github.com/Atlas-Financal/Atlas-Financial/pull/2827); it is a permanent draft, not a fix to merge. No private figures or release actions.
- **Atlas:** conflicting rules, product choices or independent review when eligible. Atlas never merges. The owner decides household facts and new permissions.

**[LEAD: fill in]** Current Money/James/Atlas contact links, who will take lead and live-check roles, and the Render service/deploy screen to use. See [Lead runbook](LEAD_RUNBOOK.md). The [James stand-in note](https://github.com/Atlas-Financal/Atlas-Financial/blob/afb2faf1aa24c44de6f26079128aebd02019fe3a/docs/MONEY_CHAT_STAND_IN.md) is on its reviewed branch; confirm it is live before relying on it.
