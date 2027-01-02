# Running Atlas

For the household owner, one task per page. This is the public guide to the code on main at [`5043a21362787bc09e5a7ced85a6e2aee4cd9245`](https://github.com/Atlas-Financal/Atlas-Financial/commit/5043a21362787bc09e5a7ced85a6e2aee4cd9245). It is not a record of what is enabled or deployed today. Atlas reads the ledger and works out the page; it does not move money. The [current rules](../AGENTS.md) still apply.

Fill in named blanks privately, never in this public file. No household names, real figures, statements, private screenshots, account identifiers, links to private services, or setting values belong here.

## 1. Check the household each week

1. Open Budget, select **This pay period**, and look at the time beside Refresh. It is the time of the picture, not a promise that every bank is current.
2. Check the pay, bills due and paid, actual spending and Surplus. A running period keeps the larger of the whole planned Budget or the whole spent Budget; it does not take the larger amount separately for every category.
3. Open Credit. Check the actual payments, what the card was charged, minimum due dates and what is still owing. An asterisk beside a card or line of credit means its connection failed, the bank read failed, or its own last delivery is at least two days behind a proved peer. It appears only in the running period; it is not a paid mark or a new charge. A fresh answer clears a delay when the evidence clears it. If all accounts are merely quiet together, or a card does not have a feed, lack of new rows alone does not put a star on it. No star does not prove the bank is current.
4. Open Savings and check what is funded, what has been spent and what is still needed. Check anything unclear against the ledger or bank. Never use a dash as zero, an old figure as new proof, or the star as a reason to make another payment.
5. Ask for a short private report on open repairs, the version now running and any live check still owed.

**Owner-only blank:** weekly check day, live-check contact and ordinary ledger contact: ____________________.

Code: [Credit marking](../public/stack-credit.js), [page figures](../public/forecast-page-publication.js).

---

## 2. Open Atlas after a restart or when a bank is slow

- The first page starts loading and reads saved periods from the private archive even without a page already open. It retries if the archive is busy or cannot be read. With warm-up enabled, the server also starts one ordinary read-only refresh when it starts; opening the site can join it. Warm-up is one attempt, not a new polling schedule.
- If history capture is on and the same qualified retained picture can be restored, the page may keep its last good reading and its original date while a new read is under way or refused. It does not make that reading fresh.
- There is a separate optional startup display (`ATLAS_LAST_DISPLAY_CACHE`): only when enabled, a valid earlier reading for the same household, plan and **current pay period** can show a small dated **As of** totals panel while the real page loads. It is display only, not the ledger, a funding plan, or a saved close. The server must first prove the household binding; it is not a guarantee of instant numbers. The panel goes away when the real picture arrives, the period changes, or sign-in is lost. If the stored reading cannot be proved valid, nothing is guessed.
- With no usable picture or display, loading and unavailable figures are expected. Wait for the first read; press Refresh once if needed. If the time stays old or a card is starred, ask the ledger contact to check the connection. If the archive does not answer, leave its past figures unavailable instead of rebuilding them from today's plan.

**Owner-only blank:** whether warm-up, retained pictures and the optional startup display are configured; the normal refresh time and the current live version: ____________________.

Code: [server startup](../server.js), [archive reads](../scripts/period-history-read.js), [retained picture](../scripts/retained-picture-store.js), [optional startup display](../scripts/last-display-store.js).

---

## 3. Check payday and save the ended period

1. On payday open Budget, check that the new pay posted to the right account, then select the ended period. Compare its own pay, bills, spending and payments. A completed period releases unused planned spending; its final Surplus can therefore differ from the running view. It is not the bank's closing balance.
2. The bank decides pending rows, not a timer. All kinds of income, spending, payments and own-account moves in the period count for this check. A row still pending, even if its date moves, keeps the period open without a time limit. Its posted copy must be the same row or a replacement the bank itself links; equal amount and merchant alone do not prove that. Posted rows count by their own date.
3. If a pending row disappears, Atlas waits for **five more separate delivered days from that account after the first whole reading that missed it**. If a restart meant nobody saw the account's period end, it similarly needs the end or five further delivered days after the first later delivery. Five visits on the same day, five calendar days with no bank delivery, or a restart itself do not satisfy this. The saved picture normally carries the wait list over restart; a failed read of that picture is not proof that nothing is missing. After the five delivered days Atlas may save without the missing row, recording that fact; a still-listed pending row or silent account still holds. Other missing posted evidence or incomplete source proof can still refuse a save. A wait still unresolved after seven days is logged for someone to look at.
4. With capture on, a qualified refresh attempts a background save. When timed capture is also on, the server tries the latest ended period even if nobody opens the site, at most once in each of the six 15-minute windows starting at 00:00, 04:00, 08:00, 12:00, 16:00 and 20:00 household Pacific time. The windows are shared across restarts. The timer saves the close only; a qualified refresh also records the new opening (with its real observation date if late) and can catch up older periods.
5. Check again after the bank catches up. A complete close is saved once; subsequent readings do not overwrite its record. The catch-up path may save an eligible older incomplete period as provisional and append the later complete close, but a still-listed pending row prevents even a provisional save. Do not force a close, assign a guessed bank posting, or alter a saved record. A late correction follows its separate authorized record-making rule.

**Owner-only blank:** history settings, required backup and confirmation before a save, which ended period is waiting, and who checks the save privately: ____________________.

Code: [when pending rows are decided](../scripts/period-open-rows.js), [refresh save](../scripts/period-history-refresh-capture.js), [timed save](../scripts/period-history-auto-capture.js).

---

## 4. Read a Savings item

- An open Savings item's planned date (including the year) appears under its name in both its row and sheet, without a prefix. It is not proof of payment. A paid/completed item or an item without a date has no date line.
- A separately planned start day (`savingsFrom`) can keep a goal out of the list, totals and allocation until that day. A qualified posted purchase linked to that precise goal can show it earlier; a pending or ambiguous purchase cannot. Losing the accepted early proof before the start day hides the goal again.
- If an item has the supported ordinary-pay tag, its sheet can show **From savings** and **Paid by us**. Spent includes both supported parts. The ordinary-pay purchase counts once in that pay period and does not use the Savings pot or reduce the amount Savings still needs to provide. A proved refund reduces the corresponding part; an unsupported refund does not count as received.
- Made-up example: a goal of 600 has 100 of spending from Savings and 40 paid by us. Its Spent is 140; from Savings is 100; paid by us is 40. Savings still needs to supply 500 for the original goal, not 460. The 40 already counts in ordinary pay-period spending. A missing proof is a dash, not zero.

**Owner-only blank:** current goal/date/start-day and matching tag list: ____________________.

---

## 5. Work through a problem without changing the books

| What you see | What to do |
|---|---|
| Old time or turning arrow | Refresh once; wait for the new time. Ask about the bank delivery if it stays old. |
| Dashes, blank row or no plan | Find what proof is missing. Do not substitute zero. |
| Dated last view or estimated figure | Check the posted bank evidence before spending. |
| To confirm or possible deposit | Check the deposited pay and its identity. |
| Pending payment, a card star or bill still due | Check the exact row, payer, connection and posted link. Do not pay twice. |
| Wrong minimum or owing | Open Credit and check both sides of the payment and any return. |
| Missing Savings goal or Budget target | Check its start day, date, tag, target and any proved early purchase. |
| Negative Surplus | Check the actual cash and bills due before spending. |
| Missing or provisional past period | Check whether the relevant save exists, is complete and can be read; leave gaps rather than guessing. |
| Chat has not answered | If an edit may have happened, ask for a lookup, not a repeat. |
| Site will not open | Sign in if asked; otherwise check the deployed version and its health; a health check does not prove money figures. |

**For Money chat:** ask about the specific ledger row. Say Yes only to a specific change you understand. If James is configured, ordinary messages can transfer to James when Money certainly did not get them or has not answered after three minutes. A Yes or No stays with whoever asked. Both assistants must claim a specific Yes before an edit when the stand-in is configured; re-read the ledger first. A claim is not a bank lock: it is in server memory, not shared across processes, and does not survive a restart. A late or uncertain answer is not permission to repeat a change. Look up and reconcile the earlier edit first. Ordinary confirmed ledger procedures are separate from this chat consent rule.

**If code is needed:** describe the page, period, and behavior with made-up figures on the [public issues board](https://github.com/Atlas-Financal/Atlas-Financial/issues). Ask for one small repair, a hand-checked failing case that passes after repair, and independent review of the exact new revision. Keep real proof private. See [Repair guide](REPAIR_GUIDE.md) and [stand-in note](MONEY_CHAT_STAND_IN.md).

**Owner-only blank:** Money and James contact details, and who checks a possibly completed edit: ____________________.

---

## 6. Pause or release an update

A release pause is not a signal to edit the ledger. Follow the current posted pause, cutoff and allowed work. A history pause is a separate setting (page 8). The [December 30 decision](https://github.com/Atlas-Financal/Atlas-Financial/issues/821#issuecomment-8233452245) removed the blanket wait for the January check or December save; it does not override a later pause, owner-reserved decision, exact-head review, required checks, figures evidence or the backup requirement before a save.

1. On GitHub, whoever merges checks the exact head, complete Merge Card, primary risk label, the second look when [`AGENTS.md`](../AGENTS.md) section 6 requires it, applicable figures evidence and all required checks. A changed head needs the applicable new review; red, missing, skipped or stale required checks stop it. Review results of **BLOCKERS FOUND** go back for repair; **INCOMPLETE** needs a completed review. After **NO BLOCKERS FOUND** on that exact head the builder may merge. Nobody merges what they reviewed. Never weaken a check to fill a gap.
2. Merge and deployment are different. Render's checked-in configuration requests automatic deploys, but the actual dashboard setting decides what happens. If automatic deploys are off, only an authorized operator starts a deploy of the exact approved version.
3. Confirm the deployment version on Render, then check the affected case on the live Budget page privately. The owner's own real-figures look happens after deployment. Report the checked revision and status only on the issue. If the check fails, leave the issue open with a next step; if the figures unexpectedly moved, raise a revert. Do not treat a green build or health check as financial proof.

**Owner-only blank:** current release pause, authorized lead/merger, live-check contact, Render service and effective deploy setting: ____________________.

---

## 7. Go back a version safely

This is for the authorized owner or operator, not a repair instruction for the ledger.

1. Record the bad running commit, deployment time, symptom and last known good deployment **privately**. Stop additional releases until the lead knows what happened. Check the actual auto-deploy setting so another deployment does not undo the rollback.
2. Before going back, establish whether the selected older version can read the current archive and retained storage without changing it. A code rollback is not a database rollback; the existing history and ledger must stay intact. Ask the lead if compatibility is unproved or new storage was activated. Check the documented backup; do not delete records, reset tables, replace credentials or restore old financial files.
3. In the correct Render service's deploy history, select the exact previous known-good deployment and choose its rollback/redeploy action if the dashboard offers it. Check the action targets that service and revision before confirming. If the dashboard differs, stop and ask rather than choosing another service. Nothing in GitHub history changes just because the host runs older code.
4. Verify the running revision, sign-in, fresh page time and affected calculation. Check the same saved periods and their recorded amounts privately. Do not force a save to prove a rollback. If it is still wrong, keep the release paused.
5. For a lasting correction, ask for a GitHub Revert pull request or a narrow forward repair on the proper base. It gets the same tests, exact-head review and gates as any other change. Recheck the effective deploy setting before enabling a subsequent release.

**Owner-only blank:** Render service link, bad deployment, last good deploy and SHA, actual deploy mode, backup location/status, and rollback authorization: ____________________.

See [Repair guide](REPAIR_GUIDE.md) and [history storage](PRIVATE_PERIOD_HISTORY.md). The guide has not inspected Render, its rollback options, deployed commits or storage.

---

## 8. Know the settings

These exact setting names are supported by the pinned code. The values below describe the code, not the dashboard. The owner or authorized operator keeps **actual values private** and changes nothing just to fill a blank.

| Exact name | What it does in the code |
|---|---|
| `ATLAS_LIVE_OVERLAY` | `live` selects the read-only bank overlay; absent does not select live mode. |
| `ATLAS_LIVE_REFRESH_WARMUP` | Exactly `on` starts one read-only refresh at boot, when eligible. |
| `ATLAS_PERIOD_HISTORY_DATABASE_URL` | Private archive connection. Never publish it. |
| `ATLAS_PERIOD_HISTORY_CAPTURE` | Exactly `on` allows archive and retained-picture writes; another value blocks these writes. Exactly `hold` also blocks archive reads. For example `off` still permits configured reads. |
| `ATLAS_PERIOD_HISTORY_AUTO_CAPTURE` | Exactly `on` **and** capture `on` allow the timed close writer. |
| `ATLAS_LAST_DISPLAY_CACHE` | Exactly `on`, with a configured archive connection and eligible live mode, enables the optional scalar startup display. Separate switch from history capture; do not assume a history pause disables this display. |
| `SITE_PASSWORD`, `SESSION_SECRET` | Website sign-in and cookie secret. |
| `LUNCHMONEY_ACCESS_TOKEN`, `ATLAS_PROVIDER_ACCOUNT_MAP_JSON` | Server-side ledger read access and account mapping. |
| `ATLAS_ASSISTANT_TOKEN` | Separate read-only assistant access, not the website password. |
| `ATLAS_MCP_RESOURCE_URL`, `ATLAS_OAUTH_ISSUER`, `ATLAS_OAUTH_JWKS_URI` | External assistant authorization setup, if configured. |
| `MONEY_WEBHOOK_URL`, `MONEY_WEBHOOK_KEY`, `MONEY_REPLY_KEY` | Money chat routing and authentication. |
| `JAMES_CHAT_KEY` | A usable separate key enables James; absent/invalid means ordinary Money chat, no stand-in. Removing it disables the stand-in at the next start. |
| `ATLAS_WIDGET_KEY_1`, `ATLAS_WIDGET_KEY_2` | One read-only key for each phone's home screen widget ([setup](widget/README.md)). Without a usable one its address does not exist. |

**Owner-only blank:** effective settings checklist (enabled/disabled, no secrets), authentication access owner, standby readiness, storage prerequisite and backup, current release/deploy mode: ____________________.

An environment setting change can restart the service. No setting value, key, URL containing credentials, export of settings, or owner-only blank belongs on GitHub or in public chat. The code also has separate settlement activation settings; this is not the activation guide and no such setting should be added or changed here.

Source: [Render configuration](../render.yaml), [history reader](../scripts/period-history-read.js), [history writers](../scripts/period-history-auto-capture.js), [startup cache](../scripts/last-display-store.js), [chat bridge](../scripts/money-bridge.js).

---

## 9. Who to ask

- **Money** — private questions and permitted ledger corrections.
- **James** — stand-in only when configured and both clients obey the shared claim protocol.
- **Builder** — investigate and repair the assigned result, using independently worked-out figures and invented households. When a second look is required, the builder may merge only after the exact head gets `NO BLOCKERS FOUND` and all other release gates pass.
- **Reviewer** — a fresh session on a different Claude model, without the builder's conversation. Work out an expected result independently and try to break the change; report the model, exact head and findings on the pull request. A reviewer never reviews their own work or merges what they reviewed. If no eligible model is available for a required second look, the change waits. See [section 6 of the current rules](../AGENTS.md#6-a-second-look).
- **Owner** — decide household facts, new rules and reserved permissions. A code merge is not an owner decision.

**Owner-only blank:** current builder, eligible reviewer and live-check contact: ____________________.

---

## 10. When the repository is private

**January 7 checklist for the owner.** Keep the release paused while changing visibility. Do one step at a time; stop if a check cannot be proved. This is a checklist, not permission for someone else to make the change.

### Before the switch

1. In GitHub, open the organization → **Settings** → **Billing & Licensing**. Confirm a plan that enforces branch protection on private organization repositories (Team or Enterprise Cloud). Private merge queues need Enterprise Cloud; the ordinary-PR plan below assumes no queue. Check the included Actions allowance and **Budgets and alerts**. If a spending limit stops Actions, releases must wait, not skip tests. [Rulesets and plans](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/about-rulesets) · [Queue availability](https://docs.github.com/en/pull-requests/how-tos/merge-and-close-pull-requests/merging-a-pull-request-with-a-merge-queue) · [Actions billing](https://docs.github.com/en/billing/concepts/product-billing/github-actions) · [Budgets](https://docs.github.com/en/billing/how-tos/set-up-budgets).
2. Let the queue empty. In the repository's **Settings** → **Rulesets**, record the active main rule, target, protections, check sources and bypass permissions privately. With the release still paused, edit the rule: replace the merge-queue requirement with **Require a pull request before merging** with **Required approvals** left at **0** (everyone works through one GitHub account, which cannot approve its own pull request, so any other number blocks every merge), keeping the same merge method and the project's independent-review policy. Turn on the up-to-date-branch requirement under the status checks. Keep deletion and force-push protection and all six existing checks (below), with the existing GitHub Actions source; do not add any bypass. Save the rule. If the plan cannot enforce this, stop. [Edit a ruleset](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/managing-rulesets-for-a-repository) · [Available rules](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/available-rules-for-rulesets).
3. Open [Render's GitHub App configuration](https://github.com/apps/render/installations/new), choose the repository's organization and verify the repository is included in its allowed repository list. In the Render Dashboard, select the existing service → **Settings**; check that the connected GitHub repository, branch and selected Git credentials are the intended ones and that the credentials can access this private repository. Do not widen access beyond what is needed. If the service is connected only by public clone URL, stop: a private repo requires provider access. Record the current deploy mode and last confirmed good deployment privately. Set the service's Auto-Deploy to Off for the approved migration pause (if already Off, leave it; the repository's `render.yaml` still says automatic, so look again after the switch that it stayed Off); do not change database or ledger settings to make the repository private. [Render Git access](https://render.com/docs/git-provider#fixing-github-app-permissions) · [Deploy settings](https://render.com/docs/deploys#configuring-auto-deploys).

### Make the repository private

4. In GitHub, open this repository → **Settings** → scroll to **Danger Zone** → **Change visibility** → select private. Confirm the correct repository and read the warnings; acknowledge them only if accepted, then confirm making it private. Old public forks remain public, stars/watchers are lost, and some security/Pages features may be lost. Making it private does not erase earlier public copies. Confirm the repository now shows Private. [Visibility change and consequences](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/managing-repository-settings/setting-repository-visibility).

### Check immediately afterwards, before resuming releases

5. Reopen **Settings** → **Rulesets** and check that the rule is active on main, not just saved on screen: no queue; current branch required; no direct pushes in place of a PR; existing protections and these six check names still required:

   - `standard`
   - `refresh-isolation`
   - `Merge card mechanical fields`
   - `Exactly one primary risk label`
   - `Incumbent privacy guard`
   - `Ledger simulator gate`

   Also confirm authorized contributors and existing integration connections can open the now-private repository and a test mailbox notification reaches the intended agent; do not publish a token or broaden access. If any check or protection disappeared, stop. Do not merge the smaller set of GitHub tests (branch `agent/private-ci-once-jan7`) until the protections and one-at-a-time process are verified. [Ruleset verification](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/managing-rulesets-for-a-repository).
6. In Render open that same service → **Deploys** → **Manual Deploy** → option for a specific commit. Select or paste the already-approved, archive-compatible SHA and confirm the deploy only when authorized. Watch the build complete and the selected SHA go live. A restart or rollback might reuse an existing artifact, so it is not proof that Render can fetch the private code. If fetching fails, check the app and Git credential in step 3; the previous successful deploy normally remains live. On the site, privately check sign-in, the refresh time, current figures and saved periods against known evidence. The manual specific-commit deploy turns auto-deploy off; restore only the authorized mode after checks, and if using CI-gated auto-deploy, confirm the merged commit has CI checks (zero checks do not trigger such a deploy). [Manual deployment](https://render.com/docs/deploys#manual-deploys) · [CI-gated deployment](https://render.com/docs/deploys#integrating-with-ci).
7. In GitHub check **Settings** → **Actions** → **General** for the permissions to run the existing workflows. Open **Pull requests**, select one ordinary authorized PR, and inspect its **Checks** tab and the **Actions** run: ensure all applicable suites ran, including when a draft becomes ready, against the current head. Check the six gates, exact-head review, Merge Card, risk label and applicable figures proof; no failed, skipped, missing or stale required result counts as a pass. Confirm the normal merge action is available rather than a queue button. The authorized merger uses the existing merge method and confirmation only after all current rules pass, then checks the resulting main commit and deployment. Merge one PR at a time; if main moves, update the next head and repeat its required checks and review. Do not merge a dummy PR just to test access. [Actions settings](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/enabling-features-for-your-repository/managing-github-actions-settings-for-a-repository) · [Ordinary PR merge](https://docs.github.com/en/pull-requests/how-tos/merge-and-close-pull-requests/merging-a-pull-request).
8. For test minutes, open **Actions** → workflow → run → **Usage** under the run details. For account totals including runner multipliers, return to **Billing & Licensing** → **Usage** (or **Metered usage**). [Job time](https://docs.github.com/en/actions/how-tos/monitor-workflows/view-job-execution-time) · [Metered usage](https://docs.github.com/en/billing/how-tos/products/view-productlicense-use).

### If it fails

9. Leave the release paused. For a failed fetch, keep the private repository and repair Render access first. For a bad deployed version, follow page 7: check storage compatibility and backup, then Render **Deploys** → a known-good eligible deployment → **Rollback** → confirm. Rollback uses an existing artifact and selected older configuration, may include old environment values, disables auto-deploys, and does not undo database changes. Verify again before restoring normal deployment. [Render rollback](https://render.com/docs/rollbacks).
10. Returning to public is a last resort for the owner, not the fix for a missing permission or exhausted minutes. It exposes repository code, issues and Actions history/logs, including activity since the switch. Audit those privately first; if the owner approves exposure, use the same visibility controls in step 4 to select public, then verify or restore the prior ruleset/check configuration, queue (if wanted), compatible CI and authorized Render deploy mode using the same linked pages. Do not assume protections, stars, watchers or fork relationships return unchanged. [GitHub visibility consequences](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/managing-repository-settings/setting-repository-visibility).

**Verified before writing:** official GitHub/Render instructions and the public main ruleset (active, queue present, six checks above, up-to-date requirement not yet enabled). **Not verified:** the purchased plan, allowance, current budget limits, dashboard permissions or service mode, private-repo connector/app access, the post-switch Actions run, merge or deploy; those require the owner's checks on the day. No settings have been changed by this guide.
