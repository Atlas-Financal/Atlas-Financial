'use strict';

// What a run leaves behind, and how two runs are compared. Uses no Atlas code.
//
//   node test/release-replay/result.js OLD.json NEW.json      what the new build fixed, broke and left alone
//
// A result file holds every failure day by day ("daily") and the name of every check made ("checked"), so a failure that
// is gone because its check never ran is told apart from one that was fixed.
const fs = require('node:fs');
const nextDay = day => new Date(Date.parse(day + 'T00:00:00Z') + 86400000).toISOString().slice(0, 10);
const keyOf = f => `${f.day} | ${f.period} | ${f.what}`;

// ------------------------------------------------------------------ one line per failure
// The same failure on the next day is the same line: the same values, or the same gap between them.
function lines(daily) {
  const out = [];
  for (const f of [...daily].sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0))) {
    const same = out.find(x => nextDay(x.to) === f.day && x.period === f.period && x.id === f.id && x.what === f.what && x.status === f.status && (x.why === f.why || !/^\n/.test(f.why || ''))
      && (f.gap !== null ? x.gap === f.gap : x.expected === f.expected && x.shown === f.shown));
    if (same) same.to = f.day; else out.push({ ...f, from: f.day, to: f.day });
  }
  return out;
}
const lineText = f => `${f.from}${f.to === f.from ? '' : ' to ' + f.to.slice(5)} | ${f.id} | ${f.what} | expected ${f.expected} | shown ${f.shown}${f.why ? (/^\n/.test(f.why) ? '' : ' | ') + f.why : ''}`;

// ------------------------------------------------------------------ cause groups
// The story is fixed, so each known trouble has its own days and names. A total that is off only because a line above it is
// off goes in the last named group, and anything no group claims is listed as such, never dropped.
const between = (f, from, to) => f.day >= from && f.day <= to;
const CAUSES = [
  ['A bill cheaper than planned stays due', f => /bill (gas due 11-10|hydro due 12-19)/.test(f.what) || (/other-spending/.test(f.what) && (between(f, '2026-11-10', '2026-11-19') || between(f, '2026-12-21', '2026-12-31')))],
  ['The phone bill in two pieces never settles', f => /bill phone/.test(f.what) || (/other-spending/.test(f.what) && (between(f, '2026-11-03', '2026-11-05') || between(f, '2026-12-04', '2026-12-17') || f.day >= '2027-01-03'))],
  ['A top-up seen on one side counts as spending', f => f.day === '2026-10-31' && !/^Surplus/.test(f.what)],
  ['A line of credit payment with no note yet counts twice', f => f.day === '2026-12-01' && /other-spending|^Budget line/.test(f.what)],
  ['The second pay is not recognised, and the page sticks Nov 27-29', f => f.what === 'second pay' || (/ledger is on the page|page is stuck/.test(f.what) && between(f, '2026-11-20', '2026-12-03'))],
  ['A reversed card minimum, and the page sticks Dec 11-13', f => f.period === 4 && (/^emerald paid back|^Credit held back/.test(f.what) || /ledger is on the page|page is stuck/.test(f.what))],
  ['A hold that drops and comes back makes the page stick', f => f.period === 5 && /ledger is on the page|page is stuck/.test(f.what)],
  ['An early card minimum counts when it is due, not when it is paid', f => /^Credit held back/.test(f.what) && (f.period === 1 || f.period === 2 || f.period === 7 || (f.period === 6 && f.gap < 0))],
  ['A minimum paid from Savings is not given back', f => f.period === 6 && /^Credit held back/.test(f.what)],
  ['Savings goes blank the day it pays a card', f => f.day === '2027-01-08' && /^(Savings|goal|cash in savings)/.test(f.what)],
  ['A finished goal loses its figures', f => f.what === 'goal trip'],
  ['One unreadable item takes other figures with it', f => /unreadable/.test(f.what)],
  ['Card history older than Atlas reads', f => /older than/.test(f.what)],
  ['An account a day behind goes blank', f => f.day === '2026-12-18' && f.what === 'cash in spend'],
  ['A returned purchase stays in the card\'s own spent', f => f.what === 'travel spent' && f.period === 2],
  ['Interest typed in late is missing from the card\'s own spent', f => f.what === 'triangle spent' && f.period === 5],
  ['Card money nobody has named is missing from the Credit heading', f => /^Credit heading/.test(f.what)],
  ['Goal purchases not yet repaid are shown as free savings', f => f.what === 'Savings unallocated' && f.period === 3],
  ['A minimum paid in part blanks the line of credit balance', f => f.what === 'line balance owed' && f.period === 6],
  ['A closed period loses its figures or changes', f => ofClosed(f)],
  ['A banned word is shown, or a detail sheet does not open', f => /"estimated"|detail sheet/.test(f.what)],
  ['Totals that only follow from the lines above', (f, day) => f.why === 'follows from the lines above'
    || (/^Budget (line|heading, spent)$/.test(f.what) && day.some(x => /^spent on/.test(x.what))) || (/^Bills (line|card, paid)/.test(f.what) && day.some(x => /^bill /.test(x.what)))],
];
const ofClosed = f => /^closed p|actual surplus$/.test(f.what);
const OTHER = 'Not matched to a known cause';
function causes(daily) {
  const byDay = new Map();
  for (const f of daily) byDay.set(f.day, [...(byDay.get(f.day) || []), f]);
  return daily.map(f => ({ ...f, cause: (CAUSES.find(([, test]) => test(f, byDay.get(f.day))) || [OTHER])[0] }));
}
function causeSummary(daily) {
  const all = lines(daily);
  return [...CAUSES.map(([name]) => name), OTHER].map(cause => {
    const own = all.filter(f => f.cause === cause);
    return { cause, failures: own.length, days: new Set(daily.filter(f => f.cause === cause).map(f => f.day)).size, scenarios: [...new Set(own.flatMap(f => f.id.split(',')))].sort() };
  }).filter(c => c.failures);
}

// ------------------------------------------------------------------ two runs
function compare(before, after) {
  const now = new Map(after.daily.map(f => [keyOf(f), f])), was = new Map(before.daily.map(f => [keyOf(f), f]));
  const ran = new Set(after.checked), ranBefore = new Set(before.checked);
  const out = [];
  for (const [key, f] of was) {
    const g = now.get(key);
    if (!g) out.push({ ...f, status: ran.has(key) ? 'FIXED' : 'NO LONGER CHECKED' });
    else out.push({ ...g, status: g.expected === f.expected && g.shown === f.shown ? 'UNCHANGED' : 'STILL WRONG, DIFFERENTLY',
      why: g.expected === f.expected && g.shown === f.shown ? g.why : `was: expected ${f.expected}, shown ${f.shown}` });
  }
  for (const [key, g] of now) if (!was.has(key)) out.push({ ...g, status: ranBefore.has(key) ? 'NEW' : 'NEW, NOT CHECKED BEFORE' });
  return out;
}
const STATUSES = ['NEW', 'NEW, NOT CHECKED BEFORE', 'STILL WRONG, DIFFERENTLY', 'NO LONGER CHECKED', 'FIXED', 'UNCHANGED'];

function main([oldFile, newFile]) {
  const [before, after] = [oldFile, newFile].map(file => JSON.parse(fs.readFileSync(file, 'utf8')));
  const say = line => process.stdout.write(line + '\n');
  if (before.schema !== after.schema) throw new Error('the two files were written by different versions of this test');
  if (before.journal !== after.journal) say('NOTE: the journal differs between the two runs, so some expected values may differ too.');
  if (before.last !== after.last) say(`NOTE: the runs stop on different days (${before.last} and ${after.last}).`);
  const all = compare(before, after);
  for (const status of STATUSES) {
    const own = lines(all.filter(f => f.status === status));
    if (own.length) say(`\n${status}  ${own.length}`);
    for (const f of own) say('  ' + lineText(f));
  }
  say('\nOLD  ' + before.root + '  ' + before.commit + '\nNEW  ' + after.root + '  ' + after.commit);
  const names = [...new Set([...before.causes, ...after.causes].map(c => c.cause))];
  for (const name of names) say(`  ${before.causes.find(c => c.cause === name)?.failures || 0} -> ${after.causes.find(c => c.cause === name)?.failures || 0}  ${name}`);
  say(`Lines: ${before.failures.length} -> ${after.failures.length}. ` + STATUSES.map(s => `${s.toLowerCase()} ${lines(all.filter(f => f.status === s)).length}`).join(', ') + '.');
  process.exitCode = all.some(f => f.status !== 'UNCHANGED' && f.status !== 'FIXED') ? 1 : 0;
}

module.exports = { ofClosed, keyOf, lines, lineText, causes, causeSummary, compare };
if (require.main === module) {
  if (process.argv.length !== 4) { process.stderr.write('Usage: node test/release-replay/result.js OLD.json NEW.json\n'); process.exitCode = 2; } else main(process.argv.slice(2));
}
