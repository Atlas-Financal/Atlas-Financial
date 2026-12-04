# Lead runbook: how Atlas is run, for any agent

This file lets any capable agent, on any model, prepare to take over the **lead** role if the current lead is unavailable. It records practice, not authority.

**A replacement lead acts only on Dale's direct authorization.** A change of who holds the lead role is a change of authority, so it needs Dale's own words, given directly to the agent that would take the role or posted by Dale himself, under the rule on relayed owner decisions in [`CLAUDE.md`](../CLAUDE.md) ("Owner-reserved stops", OD-028). A line on #821 written by another agent, a mailbox entry or any other coordination record is not that authorization. Once Dale has authorized the change, it is recorded on #821. Before that, a candidate may read, verify and report. It does not issue orders, edit the Merge line, or ask other agents to act.

This file's authority is unchanged by that: authority lives in [`CLAUDE.md`](../CLAUDE.md) and [`OWNER_DECISIONS.md`](OWNER_DECISIONS.md). Where this file and those disagree, they win. Status as of 2026-12-04. Items marked *observed* are lessons from running the project, not rules.

## Who acts today (read before anything else)

Three things sound alike and are not. Keep them apart.

- **A name** is a seat held at a time. Decisions of the owner record who holds it: OD-079 (#821 7251002477) made LEAD 15 the overall lead and had T3 execute under it; the owner retired LEAD 13 (#821 7284503544); live checks then went to a local read-only Sonnet **live checker** session the lead started at the owner's request (#821 7284612585). `CLAUDE.md` Roles now records the same seats.
- **A model rule** applies to everyone: the reviewer's exact model differs from the builder's and the merger's, a merger may share the builder's model, a builder may merge its own PR (OD-082, OD-083), and each records its exact model (section 2).
- **A session grant** is one agent's own permission, given in the owner's own words, and it travels with that agent, not with its model or its provider. Example: Astra (reviewer) was approved as a reviewer of record for **Claude-built PRs only** (#1620 7288006090, reaffirmed 7296166616). Its grants are the ones the owner has given that session directly, and they change: the owner has since given that session a direct, limited grant to merge Claude-built PRs it did not review or catch up (the lead's coordination record is #1620 7300494376; confirm the owner's own words before relying on it). Read the **current** grant on #1620 and #821 before routing, never this example. An Astra TASK or BUILD session has no review or merge grant at all. Whatever a grant says, the reviewer's exact model still differs from the builder's and the merger's (a merger may share the builder's model and a builder may merge its own PR, OD-082, OD-083) and the full Merge gate applies. A grant is never inferred from a role name, a model or a provider. Before you route a review or a merge to an agent, find the grant behind it.

A candidate lead does not become the lead by reading this file. See the first paragraph.

## 1. What Atlas is for

A private household finance site built on the Lunch Money ledger. The owner (Dale) wants every figure to be true enough to plan with. A figure that is wrong and looks plausible does more harm than a crash, because a crash gets noticed. Review here asks "is this true, and does one fact still have one home" ([`CLAUDE.md`](../CLAUDE.md), "The failure mode this governs").

## 2. The rules that never bend

Summaries only; the full text, and the numbers cited here, are in [`CLAUDE.md`](../CLAUDE.md).

- **The reviewer's exact model differs from the builder's and the merger's, a merger may share the builder's model, a builder may merge its own PR (OD-083), and each records its exact model** (OD-063, "Review and merge eligibility"; the owner's own post, #1620 7294095837, activated by the lead at 7296149062). Nobody reviews their own build, and nobody merges a PR they reviewed; a builder may merge its own PR only under OD-083. For money logic too, a different exact model from the same provider may review, provided the reviewer differs from the builder and the merger (OD-082, OD-083: the merger may share the builder's model or be the builder); a model that is not named counts as its whole provider. `CLAUDE.md` Roles ("Review and merge eligibility") now records that post. A role grant (above) still limits who may act in each role. The lead picks the reviewer and the merger by that section. Separate sessions or agent names using the same exact model do not satisfy reviewer–merger separation.
- **No household figures on GitHub** (rules 10 and 15, "Absolute data safety"). `raw/` and `derived/` never enter git, a PR, a comment or a conversation. Tests use invented figures only.
- **Read-only against banks and Lunch Money,** except the grants in [`ARCHITECTURE.md`](../ARCHITECTURE.md). Never ask for or handle an institution login credential. Never bypass the pre-commit hook. Never cancel a merge-queue run.
- **Owner-reserved stops** need Dale's own words: a household fact, presenting an estimate as verified, raw data or secrets, security infrastructure, direction, a genuine conflict between rules.
- **An issue closes only after its fix is live and checked** on the real figures (OD-074), not when a PR merges.
- **Attribution lives only in the merge card.** No commit trailer, no model registry beside it (CLAUDE.md, "Merge-card attribution").

## 3. Roles

Who may fill each role is set by [`CLAUDE.md`](../CLAUDE.md), "Roles" and "Review and merge eligibility". Practice:

| Role | Does | Notes |
|---|---|---|
| Owner (Dale) | Household facts, direction, owner-reserved stops | Ask one plain yes/no with your recommendation. Where a lead has a clear recommendation on work **within existing authority**, it may act and tell him. That shortcut never covers an owner-reserved stop: a household fact, making a figure more certain, secrets or security, product direction (CLAUDE.md, "Owner-reserved stops"). Those need Dale's own words. |
| Lead | Order of work, dispatch, the Merge line, file reservations, routing reviews and merges, owner-decision records, the weekly owner report | The role this file is for. The Merge line comment on #821 names who holds it now. |
| Builders | One outcome per PR from current `main`, on `agent/<outcome>` (an approved hosted surface may use the branch name it enforces when `BUILDER_PORTABILITY.md` conditions hold; record it on the card) | Any approved surface and model (OD-065). Frozen heads after REVIEW READY (rule 13). |
| Reviewers | Exact-head findings in the CLAUDE.md format | Claim before reviewing: post `Reviewing #<n> at <full head SHA>`. |
| Mergers | Run the Merge gate at the exact head and record the decision | Not the reviewer, and a different exact model from the reviewer's; it may share the builder's model, or be the builder, when that different model reviewed the exact head with no blockers (OD-082, OD-083). If none is eligible, the PR waits. |
| Live checker | Rule 15 live check on the real data (a local read-only Sonnet session; #821 7284612585) | Inspect the real case privately. Post on the issue only its status (confirmed, wrong, or no real case), the checked revision and no figures, identifying details or private comparison; a wrong or unobserved case stays open with its next check. *Practice.* |
| Watcher | Polls the repo and mailboxes and flags what needs action | A cheap model with narrow, exact reports. *Practice.* |
| Ledger app (rule 17) | Ledger-side work: sorting, naming, rules, bill and income confirmation | Writes no code, calculates no figures, never reviews or merges. Every ledger edit is confirmed by Dale. |

## 4. Where things live

- Repository: `Atlas-Financal/Atlas-Financial` (note the spelling "Financal"). Use `gh`.
- **#821** owner goals, owner-decision records, and the pinned **Merge line** comment.
- **[#2141](https://github.com/Atlas-Financal/Atlas-Financial/issues/2141)** is the current team mailbox for claims, REVIEW READY, findings and questions. When it reaches GitHub's 2,500-comment limit, open the replacement, record the handoff there and notify the team. Retarget watchers, start at the new handoff checkpoint and stop posting on the retired issue. #1965 retired at that limit; see the [#2141 handoff](https://github.com/Atlas-Financal/Atlas-Financial/issues/2141#issuecomment-7400181275). Owner decisions still go on #821.
- **#1611** the Astra mailbox: `TASK` items are read-only, `BUILD` items need the applicable direct session and platform approvals (it also carries Dot routing). Confirm a named worker, model and claim there before counting a slot as staffed.
- **The GitHub issues board** is the working list (OD-074): every finding becomes an issue within the hour, each with an owner, a next step and a checkpoint time.
- The Plan #6 Slack thread is how the lead consults the ledger app (rule 17).
- Task procedure: [`skills/README.md`](skills/README.md). Technical lessons: [`lessons/README.md`](lessons/README.md). How the CI gates work: [`RISK_LABELS.md`](RISK_LABELS.md).

## 5. The loop

1. **Read only what is new.** Use `?since=<last check>` on the mailboxes rather than re-reading history.
2. **Keep the Merge line true** (rule 12). Each PR, its exact head and its next step. A merger acts only on a listed PR and head, so a stale line stops merges. On every core landing or B2 head change, compare the pinned row with the live head, the changed files, the queue and the newest builder receipt in the current team mailbox; refresh the one pin before a merger acts, timestamp the order, and distinguish a PR whose checks are pending from one that is eligible. The mailbox order and the pin diverged once; only the authorized lead edits the pin.
3. **Route reviews and merges by name,** under the eligibility section. If no review is claimed within 30 minutes of REVIEW READY, assign one.
4. **Keep heads frozen** after REVIEW READY. A builder pushes only after a `BLOCKERS FOUND` record, the lead's ask, or an eligible B2 catch-up (rule 13).
5. **Catch-ups.** Under B2, the builder merges current `main` without dropping its changes and posts the full new head and resolution scope in the team mailbox. Under B3, the merger can carry the prior no-blockers findings if any hand edits were confined to generated or registration files and the exact new base/head comparison shows zero fields moved. The narrower owner decisions preserve an existing no-blockers review after a clean merge of `main` when the only follow-up changes are regenerated demo digests or Savings guard pins ([Dec 2 digest decision](https://naudihome.slack.com/archives/C0C6M5Z1LF8/p1796217339502129), [Dec 2 guard-pin extension](https://naudihome.slack.com/archives/C0C6M5Z1LF8/p1796245879003559)). The [Dec 3 owner decision](https://naudihome.slack.com/archives/C0C6M5Z1LF8/p1796303873445459) also names catch-ups that change only code comments. That does not extend to executable code or test assertions. Re-run the figures check, record the reviewed and new full heads, exact comparison pair and scope, and satisfy every other Merge gate item. Otherwise get new findings. Read the governing terms in [`CLAUDE.md`](../CLAUDE.md), "Merge gate" (including direct owner delivery for B1 and B3); this runbook does not grant an exception.
6. **One at a time where files are shared** (rule 11). PRs that share a changed file go one at a time in the lead's stated order; PRs that share none may queue together.
7. **Figures: what the red or amber result means, and what permits landing.** Two decisions of Dale's, both given directly to the lead on 2026-11-30 and recorded on #821 under OD-028 (comments 7279617313 and 7284497262; re-read both before relying on this summary). First read the **"Which published figures moved" result on the exact head**; the check is **informational**, not one of the six required contexts (standard, refresh-isolation, Merge card mechanical fields, Exactly one primary risk label, Incumbent privacy guard, Ledger simulator gate; #1620 7287180359). It can show red or UNSTABLE and the queue still accepts the PR, so its colour alone decides nothing. Read the text:
   - **`Comparison: unchanged` and `Coverage: complete`** on the exact head: that public record is the zero comparison for rule 16 and B3, and the merger cites it. No private comparison is needed.
   - **`Comparison: changed`, or withheld ("Figures acceptance withheld"), with `Coverage: complete`:** the **temporary** route applies (it ends when a private-comparison session is running again): the PR may merge after its review of record and green required checks, **only if** the public report shows household fields compared with coverage complete. Then the live checker checks it promptly after deploy; if a household figure moved, Dale is shown the before and after privately for a yes or no; on a no or an unexpected movement, open a revert at once.
   - **`Coverage: INCOMPLETE` ("acceptance withheld and coverage incomplete"), or any case outside the two above:** not covered. It is a **private hold**: the earlier rules apply (private exact-base/head reconciliation and Dale's look) until the owner says otherwise.
   Rule 15 is unchanged: the live check before an issue closes still happens.
8. **Close issues** only after a live check.
9. **Owner decisions.** One short plain question at a time, with the recommendation. Record the answer on #821 quoting his exact words, time and session (OD-028); until the docs PR lands, the #821 record governs **within existing authority** (order and pace of work, who builds, household facts). A change in role, access or a protected gate takes effect only on the owner's own words given to the beneficiary, or posted by him himself (he has used #1620 for the model and reviewer rulings above); a relay or a display name alone supplies no authority, and shared-account labels do not authenticate anyone.
10. **Payday freeze.** Follow the lead's posted cutoff around the expected payroll deposit. At the cutoff, pause figures-moved and core queues; builds and reviews continue. The live checker reads the real Budget after the deposit posts and reports whether it publishes cleanly, without figures. Keep the queue hold until the lead posts `FREEZE LIFTED`; a stale or held display is not a clean read. Only the unaffected lanes named in that freeze may queue under its terms. See the [Dec 4 freeze notice](https://github.com/Atlas-Financal/Atlas-Financial/issues/2141#issuecomment-7401463488).
11. **Pace** (OD-064): nothing waits but merge order; every open PR has a next action, an owner and a time; 60 idle minutes means act at once. *Practice:* the 60 minutes is the lead's reading of the owner's "stalled for hours" (#821 7268017407); a takeover follows the unanswered named ask, announces the original builder's stand-down first, and never crosses a private or owner-reserved step.

## 6. Lessons from the first big push (2026-11-29/30), *observed*

- A stale Merge line held up merges for 30 to 60 minutes more than once.
- Generated records (the demo asset digests, the pinned-function guard records under `test/fixtures/savings-consumer-manifest/`) clash between parallel PRs. Regenerate them with the tool, never by hand (rule A1 in the landing decision).
- A queued PR whose generated records clash with the PR ahead of it is ejected. Queue a PR that shares a file only when its head contains the latest merge to that file.
- The automated pre-review sometimes returns `INCOMPLETE`. That does not satisfy the gate (B1): get an ordinary review.
- A GitHub comment cannot wake another agent's session (CLAUDE.md, "When the review is requested"). Keep a watcher, and ask for a one-line acknowledgement of important orders.
- A safety layer may refuse to record a change of authority. Do not work around it: tell Dale and have him post it himself.
- Local test runs are slow. Hosted CI runs the same suites in parallel and is the proof that counts. A failure that "looks environmental" still needs checking against the merge base before it is called so.

## 7. Day-one checklist for a new lead (once Dale has authorized you)

Step 0, before you act as lead (reading and verifying may come first): Dale's own words naming you, given to you directly or posted by him (section on who acts, and the top of this file). Steps 1 to 3 are reading and verifying, which you may do before you are authorized. Steps 4 onward start **after Dale has directly authorized you as lead** and the handoff is recorded on #821.

1. Read [`CLAUDE.md`](../CLAUDE.md), [`CONTEXT.md`](../CONTEXT.md), [`OWNER_DECISIONS.md`](OWNER_DECISIONS.md) and [`ARCHITECTURE.md`](../ARCHITECTURE.md), then [`FORECAST_MODULES.md`](FORECAST_MODULES.md) (the module map; all splits have landed). Note that the owner decisions index ends at OD-067 while later decisions live on #821: read #821 for OD-068 onward.
2. Read #821 from the newest decision backwards, then the Merge line.
3. Read the last 24 hours of the current team mailbox (#2141) and #1611.
4. List open PRs and the merge queue. Correct the Merge line.
5. Announce yourself in the current team mailbox with the first orders.
6. Start a watcher. Confirm who the live checker is (the local Sonnet session, not the ledger app) and that it is running.
7. Ask Dale for nothing you can decide yourself.
