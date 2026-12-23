'use strict';
/* Breaks the code once for each thing the tests of the finished-period details say, and expects that test to turn red.
 * Works on a throwaway copy of the committed tree, without the private files. `node test/finished-period-details/breaks.js [words of a name]`
 * Not a suite: about two minutes. Exit code 1 when a break goes unnoticed. */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawn } = require('node:child_process');

const ROOT = path.join(__dirname, '..', '..');
const PAGE = 'public/forecast-page-publication.js', DETAILS = 'scripts/private-period-history-details.js', PG = 'scripts/private-period-history-postgres.js';
const HISTORY = 'scripts/private-period-history.js', KEPT = 'scripts/closed-period-display.js';
const LIVE = 'test-finished-period-details.js', SHAPE = 'test-private-period-history-details.js', CLOSE = 'test-finished-period-details-capture.js';
const REFRESH = 'the refresh saver', TIMED = 'the timed saver', SHARED = 'a new server takes', UNKNOWN = 'what was not known';
// [what is broken, file, the code, what it becomes, test file, test name]
const BREAKS = [
  ['the close saves no details', HISTORY, 'closeDetails: Details.detailsFor({', 'unsaved: Details.detailsFor({', LIVE, REFRESH],
  ['a pay that never came is saved at its planned amount', DETAILS, "? unknown('pay-not-seen') :", '? figure(summary.income[line].amount, summary.income[line].trust) :', LIVE, REFRESH],
  ['the page prints the split of today', PAGE, 'const income = keptPay(stackIncome(stackIncomeView, opts), kept?.income);', 'const income = stackIncome({ ...stackIncomeView, capturedClose: null }, opts);', LIVE, REFRESH],
  ['the Credit line behind a payday move is lost', PAGE, 'amount: formula?.terms?.credit', 'amount: null', LIVE, REFRESH],
  ['what was paid back is not read from the record', PAGE, 'const then = kept ? {', 'const then = false ? {', LIVE, REFRESH],
  ['a late purchase does not reach its card', PAGE, 'now.get(row.card) ?? row.spent.amount', 'row.spent.amount', LIVE, REFRESH],
  ['one period reads the record of another', PAGE, "record?.content?.kind === 'closing' && record.content.period?.start === view.start\n      && record.content.period.end === view.end && (!view.capturedClose || record.capturedAt === view.capturedClose.capturedAt)", "record?.content?.closeDetails", LIVE, REFRESH],
  ['the Savings card has no finished period', 'public/stack-cards.js', 'if (kept) return strip(', 'if (false) return strip(', LIVE, REFRESH],
  ['the Budget target is the one of today', DETAILS, 'budgetTarget: attempt(budgetTarget) };\n  // A block', 'budgetTarget: figure(600, "calculated") };\n  // A block', LIVE, REFRESH],
  ['the timed saver is not given the last open reading', 'scripts/server-live-refresh.js', '...(lastOpen.length ? { lastOpen } : {})', '', LIVE, TIMED],
  ['the timed saver saves no card', 'scripts/previous-budget-evidence.js', "...next.older] : [])", '...next.older] : []).slice(9)', LIVE, TIMED],
  ['the shared picture is not asked', 'scripts/period-history-refresh-capture.js', 'shared?.data?.liveOverlay?.closedPeriods?.lastOpen || []', '[]', LIVE, SHARED],
  ['a Savings balance that moved is saved all the same', DETAILS, 'return covered && still ?', 'return true ?', LIVE, UNKNOWN],
  ['an unknown detail stops the save', DETAILS, "if (!kept) return unknown('no-open-reading');\n    const covered", "if (!kept) return undefined;\n    const covered", LIVE, UNKNOWN],
  ['the shape is open', DETAILS, "  const d = content.closeDetails;\n", "  const d = content.closeDetails; if (d) return true;\n", SHAPE, 'nothing outside its shape'],
  ['the block changes the content key', HISTORY, 'delete copy.closeDetails;', '', SHAPE, 'older records open'],
  ['the archive drops the block', PG, '{ closeDetails: History.contract.details.copy(c.closeDetails) }', '{}', SHAPE, 'keeps the block as it is'],
  ['the fixed words are taken for bank text', PG, ', ...History.contract.details.REASONS', '', SHAPE, 'keeps the block as it is'],
  ['a card id is taken for bank text', PG, "!(key === 'card' && cards.has(written)) && ", '', SHAPE, 'keeps the block as it is'],
  ['a provisional close is served as settled', DETAILS, "trust: cap ? 'estimated' : trust", 'trust', SHAPE, 'a provisional close'],
  ['a short bank read counts as proof', DETAILS, ' && packet.transactionWindow.startDate <= period.start', '', CLOSE, 'only while nothing moved since'],
  ['a target changed since is saved', DETAILS, 'kept.asOf === period.end || kept.plan === planMark(data)', 'true', CLOSE, 'only while nothing moved since'],
  ['a refused block goes into the record', DETAILS, 'return [block, { ...block, cards: none }].find(fits) ||', 'return block ||', CLOSE, 'becomes unknown'],
  ['the minimums stand in for the Credit line', DETAILS, "basis === 'posted-payday-transfer' ? figure(deductions?.credit, deductions?.creditTrust)", "deductions ? figure(deductions.credit, 'estimated')", CLOSE, 'the Credit line comes from the close'],
  ['a reading that lacks a figure wipes the one before', KEPT, '{ ...lastOpen.get(open.start), ...open }', 'open', CLOSE, 'keeps the one before it'],
  ['a new server saves the kept readings away', KEPT, "['readings', 'reviews', 'reads', 'lastOpen']", "['readings', 'reviews', 'reads']", CLOSE, 'keeps the one before it'],
];

const PRIVATE = ['data.json', 'raw', 'derived', 'snapshots', 'docs/ACCOUNT_FACTS.md', 'docs/00_MASTER_PICTURE.md', 'public/periods.json'];
async function main() {
  const wanted = process.argv.slice(2).join(' '), list = BREAKS.filter(([what]) => what.includes(wanted));
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'finished-period-breaks-')), clean = path.join(work, 'clean');
  fs.mkdirSync(clean);
  execFileSync('sh', ['-c', 'git -C "$1" archive HEAD -- . ' + PRIVATE.map(name => `":(exclude)${name}"`).join(' ') + ' | tar -x -C "$2"', 'sh', ROOT, clean]);
  if (fs.existsSync(path.join(ROOT, 'node_modules'))) fs.symlinkSync(fs.realpathSync(path.join(ROOT, 'node_modules')), path.join(clean, 'node_modules'));
  const env = { ...process.env, RENDER: 'true', RENDER_GIT_COMMIT: 'a'.repeat(40) };
  let unnoticed = 0;
  const one = async ([what, file, from, to, suite, name], i) => {
    const tree = path.join(work, String(i)), target = path.join(tree, file);
    execFileSync('cp', ['-al', clean, tree]);
    const source = fs.readFileSync(target, 'utf8');
    if (source.split(from).length !== 2) { unnoticed++; return console.log(`NOT BROKEN  ${what}: the code to change is not there once`); }
    fs.rmSync(target); fs.writeFileSync(target, source.replace(from, () => to));
    let text = '';
    const code = await new Promise(resolve => { const run = spawn(process.execPath, ['--test-name-pattern', name, 'test/' + suite], { cwd: tree, env });
      for (const stream of [run.stdout, run.stderr]) stream.on('data', chunk => { text += chunk; }); run.on('close', resolve); });
    const ran = /\u2139 fail [1-9]/.test(text) || /^# fail [1-9]/m.test(text);
    if (code === 0 || !ran) unnoticed++;
    console.log(`${code === 0 ? 'UNNOTICED ' : ran ? 'red       ' : 'NO RESULT '} ${what}  [${suite}: ${name}]`);
    fs.rmSync(tree, { recursive: true, force: true });
  };
  const queue = list.map((item, i) => () => one(item, i));
  await Promise.all(Array.from({ length: 3 }, async () => { while (queue.length) await queue.shift()(); }));
  fs.rmSync(work, { recursive: true, force: true });
  console.log(`${list.length - unnoticed} of ${list.length} breaks turn their test red`);
  process.exitCode = unnoticed ? 1 : 0;
}
main();
