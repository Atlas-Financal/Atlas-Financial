'use strict';
// The current-period worksheet (#payday-answer, printed by the previous Budget page's paydayAnswerHtml) is never
// shown to the household (lead ruling, option A, 2026-11-19, as #1365 did for #road-ahead). Several of its figures
// printed without their own Forecast trust tag (BACKLOG, the payday-answer trust sweep), so the card was safe only
// while it was hidden. It shipped hidden; the previous page (and with it the section and its renderer) was deleted
// (C1 S7), so the guard is now stronger. Bringing the worksheet back must fail here first:
//   S1 index.html carries no #payday-answer section at all;
//   S2 no page script refers to the section itself, so no script can mount or unhide it;
//   S3 on the real page (harness world, 1280 and 390 wide) there is no #payday-answer element.
// Invented data only.
//
// `node test/test-payday-answer-stays-hidden.js`
const fs = require('fs');
const path = require('path');

let failures = 0;
const ok = (cond, label, detail = '') => {
  if (!cond) failures++;
  console.log(`  ${cond ? 'PASS' : 'FAIL'}  ${label}${detail ? ' — ' + detail : ''}`);
};
const read = p => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

console.log('=== S1 static markup ===');
const html = read('public/index.html');
ok(!/id="payday-answer/.test(html), 'index.html has no #payday-answer section (its figures are not all trust-tagged)');

console.log('\n=== S2 no script refers to the section ===');
const scripts = fs.readdirSync(path.join(__dirname, '../public')).filter(name => name.endsWith('.js'));
const referring = scripts.filter(name => /['"`#]payday-answer['"`\]\s)-]/.test(read('public/' + name)));
ok(referring.length === 0, 'no public/*.js refers to #payday-answer or its body mount', referring.join(', '));

function hasBrowser() {
  try { require.resolve('playwright'); return true; } catch { return false; }
}

(async () => {
  console.log('\n=== S3 the real page ===');
  if (!hasBrowser() || process.env.ATLAS_SKIP_BROWSER === '1') {
    console.log('  SKIP  S3 page case: Playwright Chromium is not available here');
  } else {
    const H = require('./acceptance/harness.js');
    for (const width of [1280, 390]) {
      await H.withBudget(H.baseWorld(), async p => {
        const info = await p.page.evaluate(() => ({
          section: !!document.getElementById('payday-answer'),
          body: !!document.getElementById('payday-answer-body'),
        }));
        ok(!info.section && !info.body,
          `at ${width}px there is no #payday-answer element on the page`, JSON.stringify(info));
      }, { width });
    }
    await H.closeBrowser();
  }
  console.log(failures ? `\n${failures} FAILED` : '\nAll payday-answer hidden checks passed');
  process.exit(failures ? 1 : 0);
})().catch(err => { console.error(err); process.exit(1); });
