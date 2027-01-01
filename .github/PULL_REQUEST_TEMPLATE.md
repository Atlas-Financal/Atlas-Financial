<!--
  Atlas Financial merge card.

  `merge-card-check` validates only mechanical facts: required rows are filled,
  the current-state verdict has a closed opening, Primary risk opens with a
  closed value, and Required opens REQUIRED or NOT REQUIRED (with N/A for
  head, reviewer, and outcome when not required). It does not interpret prose,
  scope, negation, findings, or review quality. It does not parse or enforce
  reviewer identity, the review outcome value, or review-SHA equality, and it
  authenticates nothing.

  Atlas Contract / Systems Review is the second look of AGENTS.md section 6:
  required for the changes named there, and not required otherwise. That is
  not a GitHub status check.
-->

## 🟦 Atlas Merge Card

| Field | Value |
|---|---|
| **Title** | <!-- one line --> |
| **Primary risk** | <!-- one of: auto-safe / figures-moved / owner-decision / blocked — plain text or ordinary inline code --> |
| **Files / categories touched** | <!-- concise --> |
| **Current-state verdict** | <!-- OPEN with STILL BROKEN / ALREADY FIXED / PARTIALLY FIXED / FIXED BUT UNTESTED / STALE-SUPERSEDED / NEEDS OWNER ANSWER; then source and evidence from current main --> |
| **Builder surface** | <!-- the tool this work ran on --> |
| **Primary builder model** | <!-- the displayed model name; if withheld, say so --> |
| **Supporting / explore models** | <!-- each other model and role, or None --> |
| **Architecture / dispatch authority** | <!-- normally the lead session --> |
| **Figures moved** | <!-- each published figure, or none --> |
| **Reproduced / disproved** | <!-- current-main evidence, or n/a --> |
| **Authority impact** | <!-- winner, loser, and bridge/sunset; or none --> |
| **Tests** | <!-- exact commands and results --> |
| **Security** | <!-- unchanged, or exact effect --> |
| **Advisory review** | <!-- not run / one pass with dispositions / second pass with the high-severity or systemic reason --> |
| **Owner decision required** | <!-- No, or the exact owner-reserved question --> |
| **Estimated inputs added** | <!-- estimate and confirmation path, or none --> |

### Current-state evidence

<!-- Source, exact current-main evidence, and the smallest allowed action. -->

### What changed

<!-- One independently provable outcome. -->

### Proof

<!--
  Exact deterministic commands. For a financial figure, include an independent
  reconciliation rather than only a test of the function that computes it.
-->

### Reviewer guidance — scope and closure

<!--
  These are reviewer questions, not machine-parsed fields:

  - Is this one outcome with explicit non-goals?
  - Does one authority win, with any loser removed or given an exact sunset?
  - Is the live consumer named and is the proof level correct?
  - Is temporary machinery removed or tied to an exact retirement condition?

  Keep the answers concise. Do not count review rounds or open loops.
-->

### Atlas Contract / Systems Review

<!--
  `AGENTS.md`, section 6, says when this second look is REQUIRED, who does it
  and how: a fresh session on a different Claude model, never the builder, on
  the current exact head.

  The reviewer posts factual findings as a PR comment (its model, Reviewed
  head, Findings). Outcome is BLOCKERS FOUND, NO BLOCKERS FOUND, or INCOMPLETE
  (PENDING until findings exist). The builder may merge after NO BLOCKERS
  FOUND on that exact head; the reviewer never merges what it reviewed.

  For every other change it is NOT REQUIRED.

  This is not a GitHub status check. Closed forms enforced by CI:
  - Required opens REQUIRED or NOT REQUIRED.
  - NOT REQUIRED: head, reviewer, and outcome are each N/A.
  Review SHA and outcome values are documentary. They do not fail the
  mechanical check. Historical PASS / BLOCKING cards remain valid history.
-->

- **Required**: <!-- REQUIRED — why; or NOT REQUIRED — why section 6 does not ask for it -->
- **Exact reviewed head**: <!-- 40-character SHA, or N/A -->
- **Reviewer**: <!-- the reviewing session and its exact model, or N/A -->
- **Review outcome**: <!-- BLOCKERS FOUND, NO BLOCKERS FOUND, INCOMPLETE, PENDING, or N/A -->
- **Findings and fix verification**: <!-- link to findings comment; blockers and dispositions; follow-up verification; none; or N/A -->

### Additional findings

<!--
  Optional record. Fix a real in-scope safety/correctness defect. Route an
  adjacent improvement without widening this PR. CI does not parse this prose.
-->

### Non-goals and known uncertainty

<!-- What this does not do, what remains uncertain, and what would settle it. -->
