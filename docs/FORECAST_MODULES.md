# Forecast modules: who owns what, and how to wire a change

Practice, not authority. The rules that bind are in [`AGENTS.md`](../AGENTS.md);
this guide says where Forecast's logic lives now that `public/forecast.js` has
been split (A3 steps 6a to 6e, all merged) and how to build to that layout. The
module map was posted on #1620 (comment 7293817091); each row below was checked
against the repository at the head named under "Checked at". When a row and the
code disagree, the code is right: fix this file in the same PR that moved the
code.

**Checked at:** `main` at `30843b044` (2026-11-30). Line counts are approximate
and drift; re-count with `wc -l public/forecast*.js` before relying on one.

## The rule

**Put each fix in the module that owns its logic. Never add new logic to
`public/forecast.js`, and never rewrite across several modules in one PR.**

`public/forecast.js` (about 18,700 lines) is the wiring plus the core that has
no module yet. A new function in it, or growth past the wiring allowance, is
stopped by the size guard (`node scripts/forecast-size-guard.js`, run in CI): it
passes only with a reasoned entry in `scripts/forecast-size-allowlist.json`,
reviewed with the PR. A card explanation alone does not satisfy the guard. After
a split, `node scripts/forecast-size-guard.js --write` lowers the recorded
baselines to the new file; it never raises one. A PR that edits three or
more modules needs a stated atomicity reason (see "How to work" in
`AGENTS.md`), otherwise it is split, and a reviewer may ask for the split.
A later PR must not overwrite what a split just moved: start from current
`main`, and a core PR's head must contain the latest merged core change.

## Who owns what

| Area | File | What it exports (checked) |
|---|---|---|
| How modules find each other | `public/forecast-registry.js` | `createRegistry()`: `provide`, `lookup`, `useModule`, `publicExports`. Wiring only, no figure logic |
| Bills calendar and settlement | `public/forecast-bills.js` | `billPaymentState`, `fixedBillPartialPayment`, `billPaymentHistorySummary` (public); calendar, covered-minimum and observation helpers (internal) |
| What a card payment or minimum takes off Surplus, and which card it was | `public/forecast-card-rule.js` | The one walk per card; `forecast-card-period.js` and the page only read its answer. Rule: `test/lib/cards-one-rule/RULE.md` |
| Card periods, Credit lines | `public/forecast-card-period.js` | `publish`, `stackCards`, `stackCreditLines`, `creditHeadTotals`, `hasOpenCreditTarget`. Required by `forecast.js` directly |
| Matching card purchases and pending holds | `public/forecast-card-purchase-matching.js` | the `reconcileCardPurchases` function |
| Chequing balances | `public/forecast-chequing.js` | `chequingAvailability`. A standalone script loaded after `forecast.js` |
| Reading the ledger (held outflows, pending duplicates, transfer pairing, classification) | `public/forecast-ledger-reading.js` (6b, landed) | public: `pendingHoldReleases`; internal: `heldOutflowCycleSpend`, `pendingPostedDuplicateIdSet`, `heldOutflowReader`, `classifyCurrentPeriodTransactionCore`, `sumCategoryActuals`, `pairHouseholdInternalMovements` |
| Savings items, funding, links | `public/forecast-savings.js` | public: `savingsLinkTarget`, `savingsItemLedger`, `savingsInventory`, `savingsFundingTimeline`, `savingsDailyFunding`, `savingsEarmarksState`; the rest internal |
| Recommendation, payday allocation (6c, landed) | `public/forecast-recommend.js` | public: `currentPeriodAction`, `prePaydayBillsAccountCash`, `paydayAllocation`, `STEP`, `recommendWeekly`, `budgetPeriodProgress`, `periodBankCheck`, `recommend`, `unallocatedCash`, `compactSnapshot`, `publicationTotals`, `publishedSpendType`, `rollupSpending`, and the retired stand-ins `planStatus`, `mission`, `planPhases`, `nextMove` (the old Plan page's advice, removed; they return the unavailable shape until `public/plan.js` is deleted); the rest (payday claims, bank check publication) internal. `Forecast.recommend` is then replaced by the facade's wrapper that opens the packet-facts scope |
| Pay-period waterfall and budget publication (6d, landed) | `public/forecast-period-waterfall.js` | no public names (`publicExports` is empty); internal: `calendarHouseholdBudget`, `calendarPeriodWaterfalls`, `plannedPeriodClosePublication`, `sealHistoricalBillRow`, `planDefaultView`, `planPastPeriodViews`, `publishBudgetPeriodFundingCore`, `savingsClosingWalks`. Three helpers owned by the later-loading recommend module (`estimateUnconfirmedOpeningPeriod`, `paydayExtraDebtAbsorbable`, `paydayScheduleUnavailable`) are looked up on first call |
| Baseline trajectory and debt projection (6e, landed) | `public/forecast-trajectory.js` | public: `projectDebts`, `baselineTrajectory`; internal: the baseline trajectory walk and federal payroll worksheet |
| Page publication (Stack, summaries) | `public/forecast-page-publication.js` | public: `stackCreditBreakdown`, `heldCardLineCoversPayerGap`; internal to the module: `publishBillHistory`, `publishBillPaidStates`, `publishReconMatchesSpent`, `publishStackSummary`. `billPaidState` is shared internally and is also published directly: `forecast.js` assigns `Forecast.billPaidState = billPaidState` after building the object (a direct assignment, not a `publicExports` name) |
| Budget input adapters | `public/forecast-budget-inputs.js` | public: `budgetKnobInputs`, `budgetRecommendInputs`, `budgetTrajectoryInputs`, `budgetBreakdownInputs`; internal: `budgetCurrentActuals` |
| Observer: Lunch Money reading | `scripts/provider-observe.js` (core), `provider-observe-bills.js`, `provider-observe-income.js` | outside the browser engine |
| Live plan and refresh | `scripts/live-plan.js` | outside the browser engine |
| What the assistant says | `scripts/assistant-packet.js` | read-only projection |
| Stack display | `public/stack-cards.js`, `public/stack-sheet.js` | rendering only |

**Splits 6a to 6e have all landed.** Nothing in the planned map is still
planned. What stays in `forecast.js` is the wiring (the registry, the load
order, the facade) plus the core with no module yet. A further seam is a new
split: it needs its own approval and follows "Splits are verbatim moves" below.
Do not "build the fix in `forecast.js` because it will move later": a fix goes in
the module that owns the logic now, and the size guard rejects new logic in the
core.

## One slot per module

Each module is one slot. Two PRs that change the same module take turns, in the
order the lead states on the Merge line (rule 11). `public/forecast.js` is a slot
too. A change that touches the core and a module takes the Forecast core line
(label `slot:core-line`) and also reserves the owning module, so the module's
other PRs wait for it. Put both in the card, keep the label of the module's lane,
and respect `needs:answer` where it is set. Check the assigned GitHub issue and the
[current coordination mailbox](https://github.com/Atlas-Financal/Atlas-Financial/pull/2826)
for posted claims before you treat a dispatch as staffed. Catch up to `main` before
you ask for review (B2).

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
   classification in `test/test-authority-coverage.js`. **Coverage:** that test
   discovers every `public/forecast-*.js` file by name (the registry excepted),
   reads each `factory.publicExports` line, the `registry.provide({...}, { public: true })`
   block in `forecast.js` and any direct `Forecast.<name> = ...` assignment,
   and requires the resulting set to equal the names the Node facade really
   publishes at runtime (#1921, landed). A new module is read the day it lands, and a name the
   reader cannot see fails the test instead of escaping it. Confirm your name is
   in the enumeration and classified; this includes the ledger-reading module's
   `pendingHoldReleases`.
4. **A new module file.** Wrap it like its neighbours (a factory that takes its
   dependencies, `module.exports = factory` under Node, `root.X = factory` in the
   browser), call `registry.useModule(...)` for it in `forecast.js` after the
   modules it depends on, and add the file to every load list: the script tags in
   `public/index.html` (before `forecast.js`), `test/lib/engine-scripts.js`,
   `test/test-page-scripts.js` and the `ASSETS` array in `scripts/demo-server.js`
   (`ASSET_FILES` is derived from it, and the demo server serves only what
   `ASSETS` lists). Regenerate the digests afterwards (below).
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
conflict magnet. The records are stored line by line, so two PRs that change
different lines merge without a refresh. When git does report a conflict in one,
the later PR takes `main`'s copy and regenerates.

| Record | Where | Check | Regenerate |
|---|---|---|---|
| Approved demo asset records (one `.sha256` per prepared asset, including each module and `index.html`) | `scripts/demo-asset-digests/` | `node scripts/demo-asset-digests.js --check` | `node scripts/demo-asset-digests.js --write` |
| Savings guard pins (the pinned-function and machinery records) | `test/fixtures/savings-consumer-manifest/` (`guard/` and `manifest.json`) | `node scripts/savings-guard-pins.js --check` | `node scripts/savings-guard-pins.js --write` |

The pins cover the pinned functions of the files under `public/` (`guard/modules`,
`guard/pins`) and the files named in `MACHINERY` in `test/lib/savings-consumer-contract.js` (today `server.js`, a few
scripts, `.github/workflows/figures-review.yml` and two test files:
`test/lib/savings-consumer-contract.js` and `test/test-savings-consumer-contract.js`).
**Editing any of those means re-running the pins check**; a test edit outside
that list does not change a machinery pin by itself. CI runs the checks and never runs
`--write`. Each run takes about two minutes; `bash scripts/ci-savings-guard.sh`
runs the CI form of the Savings guard. Review the regenerated files as part of
the PR: the card says what moved and why.

## Checklist before you ask for review

- The fix is in the module that owns it. Anything added to `forecast.js` passes the
  size guard, with a reasoned `scripts/forecast-size-allowlist.json` entry if it
  is over the limit.
- No more than two modules changed, or the card states the atomicity reason.
- Any new export is wired through `publicExports` or `registry.provide`, not by
  editing the export object by hand.
- Generated records regenerated by tool and the pins check passes.
- Tests that read module text point at the file that now holds the code.
