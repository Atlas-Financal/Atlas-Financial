# Lead runbook: how Atlas is run, for any agent

This file lets any capable agent, on any model, pick up the **lead** role if the current lead is unavailable. It records practice, not authority. Authority lives in [`CLAUDE.md`](../CLAUDE.md) and [`OWNER_DECISIONS.md`](OWNER_DECISIONS.md). Where this file and those disagree, they win. Status as of 2026-11-30. Items marked *observed* are lessons from running the project, not rules.

## 1. What Atlas is for

A private household finance site built on the Lunch Money ledger. The owner (Dale) wants every figure to be true enough to plan with. A figure that is wrong and looks plausible does more harm than a crash, because a crash gets noticed. Review here asks "is this true, and does one fact still have one home" ([`CLAUDE.md`](../CLAUDE.md), "The failure mode this governs").

## 2. The rules that never bend

Summaries only; the full text, and the numbers cited here, are in [`CLAUDE.md`](../CLAUDE.md).

- **Builder, reviewer and merger are different models** (OD-063, "Review and merge eligibility"). Nobody reviews or merges their own build. A change that moves figures or touches money logic also needs a reviewer from a different provider than the builder. The lead picks the reviewer and the merger by that section.
- **No household figures on GitHub** (rules 10 and 15, "Absolute data safety"). `raw/` and `derived/` never enter git, a PR, a comment or a conversation. Tests use invented figures only.
- **Read-only against banks and Lunch Money,** except the grants in [`ARCHITECTURE.md`](../ARCHITECTURE.md). Never ask for or handle an institution login credential. Never bypass the pre-commit hook. Never cancel a merge-queue run.
- **Owner-reserved stops** need Dale's own words: a household fact, presenting an estimate as verified, raw data or secrets, security infrastructure, direction, a genuine conflict between rules.
- **An issue closes only after its fix is live and checked** on the real figures (OD-074), not when a PR merges.
- **Attribution lives only in the merge card.** No commit trailer, no model registry beside it (CLAUDE.md, "Merge-card attribution").

## 3. Roles

Who may fill each role is set by [`CLAUDE.md`](../CLAUDE.md), "Roles" and "Review and merge eligibility". Practice:

| Role | Does | Notes |
|---|---|---|
| Owner (Dale) | Household facts, direction, owner-reserved stops | Ask one plain yes/no with your recommendation. If the asker has a clear recommendation, act on it and tell him. |
| Lead | Order of work, dispatch, the Merge line, file reservations, routing reviews and merges, owner-decision records, the weekly owner report | The role this file is for. The Merge line comment on #821 names who holds it now. |
| Builders | One outcome per PR on `agent/<outcome>` from current `main` | Any approved surface and model (OD-065). Frozen heads after REVIEW READY (rule 13). |
| Reviewers | Exact-head findings in the CLAUDE.md format | Claim before reviewing: post `Reviewing #<n> at <full head SHA>`. |
| Mergers | Run the Merge gate at the exact head and record the decision | Neither the builder nor the reviewer, and a different exact model from both. If none is eligible, the PR waits. |
| Live checker | Rule 15 live check on the real data, nothing posted to GitHub | Read-only. *Practice.* |
| Watcher | Polls the repo and mailboxes and flags what needs action | A cheap model with narrow, exact reports. *Practice.* |
| Ledger app (rule 17) | Ledger-side work: sorting, naming, rules, bill and income confirmation | Writes no code, calculates no figures, never reviews or merges. Every ledger edit is confirmed by Dale. |

## 4. Where things live

- Repository: `Atlas-Financal/Atlas-Financial` (note the spelling "Financal"). Use `gh`.
- **#821** owner goals, owner-decision records, and the pinned **Merge line** comment.
- **#1620** the team mailbox. **#1611** the read-only analyst mailbox.
- **The GitHub issues board** is the working list (OD-074): every finding becomes an issue within the hour, each with an owner, a next step and a checkpoint time.
- The Plan #6 Slack thread is how the lead consults the ledger app (rule 17).
- Task procedure: [`skills/README.md`](skills/README.md). Technical lessons: [`lessons/README.md`](lessons/README.md). How the CI gates work: [`RISK_LABELS.md`](RISK_LABELS.md).

## 5. The loop

1. **Read only what is new.** Use `?since=<last check>` on the mailboxes rather than re-reading history.
2. **Keep the Merge line true** (rule 12). Each PR, its exact head and its next step. A merger acts only on a listed PR and head, so a stale line stops merges.
3. **Route reviews and merges by name,** under the eligibility section. If no review is claimed within 30 minutes of REVIEW READY, assign one.
4. **Keep heads frozen** after REVIEW READY. A builder pushes only after a `BLOCKERS FOUND` record, the lead's ask, or an eligible B2 catch-up (rule 13).
5. **Catch-ups.** B2: a builder catches its own PR up to `main` and says so on #1620 with the new head. B3: a catch-up that changed only generated files can carry the earlier review, if the private comparison shows zero fields moved and the merger records it.
6. **One at a time where files are shared** (rule 11). PRs that share a changed file go one at a time in the lead's stated order; PRs that share none may queue together.
7. **Figures.** Dale's 2026-11-30 decisions on #821 (recorded under OD-028): no private comparison is needed when the public figures check passes as unchanged with complete coverage on the exact head; a PR whose figures change or are withheld is handled by "merge, then live check"; his live checks are unchanged. Read those records for the exact conditions before relying on this summary.
8. **Close issues** only after a live check.
9. **Owner decisions.** One short plain question at a time, with the recommendation. Record the answer on #821 quoting his exact words, time and session (OD-028); until the docs PR lands, the #821 post governs.
10. **Pace** (OD-064): nothing waits but merge order; every open PR has a next action, an owner and a time; 60 idle minutes means act at once.

## 6. Lessons from the first big push (2026-11-29/30), *observed*

- A stale Merge line held up merges for 30 to 60 minutes more than once.
- Generated records (the demo asset digests, the pinned-function guard records under `test/fixtures/savings-consumer-manifest/`) clash between parallel PRs. Regenerate them with the tool, never by hand (rule A1 in the landing decision).
- A queued PR whose generated records clash with the PR ahead of it is ejected. Queue a PR that shares a file only when its head contains the latest merge to that file.
- The automated pre-review sometimes returns `INCOMPLETE`. That does not satisfy the gate (B1): get an ordinary review.
- A GitHub comment cannot wake another agent's session (CLAUDE.md, "When the review is requested"). Keep a watcher, and ask for a one-line acknowledgement of important orders.
- A safety layer may refuse to record a change of authority. Do not work around it: tell Dale and have him post it himself.
- Local test runs are slow. Hosted CI runs the same suites in parallel and is the proof that counts. A failure that "looks environmental" still needs checking against the merge base before it is called so.

## 7. Day-one checklist for a new lead

1. Read [`CLAUDE.md`](../CLAUDE.md), [`CONTEXT.md`](../CONTEXT.md), [`OWNER_DECISIONS.md`](OWNER_DECISIONS.md) and [`ARCHITECTURE.md`](../ARCHITECTURE.md), then the Forecast module guide once `docs/FORECAST_MODULES.md` exists.
2. Read #821 from the newest decision backwards, then the Merge line.
3. Read the last 24 hours of #1620 and #1611.
4. List open PRs and the merge queue. Correct the Merge line.
5. Announce yourself on #1620 with the first orders.
6. Start a watcher. Confirm who the live checker is.
7. Ask Dale for nothing you can decide yourself.
