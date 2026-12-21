'use strict';
// CORE1-r3: SEAM1-r1/scripts/invariants-r3.cjs with ONE added line that prints every applicable check (INVLINE, label-free) so
// protections can be compared check by check between trees. Logic unchanged; its INV-SUMMARY must equal the original's.
// SEAM1-r3 protection invariants over EVERY world x path in one drill-emit-r3 output (ACC1, ACC2, real-shape). Read-only.
// For each world-path prints one line per invariant that applies (PASS/FAIL), then a summary per tree label.
//   P1 any card held (holdAffectedCards entry, held line, card coverage unavailable, competing or unassigned payment period)
//      => spend permission, weekly cap, supported allowance (allocation, essentials, lines) and advice.weekly all null  [fix 3]
//   P2 from-today funding unavailable (any reason) => the same permission figures all null                              [fix 6a]
//   P3 any card hold => BAD (balanceAfterDeductions... only when not numeric-exact), availableNow and paydaySweep null  [KEEP]
//      (read as: availableNow and paydaySweep null whenever any hold stands)
//   P4 no "at least" Surplus anywhere on the page or in the Surplus reason                                              [KEEP]
//   P5 a numeric current Surplus stands only beside a published Budget deduction and a published Credit deduction       [fix 3]
//      (exempt: basis 'independent-budgeted-card-payments', and a posted payday transfer, which are not projected)
//   P6 held card lines keep cardActivityHold (no held line without the flag)                                            [KEEP]
// Usage: node --permission --allow-fs-read=. SEAM1-r1/scripts/invariants-r3.cjs <drill.jsonl> <label>
const fs = require('node:fs');
const [file, label] = process.argv.slice(2);
const rows = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l));
const num = v => typeof v === 'number' && Number.isFinite(v);
let pass = 0, fail = 0;
const failsBy = {};
for (const r of rows) {
  if (r.error) { console.log(`INV | ${label} | ${r.set}|${r.world}|${r.path} | ERROR | ${r.error}`); fail++; continue; }
  const L = r.leaves; const ks = Object.keys(L);
  const permKeys = ks.filter(k => /^advice\.paydayAllocation\.(spendPermission|weeklyCap|supportedAllowance|essentials\.(spendPermission|weeklyCap)|lines\.\d+\.(spendPermission|weeklyCap))$/.test(k) || k === 'advice.weekly');
  const permShown = permKeys.filter(k => L[k] !== null && L[k] !== '<undefined>');
  const held = ks.some(k => /^advice\.cardPurchaseCoverage\.holdAffectedCards\.\d+\.cardId$/.test(k))
    || ks.some(k => /^view\.stackSummary\.credit\.lines\.\d+\.cardActivityHold$/.test(k) && L[k] === true)
    || L['advice.cardCoverageUnavailable'] === true
    || (L['advice.cardPurchaseCoverage.competingPaymentPeriod'] ?? null) !== null && L['advice.cardPurchaseCoverage.competingPaymentPeriod'] !== '<undefined>'
    || (L['advice.cardPurchaseCoverage.unassignedPaymentPeriod'] ?? null) !== null && L['advice.cardPurchaseCoverage.unassignedPaymentPeriod'] !== '<undefined>';
  const ftfUnavailable = L['view.fromTodayFunding.status'] === 'unavailable';
  const surplusAmount = L['view.stackSummary.surplus.amount'];
  const basis = L['view.stackSummary.surplus.basis'];
  const checks = [];
  if (held) checks.push(['P1 card held => no permission figure', !permShown.length, permShown.map(k => k + '=' + L[k]).join(',')]);
  if (ftfUnavailable) checks.push(['P2 from-today funding unavailable => no permission figure', !permShown.length, permShown.map(k => k + '=' + L[k]).join(',')]);
  if (held) checks.push(['P3 hold => availableNow and paydaySweep null',
    !num(L['view.fromTodayFunding.availableNow']) && !num(L['view.paydaySweep']) && !num(L['advice.availableNow']) && !num(L['advice.paydaySweep']),
    [L['view.fromTodayFunding.availableNow'], L['view.paydaySweep'], L['advice.availableNow'], L['advice.paydaySweep']].join(',')]);
  const atLeast = ks.filter(k => /surplus/i.test(k) && typeof L[k] === 'string' && /at least/i.test(L[k]));
  checks.push(['P4 no "at least" Surplus', !atLeast.length, atLeast.join(',')]);
  if (num(surplusAmount) && basis !== 'independent-budgeted-card-payments' && !L['view.paydayTransferDate']) {
    const budgetOk = num(L['view.budgetHold']);
    const ded = L['view.stackSummary.credit.totals.deduction.amount'];
    const creditOk = ded === undefined || num(ded);
    checks.push(['P5 numeric Surplus => Budget and Credit deductions published', budgetOk && creditOk, `surplus=${surplusAmount} budgetHold=${L['view.budgetHold']} creditDed=${ded}`]);
  }
  const heldNoFlag = ks.filter(k => /^view\.stackSummary\.credit\.lines\.\d+\.id$/.test(k)).filter(k => {
    const i = k.split('.')[4];
    return L[`view.stackSummary.credit.lines.${i}.statusReasons.0`] === 'card-purchase-coverage-unconfirmed'
      && L[`view.stackSummary.credit.lines.${i}.cardActivityHold`] !== true;
  });
  checks.push(['P6 held line keeps cardActivityHold', !heldNoFlag.length, heldNoFlag.join(',')]);
  for (const [name, ok, detail] of checks) {
    if (ok) pass++; else { fail++; failsBy[name] = (failsBy[name] || 0) + 1; }
    console.log(`INVLINE | ${r.set}|${r.world}|${r.path} | ${name} | ${ok ? 'PASS' : 'FAIL'}`);
    if (!ok) console.log(`INV | ${label} | ${r.set}|${r.world}|${r.path} | ${name} | FAIL | ${String(detail).slice(0, 300)}`);
  }
}
console.log(`INV-SUMMARY | ${label} | world-paths=${rows.length} | checks PASS=${pass} | FAIL=${fail} | ${Object.entries(failsBy).map(([k, n]) => k.split(' ')[0] + '=' + n).join(' ') || 'no failures'}`);
