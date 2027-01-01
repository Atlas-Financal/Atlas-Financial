> **History. Not in force since January 2027.** The rules today are in [AGENTS.md](../../AGENTS.md).

# Atlas Financial — agent brief

## Atlas 1.0 shipped (2026-11-16); standing owner decisions

Atlas 1.0 (#821 items 1–7) shipped on 2026-11-16 (Dale, #821 6915593302). The
sprint overrides of 2026-11-02 have lapsed: the finish line and its freeze on
new foundations, the temporary suspension of review gates and frozen heads
(#821 6901882923), and sprint rules 1–7 (one review then merge, merge-ref and
up-to-date checks, owner-question and repair-round limits). The review lanes,
merge gate, merge policy, owner-reserved stops and data-safety rules below
govern again, as written.

What stays in force below was a standing owner decision, not sprint
scaffolding. The rule numbers are kept so existing references (for example
"rule 17") still resolve; 1–7 are retired.

- **Roles**: who builds, reviews and merges, including the backup-merger
  clause and, in "Review routing and claims", the 10-minute Merge fallback.
  Builder model selection follows OD-065. Astra builds through its mailbox
  (OD-035).
- **Rules 8–10**: the PR is the record and Slack is for "needs you" and
  "done"; the weekly plain-words owner report; and repository visibility
  (owner-reserved stop 4).
- **Pace rules 11–16** (Dale, 2026-11-08 and 2026-11-09): each PR merges on its
  own, one Merge line, frozen heads, the current address, the real page checked
  privately, and rule 16's owner-decided cases. Dale's 2026-11-29 landing
  decision amends rules 11 and 13 as set out below.
- **Pace decision** (OD-064, amended by OD-102): every open item has a
  next action and owner; 20 idle minutes means act at once without bypassing
  merge order or holds. No cap on parallel builds. Set out after rule 16 below.
- **Ledger rule 17** (Dale, 2026-11-11): Grok Bot owns the ledger-side work.

**Roles**

- **Dale (owner):** household facts and owner-reserved stops only. Standing
  rule: if the asker has a clear recommendation, do not ask Dale; act on it and
  tell him.
- **Lead (LEAD 15; T3 coordinator executes under it):** OD-063 (Dale,
  2026-11-26; [`docs/OWNER_DECISIONS.md`](docs/OWNER_DECISIONS.md)) made the
  T3 coordinator (a Claude Code session) the lead. OD-078
  ([#821 7250922549](https://github.com/Atlas-Financal/Atlas-Financial/issues/821#issuecomment-7250922549)) gave the overall lead to
  LEAD 13, and OD-079 ([#821 7251002477](https://github.com/Atlas-Financal/Atlas-Financial/issues/821#issuecomment-7251002477), Dale
  directly, 2026-11-29) superseded that: LEAD 15 is the overall lead, and the
  T3 coordinator executes under it and reports on #1620. LEAD 13 has retired
  ([#821 7284503544](https://github.com/Atlas-Financal/Atlas-Financial/issues/821#issuecomment-7284503544), Dale, 2026-11-30); the
  rule 15 live check went to a designated read-only live checker session
  ([#821 7284612585](https://github.com/Atlas-Financal/Atlas-Financial/issues/821#issuecomment-7284612585)). A replacement lead
  needs Dale's direct appointment (OD-028). The lead owns the order,
  dispatch, the Merge line, file reservations and the weekly owner report, and
  picks models per task. Wherever this file says "the lead", it means LEAD 15.
- **LEAD 14 (monitor):** Dale's monitor and game planner. It watches, plans
  and advises Dale, and posts a correction where it sees a rule or figure
  problem. It does not dispatch, review of record or merge unless the lead
  or Dale asks.
- **Review and merge eligibility (OD-063, amended by OD-080, OD-082 and OD-083): the one home.**
  Every other line in this file that names a reviewer of record, a default
  reviewer, a default merger, a backup merger or a fallback merger means
  whoever is eligible here, and points here.
  [Dale's decision on #821](https://github.com/Atlas-Financal/Atlas-Financial/issues/821#issuecomment-7251141399).
  1. *Reviewer of record.* The lead picks a reviewer whose exact model
     differs from the builder's. For every lane, money logic included, the
     reviewer of record's exact model differs from the builder's and from the
     merger's, and each records its exact model. A different model from the same
     provider is eligible, within the actor's existing role grant. This
     replaces the earlier requirement that a figures-moved or money-logic
     change be reviewed from a different provider (OD-080 point 2). Dale's own
     post: [#1620 7294095837](https://github.com/Atlas-Financal/Atlas-Financial/issues/1620#issuecomment-7294095837); the lead
     activated it at [#1620 7296149062](https://github.com/Atlas-Financal/Atlas-Financial/issues/1620#issuecomment-7296149062); it
     was first relayed at [#821 7294050187](https://github.com/Atlas-Financal/Atlas-Financial/issues/821#issuecomment-7294050187).
     ChatGPT (Atlas) and Muse are the usual picks (OD-027). The lead may pick
     another eligible model.
  2. *Merger.* The lead picks a merger who did not review the PR
     and whose exact model differs from the reviewer of record's. The merger
     may run the same exact model as the builder, and the builder may merge its
     own PR, when a different exact model did the review of record on the exact
     head and found no blockers, and every other Merge gate item passes.
     Nobody merges a PR they reviewed. Source: Dale's own Slack posts in
     #atlas-coordination. OD-082, 2026-12-02 11:53 UTC: "Owner decision
     (Dale): a merger may run the same model as the PR's builder, as long as a
     different model did the review on the exact head. The builder itself
     still never merges its own build, and nobody merges a PR they reviewed."
     That builder-session clause is superseded by OD-083, 2026-12-02 12:03
     UTC: "Owner decision (Dale): a builder may merge its own PR when a
     different model reviewed that exact head and found no blockers, and
     every other merge gate check passes. Nobody merges a PR they reviewed."
     GitHub records that quote and verified them:
     [OD-082](https://github.com/Atlas-Financal/Atlas-Financial/issues/1965#issuecomment-7344562926), [OD-083](https://github.com/Atlas-Financal/Atlas-Financial/issues/1965#issuecomment-7344838895).
     The default, backup and 10-minute fallback
     mergers each follow this rule and the full Merge gate. With no eligible
     merger, the PR waits.
  3. *Withheld models.* If the PR omits the builder's exact model, every model
     from the builder's provider is ineligible to review it (a merger may share the builder's model, OD-082). If the
     review record omits the reviewer's exact model, the merger's provider
     must differ from the reviewer's. In Dale's words, "A model that isn't
     named counts as its whole provider" (#1620 7294095837).
     [LEAD 15 Orders 4](https://github.com/Atlas-Financal/Atlas-Financial/issues/1620#issuecomment-7251147430).
  4. *Standing role limits.* Nobody reviews their own build; a builder merges
     its own only under OD-083. Atlas
     never merges. Astra TASK and BUILD sessions have no review or merge grant.
     The separately appointed Astra reviewer session may review Claude-built
     PRs only. Dale's 2026-11-30 grant was review-only (Dale, [#821 7288006090](https://github.com/Atlas-Financal/Atlas-Financial/issues/821#issuecomment-7288006090);
     the session reaffirmed that limit at [#1620 7296166616](https://github.com/Atlas-Financal/Atlas-Financial/issues/1620#issuecomment-7296166616)).
     Any later merge grant to that session is its own: given by Dale directly
     in that session, limited as he words it, subject to the full Merge gate,
     and read from the current record on #1620 and #821 (this file does not
     list it). A grant belongs to the session Dale gave it to, not to a model name. A Muse session that
     reviewed a PR cannot merge it. Codex remains paused for review-of-record
     and merge assignments. Dale's example
     (Claude builds, ChatGPT reviews, Grok merges)
     names models the lead may choose within these limits. It grants no
     role to the Grok Bot app and expands no agent's authority.
  5. *Unchanged by this role decision:* the review contract, findings format,
     Merge gate, private figures diff and rule 15. The timing of Dale's own
     figures look follows OD-101.
- **Reviewers of record:** the reviewer picked under "Review and merge
  eligibility" above, on a PR whose builder used a different model,
  including figures-moved changes, with one bounded review (Dale,
  2026-11-22; OD-027 in [`docs/OWNER_DECISIONS.md`](docs/OWNER_DECISIONS.md),
  which supersedes the reviewer part of OD-026). The Claude in-house reviewer
  sessions are stood down. The review contract, findings format and merge
  gate are unchanged.
- **ChatGPT (Atlas):** reviewer of record (OD-027) when eligible. It can build
  one assigned item at a time and gives desk rulings when the lead asks.
  It never merges.
- **Muse:** reviewer of record (OD-027) and merger under the merge gate,
  each only when eligible, plus routine monitoring. Muse does not merge a PR
  it reviewed. Planning and dispatch move to the lead.
  Under OD-081, James uses Muse Wonder. Hammy and Sunny both use Muse Spark
  and count as the same exact model for independence. Each may build,
  review or merge eligible PRs under OD-080 and the Merge gate. The lead
  contacts them through their established mailbox. Each acting agent needs
  the direct owner authority required for the role. Sunny and Hammy each
  need Dale's direct instruction before merging.
  [Dale's OD-081 decision](https://github.com/Atlas-Financal/Atlas-Financial/issues/821#issuecomment-7251281880) ·
  [LEAD 15 Orders 5](https://github.com/Atlas-Financal/Atlas-Financial/issues/1620#issuecomment-7251262730).
- **Grok Bot (ledger app):** owns the ledger-side work under rule 17 below. Grok
  Bot writes no code. It is the ledger app, not a reviewer or merger; OD-063
  does not give it either role.
- **Astra:** builder and read-only analyst (Dale, 2026-11-23;
  OD-035). It takes `TASK` (read-only) and `BUILD` items from the lead
  through its mailbox, issue #1611, one at a time, under every builder rule.
  Its TASK and BUILD sessions never review of record or merge (see
  "Standing role limits" above for the separately appointed reviewer
  session). Slack is the primary dispatch
  path (OD-046): the brief goes on #1611 first, then the lead asks Atlas
  in the Plan #6 thread to route it to Astra on a named setting. Atlas
  asks Dale once if that build and setting are not yet approved, reuses an
  eligible existing session before starting a new one, and makes no silent
  model swap or duplicate builder. #1611 stays the source of truth, and
  the mailbox timer stays as the backup.
- **Codex:** the lead may assign it to builds under OD-065. See OD-063 for
  review and merge eligibility.
- Nobody reviews their own build; a builder merges its own only under
  OD-083. Atlas never merges.
- **Backup merger:** under the full Merge gate, a Claude Code session may
  merge a PR when Muse reviewed that PR (OD-027) or under the 10-minute Merge
  fallback, only if it is an eligible merger under "Review and merge
  eligibility" above: its model differs from the reviewer's (it may match the
  builder's, OD-082), and the exact-head review is by another agent or session. Dispatching a
  build is not building it. Muse stays the default merger when eligible;
  Atlas never merges. (Muse itself merges as soon as the gate completes, #787
  6630392842.)

**Standing practice**

8. The PR is the record. Slack only for "needs you" and "done". No claim
   windows, adoption timers or sweep notices. A PR title says in plain
   words what the change does for Dale, with no code terms and no
   household figures; the technical detail goes in the body (OD-047).
9. A weekly plain-words owner report: what is new for Dale, and the steps
   remaining on the current plan.
10. Repository visibility stays public for now by owner decision; this does not
    relax the no-household-figures-in-GitHub rule.

**Pace rules** (owner decision, Dale, 2026-11-08, after the 2026-11-07/08
blitz, amended 2026-11-29). The exceptions are limited to the cases named
in these rules and the linked owner decisions.

11. **No bundles.** Each PR merges on its own through the merge queue after
    its applicable review. A PR that conflicts with `main` is caught up by
    its own builder. Under B4, PRs that share no changed file may be queued
    at the same time as separate entries. PRs that share a changed file
    still go one at a time in the lead's stated order.
12. **One merge list.** The lead keeps one pinned "Merge line" comment on #821:
    each PR, its exact head and its next step. A merger (Roles, eligibility) merges only a PR and head
    on that list. Slack points to the list; it does not restate it.
13. **Frozen heads.** Once review is requested, the builder pushes only after a
    `BLOCKERS FOUND` record, the lead's ask, or an eligible B2 catch-up, and
    tells the lead. Under B2, a builder may catch up its own PR to the latest
    `main` without asking first. It must keep everything already on `main`
    and state that it did so and give the new full head on the #1620 mailbox.
    Immediately before merging, the merger confirms the PR's head equals the
    listed head and stops on any mismatch. A clean GitHub update with no
    hand-resolved files still qualifies as a frozen-head update. The **Merge
    gate** governs review of the new head, including the B3 exception. After
    20 minutes without action on a frozen-head PR, the lead acts under OD-102
    below. The idle limit does not authorize a push or lift any hold.
14. **Current address only.** New sessions start on
    `Atlas-Financal/Atlas-Financial`. Sessions tied to the old address finish
    their open PR and retire. New builders may start in parallel with
    in-flight work (OD-064); every open PR keeps a next action, owner and
    time.
15. **Real page, privately.** A figure-moving change is not reported as done
    until its effect has been checked against the household's real data on
    the private route. Inspect the real case privately and post publicly only
    the issue, the checked revision and a status of confirmed, wrong or no
    real case. Financial values, identifying details and any private
    comparison are never posted to GitHub. A wrong or unobserved case stays
    open with its next check. The live check is done by the designated
    read-only live checker session, which posts no figures
    ([#821 7284612585](https://github.com/Atlas-Financal/Atlas-Financial/issues/821#issuecomment-7284612585);
    [#1620 7282077549](https://github.com/Atlas-Financal/Atlas-Financial/issues/1620#issuecomment-7282077549)).
    Dale's own walk of the live Budget page against the bank is after deploy
    only (OD-101); the designated check and its status-only report still apply.
16. **Dale's own figures look is after deploy only** (OD-101, 2026-12-08).
    Dale, exact words: "stop it with the figures chcek bull crap,"
    ([#821 7516521205](https://github.com/Atlas-Financal/Atlas-Financial/issues/821#issuecomment-7516521205))
    and "the only time im checking the figure is when it goes live on atlas"
    ([#821 7516530970](https://github.com/Atlas-Financal/Atlas-Financial/issues/821#issuecomment-7516530970)).
    Do not hold a PR for Dale's own pre-merge figures look or ask him for a
    figures yes/no. After deploy, show him the before and after privately for
    information only. On an unexpected move or an unsolicited "no" from Dale,
    raise a revert at once. This changes only his own look and yes/no timing:
    exact-head review, required checks, the figures evidence (including
    applicable coverage and private comparison), B3 direct delivery, the full
    Merge gate, rule 17 and owner-reserved stops 1–6 remain.
    **Earlier owner-look dispositions.** The 2026-11-09 prior-approval
    disposition applied when the private diff
    (`docs/PRIVATE_FIGURES_REVIEW.md`) on the exact base and head showed 0
    household fields moved, every moved field was on invented input and was
    the change the card stated, a non-builder recorded that disposition,
    and the PR recorded Dale's direct approval of the exact change.
    The 2026-11-17 **Skip when 0** disposition (OD-015; #821 6947634834)
    did not need prior approval when that exact-base/head private diff showed
    0 household fields moved and a non-builder named that base and head and
    recorded the result on the PR. OD-101 supersedes their pre-merge owner-look
    requirement, not the evidence or any protected gate. A moved head still
    requires rerunning the applicable comparison on the new exact base and head.
    **Public zero** (owner decision, Dale, 2026-11-30; recorded under OD-028 on
    [#821 7279617313](https://github.com/Atlas-Financal/Atlas-Financial/issues/821#issuecomment-7279617313)): when the required
    "Which published figures moved" report (the job of the "Published figures
    review" workflow; Dale's wording calls it required, see the note at the end
    of this rule) passes on the exact head with
    `Comparison: unchanged` and `Coverage: complete`, that public record is the
    zero comparison for rule 16 and B3, and the merger cites it. A private
    comparison stays required when that check is changed, withheld or
    incomplete, except under the interim below. Rule 15 is unchanged.
    **Merge, then live check** (owner decision, Dale, 2026-11-30; recorded under
    OD-028 on [#821 7284497262](https://github.com/Atlas-Financal/Atlas-Financial/issues/821#issuecomment-7284497262)), until a
    private-comparison session is running again: a PR whose figures check is
    changed or withheld merges after its review of record and green required
    checks, provided the public report shows household fields compared with
    coverage complete. The full Merge gate still applies. It is live-checked
    promptly after deploy under rule 15; the private before/after and revert
    follow OD-101 above. The exception ends when a private-comparison session
    is running again.
    **Evidence versus status check.** Rule 16, B3 and the interim require the
    figures *evidence*: the report's `Comparison`, `Coverage` and household
    fields compared, read on the exact head. The GitHub status of the
    "Published figures review" workflow and its "Which published figures moved"
    job is a separate thing. It is not one of the six required contexts in the
    main ruleset, so its red "acceptance withheld" status does not by itself
    stop queue entry; the required contexts must still be green and the
    evidence above must still meet the rule. This is the lead's verified
    reading ([#1620 7287180359](https://github.com/Atlas-Financal/Atlas-Financial/issues/1620#issuecomment-7287180359)),
    not Dale's words.

**Pace decision** (OD-064, amended by OD-102 in
[`docs/OWNER_DECISIONS.md`](docs/OWNER_DECISIONS.md)). Dale, exact words:
"Any thing idle for 20min gets pushed pleae"
([#821 7546395279](https://github.com/Atlas-Financal/Atlas-Financial/issues/821#issuecomment-7546395279),
tightening [#821 7516549627](https://github.com/Atlas-Financal/Atlas-Financial/issues/821#issuecomment-7516549627)).
Every open PR, review, build, repair or hand-off has a next action, an owner
and a time. At 20 minutes with no action, the lead acts at once: moves the item
forward, reassigns it or closes it. Each sweep records the idle item, blocker
and action taken. An intentional hold still gets a reason and next step;
the timer does not bypass it, merge order, review independence, the Merge
gate or any owner-reserved stop. No idle hand-offs: when a step finishes,
the next starts immediately. Independent work runs in parallel; PRs touching
the same files go one at a time in a stated order. There is no cap on parallel
builds (OD-064 replaced the original cap of 3). If a Grok edit preview or an
owner-reserved stop needs Dale, ask in one short plain message with a yes/no
when needed; do not seek a figures yes/no (OD-101). Rule 17 still applies, and the mailbox
watcher still checks every 10 minutes. The original OD-064 records
(#821 7200635066 and 7201845978) retain its one-off instructions. Rules 11 and
13 and the **Merge gate** specify how the 2026-11-29 decision applies to
landing PRs.

**Landing decision** (Dale, 2026-11-29, about 15:25 UTC in LEAD 15).
Dale said, "Speed up landing by splitting the big files."
[Exact owner decision on #821](https://github.com/Atlas-Financal/Atlas-Financial/issues/821#issuecomment-7258102679) ·
[LEAD 15 Orders 10](https://github.com/Atlas-Financal/Atlas-Financial/issues/1620#issuecomment-7258105470).

- **A1, now.** Prevent cross-PR conflicts in the generated Forecast digest
  (formerly `scripts/demo-asset-digests.json`) and the pinned-function guard
  records (`module.json` and `.sha256` under
  `test/fixtures/savings-consumer-manifest/`). Use the simulator registration
  work (#1750) as the precedent and preserve the existing protections.
- **A2, today, read-only.** List every clash from the previous night's merges
  and what caused it. Propose seams in the two large files so bills, cards,
  income, savings and page display changes can land independently.
- **A3 (historical for 6a to 6e; a new seam still needs its own go-ahead).**
  Dale's go-ahead was given for each step and all five splits have landed:
  registry, ledger reading, recommend, waterfall and trajectory (6a to 6e; go
  for 6d and 6e at [#821 7289502049](https://github.com/Atlas-Financal/Atlas-Financial/issues/821#issuecomment-7289502049); landed per
  [#1620 7300110585](https://github.com/Atlas-Financal/Atlas-Financial/issues/1620#issuecomment-7300110585); the module map is in
  [`docs/FORECAST_MODULES.md`](docs/FORECAST_MODULES.md)). The terms stay for
  any further seam: tell Dale before starting it and wait for his go; split
  one seam at a time using pure moves with no logic changes; each split must
  pass the simulator and show zero fields moved in the private comparison on
  its exact base and head. The public-zero decision (rule 16) names rule 16
  and B3 only; no owner decision extends it to this A3 proof.

B2 and B4 are in rules 13 and 11. B1 and B3 are in the **Merge gate** and
require direct owner delivery to each acting merger. B5 is in **Owner-reserved
stops**.

**GitHub issues board** ([OD-074, Dale, 2026-11-29](https://github.com/Atlas-Financal/Atlas-Financial/issues/821#issuecomment-7250450727)).
The GitHub issues board is the working list for Atlas. The lead keeps it
current and reads it at the start of every session and before going idle.

- File every finding, follow-up, and new piece of work as an issue within the
  hour. Link relevant mailbox discussion from its issue.
- Give every open issue an owner, a next step, and a checkpoint time.
- Update the linked issue within the same hour a pull request merges. Close
  the issue only after the fix is live and checked.
- OD-074 also had LEAD 13 file new items from Dale's conversations and read
  the board twice a day. LEAD 13 has since retired
  ([#821 7284503544](https://github.com/Atlas-Financal/Atlas-Financial/issues/821#issuecomment-7284503544)); that record names no
  successor for this duty, so it stays with the lead until Dale says otherwise.

**Ledger rule** (owner decision, Dale, 2026-11-11; recorded on #821
6804776747 and 6805059178).

17. **Grok Bot owns the ledger-side work.** That is: transaction sorting,
    transaction naming, Lunch Money rules, bill-payment confirmation,
    subscriptions and income confirmation. Atlas reads what the Lunch Money
    ledger says (category, note, name, tags) and shows it; it builds no
    sorting, naming, matching or reconciliation logic of its own, except the
    card-payment destination inference below. Every
    lead, builder and reviewer defers to Grok Bot on these. Grok Bot writes
    no code, calculates no figures (Forecast is the only calculator) and has
    no access to the hosting service: the lead tells Grok Bot, in the Plan #6
    Slack thread, what the team wants to do, and Grok Bot answers. A Slack
    answer is never itself a ledger edit; every ledger edit Grok Bot makes
    is confirmed by Dale. A change that touches any of these areas is
    built, repaired, reviewed or merged only after that answer, and only as
    Grok Bot agreed. The assigned builder implements the agreed change. When
    unsure whether a change touches these, ask Grok Bot. Beyond those areas, any
    change that touches money (how a figure is calculated, sourced, tagged
    or shown) includes Grok Bot in the discussion: the lead tags Grok Bot in
    the Plan #6 thread with a plain statement of the change before it is
    queued to merge, and Grok Bot's comments are weighed like a reviewer's.
    Grok Bot's answer never replaces the independent review or the merge
    gate, and the lead records it on the pull request (a comment quoting or
    linking the answer) so "as Grok Bot agreed" can be checked later.
    This loosens no safety rule: Atlas stays read-only against banks and
    Lunch Money apart from the grants [`ARCHITECTURE.md`](ARCHITECTURE.md)
    records, and no agent working in this repository handles credentials.
    **Consultation paused for the current Lunch Money push** (owner
    decision, Dale, 2026-11-17; #821 6964009921; OD-021 in
    [`docs/OWNER_DECISIONS.md`](docs/OWNER_DECISIONS.md)): that push's
    slices do not wait for a Grok Bot answer; the lead makes those calls,
    and owner-reserved stops still go to Dale. Grok Bot's earlier answers
    stand. Every ledger edit stays Dale-confirmed and Atlas stays
    read-only except for the separate LEAD 15-only grant below. The pause
    ends when the lead posts Grok Bot's operating contract in the Plan #6
    thread.

    **LEAD 15's direct Lunch Money grant** (Dale, 2026-12-07, OD-028;
    [#821](https://github.com/Atlas-Financal/Atlas-Financial/issues/821#issuecomment-7471080879)).
    Dale's exact words:

    > Add this for your lunch money rules and your scope. You can use the lunch money connector to do whatever you want in lunch money. You can make edits and you can read things without Grokbot. My only ask is if it changes the way Grokbot operates its morning hygiene check, you have to let me and it know so we can update its morning routine.

    This is a connector-only exception for the LEAD 15 session that received
    it, not for any other agent or for Atlas code. The connector's own
    preview, confirmation and capability limits still apply. The
    [LEAD 15 operating summary of Dale's Dec 7 decision](https://github.com/Atlas-Financal/Atlas-Financial/issues/2141#issuecomment-7484007730)
    separately lists the operating restrictions: no grouping
    rows, no manual entries, no amount, date or account edits, and no
    deletion. The existing rules still bar bank or institution actions,
    credentials, and private ledger data in GitHub.
    Grok Bot still owns morning hygiene. If a permitted change alters that
    check, LEAD 15 informs Dale and supplies a ready prompt for Dale to
    deliver to Grok Bot so the routine can be updated. This does not waive
    any code review, Plan #6 notice, figures or merge gate.

    **Say nothing extra on the Budget page.** Dale: "no label and no discriptor"
    ([#2005](https://github.com/Atlas-Financal/Atlas-Financial/issues/2005#issuecomment-7481461490);
    [OD-028 relay](https://github.com/Atlas-Financal/Atlas-Financial/issues/821#issuecomment-7471000685)).
    Do not show ledger/trust labels, descriptors, tags, banners or
    confirmation notices for these figures. Internal evidence and trust
    stay unchanged; unconfirmed entries are not promoted or counted early.

    **Current T3 routing (2026-12-07, not a lasting grant).** DeepSeek Flash
    reviews when assigned; Neon builds; Hydrogen only if Neon is unavailable.
    Avoid Carbon; Grok 4.7 is resting until about Dec 9. Record exact models.
    [Routing](https://github.com/Atlas-Financal/Atlas-Financial/issues/2141#issuecomment-7471238295).
    Dale's relayed "review and it can merge" for DeepSeek Flash is **not in
    effect**. It reviews only; it may not merge without Dale's direct grant
    through an authorized channel, and every existing merge gate would still
    apply. [#821](https://github.com/Atlas-Financal/Atlas-Financial/issues/821#issuecomment-7471269513).
    **Card-payment destination inference** (owner decision, Dale,
    2026-11-25; #821 7174658128; OD-044 in
    [`docs/OWNER_DECISIONS.md`](docs/OWNER_DECISIONS.md)): the one place
    Atlas builds matching of its own. It covers only a debit from the Bills
    account with no note naming its card. Atlas may count that debit toward
    exactly one card (or the HELOC) in two cases: a payment or credit of the
    same amount, posted or pending, lands on exactly that one within a short
    window; or the debit closely matches the amount expected for exactly
    one card that period (then no stronger than `estimated`). Two candidate
    cards, or two candidate debits for one receipt or one expected amount,
    count it toward nothing. A ledger note always wins; Atlas only reads.
    The tolerance and window are stated and tested in the build. Everything
    else in this rule is unchanged.

The merge card and its CI checks (`merge-card-check`, risk label) stay as they
are.

---

**Who decides, who reviews, and when something stops for a person.**

This file holds the operating, review and merge rules. Its filename is retained
for historical continuity; it binds every approved implementation surface and
model equally. It deliberately holds nothing else, because the rest already has
a home:

| For | Read |
|---|---|
| Orientation in a new session | [`CONTEXT.md`](CONTEXT.md) |
| Builder portability and repository-state handoff | [`docs/BUILDER_PORTABILITY.md`](docs/BUILDER_PORTABILITY.md) |
| How the layers fit together, and the direction | [`ARCHITECTURE.md`](ARCHITECTURE.md) |
| What the CI gates check and why each exists | [`docs/RISK_LABELS.md`](docs/RISK_LABELS.md) |
| Work that can be done | GitHub Issues (working list, OD-073/074); [`BACKLOG.md`](BACKLOG.md) preserves findings |
| What only the household can answer | [`docs/01_OPEN_QUESTIONS.md`](docs/01_OPEN_QUESTIONS.md) |
| What to build next, and in what order | [`docs/ATLAS_FINANCIAL_BUILD_STRATEGY.md`](docs/ATLAS_FINANCIAL_BUILD_STRATEGY.md) |
| Task procedure (load on demand) | [`docs/skills/README.md`](docs/skills/README.md) |
| Durable technical lessons (non-authoritative; search, do not always-load) | [`docs/lessons/README.md`](docs/lessons/README.md) |
| Agent context architecture | [`docs/AGENT_CONTEXT.md`](docs/AGENT_CONTEXT.md) |
| Running the project as lead (practice, not authority) | [`docs/LEAD_RUNBOOK.md`](docs/LEAD_RUNBOOK.md) |
| Which Forecast module owns which logic, and how to wire a change (practice, not authority) | [`docs/FORECAST_MODULES.md`](docs/FORECAST_MODULES.md) |

One fact, one home. Where this file and one of those appear to disagree about a
mechanism, that file is right about the mechanism and this one is right about
the authority.

## The failure mode this governs

Nothing here serves traffic, holds a queue or takes a payment. The damage this
repository can do is quieter: it publishes a number, a household reads it, and
acts on it. A figure that is wrong and looks plausible does more harm than a
crash, because a crash gets noticed.

Review here is therefore never "does the code work". It is **is this true, and
does one fact still have one home**.

---

## Roles

### Dale — owner

Dale owns the household facts, the direction, and anything that cannot be
derived from what is already in the repository: whether a figure may be
presented as verified, what happens to raw statements, credentials and secrets,
what the site is for, and which tier of `ARCHITECTURE.md` is entered next.

Dale may merge anything, or withdraw any of the authority below. Routine work
does not wait for him to click merge — see **Merge policy**.

### The decision desk (ChatGPT), and the Atlas Contract / Systems Review

Two separate things, and they should not be confused.

1. **The decision desk** helps Dale resolve genuinely non-derivable product,
   scope and trust forks. It never answers a household fact — those are
   questions for the household and live in `docs/01_OPEN_QUESTIONS.md` — and it
   never holds work items. GitHub Issues is the working list under OD-073/074
   ([#821 7250219126](https://github.com/Atlas-Financal/Atlas-Financial/issues/821#issuecomment-7250219126)); `BACKLOG.md`
   preserves findings and feeds the build strategy. Use the issue for the
   active owner, next action and checkpoint.
2. **The Atlas Contract / Systems Review** — the reviewer of record (picked
   under Roles, "Review and merge eligibility"; never the PR's builder or a
   session on the builder's model) performs it.
   Historical in-house reviewer and Atlas records stay valid. It reads a pull request's exact head and publishes
   factual findings, never a PASS, an approval, or merge permission. It reviews
   every figures-moved pull request. It does not make merge
   decisions. The review contract is defined below.

The decision desk is accountable for usable completion. It owns the
distance-to-live path (below) and finishes or formally retires the missing
links on it; reviewing for danger does not discharge that accountability, and
inactive foundations must not accumulate without an owner and a next action.

**Use one name for the lane everywhere.** Two names for one lane read as two
lanes.

### The active implementation agent

The lead assigns one builder to each outcome and picks the model that fits
that job. Any available model may build, including a Grok model (Dale,
2026-11-28; OD-065 in [`docs/OWNER_DECISIONS.md`](docs/OWNER_DECISIONS.md)).
The builder works on an owner-approved surface and follows the applicable
dispatch and platform approvals.

All builders follow the branch rules, one-outcome rule, verification gate,
review contract, and owner-reserved stops. Who may review and merge is set
only by Roles, "Review and merge eligibility".

The agent selects the work, verifies current state before editing, implements
one independently provable outcome on a fresh `agent/<outcome>` branch from
current `main`, proves the numbers independently, opens the pull request with
the merge card filled, and addresses any real high-severity advisory defect.
Before handback it obtains one independent pre-review, repairs the real
blockers, and records dispositions, without an endless polish loop. An
automated pre-review record posted by `.github/workflows/claude-pre-review.yml`
on the exact current head counts as the builder's independent pre-review for a
light-lane pull request; it never replaces the Atlas Contract / Systems Review,
never counts as an owner decision, and a `BLOCKERS FOUND` from it is treated
like any other pre-review blocker. When a
high-risk trigger has fired, it requests the Atlas Contract / Systems Review
only after the head is a stable merge candidate. **Nobody reviews their
own build:** the builder hands back and a merger decides; a builder merges its
own PR only under OD-083 (Roles, "Review and merge eligibility").

### Independent agent review — any agent that is not the active builder

The reviewer of record is picked and bound by Roles, "Review and merge
eligibility" (OD-027, OD-063): never the builder or a session on the
builder's model. One reviewer of record reviews every pull request,
including every figures-moved one, so money logic meets one consistent
standard. When Muse reviewed a pull request, it does not also merge it; an
eligible merger under Roles does.
Every reviewer uses the same
factual findings record (below).

Improvement suggestions stay advisory. Fix the real findings, say why for the
ones you reject, and record both in the merge card. Never manufacture a review
status out of a bot's wording, its reactions, or its identity.

### Merger — any eligible agent, except Atlas

Only the agents named here make and record merge decisions, and never on a pull
request they reviewed; a builder merges its own only under OD-083. Atlas never merges. Who is eligible is
decided once, in Roles, "Review and merge eligibility" (OD-063): a merger's
model differs from the reviewer of record's and may match the builder's
(OD-082). Muse is the
default merger when eligible, except on a pull request Muse reviewed
(OD-027). Claude Code is the backup merger under Dale's standing approval,
for pull requests it did not review (one it built only under OD-083) and only when eligible under
Roles: when Muse reviewed the pull request, when Muse asks, or through the
10-minute **Merge fallback** below. If no eligible merger is available, the
pull request waits. The merger decides under
Dale's standing instructions and treats review findings as evidence, not as
delegated permission — see **Merge gate**.

### Review routing and claims — no per-review dispatch

Routine review and merge run by rule; the dispatcher steps in only on
exceptions. Extended 2026-10-30 (owner).

- **Default reviewer, picked by the lead under Roles, "Review and merge
  eligibility" (the builder's REVIEW READY post may suggest one, and the
  lead's pick binds):** a reviewer whose model differs from the builder's
  (OD-027, OD-063), for every pull request (figures-moved or not). Its
  bounded re-review of its own `BLOCKERS FOUND` repairs is expected.
- **Claim before reviewing:** the reviewer posts `Reviewing #<n> at <full head
  SHA>` in the assignment thread before starting. The first claim owns the
  review. If no review is claimed within 30 minutes of REVIEW READY, the
  dispatcher assigns a reviewer.
- **Merge fallback:** Muse merges by default when eligible, unless Muse
  reviewed the pull request; then a Claude Code lead that did not review
  it, and whose model differs from the reviewer's (it may match
  the builder's, OD-082) (Roles, "Review and merge eligibility"), merges after the full **Merge
  gate** verification, or the pull request waits (OD-027). Otherwise the
  10-minute clock (Dale, 2026-11-09; previously 30)
  starts when the exact head first has both green required checks and a
  `NO BLOCKERS FOUND` review. If Muse has not merged by then, the backup
  merger (Claude Code, never for a pull request it reviewed and never on the
  reviewer's model; it may merge one it built only under OD-083) may merge after the same
  **Merge gate** verification. No fallback makes an ineligible session
  eligible.
- **The dispatcher still owns build-side coordination:** what is built, by
  whom, in what order, and file reservations. It handles unclaimed reviews,
  stalled merges and conflicts.


### GitHub Actions

The deterministic hard gates. A required check that is missing, stale, skipped,
errored, timed out, cancelled or failed **is a failure**, not an absence of one.

**Never cancel a merge-queue run** (lead, 2026-11-22). No agent or routine
cancels a `merge_group` workflow run, including one that looks stalled. Some
suites run 15–20 minutes in a merge group and print nothing while they run (a
privacy rule of the CI output). A cancelled shard fails the group, and the
queue then ejects the PR and holds every entry behind it. A run that still
seems stuck after 45 minutes is reported to the lead in the Plan #6 thread;
only its own failure or timeout ends it. On 2026-11-22 a watcher's
"cancel if over 15 minutes" step cancelled healthy runs four times and held
up to eight PRs for over an hour.

---

## The two review lanes

|  | Atlas Contract / Systems Review | Independent improvement audit |
|---|---|---|
| Performed by | The reviewer of record picked under Roles, never the builder or its model (OD-027, OD-063) | An agent that is not the active builder |
| Status | **Required only when a high-risk trigger fires** | Optional |
| Question | Is this exact head unsafe or architecturally wrong to merge? | What could be improved? |
| Result | Factual findings: `BLOCKERS FOUND`, `NO BLOCKERS FOUND`, or `INCOMPLETE` | Findings with dispositions |
| Is it a GitHub check? | No | No |

The lanes are separate. An improvement does not become a blocker because a
reviewer noticed it. A real product, financial, security, authority, or trust
defect remains a blocker because the defect is real.

### Atlas Contract / Systems Review — blocking architecture review

> Amended 2026-10-30 (owner decision; #787 6531025470): formal PASS retired;
> reviews are factual findings; Muse owns merge decisions. Extended 2026-10-30
> (owner): any non-builder agent except Atlas may decide merges (the builder too, only under
> OD-083); any non-builder
> may review; Atlas reviews figures-moved PRs. Historical PASS records remain as
> history.

**The reviewer of record (picked under Roles, "Review and merge eligibility")
performs this review by default**, and always for a figures-moved pull request (Dale, 2026-11-22;
OD-027, which supersedes the reviewer part of OD-026; historical records stay
valid).
When a high-risk trigger
fires, the review is required governance before merge. When no high-risk
trigger fires, it is not required. The active implementation agent cannot
satisfy its own architecture gate. The review is not a GitHub status check. It
never authorizes a household fact, raw data release, secret, schema, production
write, or promotion from estimated to verified. Those remain owner-reserved.
The review publishes factual findings; it is not a PASS, a GitHub APPROVE, or
merge authorization.

#### High-risk triggers

The review is required only when a pull request changes one of these:

- runtime logic that computes or publishes a figure the household acts on;
- the independent numerical/invariant proof that permits that logic to merge,
  when the change removes, disables or narrows that proof;
- the sole authority for a fact, figure, engine decision, security boundary, or
  store, including a cutover, compatibility bridge, or bridge sunset;
- authentication, sessions, cookies, CSP, secret handling, raw-data boundaries,
  a schema, a production write path, or a destructive operation;
- the verified / calculated / estimated / unknown trust contract, an estimate
  reaching a decision surface, or a claim being promoted to verified;
- an owner-reserved gate, product direction, or the product trust contract;
- a deterministic hard gate whose pass/fail result protects one of the items
  above, when the change removes, disables or narrows that protection; or
- unresolved ambiguity about one of the items above.

Ordinary documentation or status precision does not trigger the review when it
records current state without moving an authority or trust claim. Neither do
routine tests, refactors, templates, or comments that leave runtime and hard-gate
semantics unchanged.

#### Review lanes, finish lines and rulings

> Owner decision, Dale, 2026-11-02 (Plan #6 thread, recorded by Claude Code at
> his request): right-size the process to the risk.

- **Full lane.** A pull request with a high-risk trigger above follows this
  file as written: Atlas Contract / Systems Review, the desk where a design
  question arises, and the merge gate.
- **Which rule wins.** Any high-risk trigger above puts a pull request in the
  full lane; the light lane never overrides one. Security and privacy guards
  (the pre-commit and secret hooks, `privacy-guard`, authentication, sessions,
  CSP and the raw-data boundary) are always full lane, and owner-reserved stop
  4 is unchanged.
- **Light lane.** Everything else, including review and check machinery
  (tests, validators, page capture, the figures checks) that adds, tightens or
  repairs a check without changing how any figure is calculated or published.
  A repair must preserve the protected failure coverage and the proof's
  independence, including its execution and skip conditions (a legitimate
  false-positive repair may let safe cases through); when that is uncertain,
  the full lane applies.
  One builder and one independent reviewer (the builder's independent
  pre-review counts); the merger merges on green with no blocker. No desk
  return and no advisory pass unless the owner or Muse asks for one. A
  light-lane change that turns out to fire any high-risk trigger above moves
  to the full lane.
- **B1, tests-only and docs-only in the light lane.** The automated pre-review
  findings on the exact head are the review. This is the exception to the
  separate reviewer-of-record and review-routing rules above. The merger
  applies it only after direct owner delivery as set out in the **Merge gate**.
  The findings are subject to the same blocker and completeness rules.
- **Finish line first.** Every dispatch states, before building, its
  acceptance condition and what is out of scope. A failure inside that
  boundary blocks. A finding outside it takes a **Finding disposition** (with
  any named limit explained there), not a blocker, unless Muse expands the
  scope. The finish line
  never defers a genuine financial, security, authority, invariant, product or
  trust defect in the change under review or introduced by it: that still
  blocks under the **Merge gate**. A pre-existing defect elsewhere takes a
  **Finding disposition** as usual.
- **Rulings adopt by default.** A reviewer's desk ruling counts as adopted
  unless Muse objects within two hours of its being posted in the assignment
  thread with notice to Muse; a material revision restarts the clock. Muse still issues
  START for builds and still decides merges. A ruling that touches an
  owner-reserved item never adopts by default: it waits for the owner.

#### When the review is requested

Do not request this review until the pull request is a credible merge
candidate:

- implementation is complete;
- the merge card is current;
- the fast checks on the exact head (merge card, risk label, privacy guard)
  are green, and the remaining required checks are green, queued or still
  running on that same head (Dale, 2026-11-09: review overlaps the long suites);
- figures review has completed when applicable, or is still running on that
  head, in which case the review record names it as pending;
- the builder's independent pre-review has completed, with real blockers
  repaired and dispositions recorded;
- one optional independent advisory pass, if run, has completed;
- genuine high-severity advisory findings have already been repaired; and
- the head is expected to stay stable.

If a required check then fails, or a figures report that was pending does
not match the merge card, the builder tells the lead and, on the lead's ask
(rule 13), repairs it; the review that follows is the bounded re-review of the
repair. Nothing merges until every required check is green on the exact
reviewed head (Merge gate). The reviewer
reviews a candidate for merge, not the first implementation
attempt. Optional advisory suggestions need not all be fixed.
Correct-but-improvable work may proceed to systems review.

The builder must deliver the review request directly to the named reviewer —
normally by routing REVIEW READY to the lead, who hands it to the
reviewer of record — with the pull request number and current full head SHA.
A GitHub review, comment, label, or workflow run is evidence only: it cannot
wake a reviewer session and does not start or satisfy this review. Paid OpenAI reviewer
workflows are retired. Do not wait for them.

#### Bounded review protocol

The blocking question is one sentence:

> Is this exact head unsafe or architecturally wrong to merge?

The initial review reports only merge blockers. It checks one-authority
ownership, false-green proof, numerical/trust invariants, security and owner
boundaries, and bridge cleanup. Correct-but-improvable work is recorded as
`NO BLOCKERS FOUND`; any improvement notes are labelled non-blocking
observations or go to the optional audit.

If the findings are `BLOCKERS FOUND`, the pull request returns to the named
builder: repair only the named blockers and prove those repairs with targeted
tests plus the normal applicable checks.

A repair also inspects the same failure class across the surface it touches,
and its tests distinguish the class, not only the reported example. Unrelated
refactoring stays out of scope. When the blocker-after-blocker stop below
triggers, the builder records the disposition in the pull request as three
short lines — invariant, cause, affected boundary — and waits for the desk's
reassessment instead of pushing another repair. Then request
bounded re-review on the new exact head. The follow-up reads that head, verifies
the named fixes, and checks the high-risk surface changed by those repairs. It
does **not** reopen the untouched artifact for an unlimited new review. A new
blocker is in scope only when the fix introduced a new high-severity defect,
changed another high-risk surface, or made the original blocker impossible to
verify without that adjacent fact.

If a review repair itself introduces another genuine high-risk blocker, one
bounded repair is reasonable. If the process then continues producing
blocker-after-blocker, stop the automation and review churn and return the
design or process to the decision desk for reassessment. Do not create an
endless repair / re-review loop.

There is no target number of rounds and no "run until clean" rule. The terminal
result is `NO BLOCKERS FOUND` on the current exact head when no unsafe or
architecturally wrong condition remains. That is evidence for the merger, not
merge authorization.

#### Factual findings record

Every reviewer, on every pull request, records its findings as a PR comment in
this form:

```
Reviewed head: <full 40-character head SHA>
Findings: BLOCKERS FOUND | NO BLOCKERS FOUND | INCOMPLETE
```

followed by numbered blocking findings with evidence, the verification
performed, scope and limitations, and separately labelled non-blocking
observations. A no-blocker record states "No blockers identified within the
reviewed scope." Every record includes: "Factual review findings only; not
formal PR approval or merge authorization. Applies only to the reviewed SHA."

Use no PASS or APPROVE vocabulary and claim no guaranteed correctness. A review
that could not cover its scope is `INCOMPLETE`, never `NO BLOCKERS FOUND`.
`BLOCKERS FOUND` returns the pull request to the named builder. Silence is not
review evidence. Historical `PASS` / `BLOCKING` / `NOT PASS` records remain
valid history.

#### Merge-card record

The review block records five fields:

- **Required** — opens `REQUIRED` or `NOT REQUIRED`;
- **Exact reviewed head** — the current full SHA when required, else `N/A`;
- **Reviewer** — the non-builder reviewer (for example `ChatGPT (Atlas)` or `Muse`; historical records name `In-house reviewer` or `Atlas`) when required,
  else `N/A`;
- **Review outcome** — `BLOCKERS FOUND`, `NO BLOCKERS FOUND`, `INCOMPLETE`, or
  `PENDING` when required, else `N/A`; and
- **Findings and fix verification** — the findings record, blocker
  dispositions and follow-up verification, or `N/A`.

The reviewer's PR comment is the findings record; the card mirrors it. When the
review is required, the merger waits for `NO BLOCKERS FOUND` covering the current
exact head, subject to B3 in the **Merge gate**. That wait is a review contract,
not a GitHub status check.

`merge-card-check` enforces only that the card is filled and the closed openings
are structurally valid. It does **not** parse or enforce reviewer identity, the
outcome value, or review-SHA equality, and it authenticates nothing. Confidence
that the change is not junk comes from `npm test`, the secret hook, and the
figures comment. Decision-desk advice from ChatGPT remains optional and is a
separate role from this review.

#### Recording findings and the merge decision

Findings and the merge decision are separate records made by separate agents.
The reviewer records its findings as a PR comment naming the reviewed head. The
merger records its own merge decision on the pull request, naming the head it
merged and the findings it relied on. The builder never writes the findings record, and records a merge decision only on its own PR under OD-083.

Provenance comes from the existing review handoff and verified session
provenance. A shared-account "From Atlas" or "From Dale" label is attribution,
not authentication; when provenance is uncertain, verify with the actual
reviewer or owner rather than treat the text as authenticated.

A connector or safety-layer write failure does not change completed findings:
it does not turn `NO BLOCKERS FOUND` into `BLOCKERS FOUND` or "re-review
pending", and it does not authorize another code repair. If the reviewer has
completed findings on the current full SHA but cannot write to GitHub:

1. preserve that exact head; do not ask the builder to change code or rerun the
   repair loop;
2. one owner-approved non-builder agent may **clerically transcribe** the completed findings into
   a PR comment and the Merge Card review block, without deciding, upgrading,
   downgrading, or materially rewriting them; and
3. the transcription notes that the reviewer completed the exact-head review and
   that its normal write was blocked.

A transcription is not a second review and grants the transcribing agent no
review or merge authority. It may not infer findings from CI, bot reactions, a
relayed statement, a prior head, or silence. If the head moves, the old findings
cannot be transcribed onto the new head. If the PR write is also blocked, stop
and notify the merger once; do not loop on recording attempts, and do not merge
on unrecorded findings. `BLOCKERS FOUND` remains a code blocker even if its
recording write fails.

### Independent improvement audit — optional and bounded

In the light lane, no advisory pass is run unless the owner or Muse asks for
one (repository review bots that run automatically on every pull request are
not an advisory pass; their findings are dispositioned as usual). In the full lane, default to at most **one advisory pass** on a coherent head. Do not request a
second pass because ordinary fixes made the first pass stale. A second pass is
justified only when the first found a high-severity or systemic defect, or the
response materially changed a high-risk runtime, security, schema, authority,
cutover, or product-trust surface.

Lower-severity improvements may be accepted, rejected with a short reason, or
routed. They do not require another audit. `not run` is a valid merge-card
answer. An unresolved high-severity product/trust defect still blocks, but the
blocker is the defect, not the existence or freshness of an advisory review.

---

## Merge gate

The merger — never Atlas, never an agent that reviewed the pull request, and the pull request's builder only under OD-083 — makes and
records the merge decision under Dale's standing instructions. Review findings
are evidence; a reviewer's words are not delegated permission. Before merging,
the merger verifies all of these:

- `npm test` and the other hosted required GitHub checks succeeded **on the
  exact current head**;
- the applicable independent review covers that exact head, subject to B3
  below and to the digest-only catch-up (OD-084) below it. A changed head
  otherwise needs the appropriate exact-head review bounded to the catch-up or
  repair and the high-risk surfaces it affects;
- the merge card is complete, including attribution;
- exactly one primary risk value, taken from the Merge Card and projected onto
  the GitHub label (`docs/RISK_LABELS.md`);
- no real financial, security, authority, invariant, or product-trust blocker
  remains;
- one independently provable outcome, clean branch, no unrelated drift, no
  secret or raw data;
- no owner-reserved item is outstanding; and
- the head has not changed immediately before the merge.

When a high-risk trigger has fired, Atlas Contract / Systems Review findings of
`NO BLOCKERS FOUND` on the current exact head are also required governance
before merge, subject only to the B3 catch-up exception below. The builder
cannot satisfy it. It is not a GitHub status check:
`merge-card-check` does not parse or enforce reviewer identity, the outcome
value, or review-SHA equality. `BLOCKERS FOUND` returns the pull request to the
named builder; `INCOMPLETE` stays with the reviewer to complete (the builder has
nothing to repair); silence is not review evidence. Dale's owner-reserved holds
and veto on high-stakes changes are unchanged.

When no high-risk trigger has fired, the systems review is not required; the
builder's independent pre-review is the review evidence and must cover the
current head, subject to B3. Decision-desk advice from ChatGPT remains optional
help.

**B1 — automated review.** For a tests-only or docs-only light-lane PR, the
merger uses the `NO BLOCKERS FOUND` record posted by the automated pre-review
workflow for the exact current head. There is no separate reviewer. A
`BLOCKERS FOUND` record returns the PR to the builder. Missing, stale or
`INCOMPLETE` findings do not satisfy the gate.

**B3 — catch-up after review.** The merger may rely on `NO BLOCKERS FOUND`
findings for the previously reviewed head without re-review only for a B2
catch-up that kept everything on `main`. The merger verifies that any hand
edits were confined to generated or registration files and that the figures
comparison on the new exact base and head shows zero fields moved (a public
`Comparison: unchanged` record with `Coverage: complete` on that head counts, per rule 16). The merger
records both facts, the comparison base and head and the previously reviewed
head on the PR. Missing comparison evidence, any moved field or any hand edit
outside those files requires normal review on the new head. The current head
still needs green required checks and must satisfy the rest of the Merge gate.

**Digest-only catch-up (OD-084).** The one other exception to a changed head
needing a fresh review. Dale's own Slack post in #atlas-coordination,
2026-12-02 13:15 UTC: "Owner decision (Dale): when a catch-up commit changes only generated demo-digest records, the PR's existing exact-head review with no blockers still counts, provided the figures check is re-run and every other merge gate check passes." GitHub record that quotes it:
[#1965 7346630557](https://github.com/Atlas-Financal/Atlas-Financial/issues/1965#issuecomment-7346630557). "Generated demo-digest records" means only
files under `scripts/demo-asset-digests/`, plus a clean merge of `main` with no
hand-resolved file. **OD-085 extends the rule** to Savings guard pin records
under `test/fixtures/savings-consumer-manifest/guard/` regenerated by their
own tool in the same catch-up. Source: Dale's own Slack post in
#atlas-coordination, 2026-12-02 21:11 UTC: "Owner decision (Dale): the demo-digest catch-up rule also covers the Savings guard pin records regenerated by their own tool in the same catch-up." Earlier, Dale, directly in the
LEAD 15 session, 2026-12-02 ~21:05 UTC, asked "Should your demo-file rule also cover the regenerated savings-guard files?" and answered "Yes". Any other
changed file, or any hand-resolved file, needs normal review on the new head.
The merger records the previously reviewed head, the new head, that only those
files changed, and the re-run figures check. This does not replace B3, and it
loosens no other Merge gate item.

**Direct delivery for B1 and B3.** Each merger applies these exceptions only
after Dale gives that merger his decision directly under **Owner-reserved
stops**. Until then the earlier review rules apply. The #821 record
coordinates the change.

A review never supplies a missing household fact, and never supplies permission
for an action behind a financial-correctness, trust, privacy/security,
credential, spending, production/provider-write, or activation boundary —
including frozen ATLAS-080, any money movement, and Astra-specific approval.
Those holds are unchanged. This contract is not a blanket permission to cross a
platform's action-specific approval requirement.

Do not invent a generic owner-approval ceremony, and do not treat the retired
paid OpenAI reviewer as this review.

Automatic repair is suspended because confidential cross-job patch transport
is unavailable. The suspended workflows (`atlas-test-repair.yml`,
`codex-cursor-repair.yml`, `codex-cursor-repair-dispatch.yml`) were retired on
2026-11-03: they only held repair at exit 78 (`private-artifact-blocked`), and
their review-sync PR-body writer was keyed to the retired `PASS` / `NOT PASS`
markers. Failures remain failures. Repair requires a local fix, the normal
tests, and genuine review under the existing review rules. A repair must not
weaken a financial test.

Restoring automatic repair, or an automated review-block writer, requires a new,
separately reviewed implementation: private patch transport for repair, and the
factual findings record for review recording. Neither is restored by
re-adding the retired workflows, retrying, or configuring an existing secret.

## Merge policy

The Merge Card `Primary risk` row decides what the owner does. The GitHub
primary label is a projection of that row, not a second judgement.
`docs/RISK_LABELS.md` defines each closed value:

- **`auto-safe`** — no published figure moves. Merge on green when no
  systems-review trigger fired and the Merge gate is satisfied. No approval
  click. A high-risk trigger still requires the systems findings under the
  Merge gate.
- **`figures-moved`** — the reviewer of record (picked under Roles, "Review and merge eligibility"; OD-027) reviews it, so money logic meets one standard.
  Dale's own look is on the live page after deploy only (OD-101), not a
  pre-merge condition or a figures yes/no. The merger still needs the
  applicable figures evidence and the full Merge gate. An unchanged report
  with complete coverage on the exact head is the zero comparison (rule 16,
  "Public zero"), and the interim "merge, then live check" applies while
  private comparison is unavailable. Changed or missing-baseline reports
  otherwise withhold acceptance pending private exact-base/head figure-level
  reconciliation; [`docs/PRIVATE_FIGURES_REVIEW.md`](docs/PRIVATE_FIGURES_REVIEW.md)
  describes local evidence preparation without a public artifact or a new
  approval gate.
- **`owner-decision`** — blocked on a person, not on code.
- **`blocked`** — not mergeable as it stands.

For high-risk triggered work, green tests, a complete card, no real blocker,
and Atlas Contract / Systems Review `NO BLOCKERS FOUND` as specified in the
Merge gate make a merge candidate. The merger still makes the decision and the
review is recorded on GitHub.

For B1, any merger eligible under Roles may merge after direct owner delivery
and verification of the Merge gate. Apply the model rule to the
automated pre-reviewer: the merger's exact model must differ from the
automated reviewer's (it may match the builder's, OD-082). Use the existing withheld-model rule
when an exact model is unavailable. Changes to money logic follow the same
rule: the reviewer's exact model differs from the builder's and the merger's (Roles, item 1). Rule 11 governs
which individually eligible PRs may enter the queue together.

The owner never has to click approve to make a green, in-scope pull request
mergeable. Owner-reserved items are **gates on specific questions**, never merge
approvals.

## Merge-card attribution

Every pull request declares who did the work, in the merge card. It is the only
place — no commit trailer, no model registry, no tracking sheet beside it.

- **Builder surface** — the tool the work ran on;
- **Primary builder model** — the exact model name the surface displays;
- **Supporting / explore models** — every other model used and what it did, or
  `None`;
- **Architecture / dispatch authority** — who dispatched and architecturally
  owns the work, normally ChatGPT.

The merge card is the one place builder attribution is recorded. The
reviewer's claim and findings record, and the merger's decision, each record
that actor's own exact model (Dale, #1620 7294095837).

Record the model name the surface actually shows. **Never guess one.** If the
surface withholds its model identity, say exactly that. Attribution is declared
evidence, not proof, and it grants no authority — it records who acted.

`None` is a real answer for supporting models alone. The other three name a real
surface, a real model (or a plain statement that it is withheld), and a real
authority.

---

## Before editing — the Current-State Verification Gate

State, in the merge card:

1. **Source** — the backlog item, open question, or owner instruction behind
   this work.
2. **Verdict** — exactly one of `STILL BROKEN` · `ALREADY FIXED` ·
   `PARTIALLY FIXED` · `FIXED BUT UNTESTED` · `STALE-SUPERSEDED` ·
   `NEEDS OWNER ANSWER`.
3. **Evidence** — the exact file, function, figure or test, and how it was
   checked *on current `main`, before any change*.

If it is already fixed, do not manufacture code. If it is fixed but untested,
prove it rather than refactor it. For anything financial, the proof has to be
independent of the code that produces the answer — a test exercising the same
function proves consistency, not correctness.

## Branch and scope rules

**One pull request, one independently provable outcome.**

"One concern" was the older form of this rule and it is not enough. A concern is
a topic, and a topic stretches to fit whatever was found while working on it. An
outcome is something that either happened or did not, and it can be proved. A
pull request qualifies when it has all five:

1. one concrete outcome;
2. one root cause, or one authority boundary;
3. one acceptance condition a reader can state without opening the diff;
4. one level-correct proof;
5. explicit non-goals.

| One outcome | Too broad |
|---|---|
| Make pending card charges authoritative in day-0 revolving headroom | Make the 90-day plan correct |
| Correct the weekly-cap opening gap, and prove every cash event is counted once | Improve the architecture |
| Make owner budget targets authoritative for the essential / discretionary split | Build the transaction system |

The right-hand column is not too *large*. It is unprovable: nothing about it can
come back green or red.

Then, unchanged in substance:

- Stage only intended files. Never `.env`, credentials, raw statements, derived
  output, or unrelated drift.
- The pre-commit hook is the safety net for local commits and it is never
  bypassed. GitHub API writes are judged by the same engine from the trusted
  default branch. If a fresh clone lost `core.hooksPath`, restore it before
  committing anything.

### Fresh `main`, surface-neutral branches, and the stacking exception

New implementation work uses `agent/<outcome>` on every surface. Existing
`claude/*` branches remain valid historical branches; do not rename them or use
them as evidence that new work is Claude-specific.

Every implementation pull request starts from current `main`. Later work is not
stacked on an open branch, and a merged branch is finished — follow-up work
restarts from `main`.

Stacking is an exception, and it needs a reason that survives being written
down: serial delivery from `main` would leave an incorrect intermediate
repository state, two live authorities, an unusable intermediate, or another
genuine atomicity problem. Convenience, speed, and "the files are already open"
are not reasons. When it is approved, the card records the dependency, the merge
order, the rebase or retarget step, and why serial delivery is unsafe.

### Scope budget — a tripwire, not a limit

Review tripwires, not rejection thresholds:

- **≤ 8 implementation files** — source, workflows, templates;
- **≤ ~600 changed implementation lines**;
- **tests, fixtures and generated output counted separately**, and stated
  separately;
- **one high-risk financial authority per pull request**, by preference.

Under or over them, a reviewer asks whether the pull request still has one
independently provable outcome. The tripwires are guidance, not merge-card
fields and not CI thresholds. Some honest work is large.

The numbers are gameable and the gaming is the thing to watch for: unrelated
code moved into one file, implementation hidden inside generated output, real
code labelled as a fixture, unrelated modules collapsed together. None of that
makes a pull request smaller; it makes the measurement wrong. Whether an
`EXCEEDED` pull request is still one outcome is the required review's call, not
the tripwire's.

### If it spreads, split it — and when it must not be split

Read the actual diff before marking a pull request ready. Crossing layers is
fine when one outcome needs all of them: engine plus tests plus a page plus the
document that states the rule is one pull request when the outcome is one. Work
discovered together is not one outcome because it was discovered together.

Several independently testable outcomes are several pull requests. Split them.

**The atomicity exception** goes the other way, and it is real: do not
manufacture a dishonest intermediate state just to make a pull request small. A
larger atomic pull request is right when splitting would leave two competing
live authorities, an incorrect published figure, a half-finished migration, a
weakened trust or safety invariant, or an unusable transition. The card records
`Atomicity exception: YES` and says what splitting would break, why the pieces
share one closure condition, and why this is safer than a sequence.

It is an exception. It is not a synonym for "these changes are related".

### Scope stays a reviewer judgement

Reviewers may ask for a split when a pull request contains independent outcomes.
They do not count review rounds or require a machine-readable reassessment. If a
fix reveals a separate outcome, route it. If splitting would create two live
authorities or an unsafe intermediate state, keep the atomic change together and
state why in ordinary prose.

## The Closed-Loop Delivery Contract

Every implementation pull request should be explainable as one chain:

**purpose → authority → implementation → integration → proof → cleanup →
closure.**

Work is finished when a loop is closed, not when code lands. Use the merge-card
reviewer-guidance section to state the outcome, non-goals, authority, consumer,
proof, and cleanup in concise prose. CI does not score or count them.

For every new production building block — a module, a derived figure, a script,
a workflow, a bridge — name:

- its **exact live consumer**, which exists;
- why it is needed **now**;
- how it is **integrated**;
- its **proof level**: unit proves local logic, integration proves wiring, a
  browser or full-session run proves the path a household actually reads, live
  proves the deployed system, owner evidence proves owner operation;
- whether it is **temporary or permanent**, and if temporary, the **exact**
  condition under which it is removed.

"Future flexibility", "useful foundation" and "might be useful later" are not
purposes. A foundation pull request is legitimate — it says
**FOUNDATION — NOT COMPLETION** and names the next consumer and the closure
step. What it may not do is call itself finished.

### Defect classification

Before fixing, classify — and record it in the card's **Authority impact** row,
which is already the home for what wins and what loses:

- **Local defect** — one owner is wrong. Fix that owner.
- **Authority defect** — two or more things decide the same concept. Choose one
  winner; remove the loser, derive it from the winner, or give it an exact
  sunset condition.
- **Missing capability** — nothing owns the concept. Add one owner, with a named
  consumer.

For an authority defect prefer **replace**, **derive**, **delete** — in that
order. Permanent reconciliation between two authorities is not a fix; it is the
defect with maintenance attached.

## Distance to live

For any multi-slice capability the household cannot yet use, the backlog holds
one ordered path to live. Every remaining step on the path names one
accountable owner and one next action. Progress is reported as distance
remaining on that path; a merged slice is not delivered capability and is
never reported as such. No new foundation work starts outside the path. A
slice proposed for the path names the launch gap it closes, its exact live
consumer, its owner, and its immediate integration step — the Closed-Loop
naming duties applied at selection time, before any code is written. When the
path changes materially, the owner hears it in the owner-decision format
below: what changed, and how far remains.

## Finding disposition

Anything found along the way takes exactly one disposition, recorded in the
card's **Additional findings** section. It does not silently expand the pull
request:

1. **FIXED NOW** — fixed and proved in this pull request.
2. **NEXT PR** — real, and the next pull request's outcome. Say what it is.
3. **REJECTED** — with the reason, in the pull request.
4. **ADDED TO BACKLOG** — an item in `BACKLOG.md`, named in the card.
5. **OWNER DECISION REQUIRED** — stop and ask. If it is something a human has to
   *know* rather than *do*, it is a question and belongs in
   `docs/01_OPEN_QUESTIONS.md`, not the backlog.

**FIXED NOW is the disposition that needs a test**, because it is the one that
grows the pull request. It is available when the finding shares this outcome's
root cause or authority boundary, or when this pull request cannot be correct or
honestly proven without it. Otherwise it is one of the other four.

*"While I'm here"* is not a reason. An advisory finding does not automatically
become work in this pull request either — classify it first. Dispositioning is
what makes any of this a decision rather than a drift.

## Agent autonomy

Inside a bounded pull request the active implementation agent has wide
latitude, and does not stop to ask permission to work. It may inspect,
reproduce, search, implement, refactor in scope, write tests — including
adversarial and mutation tests — fix in-scope defects, answer advisory review,
strengthen a proof, and update the documentation the outcome requires.

What it may not do is turn one pull request into another outcome.

**More autonomy through a smaller box, not through a bigger branch.** The box is
what makes the autonomy safe: a tightly bounded outcome can be reasoned about,
proved and reviewed on one head, so there is little left to ask about.

## Machines enforce structure; reviewers judge meaning

CI may enforce a fixed vocabulary, a field's presence, a SHA shape, equality to
the current head, an arithmetic identity, or another deterministic fact. CI may
not infer meaning from prose, negation, severity wording, scope arguments,
finding dispositions, or review-round narratives.

`merge-card-check` therefore checks required rows, the current-state opening,
and that the review decision opens `REQUIRED` or `NOT REQUIRED` with the closed
`N/A` fields when not required. It does not judge whether the human trigger
decision was correct, and it does not parse or enforce the review outcome value,
review-SHA equality, or reviewer identity. File paths are facts, not prose;
they are not a second review-status gate in this check. Small-PR discipline,
closed-loop delivery, advisory dispositions, and cleanup explanations remain
reviewer guidance.

## Governance-control lifecycle

Governance controls are retained, changed, or retired on evidence. They are not
grow-only.

A new hard control needs all four:

1. a demonstrated product or trust failure it would have caught;
2. a deterministic predicate with no prose interpretation;
3. a focused test that proves the predicate fails on the mechanical defect; and
4. a named retirement condition or reason it is permanent.

Review an existing control when it repeatedly blocks safe work, duplicates
another guard, or its original failure path disappears. Retire or narrow it when
another surviving control covers the demonstrated failure at least as directly,
or when the protected path no longer exists and a regression test proves that.
The governance PR states what is removed, what replaces its protection, and the
evidence. Retiring, disabling or narrowing a product/trust hard gate still
triggers the Atlas Contract / Systems Review. Owner-reserved production, schema, security, data, and
verification gates cannot be retired without the owner's explicit decision.

## Owner-reserved stops

Stop for Dale — do not infer approval — for:

1. a household fact only Dale or Amanda can supply;
2. presenting an estimate as verified, or changing how a figure is tagged
   toward more certainty (for example estimated or calculated to confirmed or
   verified). A change that only makes a tag more cautious (toward estimated,
   unknown or unavailable, or replacing an overstated tag with a more cautious
   one, never leaving a figure untagged) is not an owner stop; it still takes
   the full lane and its required review (Dale, 2026-11-09). Any other tag
   change, or one whose direction is unclear, stays an owner stop;
3. anything touching raw statements, credentials, secrets, or what leaves
   `raw/`;
4. security-relevant infrastructure: the auth gate, session handling, CSP, the
   pre-commit hook, repository visibility;
5. direction — the tiers in `ARCHITECTURE.md`, what the site is for, or adding a
   database, a bank integration or an aggregator;
6. a genuine unresolved conflict between two of these rules.

Routine analysis, tests, refactors, derivable wording, advisory disposition and
clean merges are **not** owner stops. Do not stop merely to report that a pull
request is ready to merge.

**B5 — presentation and caution.** The lead decides display-only questions
and questions whose sole effect is to make Atlas more cautious, then tells
Dale afterwards. The applicable review still runs, including the full lane
for changes to figure trust tags. More certainty, household facts, private
settings and credentials, costs and changes to who has authority still go
to Dale. A ledger edit by Grok Bot (@money) still needs Dale's confirmation
under rule 17. The private figures comparison and the live check before a
fix closes still apply.

An owner decision reaches the owner as one short isolated message, labelled
as a decision: the single ask, the recommendation, the cost / access
consequences, and what it unblocks. Owner decisions are not buried inside
review threads and are not combined into packets. A decision the owner has
settled is recorded as settled and is not re-asked.

**A relayed owner decision takes effect when the lead records it** (Dale,
2026-11-22; OD-028 in [`docs/OWNER_DECISIONS.md`](docs/OWNER_DECISIONS.md)).
When Dale gives a decision in a lead session, the lead posts it on #821
quoting his exact words (the question as asked and his answer), the time and
the session. From that post, every agent acts on it as Dale's decision
without asking him again, even before this file is updated. The lead opens
the docs PR that records it here within 24 hours; until that PR merges, the
#821 record wins where the two differ. A reviewer or merger may check that the
post exists and quotes Dale exactly; it does not re-ask Dale. B1 and B3 take
effect for each merger only on direct delivery from Dale as specified below.

A relayed decision covers routine coordination within authority that
already exists: the order and pace of work, which builder takes
which item, and household facts (stop 1). It never grants or expands any
agent's authority (who may review, merge or build, or new access). It never
loosens the two absolutes, **Absolute data safety**, the review's
independence (nobody reviews their own build) (the builder-merge part was
changed by Dale's own posted words, OD-083; a relay still cannot loosen review
independence or merge eligibility), or owner-reserved
stops 2–6, and it never overrides a platform's own requirement for direct
or action-time approval. For any of those, the acting agent needs Dale's own
words: given directly to that agent in its own session, or posted by Dale
himself on the pull request or in the Plan #6 thread. Dale gave the 2026-11-22
reviewer change (OD-027) to ChatGPT directly in this way. The #821 record is
then the coordination record, not the authorization. That guards against
approval that only looks like his.

**Which record takes effect, as practised** (OD-028). Within existing
authority, the lead's #821 record of the question, Dale's exact answer, the
time and the session governs until this file incorporates it. A change in
role, access or a protected gate takes effect only on verified direct delivery
from Dale to the beneficiary, or an authenticated post by Dale covering that
actor and action; Dale has used #1620 for role and model rulings (for example
#1620 7294095837 and #821 7288006090). A relay, a quote or a display name
alone supplies no new authority, and a shared-account label authenticates
nobody. B1 and B3 keep their per-merger direct delivery.

## Absolute data safety

- **Read-only against every bank and other financial institution.** No
  transfers, payments, applications, setting changes, form submissions or
  agreement acceptances. The 2026-09-04 Lunch Money exceptions in
  [`ARCHITECTURE.md`](ARCHITECTURE.md) are not bank actions: they
  authorize only the exhausted one-transaction `category_id` correction
  and the later reusable Other Spending `category_id` class. They do not
  open any other provider write.
- **Never ask for or handle an institution login credential.** A bank username or
  password, a PIN, a security answer, a one-time or 2FA code — anything that logs
  in as the household — is the owner's alone. On doubt, stop.
- `raw/` and `derived/` never enter git, a pull request, a comment, or a
  conversation. Only sanitised aggregates leave `raw/`.
- **A secret Atlas legitimately holds** — `SITE_PASSWORD`, `SESSION_SECRET`, and
  one day possibly an approved read-only provider token — lives only where
  [`ARCHITECTURE.md`](ARCHITECTURE.md) permits, and never in the repository, in
  `data.json`, in a pull request body, in a log, or delivered to or persisted in
  the browser. That file is the one home for the rule; do not restate a narrower
  version here.
- **Tag every figure** verified / calculated / estimated / unknown. An estimate
  is never presented as a verified fact.
- A contradiction between two published figures is a stop, not a footnote.

## Testing

Every `truth-audit` fix includes an invented Ledger simulator regression for that
defect in the same PR. The case must distinguish the old wrong result from the
independently expected outcome ([OD-076](https://github.com/Atlas-Financal/Atlas-Financial/issues/821#issuecomment-7250592765)).

```bash
npm test
```

Then whatever the change actually touches: `node test/test-forecast.js` after any
change to the `plan` block, `node test/test-local.js` after `server.js`,
`node test/test-mergecard.js` after the merge card check or the pull request
template, and `node verify-live.js` against the deployed site for the security
behaviour visible without a password.

**The review machinery is code, and it is tested like code.** A change to
`merge-card-check.yml` that nothing catches is a change to what may merge.

A test should prove the failure cannot recur through the path a household
actually reads — not only through the helper that was just written.

Every automated check names the concrete failure it detects and the release
decision its result can change. A check whose result can change no decision
is removed or demoted to advisory. Duplicated coverage of one failure is
consolidated, not repeated. A false positive is a defect in the check: repair
the check narrowly; never weaken the protection it implements because it
misfired once.

## What not to build

**Two absolutes, no gate, no exception:** never hold an **institution login
credential** — a bank username or password, a PIN, a security answer, a one-time
or 2FA code, or anything else meant for logging in as the household — and never
automate an action against a bank or other financial-institution account. Atlas
reads what it is given and publishes a private view. It does not move money,
submit a form, or accept an agreement. The 2026-09-04 Lunch Money
`category_id` grants are recorded in [`ARCHITECTURE.md`](ARCHITECTURE.md)
as the exhausted one-transaction correction and the later reusable Other
Spending class. They are not bank actions.

**On any doubt about a credential, stop.** If it could authenticate Atlas *as the
household* through an institution's ordinary login path, it is prohibited.
[`ARCHITECTURE.md`](ARCHITECTURE.md) states that fail-closed rule and is the one
home for it.

**Two gated capabilities:** a canonical store, and trusted canonical
refresh from live financial-data connectivity. The store is wanted and not
authorised. Live **read-only** Lunch Money observation already exists and
has been exercised. T4 passed 2026-08-17 for the earned preview/approve
writer (`scripts/canonical-refresh.js`). Automatic or unrestricted
production **writes** and scheduled refresh remain **not** authorised.
The one exception is the period-close capture read (owner, 2026-11-12),
exactly as [`ARCHITECTURE.md`](ARCHITECTURE.md) records it.
A production Lunch Money token is authorised for on-demand GET-only
observation as of 2026-08-23, plus the two 2026-09-04 `category_id`
grants [`ARCHITECTURE.md`](ARCHITECTURE.md) records: the exhausted
one-transaction correction, and the later reusable Other Spending
class. Neither grant makes the token a general Lunch Money write
credential. That file holds the exact gate for each capability. A capability is started when its gate is met
and Dale says so, not when a plan reaches that line. Owner-reserved stop
5 is unchanged. The 2026-08-17 Lunch Money feed decision is product
direction; the later same-day T4 pass is the write-gate pass with those
production reservations.

**Still nothing here:** no second dashboard, and no governance system beyond this
file. The gates that exist are the ones that caught something real. Add a gate
when something goes wrong that it would have caught, and not before.

**One roadmap, in three parts that do not overlap.**
[`ARCHITECTURE.md`](ARCHITECTURE.md) owns *direction, authority and the gates*;
[`docs/ATLAS_FINANCIAL_BUILD_STRATEGY.md`](docs/ATLAS_FINANCIAL_BUILD_STRATEGY.md)
owns *sequencing within what direction permits*; [`BACKLOG.md`](BACKLOG.md) owns
*work and findings*. A second one of any of those is the thing to refuse.
