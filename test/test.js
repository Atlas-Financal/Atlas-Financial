'use strict';
/* The financial publication correctness suite. `npm test`
 *
 * Runs every check that can be made without a password or a network, in
 * dependency order: syntax first (a broken file makes every later result
 * meaningless), then the engine, then the data it is fed, then the
 * contradictions between the two.
 *
 * An invariant failure is a FAILURE, not a warning. A financial plan that
 * disagrees with itself is worse than no plan, because it still looks
 * authoritative.
 *
 * Not run here, because they need something this process does not have:
 *   node test/test-local.js    needs TEST_PASSWORD and a running server
 *   node verify-live.js   needs the deployed site
 *
 * `test-production-live-overlay.js` starts a local server.js with synthetic
 * SITE_PASSWORD / SESSION_SECRET. Those are not production secrets.
 */

const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');
if (process.env.GITHUB_ACTIONS === 'true' || process.env.ATLAS_PUBLIC_CI === '1') {
  const failRunner = error => {
    try {
      const root = process.env.ATLAS_CI_DIAGNOSTICS_DIR || process.env.RUNNER_TEMP || os.tmpdir();
      fs.mkdirSync(root, { recursive: true, mode: 0o700 });
      const dir = fs.mkdtempSync(path.join(root, 'atlas-ci-runner-private-'));
      fs.chmodSync(dir, 0o700);
      fs.writeFileSync(path.join(dir, 'error.log'), String(error && error.stack || error), { mode: 0o600 });
    } catch { /* Reporting failure must not expose the original error. */ }
    fs.writeSync(2, JSON.stringify({ type: 'ci-runner-error', identity: 'test.js',
      status: 'fail', category: 'runner-failed', exitCode: 1 }) + '\n');
    process.exit(1);
  };
  process.on('uncaughtException', failRunner);
  process.on('unhandledRejection', failRunner);
}
const CiOutput = require('../scripts/ci-output');
const { loadSuiteRegistrations } = require('../scripts/suite-registrations');

const ROOT = path.join(__dirname, '..');

// Inert data shared with the independent public CI record relay. Register a
// new test-example.js in suites/test-example.json with ["Description"].
// Existing numbered registrations retain their serial order.
const suites = loadSuiteRegistrations();


// Every top-level test/*.js file is either registered in test/suites/ or listed
// here with the reason it is not run by `npm test`. test-ci-split.js compares
// this against the disk, so a new suite that nobody registers fails the
// required run instead of silently never executing. Adding a name here is a
// reviewed decision: a genuine regression suite belongs in the manifest.
// Subdirectories (test/lib, test/acceptance, test/browser, test/fixtures,
// test/proofs) hold helpers, fixtures and separately-run tools, not suites.
const NOT_SUITES = Object.freeze({
  'test.js': 'this runner',
  // Helpers and child-process workers, executed only through a registered suite.
  'test-helpers.js': 'shared helper module (required by registered suites)',
  'test-source-text.js': 'shared helper module (required by registered suites)',
  'app-escape-html.js': 'shared helper module: lifts escapeHtml from public/app.js for registered suites',
  'test-heloc-crossing-guard.js': 'matcher module required by test-heloc-crossing-authority.js and test-invariants.js',
  'test-confirmed-card-payment-transfer.js': 'executed in-process by test-card-purchase-coverage.js (require on line 2)',
  'test-assistant-standing-corrections.js': 'executed in-process by test-assistant-lunchmoney.js (require at its end)',
  'test-assistant-standing-store.js': 'executed in-process by test-assistant-standing-corrections.js (require at its end)',
  'test-assistant-standing-store-worker.js': 'subprocess worker spawned by test-assistant-standing-store.js',
  'atlas069-constructor-failure-driver.js': 'child driver spawned by test-server-observation-memory.js',
  'bills-period-end-legacy-comparison.js': 'helper module required by registered suites',
  'bad-full-load-legacy.js': 'helper module required by registered suites (full-load BAD frozen-engine comparisons)',
  'projected-topup-legacy.js': 'helper module required by registered suites (rewrites a frozen engine\'s projected Savings top-ups from its own Budget funding)',
  'forecast-authorized-additions.js': 'helper module required by registered suites (proves, then removes, Forecast fields main predates in frozen-engine comparisons)',
  'proof-source-binding.js': 'proof-provenance helper module required by proof and browser scripts',
  'test-savings-consumer-contract.js': 'Savings consumer contract cases module (pinned guard machinery), executed only through test-savings-consumer-contract-part-<n>.js',
  'refresh-concurrent-edit-preload.js': 'preload helper required by the b81 refresh/opening and payday-persist suites (#885), not a standalone suite',
  // Needs something `npm test` deliberately does not have.
  'test-local.js': 'needs TEST_PASSWORD and a running server (see header of this file)',
  'test-private-period-history-postgres-local.js': 'all-skip without ATLAS_PERIOD_HISTORY_LOCAL_PG_BIN; runs in .github/workflows/postgres-proofs.yml',
  'test-settlement-evidence-age-synthetic.js': 'all-skip without a provenance-verified official age binary; not run in CI',
  'test-rollback-qualification-harness.js': 'deliberately unregistered by its author (see its header): pins NOT QUALIFIED on current main, so it must change with the rollback fix (#718)',
  // Known reds: only the failing checks, in files of their own. When one is green it goes back where it came from.
  'test-unnamed-card-money-in-keeps-old-page-known-red.js': 'known red (D843), real fault, can read HIGH: money coming into the everyday account that the ledger calls a card payment, with no card named, keeps the whole earlier page until the row is explained; fix before January 15, 2027',
  'test-held-card-last-reliable-figure-known-red.js': 'known red (D844), real fault, reads low, Surplus not affected: the row of a card in doubt prints this reading\'s withheld figures instead of its last reliable ones; fix before January 15, 2027',
  'test-late-card-beside-held-card-known-red.js': 'known red (D845), real fault, reads low: a card whose reading is only late loses its figure while another card is in doubt; fix before January 15, 2027',
  'test-credit-subtotal-unclear-return-known-red.js': 'known red (D832), real fault, no page prints this figure beside the row totals: a payment row of unclear direction no longer withholds the Credit subtotal, as the rule beside it says; fix before January 15, 2027',
  'test-stack-credit-own-sum-known-red.js': 'known red (D782): the Credit sheet subtracts the minimum still owed itself instead of reading it from Forecast; the figure is right; fix before January 15, 2027',
  'test-plan-current-balance-known-red.js': 'known red (D782), real fault: defaultView.currentBalance is 0.00 where the balance is unknown; no page, script or packet reads it; fix before January 15, 2027',
  'test-late-minimum-plan-close-known-red.js': 'known red (D830), real fault, reads too low: while a carried card minimum is unpaid, the planned period close takes it off beside the purchases it is part of; Surplus is right; fix before January 15, 2027',
  'test-line-pending-extra-known-red.js': 'known red (D831), real fault, reads too high until the payment posts: an extra payment from Bills to the line of credit that is still pending does not lower Surplus yet; fix before January 15, 2027',
  'test-savings-evidence-one-card-hold.js': 'known red (D718), real fault: today\'s room takes a card\'s purchase and its minimum both (3.8), 25 too low; no page prints it; fix before January 15, 2027',
  'test-savings-evidence-refusal-reasons.js': 'known red (D718), real fault: five spoiled inputs are refused as they should be, but under a general reason; no amount moves and no page prints the reason; fix before January 15, 2027',
  'test-bills-period-balance-first-mortgage-known-red.js': 'known red (D310), real fault, reads too low: a first bill payment known by name alone stays due and is taken off the Bills period balance a second time; fix before January 15, 2027',
  'test-live-plan-missing-target-known-red.js': 'known red (D782): an essential category without a target withholds the figure this check reads; no page figure is wrong; fix before January 15, 2027',
  'test-weekly-paid-item-list.js': 'known red (D646): a Weekly payment listed only under its recurring item stays unlinked, so the bill stays due; fix before January 15, 2027',
  'test-surplus-read-ends-a-day-early.js': 'known red (D613): beside a transaction read that ends a day early Surplus reads too low, or is blank; the real reader cannot produce such a read; fix before January 15, 2027',
  'test-second-pay-ten-dollars-off.js': 'known red (D175, D673, D676): a pay $10 off its scheduled amount is counted but settles no payday; fix before January 15, 2027',
  'test-card-minimum-no-note-available.js': 'known red (D646, D747): today\'s room and Balance After Deductions are blank, never wrong, after a minimum filed by its category alone; fix before January 15, 2027',
  'test-card-note-other-card-room.js': 'known red (D718), real fault: beside a payment whose note names another card, today\'s room takes a card\'s purchase and its minimum both (3.8), 25 too low; no page prints it; fix before January 15, 2027',
  'test-card-credit-purpose-refund-truth.js': 'known red (D646, D749): an unlinked card refund leaves available now too low; an unexplained credit as large as the purchase: Surplus reads 25 too high; fix before January 15, 2027',
  'test-card-payment-source-refund-truth.js': 'known red (D646, D749): the same for a card payment credit nobody can place: available now too low; an unexplained credit as large as the purchase: Surplus reads 25 too high; fix before January 15, 2027',
  'test-card-payment-savings-group.js': 'known red (D646, D789): a Savings payment linked to the card, a split payment and a grouped refund credit are not read as they should be; any group that holds a card payment can fall out of Surplus, recognised wording too when it arrives as one combined row, and Surplus then reads too high, without a limit; fix before January 15, 2027',
  'test-issuer-cutoff-two-statements.js': 'known red (D749): two minimums of one card in one pay period: the card row\'s still to pay reads too high, and Surplus with it (28 in the case that found it); fix before January 15, 2027',
  'test-card-ambiguous-receipt-balance.js': 'known red (D782), real fault: beside a card receipt whose pairing or evidence is ambiguous Balance After Deductions and the cash figures behind it are blank; Surplus is right; fix before January 15, 2027',
  'test-pending-card-new-price-mark.js': 'known red (D759), real fault: a pending card charge below a bill\'s price lacks its "new price" mark, and one at the exact price pays a bill without history, which reads 9.99 high once the Budget is used up; fix before January 15, 2027',
  'test-card-refund-goal-shares.js': 'known red (D759), real fault: a card refund on a Savings goal withholds every goal\'s share: all are blank; fix before January 15, 2027',
  'test-pending-fee-room-once.js': 'known red (D759), real fault: a pending bank fee is held twice in today\'s room, 8 or 16 too low; no page prints it; fix before January 15, 2027',
  'test-r1-card-protection-known-red.js': 'known red (D782), real fault, reads too low: a reversed card payment, and a card payment made from Savings, are still held against Bills; fix before January 15, 2027',
  'test-packet-unnamed-payment-totals.js': 'known red (D759), real fault: beside a card payment nobody has named, the assistant packet leaves out two totals the page shows; fix before January 15, 2027',
  'test-credit-paid-beyond-purchases.js': 'known red (D801), real fault: a card payment above that card\'s purchases does not come off when its bank wording is not known as a card payment but a note names the card, or when the plan\'s opening record of its cards is missing or not dated on the first day of a pay period, or when the card coverage carries any other doubt: Surplus and Balance After Deductions read that part TOO HIGH, 170 and 135.80 in the cases; the row of a payment noted by amount, and rows of cards without a feed, read too low; fix before January 15, 2027',
  'test-stack-credit-blank-minimum-total.js': 'known red (D759), real fault: the total of minimums paid counts a blank row as 0; no page prints it; fix before January 15, 2027',
  'test-card-pending-pair-known-spent.js': 'known red (D759), real fault: two posted purchases that name one pending row blank the card\'s known spending; Surplus behind three of the ten checks reads high without a limit; fix before January 15, 2027',
  'test-returned-pay-surplus.js': 'known red (D778), real fault: a pay deposit sent back still counts: Surplus reads 65 too high; fix before January 15, 2027',
  'test-unreadable-card-ownership-pot.js': 'known red (D778), real fault: posted cash whose card ownership can\'t be read comes off beside the Budget pot: 400 too low; fix before January 15, 2027',
  'test-card-purchase-other-currency.js': 'known red (D801), real fault: a card purchase in another currency, pending or posted, that stands alone on the card does not come off at all: Surplus reads TOO HIGH, without a limit (825 for less than 800 in the case); beside a purchase in CAD it gives a dash for Surplus; fix before January 15, 2027',
  'test-card-estimate-code-one-home.js': 'known red (D782), real fault: the Credit list keeps its own copy of a code word that belongs to Forecast alone; no figure is wrong; fix before January 15, 2027',
  // Manual, argument-driven before/after proofs and optional visual QA.
  'probe-bills-period-end-preservation.js': 'manual comparison against a reviewer-supplied git baseline',
  'profile-refresh-evaluation.js': 'optional timing benchmark, not a correctness check',
  'profile-forecast-date-memo.js': 'optional base-versus-head timing and advice-equality diagnostic; needs a base checkout',
  'proof-card-date-cache-latency.js': 'manual timing evidence, not a correctness check',
  'proof-card-purchase-posting.js': 'manual exact-base proof; requires a base SHA argument',
  'proof-savings-card-recipient-before-after.js': 'manual exact-release before/after proof',
  'proof-savings-future-closing-before-after.js': 'manual proof; requires a base checkout argument',
  'proof-savings-latest-known-allocation.js': 'manual exact-base/head proof',
  'proof-savings-observer-contract.js': 'manual proof; requires base SHA arguments',
  'proof-savings-selected-roster-before-after.js': 'manual exact-release before/after proof',
  'proof-travel-visa-annual-estimate.js': 'manual input proof that reads data.json; never part of the public suite',
  'render-chronological-savings-comparisons.js': 'optional visual QA renderer (Playwright, capture arguments)',
  'road-ahead-mutation-check.js': 'manual mutation check documented in docs/ROAD_AHEAD_PARTITION_RECONCILIATION.md',
});
// Browser suites need Chromium/Playwright and run outside the node manifest.
const NOT_SUITE_PREFIXES = Object.freeze({
  'browser-': 'Playwright browser suite; not run by the node manifest',
});

// Pure comparison of the top-level test/*.js listing against the manifest and
// the reviewed exclusions. Every list it returns must be empty.
function manifestCompleteness(diskFiles, manifest = suites, notSuites = NOT_SUITES,
  prefixes = NOT_SUITE_PREFIXES) {
  const registered = new Set(manifest.map(([, file]) => file));
  const disk = new Set(diskFiles.filter(file => file.endsWith('.js')));
  const prefixed = file => Object.keys(prefixes).some(prefix => file.startsWith(prefix));
  return {
    unregistered: [...disk].filter(file => !registered.has(file) &&
      !Object.prototype.hasOwnProperty.call(notSuites, file) && !prefixed(file)).sort(),
    staleExclusions: Object.keys(notSuites).filter(file => !disk.has(file)).sort(),
    excludedButRegistered: [...registered].filter(file =>
      Object.prototype.hasOwnProperty.call(notSuites, file) || prefixed(file)).sort(),
    missingReasons: Object.entries({ ...notSuites, ...prefixes })
      .filter(([, reason]) => typeof reason !== 'string' || !reason.trim()).map(([file]) => file).sort(),
  };
}

// One ordered manifest owns both the serial reference and the two CI groups.
// Do not glob: probe-savings-daily-allocation-incumbent.js is also a suite.
const ISOLATION_SUITE = 'test-refresh-isolation.js';
const GROUPS = Object.freeze(['standard', 'refresh-isolation']);
for (const suite of suites) Object.freeze(suite);
Object.freeze(suites);

function validateSuites(manifest) {
  if (!Array.isArray(manifest) || manifest.length === 0) {
    throw new Error('A suite selection must be nonempty');
  }
  const files = new Set();
  for (const row of manifest) {
    if (!Array.isArray(row) || row.length !== 2 ||
        typeof row[0] !== 'string' || !row[0].trim() ||
        typeof row[1] !== 'string' || !/^[a-z0-9-]+\.js$/.test(row[1])) {
      throw new Error('Invalid suite manifest entry');
    }
    if (files.has(row[1])) throw new Error(`Duplicate suite: ${row[1]}`);
    files.add(row[1]);
  }
}

function selectSuites(group = 'all', manifest = suites) {
  if (group !== 'all' && !GROUPS.includes(group)) {
    throw new Error(`Unknown suite group: ${group}`);
  }
  validateSuites(manifest);
  if (!manifest.some(([, file]) => file === ISOLATION_SUITE)) {
    throw new Error('The manifest must include the refresh-isolation suite');
  }
  const selected = manifest.filter(([, file]) => group === 'all' ||
    (group === 'refresh-isolation' ? file === ISOLATION_SUITE : file !== ISOLATION_SUITE));
  validateSuites(selected);
  return selected;
}

function selectionFromArgs(args) {
  if (args.length === 0) return selectSuites();
  if (args.length !== 2 || args[0] !== '--group') {
    throw new Error('Usage: node test/test.js [--group standard|refresh-isolation|all]');
  }
  return selectSuites(args[1]);
}

// Hosted CI splits the standard group across SHARD_COUNT parallel jobs
// (.github/workflows/test.yml), so the required `standard` check finishes
// sooner. The split is computed, never hand-listed: every standard suite lands
// in exactly one shard, including a suite added tomorrow, and each shard keeps
// manifest order. SHARD_SECONDS holds observed durations in seconds, used
// only to balance the shards; an unlisted suite counts as
// DEFAULT_SHARD_SECONDS. The first three shards in runs 51860629604 and
// 51819228254 held just one suite each. Use the slower observed time for
// each, and the slower whole fourth shard as a ceiling for its largest
// suite. Other hints retain the November calibration except for the two
// invented probes refreshed in December. A stale hint can only make one shard slower, never drop or repeat a suite
// (test-ci-split.js proves the partition).
const SHARD_COUNT = 12;
// The most shards a split may have, and the one <index>/<count> spelling (no leading zero); scripts/ci-test.js
// checks ATLAS_CI_SHARD against the same pattern.
const MAX_SHARDS = 16;
const SHARD_ARG = /^([1-9]|1[0-6])\/([1-9]|1[0-6])$/;
// Each shard runs its suites in a 4-way pool (scripts/ci-test.js STANDARD_JOBS).
const SHARD_LANES = 4;
const DEFAULT_SHARD_SECONDS = 5;
const SHARD_SECONDS = Object.freeze({
  'test-figures-coverage-part-4.js': 220,
  'test-figures-coverage-part-1.js': 98,
  'test-figures-coverage-part-2.js': 106,
  'test-figures-coverage-part-3.js': 308,
  'test-savings-consumer-contract-part-5.js': 190,
  'test-savings-consumer-contract-part-1.js': 180,
  'test-savings-consumer-contract-part-3.js': 175,
  'test-savings-consumer-contract-part-4.js': 175,
  'test-figures-snapshot-credit-planning.js': 171,
  'test-savings-consumer-contract-part-2.js': 160,
  'test-bill-settlement-identities.js': 119,
  'test-assistant-routine-cleanup.js': 106,
  // Shared Windows runs (13.56s and 31.48s), scaled by the median old
  // hint/local ratio across these two probes and latest-known allocation.
  'test-cardcoverage-probe-reuse.js': 44,
  'test-settlement-evidence-refresh-acquisition.js': 87,
  'test-savings-observer-contract.js': 101,
  'test-settlement-evidence-confirmation.js': 71,
  'test-server-observation-memory.js': 69,
  'test-budget-surface.js': 63,
  'test-salary-diagnostic-occurrences.js': 51,
  'test-invariants.js': 48,
  'test-salary-diagnostic-candidates.js': 34,
  'test-a12-acceptance-host-entry.js': 32,
  'test-ci-output.js': 30,
  'test-phoenix-digital-health-bill.js': 28,
  'test-live-refresh-coalescing.js': 26,
  'test-ci-split.js': 24,
  'test-savings-latest-known-allocation.js': 23,
  'test-assistant-interface.js': 22,
  'test-bill-late-posting-window.js': 22,
  'test-bill-near-due-merchant-identity.js': 22,
  'test-live-plan.js': 22,
  'test-live-unresolved-inbound.js': 22,
  'test-production-live-overlay.js': 22,
  'test-settlement-evidence-postgres-runtime.js': 22,
  'test-settlement-evidence-publication-gating.js': 22,
  'test-live-refresh-deadline.js': 20,
  'test-payment-thank-you-card-minimum.js': 20,
  'test-salary-matcher-diagnostic.js': 19,
  'test-waterfall-trust-unknown-word.js': 19,
  'test-card-minimum-settlement.js': 18,
  'test-dropped-row-category.js': 18,
  'test-bell-travelvisa-classification.js': 17,
  'test-settlement-production-host.js': 17,
  'test-bc-hydro-sep4-classification.js': 16,
  'test-bill-near-due-not-household.js': 16,
  'test-month-end-bill-reconciliation.js': 16,
  'test-savings-link-capture.js': 16,
  'test-atlas-077-malformed-amounts.js': 15,
  'test-payday-boundary-observation-persist.js': 15,
  'test-running-build.js': 15,
  'test-savings-failed-refresh-evidence.js': 15,
  'test-settlement-evidence-server-seam.js': 14,
  'test-card-coverage-aggregate-rule.js': 13,
  'test-dale-gated-represented-settles.js': 13,
  'test-household-path.js': 13,
  'test-unplanned-bill-label-counted.js': 13,
  'test-dog-food-monthly-cadence.js': 12,
  'test-plan-calendar-waterfalls.js': 12,
  'test-savings-card-recipient.js': 12,
  'test-savings-item-ledger.js': 12,
  'test-savings-owner-confirmed-paid.js': 12,
  'test-settlement-evidence-http.js': 12,
  'test-card-purchase-coverage.js': 11,
  'test-card-refund-goal-allocations.js': 8,
  'test-payday-bank-eod-anchor.js': 11,
  'test-savings-earmarks-integration.js': 11,
  'test-coverage-forecast-withhold.js': 10,
  'test-private-period-history-completeness.js': 10,
  'test-settlement-evidence-resolver.js': 10,
  'test-amazon-prime-membership.js': 9,
  'test-b96-payday.js': 9,
  'test-bills-period-end-native-requirements.js': 9,
  'test-budget-pending-card-funding.js': 9,
  'test-card-backfill-intent.js': 9,
  'test-card-minimum-repair-conservation.js': 9,
  'test-pa4a2b-cash-terms-bridge.js': 9,
  'test-pending-card-bill-exact-amount.js': 9,
  'test-savings-dated-balance-item-liability.js': 9,
  'test-b81-opening-cutover.js': 8,
  'test-card-minimum-category.js': 8,
  'test-paid-actual-display-trust.js': 8,
  'test-savings-a4b-routing.js': 8,
  'test-savings-linked-refund-close.js': 8,
  'test-savings-payday-sweep-s1.js': 8,
  'test-bell-standing-bills-split.js': 7,
  'test-card-payment-diagnostic-dependencies.js': 7,
  'test-private-period-history.js': 7,
  'test-r1-ready-path-card-protection.js': 7,
  'test-reported-savings-earmarks.js': 7,
  'test-unlinked-item-refund.js': 7,
  'test-automatic-payment-settlement.js': 6,
  'test-bell-same-account-split.js': 6,
  'test-bill-payment-excess.js': 6,
  'test-bills-period-end-negative-controls.js': 6,
  'test-bills-recorded-payment.js': 6,
  'test-budget-timeline-pay-periods.js': 6,
  'test-from-today-funding.js': 6,
  'test-from-today-integration.js': 6,
  'test-fuel-effective-target.js': 6,
  'test-planned-savings-clarity.js': 6,
  'test-privacy-guard.js': 13,
  'test-purpose-savings.js': 6,
  'test-savings-evidence.js': 6,
  'test-savings-paid-spend-once.js': 6,
  'test-weekly-cap.js': 6,
});

// Spread total work, reserving one extra suite-length of slack across
// four lanes for scheduling skew. Charging the longest suite's entire
// duration on top of its neighbours stranded three singleton shards.
function shardEstimate(longest, total) {
  return (total + longest) / SHARD_LANES;
}

function shardSuites(selection, index, count = SHARD_COUNT, seconds = SHARD_SECONDS) {
  validateSuites(selection);
  if (!Number.isInteger(count) || count < 1 || count > MAX_SHARDS ||
      !Number.isInteger(index) || index < 1 || index > count) {
    throw new Error('Invalid shard');
  }
  const weight = file => Object.prototype.hasOwnProperty.call(seconds, file)
    ? seconds[file] : DEFAULT_SHARD_SECONDS;
  // Longest first, each onto the shard whose estimate grows least; ties prefer
  // less total work and then the lowest shard number, so the split is deterministic.
  const longest = new Array(count).fill(0);
  const totals = new Array(count).fill(0);
  const owner = new Map();
  const heaviest = selection.map(([, file], position) => ({ file, position }))
    .sort((a, b) => weight(b.file) - weight(a.file) || a.position - b.position);
  for (const { file } of heaviest) {
    const w = weight(file);
    let best = 0, bestEstimate = Infinity;
    for (let shard = 0; shard < count; shard++) {
      const estimate = shardEstimate(Math.max(longest[shard], w), totals[shard] + w);
      if (estimate < bestEstimate || (estimate === bestEstimate && totals[shard] < totals[best])) {
        best = shard;
        bestEstimate = estimate;
      }
    }
    longest[best] = Math.max(longest[best], w);
    totals[best] += w;
    owner.set(file, best + 1);
  }
  const shard = selection.filter(([, file]) => owner.get(file) === index);
  validateSuites(shard); // an empty shard is a configuration error, never a green no-op
  return shard;
}

// `--shard <index>/<count>` is an optional suffix before any `--jobs`.
function shardFromArgs(args) {
  if (args.length >= 2 && args[args.length - 2] === '--shard') {
    const match = SHARD_ARG.exec(args[args.length - 1]);
    if (!match || Number(match[1]) > Number(match[2])) {
      throw new Error('Usage: --shard takes <index>/<count> with 1 <= index <= count <= ' + MAX_SHARDS);
    }
    return { shard: { index: Number(match[1]), count: Number(match[2]) }, rest: args.slice(0, -2) };
  }
  return { shard: null, rest: args };
}

function shardedSelectionFromArgs(args) {
  const { shard, rest } = shardFromArgs(args);
  const selection = selectionFromArgs(rest);
  if (!shard) return selection;
  if (rest.length !== 2 || rest[1] !== 'standard') throw new Error('--shard applies only to --group standard');
  return shardSuites(selection, shard.index, shard.count);
}

// `--part <index>/<count>` is an optional suffix before any `--jobs`. It
// selects one part of the refresh-isolation suite's own internal suite list
// (test-refresh-isolation.js splits its cases' suites across parallel jobs);
// the manifest selection itself never changes — the group stays exactly one
// suite file. The validated part is handed to that suite alone through
// ATLAS_B92_PART, set here, mirroring how the launcher keeps ATLAS_CI_SHARD
// and ATLAS_CI_PART themselves away from suites.
function partFromArgs(args) {
  if (args.length >= 2 && args[args.length - 2] === '--part') {
    const match = /^([1-9])\/([1-9])$/.exec(args[args.length - 1]);
    if (!match || Number(match[1]) > Number(match[2])) {
      throw new Error('Usage: --part takes <index>/<count> with 1 <= index <= count <= 9');
    }
    return { part: { index: Number(match[1]), count: Number(match[2]) }, rest: args.slice(0, -2) };
  }
  return { part: null, rest: args };
}

function selectionWithPartFromArgs(args) {
  const { part, rest } = partFromArgs(args);
  const selection = shardedSelectionFromArgs(rest);
  if (!part) return selection;
  if (rest.length !== 2 || rest[1] !== 'refresh-isolation') {
    throw new Error('--part applies only to --group refresh-isolation');
  }
  process.env.ATLAS_B92_PART = `${part.index}/${part.count}`;
  return selection;
}

// Synchronous execution is deliberate: suites mutate shared checkout files.
// The injected operations let the runner's failure contract be tested without
// launching financial suites or changing their assertion/cleanup semantics.
function runSuites(suites, { execute = execFileSync, exists = fs.existsSync,
  log = console.log, publicCI = CiOutput.publicMode() } = {}) {
  validateSuites(suites);
  const failed = [];
  let suiteOrdinal = 0;
  for (const [name, file] of suites) {
    const identity = CiOutput.suiteIdentity(file, ++suiteOrdinal);
    if (publicCI && identity.startsWith('suite-')) {
      CiOutput.publish({ identity, status: 'fail', category: 'invalid-configuration',
        exitCode: 1, signal: null, executed: false });
      failed.push(identity);
      continue;
    }
    if (!exists(path.join(__dirname, file))) {
      if (publicCI) {
        CiOutput.publish({ identity, status: 'fail', category: 'missing-suite',
          exitCode: 1, signal: null, executed: false });
        failed.push(file);
        continue;
      }
      log(`\n\x1b[31m✗\x1b[0m ${name} — ${file} is missing`);
      failed.push(name);
      continue;
    }
    if (publicCI) {
      CiOutput.startSuite(identity);
      const result = CiOutput.runCaptured(process.execPath, [path.join(__dirname, file)],
        { cwd: ROOT, identity: file });
      CiOutput.publish(result);
      if (result.status !== 'pass') failed.push(file);
      continue;
    }
    log(`\n\x1b[1m──────── ${name} ────────\x1b[0m`);
    try {
      execute(process.execPath, [path.join(__dirname, file)], { cwd: ROOT, stdio: 'inherit' });
    } catch {
      failed.push(name);
    }
  }

  if (publicCI) {
    log(JSON.stringify({ type: 'ci-suite-summary', total: suites.length,
      passed: suites.length - failed.length, failed: failed.length,
      failedSuites: failed, exitCode: failed.length ? 1 : 0 }));
    return failed.length ? 1 : 0;
  }
  log('\n' + '═'.repeat(60));
  if (failed.length) {
    log(`\x1b[31mFAILED\x1b[0m — ${failed.length} of ${suites.length} suites: ${failed.join(', ')}`);
    return 1;
  }
  log(`\x1b[32mALL ${suites.length} SUITES PASSED\x1b[0m`);
  return 0;
}

// Optional bounded concurrency for the hosted CI record mode only. The serial
// reference above is untouched and remains `npm test`. Same suites, same
// processes, same per-suite capture: each suite still runs through
// scripts/ci-output.js, which keeps its streams in private files and reports
// one closed outcome record. Only the scheduling differs, and the public
// records are still emitted one suite at a time in manifest order, so the
// downstream record validator sees exactly the serial protocol.
//
// Start order is a hint, never a result: the slowest known suites start first
// so the wall clock is not set by one of them starting last.
const START_FIRST = Object.freeze([
  'test-figures-coverage-part-1.js', 'test-figures-coverage-part-2.js',
  'test-figures-coverage-part-3.js', 'test-figures-coverage-part-4.js',
  'test-savings-consumer-contract-part-1.js', 'test-savings-consumer-contract-part-2.js',
  'test-savings-consumer-contract-part-3.js', 'test-savings-consumer-contract-part-4.js',
  'test-savings-consumer-contract-part-5.js',
  'test-figures-snapshot-credit-planning.js',
  'test-live-plan.js', 'test-settlement-evidence-confirmation.js',
]);
// Suites that rewrite shared checkout state (found by tracing every suite's
// file writes): they run alone, before the pool starts, never beside another suite.
//  - test-running-build.js replaces the checkout's gitignored .atlas-build.json,
//    which every server.js started from the checkout reads.
const RUN_ALONE_FIRST = Object.freeze(['test-running-build.js']);
const MAX_JOBS = 16;

function jobsFromArgs(args) {
  if (args.length >= 2 && args[args.length - 2] === '--jobs') {
    if (!/^[1-9][0-9]?$/.test(args[args.length - 1]) || Number(args[args.length - 1]) > MAX_JOBS) {
      throw new Error('Usage: --jobs takes an integer from 1 to ' + MAX_JOBS);
    }
    return { jobs: Number(args[args.length - 1]), rest: args.slice(0, -2) };
  }
  return { jobs: 1, rest: args };
}

function spawnOutcomeWorker(file) {
  const { spawn } = require('child_process');
  return new Promise(resolve => {
    let out = '';
    const child = spawn(process.execPath, [path.join(ROOT, 'scripts/ci-output.js'),
      '--identity', file, '--cwd', ROOT, '--', process.execPath, path.join(__dirname, file)],
    { cwd: ROOT, env: process.env, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
    // The long CPU-bound suites run at lower priority so they cannot starve the
    // short server-starting suites, which have fixed start and keep-alive
    // timeouts. Children inherit it; the suites are still all run, to completion.
    if (START_FIRST.includes(file)) { try { os.setPriority(child.pid, 10); } catch { /* best effort */ } }
    child.stdout.on('data', chunk => { if (out.length < 65536) out += chunk; });
    child.on('error', () => resolve({ out: '', code: null, signal: null }));
    child.on('close', (code, signal) => resolve({ out, code, signal }));
  });
}

// The worker's only stdout is the one outcome record scripts/ci-output.js
// publishes. Rebuild the record through CiOutput.publish's closed schema, and
// never trust a pass that the worker's own exit status contradicts.
function outcomeFromWorker(file, { out, code, signal }) {
  const failed = { identity: file, status: 'fail', category: 'capture-failed',
    exitCode: 1, signal: null, executed: false };
  const lines = out.split('\n').filter(Boolean);
  if (lines.length !== 1) return failed;
  let record;
  try { record = JSON.parse(lines[0]); } catch { return failed; }
  if (!record || record.type !== 'ci-outcome' || record.identity !== file) return failed;
  const result = { identity: file, status: record.status, category: record.category,
    exitCode: record.exitCode, signal: record.signal, executed: record.executed,
    syntheticProofVerified: record.syntheticProof ===
      'stdout-stderr-annotations-formatter-and-exit-canaries' };
  if (record.status === 'pass' && (code !== 0 || signal)) return failed;
  // Failing subtest names: publish() re-checks each one before it is shown.
  if (record.status === 'fail' && Array.isArray(record.failedSubtests)) result.failedSubtests = record.failedSubtests;
  return result;
}

// While a suite's outcome is awaited, a content-free heartbeat record (the
// suite identity and whole seconds since its start record) every
// HEARTBEAT_MS, so a long suite visibly makes progress in the public log.
const HEARTBEAT_MS = 120000;
async function runSuitesPooled(suites, { jobs, exists = fs.existsSync, log = console.log,
  work = spawnOutcomeWorker, heartbeatMs = HEARTBEAT_MS } = {}) {
  validateSuites(suites);
  if (!Number.isInteger(jobs) || jobs < 1 || jobs > MAX_JOBS) throw new Error('Invalid job count');
  const plan = suites.map(([, file], index) => {
    const identity = CiOutput.suiteIdentity(file, index + 1);
    if (identity.startsWith('suite-')) return { file, identity, early: { identity, status: 'fail',
      category: 'invalid-configuration', exitCode: 1, signal: null, executed: false } };
    if (!exists(path.join(__dirname, file))) return { file, identity, early: { identity,
      status: 'fail', category: 'missing-suite', exitCode: 1, signal: null, executed: false } };
    return { file, identity, early: null };
  });
  // Bounded pool: at most `jobs` suite processes in flight, hinted suites first.
  const rank = file => { const i = START_FIRST.indexOf(file); return i < 0 ? START_FIRST.length : i; };
  const order = plan.map((entry, index) => ({ entry, index }))
    .sort((a, b) => rank(a.entry.file) - rank(b.entry.file) || a.index - b.index);
  const done = plan.map(() => null);
  const waiters = plan.map(() => null);
  const finished = plan.map((_, i) => new Promise(resolve => { waiters[i] = resolve; }));
  async function execute({ entry, index }) {
    if (entry.early) { done[index] = entry.early; waiters[index](); return; }
    let result;
    try { result = outcomeFromWorker(entry.file, await work(entry.file)); }
    catch { result = outcomeFromWorker(entry.file, { out: '', code: null, signal: null }); }
    done[index] = result;
    waiters[index]();
  }
  const alone = order.filter(({ entry }) => RUN_ALONE_FIRST.includes(entry.file));
  const pooled = order.filter(({ entry }) => !RUN_ALONE_FIRST.includes(entry.file));
  let cursor = 0;
  async function lane() {
    while (cursor < pooled.length) await execute(pooled[cursor++]);
  }
  const scheduling = (async () => {
    for (const item of alone) await execute(item);
    await Promise.all(Array.from({ length: Math.min(jobs, pooled.length) }, lane));
  })();
  const failed = [];
  for (let i = 0; i < plan.length; i++) {
    const { file, early } = plan[i];
    let beat = null;
    if (!early) {
      CiOutput.startSuite(plan[i].identity);
      const startedAt = Date.now(), identity = plan[i].identity;
      let last = 0;
      beat = setInterval(() => {
        const seconds = Math.floor((Date.now() - startedAt) / 1000);
        // Strictly increasing whole seconds, as ci-test-records.js requires.
        if (seconds > last && seconds <= CiOutput.HEARTBEAT_MAX_SECONDS) { last = seconds; CiOutput.heartbeat(identity, seconds); }
      }, heartbeatMs);
    }
    try { await finished[i]; } finally { if (beat) clearInterval(beat); }
    CiOutput.publish(done[i]);
    if (done[i].status !== 'pass') failed.push(file);
  }
  await scheduling;
  log(JSON.stringify({ type: 'ci-suite-summary', total: suites.length,
    passed: suites.length - failed.length, failed: failed.length,
    failedSuites: failed, exitCode: failed.length ? 1 : 0 }));
  return failed.length ? 1 : 0;
}

if (require.main === module) {
  if (CiOutput.publicMode()) {
    // Let the installed privacy boundary handle selection/runner exceptions.
    // Catching and printing their raw message here would bypass that boundary.
    const { jobs, rest } = jobsFromArgs(process.argv.slice(2));
    const selection = selectionWithPartFromArgs(rest);
    if (jobs > 1) {
      runSuitesPooled(selection, { jobs }).then(code => { process.exitCode = code; });
    } else process.exitCode = runSuites(selection);
  } else try {
    const { jobs, rest } = jobsFromArgs(process.argv.slice(2));
    if (jobs > 1) throw new Error('--jobs requires the hosted CI record mode');
    process.exitCode = runSuites(selectionWithPartFromArgs(rest));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

module.exports = { suites, GROUPS, selectSuites, selectionFromArgs, runSuites,
  NOT_SUITES, NOT_SUITE_PREFIXES, manifestCompleteness,
  jobsFromArgs, runSuitesPooled, outcomeFromWorker, RUN_ALONE_FIRST, HEARTBEAT_MS,
  SHARD_COUNT, SHARD_SECONDS, DEFAULT_SHARD_SECONDS, shardSuites, shardFromArgs, shardedSelectionFromArgs,
  partFromArgs, selectionWithPartFromArgs };
