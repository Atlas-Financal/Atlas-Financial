'use strict';
/* AF-REFRESH-06: the incumbent refresh trust packet consumes the same
 * invented observation and Forecast facts as the operating answer.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const Live = require('../scripts/live-plan.js');
const RT = require('../scripts/refresh-trust.js');
const OA = require('../scripts/operating-answer.js');
const Forecast = require('../public/forecast.js');
const { sourceText } = require('./test-source-text');
const { AS_OF, canonical } = require('./fixtures/budget-surface-data');

const ROOT = path.join(__dirname, '..');
const DATA = path.join(ROOT, 'data.json');
const POSITIONS = path.join(ROOT, 'docs', 'positions.csv');
const PERIODS = path.join(ROOT, 'public', 'periods.json');
const SNAPSHOTS = path.join(ROOT, 'snapshots');

let failures = 0;
function ok(cond, label, detail) {
  if (!cond) failures += 1;
  console.log(`  ${cond ? 'PASS' : 'FAIL'}  ${label}${detail ? '  — ' + detail : ''}`);
}
function clone(x) { return JSON.parse(JSON.stringify(x)); }
function hashFile(p) {
  return crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
}
function hashTree() {
  const snapNames = fs.readdirSync(SNAPSHOTS).filter(n => n.endsWith('.json')).sort();
  const snap = snapNames.map(n => n + ':' + hashFile(path.join(SNAPSHOTS, n))).join('|');
  return {
    data: hashFile(DATA),
    positions: hashFile(POSITIONS),
    periods: hashFile(PERIODS),
    snapshots: crypto.createHash('sha256').update(snap).digest('hex'),
  };
}
function read(file) {
  return sourceText(fs.readFileSync(path.join(ROOT, file), 'utf8'));
}

const fixture = canonical();
fixture.meta.asOf = AS_OF;
fixture.plan.opening.asOf = AS_OF;
fixture.debts = [];
fixture.plan.obligations = [];
delete fixture.plan.cardPurchaseCoverage;
const beforeTree = hashTree();

function filesUnchanged(label) {
  const now = hashTree();
  ok(now.data === beforeTree.data, `${label}: data.json bytes unchanged`);
  ok(now.positions === beforeTree.positions, `${label}: positions.csv unchanged`);
  ok(now.periods === beforeTree.periods, `${label}: periods.json unchanged`);
  ok(now.snapshots === beforeTree.snapshots, `${label}: snapshots unchanged`);
}

function directRecommend(data) {
  const plan = data.plan;
  const asOf = OA.asOfFrom(data, { mode: 'live-overlay' });
  return Forecast.recommend(plan, asOf, {
    fundingSources: plan.funding && plan.funding.options,
    debts: data.debts,
    revolvingExtra: data.revolvingExtra,
    currentPeriodActuals: OA.actualsFrom(data, { mode: 'live-overlay' }),
  });
}

function preciseActuals(asOf) {
  return {
    schema: 'atlas-current-period-actuals/v1',
    observationAsOf: asOf,
    coverageStart: '2026-08-01',
    coverageThrough: asOf,
    pendingCoverage: 'complete',
    transactionCoverage: 'complete',
    transactions: [],
  };
}

function withOverlayActuals(actuals, extraOverlay) {
  const data = clone(fixture);
  const asOf = data.meta.asOf;
  data.liveOverlay = Object.assign({
    schema: 'atlas-live-plan-overlay/v1',
    applied: true,
    writesCanonicalState: false,
    productionWrite: false,
    unattended: false,
    historicalOpeningAsOf: asOf,
    effectiveAsOf: asOf,
    observedAsOf: asOf,
    representedEvents: [],
    overlays: [],
    refused: [],
    currentPeriodActuals: actuals,
  }, extraOverlay || {});
  return data;
}

console.log('=== A. overlay-off remainingClaim is Forecast, not invented ===');
{
  const served = Live.serveCanonicalOrFixture(fixture, {});
  const advice = directRecommend(served);
  ok(served !== fixture, 'overlay-off serve clones rather than mutating the cached opening');
  ok(!served.liveOverlay, 'overlay-off does not invent liveOverlay metadata');
  ok(served.refreshTrust && served.refreshTrust.schema === RT.SCHEMA,
    'overlay-off still attaches a household refresh-trust packet');
  ok(served.refreshTrust.remainingClaim === advice.currentPeriodAction.remainingClaim,
    'packet remainingClaim copies Forecast.recommend',
    `${served.refreshTrust.remainingClaim} vs ${advice.currentPeriodAction.remainingClaim}`);
  ok(served.refreshTrust.exactFiguresAvailable
    === (advice.currentPeriodAction.remainingClaim !== 'unavailable'),
    'exactFiguresAvailable follows the incumbent remainingClaim');
  ok(served.refreshTrust.displayState === RT.DISPLAY_ATTENTION,
    'dated opening without actuals is attention-needed, not current');
  ok(served.refreshTrust.refreshPath === 'dated-opening',
    'overlay-off names the dated-opening refresh path');
  ok(served.refreshTrust.canonicalProposalWaiting === false
    && !served.refreshTrust.ownerQuestion,
    'dated opening invents neither a waiting proposal nor an owner question');
  ok(served.refreshTrust.observedAsOf == null,
    'overlay-off does not publish the canonical opening as last-observed');
  ok(RT.looksSanitized(served.refreshTrust), 'overlay-off packet is sanitized');
  filesUnchanged('overlay-off');
}

console.log('\n=== B. current actuals copy Forecast remainingClaim ===');
{
  const data = withOverlayActuals(preciseActuals(fixture.meta.asOf));
  const advice = directRecommend(data);
  const packet = RT.fromIncumbent({ data, canonical: fixture });
  ok(advice.currentPeriodAction.remainingClaim === 'precise',
    'independent Forecast remainingClaim is precise on complete current actuals');
  ok(packet.remainingClaim === 'precise',
    'projector copies that precise remainingClaim');
  ok(packet.displayState === RT.DISPLAY_CURRENT,
    'complete applied overlay with precise remaining is current');
  ok(packet.exactFiguresAvailable === true, 'current packet allows exact remaining');
  ok(packet.observedAsOf === fixture.meta.asOf, 'observed as-of is the overlay observation date');
  ok(packet.canonicalProposalWaiting === false, 'no proposal is invented without a preview');
}

console.log('\n=== C. stale and incomplete actuals cannot look current ===');
{
  const asOf = fixture.meta.asOf;
  const staleData = withOverlayActuals({
    schema: 'atlas-current-period-actuals/v1',
    observationAsOf: '2026-08-09',
    coverageStart: '2026-08-01',
    coverageThrough: '2026-08-09',
    pendingCoverage: 'complete',
    transactionCoverage: 'complete',
    transactions: [],
  });
  const staleAdvice = directRecommend(staleData);
  const stalePacket = RT.fromIncumbent({ data: staleData, canonical: fixture });
  ok(staleAdvice.currentPeriodAction.remainingClaim === 'unavailable'
    && staleAdvice.currentPeriodAction.coverage.status === 'stale',
    'independent Forecast marks stale actuals unavailable');
  ok(stalePacket.remainingClaim === 'unavailable'
    && stalePacket.displayState === RT.DISPLAY_ATTENTION
    && stalePacket.exactFiguresAvailable === false,
    'stale projector state is attention-needed and withholds exact figures');

  const incompleteData = withOverlayActuals({
    schema: 'atlas-current-period-actuals/v1',
    observationAsOf: asOf,
    coverageStart: asOf,
    coverageThrough: asOf,
    pendingCoverage: 'complete',
    transactionCoverage: 'truncated',
    transactions: [],
  });
  const incompleteAdvice = directRecommend(incompleteData);
  const incompletePacket = RT.fromIncumbent({ data: incompleteData, canonical: fixture });
  ok(incompleteAdvice.currentPeriodAction.remainingClaim === 'unavailable'
    && incompleteAdvice.currentPeriodAction.coverage.status === 'incomplete',
    'independent Forecast marks truncated coverage incomplete');
  ok(incompletePacket.remainingClaim === 'unavailable'
    && incompletePacket.displayState === RT.DISPLAY_ATTENTION
    && incompletePacket.exactFiguresAvailable === false,
    'incomplete projector state is attention-needed and withholds exact figures');
}

console.log('\n=== D. ambiguous evidence is attention-needed and not settled ===');
{
  const data = withOverlayActuals(preciseActuals(fixture.meta.asOf));
  const report = {
    observationReceipt: {
      schema: 'atlas-observation-receipt/v1',
      householdDate: fixture.meta.asOf,
      observedAt: '2026-08-19T18:00:00.000Z',
      readyForReconciliation: true,
      failClosedReasons: [],
      pendingTransactionCoverage: { complete: true, status: 'complete' },
    },
    obligationReconciliationReceipt: {
      schema: 'atlas-obligation-reconciliation-receipt/v1',
      trusted: true,
      asOf: fixture.meta.asOf,
      householdDate: fixture.meta.asOf,
      counts: {
        coveredModeledOccurrences: 1, represented: 0, upcoming: 0,
        unverified: 0, ambiguous: 1, outsideCoverage: 0, unmatchedCashEvidence: 0,
      },
      occurrences: [{
        id: 'invented-bill-aug16',
        date: '2026-08-16',
        settlement: 'ambiguous',
      }],
      unmatchedCashEvidence: [],
    },
  };
  const packet = RT.fromIncumbent({
    data,
    canonical: fixture,
    report,
    preview: {
      mechanicallyProvable: [],
      unresolved: [{
        id: 'invented-bill-aug16',
        date: '2026-08-16',
        reason: 'ambiguous-evidence-must-not-write',
      }],
      ownerQuestions: [],
    },
  });
  ok(packet.displayState === RT.DISPLAY_ATTENTION,
    'ambiguous evidence is attention-needed even when remaining is precise');
  ok(packet.unresolvedMaterial.some(row => row.kind === 'ambiguous-evidence-must-not-write'),
    'ambiguous evidence is listed as unresolved, not settled');
  ok(packet.canonicalProposalWaiting === false,
    'ambiguous evidence does not create a waiting canonical proposal');
  ok(!JSON.stringify(packet).includes('payee'),
    'ambiguous packet still has no raw payee');
}

console.log('\n=== E. posted-only is partially current, not exact ===');
{
  const data = withOverlayActuals({
    schema: 'atlas-current-period-actuals/v1',
    observationAsOf: fixture.meta.asOf,
    coverageStart: '2026-08-01',
    coverageThrough: fixture.meta.asOf,
    pendingCoverage: 'partial',
    transactionCoverage: 'complete',
    transactions: [],
  });
  const advice = directRecommend(data);
  const packet = RT.fromIncumbent({ data, canonical: fixture });
  ok(advice.currentPeriodAction.remainingClaim === 'posted-only',
    'independent Forecast remainingClaim is posted-only when pending is partial');
  ok(packet.remainingClaim === 'posted-only'
    && packet.displayState === RT.DISPLAY_PARTIAL
    && packet.exactFiguresAvailable === true,
    'posted-only is partially current and still observed, not unavailable');
}

console.log('\n=== H. live failure before an observation receipt does not fabricate Last observed ===');
{
  const failed = Live.failedOverlay(fixture, 'provider-unavailable');
  ok(failed.liveOverlay && failed.liveOverlay.applied === false,
    'failure-before-receipt keeps overlay unapplied');
  ok(failed.refreshTrust && failed.refreshTrust.observedAsOf == null,
    'failure-before-receipt does not copy the canonical opening into observedAsOf');
  ok(failed.refreshTrust.displayState === RT.DISPLAY_ATTENTION,
    'failure-before-receipt stays attention-needed');
  filesUnchanged('failure-before-receipt');
}

console.log('\n=== I. projector and page do not invent settlement or leak provider details ===');
{
  const src = read('scripts/refresh-trust.js');
  ok(!/function canonicalAsOf/.test(src)
    && !/observedAsOf[\s\S]{0,80}plan\.opening/.test(src),
    'projector has no canonical-opening fallback for last-observed');
  ok(!/Forecast\.recommend/.test(src) || /OA\.fromRefreshedState/.test(src),
    'refresh-trust.js does not reimplement Forecast remaining-claim arithmetic');
  ok(!/displayState = 'current'/.test(src.replace(/DISPLAY_CURRENT = 'current'/, '')),
    'current is not hard-coded as a default household claim');
  const planSrc = require('./lib/plan-source').withBoot(read('public/plan.js'));
  const fn = /function refreshTrustHtml\([\s\S]*?\n\}/.exec(planSrc);
  ok(fn && !/\bForecast\.[A-Za-z]+\s*\(/.test(fn[0]),
    'refreshTrustHtml calls no Forecast function');
  ok(fn && !/\.reduce\(|remainingClaim ===/.test(fn[0]),
    'refreshTrustHtml does not compute remaining-claim or totals');
  const packet = RT.fromIncumbent({ data: clone(fixture) });
  const blob = JSON.stringify(packet);
  ok(!/"payee"/.test(blob) && !/"providerAccountId"/.test(blob)
    && !/"providerTransactionId"/.test(blob) && !/"proposedValue"/.test(blob),
  'household packet has no raw provider or proposed-value details');
}

filesUnchanged('suite close');

if (failures) {
  console.error(`\n${failures} CHECK(S) FAILED`);
  process.exit(1);
}
console.log('\nAll AF-REFRESH-06 refresh-trust proofs passed.');
