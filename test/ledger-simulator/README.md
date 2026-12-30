# Invented ledger simulator

From the repository root, run one household for one calendar month with the first command. The second reproduces the two-seed corrected report. The third starts at seed 500 and runs four households for three months. Use Node 24.22.1.

```sh
node test/ledger-simulator/run.js --output quick.json
node test/ledger-simulator/run.js --seed 173 --seeds 2 --months 1 --output simulator.json
node test/ledger-simulator/run.js --seed 500 --seeds 4 --months 3 --output simulator.json
node test/ledger-simulator/run.js --replay-report simulator.json
```

The JSON contains the ranking, the affected figures, the independently expected cents, the observed values, and the reduced inputs. The replay command rebuilds every saved witness from its seed and selected rows, checks its failure signature, and compares its expected and actual values with the report. Omit `--output` to print JSON. Elapsed time goes to stderr. A completed run with financial findings exits 0. An execution error, missing required witness, failed control or unreproducible finding exits 2.

## Choose the sample

```sh
node test/ledger-simulator/run.js --list
node test/ledger-simulator/run.js --rate topup-late=0.4 --rate pending-drift=0 --output simulator.json
node test/ledger-simulator/run.js --known-six --seed 173 --seeds 1 --output known-six.json
node test/ledger-simulator/run.js --controls
node test/ledger-simulator/test-review-cases.js
node test/ledger-simulator/run.js --advisory --output advisory.json
```

Each dial is a probability per eligible day. A monthly bill draws on its scheduled or deliberately displaced day. Each draw is keyed by seed, habit and day, so changing one dial preserves the other draws. The report records the habits that actually occurred. Independent controlled cases also exercise each dial in the default run. A single-fixture check can still run when its random frequency is zero. Advisory CI uses the same fixed seed, seven days, common and rare consensus cases, and one controlled exposure to every sync fault.

## What the replay measures

The economic journal records purchases, replacements, transfers and signed postings in integer cents. A separate stream of provider rows has transaction dates, arrival dates and optional withdrawal dates. The account balance is posted stock, including when separate transaction evidence is pending or late. The stale-balance fault uses yesterday's stock and timestamp. Processor names, prices, ledger identifiers and account labels are synthetic. Stable canonical IDs that appear in the product's hard-coded role protocol are used only in their schema roles.

The test uses the acceptance harness's canonical opening, provider payload, account map and identity builders. An in-process loopback GET transport drives the production paginated Lunch Money reader. For a mid-read edit, the same row appears on overlapping pages. The second read sees its new category. An unchanged overlap is independently checked for a single surviving purchase. The input then goes through `Live.fromObservation` and the Stack's `Forecast.budgetRecommendInputs` and `Forecast.recommend` entry points. The test reads their published rows, totals and action objects. Browser rendering, hosted refresh workers, durable period-close archives and live provider activity are outside the measured path.

Every calendar day gets a clean reading. The injected faults fork the same economic history one at a time. The clean and damaged forks both receive the same previous observation, including the qualified history behind an unqualified yesterday. Reduction and saved replay reconstruct the full declared observation range from its opening day. The cold and warm controls check that the prior card amount can survive a thin reading while today's independently priced grocery total advances. Unavailable values retain their distinction from a measured zero.

The eight checks cover purchase ownership, transfer neutrality, row totals, agreement between published figures, unrelated blocks under one fault, OD-045 retention, refresh exceptions and money-move advice on unresolved evidence. Worked examples change one published result at a time and require the corresponding oracle to detect it. The transfer cases distinguish a proved destination from an unproved one. Separate consensus predicates cover the line payment and its extra deduction, both payer debits and both issuer receipts on one card, a still-due bill plus the same debit in Other, the schedule-settled PayPal variant and a false card-minimum attribution.

## Reading the ranking

`sampledSeedCount` and `sampledObservations` rank exposures from the seeded timeline and the isolated replay of naturally generated consensus cases. An observation identifies the seed, day and control or fault. Several signatures on that exposure count once per cause. `seeds` and `observations` also include catalogue cases, the mandatory panel and deterministic fault rotations. A rotation counts as sampled only when its independent random draw also selected it. The consensus predicates need an isolated, qualified baseline, and the minimum-based cases need a minimum in that pay period. These counts describe the invented population. The mandatory panel requires a witness for each outstanding cause and runs the transfer, line-payment and equal-card controls for every seed.

`controls.sharedShopping` verifies on each seed that the shared purchase is counted once in Other spending and saves the result for replay. The [owner’s Shopping decision](https://github.com/Atlas-Financal/Atlas-Financial/issues/1620#issuecomment-7233283301) keeps those purchases in Other and parks a separately funded Shopping line. Replay reports that classified this purchase as a failure at the revision that produced them.

`controls.unprovedTopups` records the late receipt, pending receipt and retained pending reading. With a generic destination and no qualifying posted pair, the reader must hold the debit once and withhold the Bills close. The retained case includes the prior reading date and the pending row that disappeared from the following day's feed. Report replay rebuilds all three controls. To reproduce an older report that classified these refusals as failures, run the replay at the revision that produced it.

`controls.linePayment` records the current control and the historical witness from `240cbbb8004457efb490c46357b87d952a7fd0b4`. The current control proves the same Bills debit settles the scheduled minimum and adds no duplicate deduction. The simulator checks the original failure predicate against the captured historical views and pins the original observed inputs. To execute the historical runtime, run `node test/ledger-simulator/run.js --known-six --seed 73` from that exact revision. Report replay checks the current controls as well as the remaining witnesses.

`controls.equalCard` compares the journal total of two equal payments on separate dates with the published Credit amount. Its historical witness captures the zero reading on `9fadfd64612de1a923da490fd9c9108c1228c3a3`. The gate also withdraws a pending receipt between two reads and checks which debit returns to the unconfirmed list. Two debits that compete for a shared receipt or minimum both stay unconfirmed.

For each distinct reported failure signature, delta debugging removes rows and unnecessary fixture changes, tries every remaining single deletion, and reruns the surviving case. Each witness is one-deletion minimal relative to its named seed, day, fixed opening, payroll, small control purchases and fault. `rows` contains the distinct extra provider row versions returned on any contributing read. Each schema-2 witness lists the history, control, fault and baseline reads in order, with its input digest, qualified source day and indexes into `rows`. This includes pending rows that disappeared before today. `operations` identifies their economic events and selected copies. Replay verifies the report identity, reconstructed reads and row versions before checking the finding. A zero-row witness can still require a damaged balance, a qualified prior reading or the explicitly identified control purchase. A smaller witness may exist under different household terms.

A required cash balance or transaction-identity conflict can refuse a whole refresh. The oracle checks the actual dated cohort and its receipt against the retained reading. A qualified thin-card or thin-payer read can still advance independent figures. Rule-17 transfer/income labels and external debits have their own ownership checks. Unprovable tagged tallies remain unknown. Money-move checks distinguish current unresolved evidence from a scheduled action on a fully resolved reading.

The focused review cases include the mapped pay-down-only card, payer-gap retention, a real Bills row edited between pages, qualified history across two refusals and the retained pending top-up. Secondary coverage limits remain: the synthetic owner note cannot qualify the hard-coded personal owner, the isolated studio salary scenarios do not establish the early-pay hold, and the recurring-items endpoint is empty. The entrypoint's synchronous string-path guard covers the reads used here; it is not a general filesystem sandbox.

The label catalogue covers the pre-mortems and representative public classification shapes, with invented personal and issuer labels. A private provider catalogue can change independently. The simulator measures how the supplied evidence is handled and does not establish how often the household performs a habit or which repair the owner authorizes.

The report’s `adviceDiagnostics` records unresolved evidence alongside current payment instructions. An authored scheduled payment clears the dependency finding only if the same qualified replay with the unrelated held transfers removed produces the same bill, date, amount and movement flag. An unexplained or plausibly linked instruction still fails the gate. The original co-occurrence diagnostic follows the [simulator build brief](https://github.com/Atlas-Financal/Atlas-Financial/issues/1611#issuecomment-7231990282).

## Known-failure gate

```sh
node test/ledger-simulator/gate.js
node test/ledger-simulator/gate.js --report advisory.json
node test/ledger-simulator/test-gate.js
```

The runner reports financial findings and still exits 0. The gate turns the fixed CI sample (seed 73, seven days, about half a minute) into a pass or a fail against `known-failures.json`. Each entry there names the invariant, the cause, the affected figure, the habit, the effect, its root cause in plain words, the smallest reproducing seed, day, panel and fault, and the issue, pull request or backlog item expected to clear it. All of it is invented.

Every exception records an accountable owner, approval date, expiry date and one-line reason. Dates are UTC calendar dates; expiry is effective at 00:00 UTC on the stated date and must be within 14 days of approval. The gate fails closed for missing, invalid or expired approval. LEAD 15 assigned the four existing exceptions and their expiry in [the 2 December dispatch](https://github.com/Atlas-Financal/Atlas-Financial/issues/1965#issuecomment-7347927334).

- A failure that matches an entry is printed as `expected` and does not fail the run.
- A failure that matches no entry prints `NEW` and exits 1.
- An entry that no longer reproduces prints `STALE` and exits 1. Remove that entry in the pull request that fixed it. For a repaired consensus case, also keep the positive control and its historical witness.
- An entry whose smallest witness moved prints `MOVED` and exits 1 with the values to record.
- A missing, empty-file, unreadable or malformed ledger, a ledger whose `entries` is not a list, a report that is not the ledger's sample, a tampered report, or a harness or coverage failure exits 2.
- An explicit empty `entries` list (`"entries": []`) records that no known failure remains, and is how the last exception is retired. In the in-process gate it passes only while the fixed sample and every independent case reproduce nothing (`--report` judges the supplied report alone, as before): any failure in `consensus` or `additional` then prints `NEW` and exits 1, and the independent cases and the registration requirement below are unchanged.

A match is exact on the invariant, cause, figure, habit and effect, so a recorded defect that starts failing differently is a new failure. In gate mode a vanished consensus witness reaches the ledger and shows as `STALE`. Every other mode keeps the simulator's own coverage requirement. `test-gate.js` proves these exits with a small invented stand-in invariant. The required `Ledger simulator gate` job runs the self-tests and the fixed sample.

To add an independent case to the in-process gate, add `<case-name>.js` beside `gate.js` and `gate-cases/<case-name>.json` with `phase` and `export` fields. Name the module's proof function in `export`. The gate loads and awaits each proof in filename order within its phase. Use `before-sample` to run before the fixed sample, or `after-report-validation` to run after the sample's report passes validation and before the verdict. In CI the two phases and the sample run side by side on separate machines, so a case must not rely on anything another case or the sample left behind. Keep the registration and module together. An empty registration directory, a missing registered module or a module that fails to load fails the gate with exit 2. `gate.js --report` judges a supplied report, and `run.js --controls` runs the simulator's worked controls.

### Cases set aside by name

An independent case that is red for a known and accepted reason can be set aside in `known-case-failures.json`, so that it does not hide the cases after it. The case and its hand figures stay untouched. An entry names the case (`case`), its red line as `file:line` (`at`), the value shown and the value wanted, a reason in plain words, the item that clears it and an approval under the same rules as above: accountable owner, dates, at most 14 days. When the red line lies in a helper, `at` is `helper.js:12 < case.js:40`, the helper's line and the line of the case that called it. A value longer than 160 characters is recorded as `sha256:` and its hash. The gate then prints `SET ASIDE <case>` with the reason and goes on.

The gate still exits 2 when another line fails first, when the line shows or wants another value (`MOVED`, with the values it saw), when the case crashes, when it turns green (`STALE`: remove the entry), when an entry names no registered case, when a case that is not listed fails, and when the list is missing, malformed or expired. To add an entry, change only the JSON file: enter the case with placeholder values (`at` as `<case-name>.js:1`), run the gate, and copy what `MOVED` prints after checking that it is the accepted failure. The limit: a case stops at its first red line, so the lines after it are not checked while it is set aside. State in the approval reason how many of them were red when the entry was recorded.
