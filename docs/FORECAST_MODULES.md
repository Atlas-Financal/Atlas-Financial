# Forecast modules: who owns what, and how to wire a change

Practice, not authority. The rules that bind are in [`CLAUDE.md`](../CLAUDE.md);
this guide says where Forecast's logic lives now that `public/forecast.js` has
been split (A3 step 6a onward) and how to build to that layout. The module map
was posted on #1620 (comment 7293817091); each row below was checked against the
repository when this file was written. When a row and the code disagree, the
code is right: fix this file in the same PR that moved the code.

## The rule

**Put each fix in the module that owns its logic. Never add new logic to
`public/forecast.js`, and never rewrite across several modules in one PR.**

`public/forecast.js` is the wiring plus the core that has not moved yet. A new
function in it needs a stated reason in the merge card. A PR that edits three or
more modules needs a stated atomicity reason (see "Branch and scope rules" in
`CLAUDE.md`), otherwise it is split, and a reviewer may ask for the split.
A later PR must not overwrite what a split just moved: start from current
`main`, and a core PR's head must contain the latest merged core change.

## Who owns what

| Area | File | What it exports (checked) |
|---|---|---|
| How modules find each other | `public/forecast-registry.js` | `createRegistry()`: `provide`, `lookup`, `useModule`, `publicExports`. Wiring only, no figure logic |
| Bills calendar and settlement | `public/forecast-bills.js` | `billPaymentState`, `fixedBillPartialPayment`, `billPaymentHistorySummary` (public); calendar, covered-minimum and observation helpers (internal) |
| Card periods, Credit lines, payment attribution (OD-044) | `public/forecast-card-period.js` | `publish`, `stackCards`, `stackCreditLines`, `creditHeadTotals`, `hasOpenCreditTarget`. Required by `forecast.js` directly |
| Matching card purchases and pending holds | `public/forecast-card-purchase-matching.js` | the `reconcileCardPurchases` function |
| Chequing balances | `public/forecast-chequing.js` | `chequingAvailability`. A standalone script loaded after `forecast.js` |
| Reading the ledger (held outflows, pending duplicates, transfer pairing, classification) | `public/forecast-ledger-reading.js` (6b, landed) | public: `pendingHoldReleases`; internal: `heldOutflowCycleSpend`, `pendingPostedDuplicateIdSet`, `heldOutflowReader`, `classifyCurrentPeriodTransactionCore`, `sumCategoryActuals`, `pairHouseholdInternalMovements` |
| Savings items, funding, links | `public/forecast-savings.js` | public: `savingsLinkTarget`, `savingsItemLedger`, `savingsInventory`, `savingsFundingTimeline`, `savingsDailyFunding`, `savingsEarmarksState`; the rest internal |
| Page publication (Stack, summaries) | `public/forecast-page-publication.js` | public: `stackCreditBreakdown`, `heldCardLineCoversPayerGap`; internal: `billPaidState`, `publishBillHistory`, `publishBillPaidStates`, `publishReconMatchesSpent`, `publishStackSummary` |
| Budget input adapters | `public/forecast-budget-inputs.js` | public: `budgetKnobInputs`, `budgetRecommendInputs`, `budgetTrajectoryInputs`, `budgetBreakdownInputs`; internal: `budgetCurrentActuals` |
| Observer: Lunch Money reading | `scripts/provider-observe.js` (core), `provider-observe-bills.js`, `provider-observe-income.js` | outside the browser engine |
| Live plan and refresh | `scripts/live-plan.js` | outside the browser engine |
| What the assistant says | `scripts/assistant-packet.js` | read-only projection |
| Stack display | `public/stack-cards.js`, `public/stack-sheet.js` | rendering only |

Planned splits (the map on #1620 is the current plan; each needs its own owner
go-ahead from Dale before it starts, per the landing decision recorded in
`CLAUDE.md`): recommend,
payday allocation and plan status (`forecast-recommend.js`, 6c), pay-period
waterfall (`forecast-period-waterfall.js`, 6d), trajectory
(`forecast-trajectory.js`, 6e). **Until a piece has moved, its code is still in
`forecast.js`.** Build the fix there; it moves with its split.

## One slot per module

Each module is one slot. Two PRs that change the same module take turns, in the
order the lead states on the Merge line (rule 11). `public/forecast.js` is a slot
too. If your change needs two modules, say so in the card and check the slot of
each before you start. Catch up to `main` before you ask for review (B2).

## Wiring a new export through the registry

Names are resolved by the registry, so a module that needs one more helper
changes only its own file.

1. **A module needs a helper.** Add the name to the module's factory parameter
   list. The factory receives `lookup`; a name that nothing registered throws
   when it is read, so a wiring mistake fails loudly.
2. **A module exports something.** Return it from the factory. `useModule`
   registers every returned name as shared with the other modules.
3. **Forecast should publish it** (appear on `Forecast.<name>`). Add the name to
   the module's `factory.publicExports = [...]` line, at the top of the wrapper.
   Declaring a name the factory does not return throws. A new public name also
   needs a row in `ARCHITECTURE.md`'s incumbent authority table or a
   classification in `test/test-authority-coverage.js`. **Coverage boundary:**
   that test reads the `registry.provide({...}, { public: true })` block in
   `forecast.js` and the `publicExports` lines of only the modules in its
   `MODULES_WITH_PUBLIC_EXPORTS` list (bills, savings, page publication, budget
   inputs). A public name declared by any other module, today
   `pendingHoldReleases` in the ledger-reading module, is published by the
   registry but not enumerated by the test (tracked in #1921). When you wire a
   public export from a module outside that list, add the module to the list in
   the same PR (or confirm #1921 has landed) and show the enumeration includes
   your name.
4. **A new module file.** Wrap it like its neighbours (a factory that takes its
   dependencies, `module.exports = factory` under Node, `root.X = factory` in the
   browser), call `registry.useModule(...)` for it in `forecast.js` after the
   modules it depends on, and add the file to every load list: the script tags in
   `public/index.html` (before `forecast.js`), `test/lib/engine-scripts.js`,
   `test/test-page-scripts.js` and `scripts/demo-server.js` (`ASSET_FILES`).
5. **Duplicates throw.** A name registered twice is an error, not an override.

## Splits are verbatim moves

A split moves code and changes no logic: same text, same order inside the
function bodies, no renames, no "while I'm here". Prove it against **current**
`main`, not the branch point: the diff of the moved text must be empty apart from
the wrapper and the registry lines. Tests that read `forecast.js` text or splice
a probe into it must be repointed to the new file without loosening or deleting
any assertion. The simulator must pass and the private figures comparison on the
exact base and head must show zero fields moved (`docs/PRIVATE_FIGURES_REVIEW.md`).
If `main` moves while you build, catch up and redo the move check on the new
base.

## Regenerating the records (by tool only)

Never hand-edit these files; a hand edit that happens to match is still a
conflict magnet. When two PRs both change a generated record, the later one
takes `main`'s copy and regenerates.

| Record | Where | Check | Regenerate |
|---|---|---|---|
| Approved demo asset digests (one `.sha256` per prepared asset, including each module and `index.html`) | `scripts/demo-asset-digests/` | `node scripts/demo-asset-digests.js --check` | `node scripts/demo-asset-digests.js --write` |
| Savings guard pins (the pinned-function and machinery records) | `test/fixtures/savings-consumer-manifest/` (`guard/` and `manifest.json`) | `node scripts/savings-guard-pins.js --check` | `node scripts/savings-guard-pins.js --write` |

The pins also cover every test file under a machinery pin, so **editing any test
file means re-running the pins check**. CI runs the checks and never runs
`--write`. Each run takes about two minutes; `bash scripts/ci-savings-guard.sh`
runs the CI form of the Savings guard. Review the regenerated files as part of
the PR: the card says what moved and why.

## Checklist before you ask for review

- The fix is in the module that owns it, or the card gives the reason it is in
  `forecast.js`.
- No more than two modules changed, or the card states the atomicity reason.
- Any new export is wired through `publicExports` or `registry.provide`, not by
  editing the export object by hand.
- Generated records regenerated by tool and the pins check passes.
- Tests that read module text point at the file that now holds the code.
