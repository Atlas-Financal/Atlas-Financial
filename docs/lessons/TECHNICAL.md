# Technical lessons (non-authoritative)

Engineering lessons only. Not household truth, not owner policy, not
Forecast, not a second authority. Rules:
[`README.md`](README.md).

## L-001. Page scripts must not compute household financial answers

- **Status:** active
- **Evidence:** `B73`; `ARCHITECTURE.md` records the homepage that
  published `$1,650/wk` beside `$0/wk` because two pieces of code
  answered the same question; closed by moving recorded decisions
  into `Forecast`.
- **Lesson:** If a page needs a number that does not exist yet, add it
  to `public/forecast.js` and render the result. A page-side
  calculator is an unnamed authority.
- **Not:** a weekly cap, a substitute for the incumbent table, or
  permission to add a second planner.

## L-002. A test of the producing function proves consistency, not correctness

- **Status:** active
- **Evidence:** `AGENTS.md` ("The proof has to be independent");
  `CLAUDE.md` Current-State Verification Gate; build-strategy M3.
- **Lesson:** Reconcile a household-facing figure against a second
  method, an institution number, or a total that has to agree.
- **Not:** a claim that `npm test` is optional, or a household fact.

## L-003. Exact-head means the pull request head, not `workflow_run.head_sha`

- **Status:** active
- **Evidence:** the retired paid-review workflow history (its suites,
  `test-github-pr-head-sync.js` and `test-atlas-review-block.js`, were
  removed with the retired scripts under #822; see git history).
  `pull_request` dispatchers run on `refs/pull/<n>/merge`, so
  `workflow_run.head_sha` is that synthetic merge commit.
- **Lesson:** Compare review freshness to the associated PR head (or
  the merge commit's second parent). Do not equate
  `workflow_run.head_sha` to the live head.
- **Not:** a second review lane, a merge lock, or ChatGPT identity
  enforcement in CI.

## L-004. Copied work-state in always-loaded docs drifts

- **Status:** active
- **Evidence:** `CONTEXT.md` records a second read order that lived
  there until 2026-08-12 and had already omitted documents the
  router listed; `ARCHITECTURE.md` Tier 1 records a copied gap list
  that called MBNA / Affirm unknown while `BACKLOG.md` had capture
  complete.
- **Lesson:** Do not copy current progress, suite inventories, or
  sequencing into `ARCHITECTURE.md` or `CONTEXT.md`. Point at
  `BACKLOG.md` and the build strategy.
- **Not:** a freeze on those files, or a household balance.

## L-005. Source intake and interviews are not facts or policy

- **Status:** active
- **Evidence:** `docs/MASTER_PLAN_REQUIREMENTS.md` ("two boundaries
  this file has already crossed");
  `docs/household_interviews/README.md`.
- **Lesson:** File attributed speech as interview evidence and
  document-established facts as intake. Promoting either to verified
  standing fact or joint policy is a separate owner-reserved step.
- **Not:** a payroll number, a provider choice, or a shared target.

## L-006. Live household cents in behaviour tests become a false specification

- **Status:** active
- **Evidence:** `B92` / `AF-TEST-01`; `test-refresh-isolation.js`.
  Before the unpin, changing Chequing A broke 8 suites / 61
  assertions.
- **Lesson:** Engine behaviour uses synthetic fixtures and independent
  arithmetic. Live cents belong only in deliberately live
  reconciliation. A copied household figure is not a specification.
- **Not:** permission to weaken an invariant, or a current balance.

## L-007. A posted card charge is a new row, not the pending row updated

- **Status:** active
- **Evidence:** #2141 7410869348 (Lunch Money pending-row restatement);
  #821 7399793204 (OD-089: first evidence of a purchase counts, on
  savings-item charges and on bills);
  `ARCHITECTURE.md`, "Read-only provider observation" (the provider's
  pending→posted link is explicit metadata; merchant, date and amount
  similarity is not identity); `public/forecast-card-purchase-matching.js`
  (`boundedPurchaseTwin` requires distinct ids);
  `scripts/provider-observe.js` (`distinctPendingByPosted` needs a
  different provider predecessor).
- **Fact:** Lunch Money does not flip `is_pending` on the same id. A
  posting arrives as a new posted row with a new id. The pending row may
  linger beside it or vanish later. No Lunch Money field on the posted row
  points back; category, tags and notes are not copied automatically.
- **Why:** counting both rows counts one purchase twice. The visible
  duplicate is a lifecycle, not a second purchase.
- **How to apply:** count one purchase once: the first qualified evidence
  counts. **Decided (OD-089):** a pending Lunch Money transaction counts
  as paid, with no `Pending` or `to confirm` marker, on savings-item
  charges and on bills — qualified, sorted Savings purchase evidence or
  matched Bills payment evidence on the applicable surface, with
  ambiguous and unrelated rows excluded. Later ledger evidence reconciles
  silently with no double count. **Still in draft:** owner-reported
  evidence (an invoice or other reported high-confidence evidence via
  D9); do not treat a reported entry as settled paid evidence until the
  D9 owner decisions land. The rule does not extend to generic card spend
  or repayment. Bind only by explicit linkage or uniquely qualified
  evidence, never by amount, date, merchant or name alone; equal-looking
  rows are not proof of a posted replacement. A pending row is retired
  silently in the same publication that binds its posting. Two genuine
  same-value purchases stay two.
- **Not:** permission to merge, a matching rule of Atlas's own (rule 17),
  a claim that a disappeared row was cancelled, or a general rule that any
  pending row counts as paid outside OD-089's scope.

## L-008. A manual account's balance date is not purchase coverage

- **Status:** active
- **Evidence:** `README.md` (manual accounts use `balance_as_of`, separate
  from object and sync timestamps); #1965 7397556774 (`balance_as_of` sits
  beside `balance`; editing the balance can set it alone); #1965 7396962387
  (an older balance alone is not proof of coverage); #1965 7397295925 (a
  stale manual balance alone does not trigger the hold); #1965 7400008840
  (roll-forward needs a qualified opening and complete movements);
  `scripts/server-observation-memory.js` (`displayHoldCodes` names
  `card-purchase-coverage-unconfirmed`, not a balance date).
- **Fact:** A manual account carries one semantic balance date
  (`balance_as_of`). Updating a manual card balance does not establish
  purchase coverage. The display hold is unconfirmed purchase coverage,
  not "the balance is old".
- **Why:** a stale balance is not proof of what was bought or paid, and a
  fresh balance date alone does not clear the coverage hold.
- **How to apply:** read purchase coverage from the transactions and
  complete movements through the cutoff, with a qualified opening whose
  inclusion is known. Do not infer coverage from a manual balance date,
  and do not add post-date transactions to an old balance without that
  anchor.
- **Not:** a statement that the household's card balance is correct, or
  permission to change a provider balance.

## L-009. A refresh can qualify at the source and still be held for display

- **Status:** active
- **Evidence:** `scripts/server-live-refresh.js` (`readRetainedStatus`:
  `retainedAsOf`, `current: false`, `displayHold`, `displayHolds`);
  `scripts/server-observation-memory.js` (`displayHoldCodes`);
  `public/forecast-card-purchase-matching.js` (`refreshHoldCards`);
  #2141 7400261967 (the full packet read takes about 45–60 s and the
  client hangs up at 60 s; use the server logs); PR #2161 7411327854
  (DOT: the retained read emits closed scope and aggregate hold codes,
  not card identities; the #2146 log emits closed kind sets, not
  card IDs).
- **Fact:** Source qualification and display publication are separate. A
  qualified refresh can still be held at display time. The retained status
  emits only closed scope and aggregate hold codes: `displayHold` is one
  of `not-observed`, `scoped-card` or `whole-display`, plus the
  `displayHolds` code list, with `current: false`. It never names which
  card holds. `not-observed` means no hold code was observed in the
  retained picture; it does not establish that the latest attempt
  succeeded.
- **Why:** the retained picture is the last published picture, not the
  new attempt; reading one as the other mistakes a hold for a successful
  refresh. A checker that waits on the full packet records a timeout as a
  failure.
- **How to apply:** read the authenticated retained status and the server
  logs for the refresh attempt. Use the attempt-specific server logs to
  establish which attempt a hold belongs to; otherwise report
  `displayHolds` as the cached display status only, and `retainedAsOf`
  as the older picture. Report only the
  supported closed fields (`status`, `current: false`, `retainedAsOf`,
  `displayHold`, `displayHolds`); never name a card as holding from the
  retained status. When the evidence is inconclusive, leave attribution
  unknown and use the server logs for the attempt. Do not read
  `not-observed` as the latest attempt succeeding.
- **Not:** a second refresh status, a substitute for the merge gate, or
  permission to ignore a real hold.

## L-010. The team mailbox rotates at 2,500 comments

- **Status:** active
- **Evidence:** #2141 (mailbox 3; "continues #1965, which is full at 2,500
  comments"); #1965 (mailbox 2; continues #1620, which reached GitHub's
  2,500-comment limit); `CLAUDE.md`, rule 12 (the Merge line stays on
  #821).
- **Fact:** GitHub stops accepting comments at 2,500 on one thread. The
  team mailbox moves to the next numbered issue when the old one fills.
- **Why:** a full thread silently refuses new claims, heads and findings,
  so work posted there is lost.
- **How to apply:** check the current mailbox issue before posting; carry
  claims, REVIEW READY heads and findings pointers to the new thread;
  leave the Merge line on #821.
- **Not:** a new authority or a replacement for the current mailbox; the
  live issue is the record.

## L-011. A generated-records catch-up keeps its review

- **Status:** active
- **Evidence:** `CLAUDE.md`, Merge gate, "Digest-only catch-up (OD-084)"
  and "OD-085"; `docs/OWNER_DECISIONS.md` OD-084 and OD-085; #1965
  7346630557 (OD-084 record); `.github/ISSUE_TEMPLATE/atlas-work.md`
  (digest-only catch-up note).
- **Fact:** A catch-up that changes only generated demo-digest records
  under `scripts/demo-asset-digests/`, plus a clean merge of `main` with
  no hand-resolved file, keeps the PR's existing exact-head review
  (OD-084). OD-085 extends this to Savings guard pin records under
  `test/fixtures/savings-consumer-manifest/guard/` regenerated by their
  own tool in the same catch-up. Carry starts from an eligible prior
  no-blockers review on the previously reviewed head; it waives no other
  gate — the current head still needs green required checks, the re-run
  figures check showing zero fields moved, and every other Merge gate
  item.
- **Why:** those records are mechanical output; re-reviewing them on a
  clean catch-up stalls landing without adding evidence.
- **How to apply:** confirm the changed files are only those records and
  that `main` merged cleanly; re-run the figures check; record the
  previously reviewed head, the new head, that only those files changed,
  and the re-run figures check. Any other changed file or hand-resolved
  file needs normal review on the new head. Start from an eligible prior
  no-blockers review; the carry waives no other gate.
- **Not:** permission to hand-edit those records, to skip the figures
  check, or to carry a review across a non-generated change.

## L-012. The reviewer and the merger must be different exact models

- **Status:** active
- **Evidence:** `CLAUDE.md`, Roles, "Review and merge eligibility"
  (OD-063, OD-080, OD-082, OD-083); `docs/OWNER_DECISIONS.md` OD-082 and
  OD-083; #1620 7294095837; #1965 7344562926 and 7344838895.
- **Fact:** A PR's reviewer of record and its merger must be different
  exact models. The merger may share the builder's exact model, and the
  builder may merge its own PR only when a different exact model reviewed
  that exact head and found no blockers. Nobody merges a PR they
  reviewed. Each records its exact model; an unnamed model counts as its
  whole provider.
- **Why:** independence is a different exact model, not a different
  display name or the same model under another label.
- **How to apply:** read the exact model names in the merge card and
  findings record; check the reviewer differs from the builder and the
  merger differs from the reviewer; a merged head needs that reviewer's
  findings on that exact head.
- **Not:** permission for Atlas to merge, a waiver of the Merge gate, or
  a rule that a model assignment expands a role grant.

## L-013. A payday freeze holds the queue, not the work

- **Status:** active while posted; read the current mailbox before
  relying on it
- **Evidence:** #2141 7401463488 (payday freeze, owner OK'd): no
  figures-moved or core PR queues until the lead posts FREEZE LIFTED;
  auto-safe, test-only, doc-only and log-only PRs may queue one at a time;
  builders keep building and reviewing.
- **Fact:** A payday freeze stops queueing, not building or review.
  Figure-moving and core PRs are built and reviewed but held out of the
  merge queue until the lead lifts the freeze.
- **Why:** if the page blanks when the deposit posts, the team must know
  it was the deposit and not a merge.
- **How to apply:** check the current mailbox for the freeze or lift; keep
  building, reviewing and running figures; hold only the queue entry.
- **Not:** a permanent rule, permission to skip review or figures, or a
  reason to cancel a running merge-queue job.
