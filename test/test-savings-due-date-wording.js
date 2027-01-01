'use strict';
// Invented dates only. The first still-open part owns the display date, never the selected period.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const H = require('./acceptance/harness');
const { loadStackPage } = require('./lib/budget-page-harness');
const Snapshot = require('../scripts/figures-snapshot');
const Comment = require('../scripts/figures-comment');
const F = require('../public/forecast');
const { reading: contractReading } = require('./ledger-simulator/savings-contract-fixture');
const KEY = 'group:invented-project';
const target = 'savings:' + KEY;
const yearEnd = '2026-12-31', newYear = '2027-01-02';
function reading(asOf, closed = false) {
  const w = H.baseWorld(asOf);
  w.income[0].anchor = '2026-12-18';
  w.savingsPool = true;
  w.windowStart = '2026-12-01';
  w.groups = [{ id: 'invented-project', label: 'Invented project' }];
  w.commitments = [
    { id: 'first', group: 'invented-project', date: yearEnd, label: 'Invented first part', amount: 100,
      confidence: 'confirmed', sinkingFund: true, ...(closed ? { settledOn: '2026-12-31' } : {}) },
    { id: 'second', group: 'invented-project', date: newYear, label: 'Invented second part', amount: 200,
      confidence: 'confirmed', sinkingFund: true },
  ];
  w.transactions = ['2026-12-18', '2027-01-01'].filter(date => date <= asOf).map(date => H.lm({ date,
    amount: -1400, account: 'chequing-a', category: 'Payroll', payee: 'Invented employer' }));
  const result = H.dataOf(w); assert.ifError(result.error); return result.data;
}
const dateField = html => html?.match(/<small class="(?:sc-due|stack-sheet-due)">([^<]+)<\/small>/)?.[1];
const row = card => (card.match(/<li[^>]*data-stack-sheet="savings:group:invented-project"[\s\S]*?<\/li>/) || [])[0];
function detail(view) { const savings = view.stackSummary.savings; return [...(savings.details || []), ...(savings.rowDetails || [])].find(d => d.key === KEY); }
async function assertPage(data, expectedIso, expectedText) {
  const page = await loadStackPage({ data });
  assert.equal(page.status(), 'rendered');
  const view = page.context().recommendation.payPeriodViews.find(v => v.timelineRole === 'current');
  assert.equal(detail(view).dueOn, expectedIso);
  assert.equal(dateField(row(page.blockHtml('cards'))), expectedText);
  const sheet = page.sandbox.StackSheet.html(page.context(), target);
  assert.equal(dateField(sheet), expectedText);
  assert.ok(sheet.includes('<small class="stack-sheet-kicker">Savings</small>'));
  assert.match(row(page.blockHtml('cards')), /<b class="sc-n">Invented project<\/b><small class="sc-due">[A-Z][a-z]{2} \d/);
  assert.match(sheet, /<h3 id="stack-sheet-title">Invented project<\/h3><small class="stack-sheet-due">[A-Z][a-z]{2} \d/);
  return { page, view };
}
(async () => {
  H.resetCaptures();
  const end = reading('2026-12-30');
  const before = await assertPage(end, yearEnd, 'Dec 31, 2026');
  // Undated published detail: preserve all other source facts and drive the real row and sheet renderers.
  const withoutDue = { ...F, recommend(...args) {
    const result = F.recommend(...args);
    const v = result.payPeriodViews.find(v => v.timelineRole === 'current');
    delete detail(v).dueOn;
    return result;
  } };
  const undated = await loadStackPage({ data: end, Forecast: withoutDue });
  assert.equal(undated.status(), 'rendered');
  const undatedRow = row(undated.blockHtml('cards'));
  const undatedSheet = undated.sandbox.StackSheet.html(undated.context(), target);
  assert.ok(undatedRow?.includes('Invented project') && undatedSheet?.includes('Invented project'));
  assert.equal(dateField(undatedRow), undefined); assert.equal(dateField(undatedSheet), undefined);
  assert.ok(undatedSheet.includes('<small class="stack-sheet-kicker">Savings</small>'));
  // The first part is finished in the prior period; the surviving date crosses the year exactly.
  const after = reading('2027-01-01', true);
  await assertPage(after, newYear, 'Jan 2, 2027');
  // The figure comparison reads the date as a new field, not a monetary term, on both current and next row details.
  const snapshot = Snapshot.buildFiguresSnapshot(end, []);
  const currentKey = `period.${before.view.start}.stackSavingsGoal.${KEY}.dueOn`;
  assert.equal(snapshot[currentKey], yearEnd);
  assert.deepEqual(Comment.compareFigures(snapshot, { ...snapshot, [currentKey]: newYear }).moved, [currentKey], 'a wrong due date moves the field');
  const missingDate = { ...snapshot }; delete missingDate[currentKey];
  assert.deepEqual(Comment.compareFigures(snapshot, missingDate).moved, [currentKey], 'a missing date moves the field');
  // The seed-37 household's loom is due 63 days after Oct 9, exactly Dec 11.
  // Its next-period row-only projection and the figures collector must carry that date.
  const { page: contractPage } = await contractReading({ day: 3, opening: 55000 });
  const next = contractPage.context().recommendation.payPeriodViews.find(v => v.timelineRole === 'next');
  const nextLoom = next.stackSummary.savings.rowDetails.find(row => row.key === 'commitment:loom');
  assert.equal(nextLoom.dueOn, '2026-12-11');
  const nextSnapshot = Snapshot.buildFiguresSnapshot(contractPage.context().data, []);
  assert.equal(nextSnapshot[`period.${next.start}.stackSavingsGoal.commitment:loom.dueOn`], '2026-12-11');
  const cls=Comment.FIELD_CLASSES.find(c=>c.id==='budget-period-stack-savings-goal-due-date');
  assert.deepEqual([cls.pattern, cls.kind, cls.family], ['period.*.stackSavingsGoal.*.dueOn', 'tag', 'Budget']);
  const workflow=fs.readFileSync(path.join(__dirname,'../.github/workflows/figures-review.yml'),'utf8');
  const start=workflow.indexOf('const CLASSES = [');
  const literal=workflow.slice(start+'const CLASSES = '.length,workflow.indexOf('].map(',start)+1);
  assert.deepEqual(JSON.parse(JSON.stringify(vm.runInNewContext(literal))), Comment.FIELD_CLASSES.map(c=>[c.id,c.pattern,c.kind]));
  const records=H.capturedRecords().filter(r=>r.content.kind==='closing');
  assert.ok(records.length, 'a qualified invented rollover captured a closing');
  assert.ok(records.every(record=>!JSON.stringify(record).includes('"dueOn"')), 'the saved record contains no display date');
  console.log('PASS exact due date, first open member, year change, undated row/sheet, field class and saved record');
})().catch(e=>{console.error(e);process.exitCode=1});
