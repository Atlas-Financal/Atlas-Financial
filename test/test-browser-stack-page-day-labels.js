'use strict';
// #2308 finding 6: when a Budget tab left open passes its household day, the labels that say "current" expire
// together, the evidence date stays, and only a person's click reloads. In real Chromium with the real public/
// files and the real stylesheet (the audit's page harness loads no CSS, so it still saw the hidden words).
//
// The mechanism under test: the day watcher in public/app.js sets data-page-day-passed on the page and adds the
// "Reload for today" notice; public/stack.css hides every [data-stack-current-label] under that attribute (the
// "This pay period" chip and the "now" beside the Bills account balance). OD-068: a reading stays current through
// the household day after its balance day, and on payday morning the ended period must not stay current.
//
//   1. Payday: loaded on the last day of the pay period with that day's reading, the clock moves to payday morning.
//      The "This pay period" chip is hidden, the notice appears, nothing reloads or refetches.
//   2. Balance: the Bills account card shows "$1,373 now" beside "Bank reading Aug 20". Two household days later the
//      word "now" is gone and the date and the amount stay.
//   3. Control (OD-068): one household day after the reading nothing is marked, nothing is hidden, no notice.
//
// Invented data only (test/fixtures/bills-period-end-balance-data.js); no network, no household data. Skips where
// Playwright is absent (the hosted npm test runner), like the other browser suites. `node test/test-browser-stack-page-day-labels.js`
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
let chromium;
try { require.resolve('playwright'); ({ chromium } = require('playwright')); }
catch (_) { console.log('Stack page-day labels (real Chromium): skipped (Playwright not installed)'); process.exit(0); }
const fx = require('./fixtures/bills-period-end-balance-data');

const root = path.join(__dirname, '..');
const TYPES = { '.js': 'application/javascript', '.css': 'text/css', '.html': 'text/html', '.woff2': 'font/woff2', '.svg': 'image/svg+xml' };
let checks = 0;
const ok = (cond, label, detail = '') => { assert.ok(cond, label + (detail ? ' — ' + detail : '')); checks++; console.log('  PASS  ' + label); };

// The fixture's pay period runs Aug 14 to Aug 27 and its bank reading is dated Aug 20. 12:00 in Vancouver is 19:00Z.
const NOON = d => new Date(d + 'T19:00:00Z');
const MORNING = d => new Date(d + 'T14:00:00Z');

function served(lastDay) {
  const d = fx.served();
  const pk = d.liveOverlay.currentPeriodActuals;
  pk.transactions.push(
    fx.tx('bills-credit', 'chequing-a', '2026-08-17', -412.50, 'Income', { displayedPayee: 'Invented Employer Payroll', isIncome: true }),
    fx.tx('bills-debit', 'chequing-a', '2026-08-20', 58.90, 'Utilities', { displayedPayee: 'Invented Hydro' }),
  );
  if (lastDay) d.meta = { ...(d.meta || {}), asOf: lastDay };
  return d;
}

async function open(browser, { start, lastDay = null, expectBillsNow = false, reading = null }) {
  const page = await browser.newPage({ viewport: { width: 390, height: 1400 }, reducedMotion: 'reduce' });
  const errors = [];
  let dataRequests = 0;
  page.on('pageerror', e => errors.push(e.message));
  await page.clock.install({ time: NOON(start) });
  await page.route('**/*', route => {
    const u = new URL(route.request().url());
    if (u.origin !== 'http://stack.test') return route.abort();
    if (u.pathname === '/data.json') { dataRequests++; return route.fulfill({ json: reading || served(lastDay) }); }
    if (['/periods.json', '/balance-history.json', '/running-build.json'].includes(u.pathname)) return route.fulfill({ json: null });
    const file = path.join(root, 'public', u.pathname === '/' ? 'index.html' : u.pathname.slice(1));
    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) return route.fulfill({ status: 404, body: '' });
    return route.fulfill({ body: fs.readFileSync(file), contentType: TYPES[path.extname(file)] || 'application/octet-stream' });
  });
  await page.goto('http://stack.test/');
  await page.waitForFunction(() => !document.querySelector('[data-boot-notice]') && document.querySelector('.stack-period-chip'), null, { timeout: 30000 });
  if (expectBillsNow) await page.waitForSelector('[data-stack-card="billsacct"]');
  return { page, errors, requests: () => dataRequests };
}

// What a person can see: the real computed style, not the page text.
async function look(page) {
  return page.evaluate(() => {
    const shown = el => !!el && getComputedStyle(el).display !== 'none' && getComputedStyle(el).visibility !== 'hidden' && el.getBoundingClientRect().width > 0;
    const chip = document.querySelector('[data-stack-period-now]');
    const card = document.querySelector('[data-stack-card="billsacct"]');
    const nowWord = card && card.querySelector('[data-stack-current-label]');
    const notice = document.querySelector('[data-page-day-notice]');
    return {
      dayPassed: document.documentElement.getAttribute('data-page-day-passed'),
      chipText: chip ? chip.textContent.trim() : null, chipShown: shown(chip),
      nowWordShown: nowWord ? shown(nowWord) : null,
      cardText: card ? card.innerText.replace(/\s+/g, ' ').trim() : null,
      noticeText: notice ? notice.textContent.replace(/\s+/g, ' ').trim() : null,
      reloadButtons: document.querySelectorAll('[data-page-day-reload]').length,
    };
  });
}

async function pass(page, to) {
  await page.clock.setFixedTime(MORNING(to));
  await page.clock.runFor(61000); // the watcher's once-a-minute check; it only reads the clock
  await page.waitForTimeout(200);
}

(async () => {
  const browser = await chromium.launch();
  try {
    for (const trigger of ['minute', 'pageshow', 'visibilitychange']) {
      const reading = require('./ledger-simulator/card-small-minimum-until-paid').roundedPaymentReading(67);
      const { page, errors, requests } = await open(browser, { start: '2026-10-01', reading });
      await page.click('[data-budget-cash-how]');
      const panel = page.locator('[data-stack-operating-cash]');
      ok((await panel.innerText()).includes('Covered'), trigger + ': valid on the closing day');
      if (trigger === 'minute') {
        await page.click('[data-budget-cash-back]');
        await page.click('[data-stack-period="2026-09-04"]', { timeout: 2000 });
        await page.click('[data-budget-cash-how]');
        const stamp = page.locator('[data-stack-balance-date]');
        ok(await stamp.isVisible() && (await stamp.innerText()).includes('Oct 1')
          && !(await panel.innerText()).includes('Covered'), 'past selection dates the separate balance without borrowing cash status');
        await page.click('[data-budget-cash-back]');
        await page.click('[data-stack-period="2026-09-18"]');
        await page.click('[data-budget-cash-how]');
        ok(await stamp.isHidden() && (await panel.innerText()).includes('Covered'), 'returning to current restores coverage');
      }
      await page.clock.setFixedTime(MORNING('2026-10-02'));
      if (trigger === 'minute') await page.clock.runFor(61000);
      else await page.evaluate(name => {
        if (name === 'pageshow') window.dispatchEvent(new PageTransitionEvent(name, { persisted: true }));
        else document.dispatchEvent(new Event(name));
      }, trigger);
      const dated = await panel.innerText();
      ok(dated.includes('Unknown') && dated.includes('Oct 1') && !dated.includes('Covered'), trigger + ': old coverage expired');
      await page.click('[data-budget-cash-back]');
      await page.click('[data-budget-cash-how]');
      ok((await panel.innerText()).includes('Unknown') && requests() === 1 && !errors.length, trigger + ': still dated on reopen, no data read');
      await page.close();
    }
    console.log('1. Payday: the ended pay period stops saying "This pay period"');
    {
      const { page, errors, requests } = await open(browser, { start: '2026-08-27', lastDay: '2026-08-27' });
      const before = await look(page);
      ok(before.chipText === 'This pay period' && before.chipShown && before.dayPassed === null && before.noticeText === null,
        'on the last day of the period the chip says This pay period and nothing is marked', JSON.stringify(before));
      await pass(page, '2026-08-28');
      const after = await look(page);
      ok(after.dayPassed === '2026-08-27', 'on payday morning the page marks itself as from the day it loaded', String(after.dayPassed));
      ok(after.chipText === 'This pay period' && after.chipShown === false, 'the This pay period chip is no longer visible');
      ok(/^This page is from Aug 27\. Reload for today$/.test(after.noticeText || '') && after.reloadButtons === 1,
        'the notice offers one Reload button', String(after.noticeText));
      ok(requests() === 1, 'nothing reloaded or refetched by itself (one data request, the load)', String(requests()));
      ok(errors.length === 0, 'no page errors', errors.join('; '));
      await page.close();
    }

    console.log('2. Balance: the word "now" expires and the evidence date stays');
    {
      const { page, errors, requests } = await open(browser, { start: '2026-08-20', expectBillsNow: true });
      const before = await look(page);
      ok(/Bank reading Aug 20/.test(before.cardText) && /\$1,373 now$/.test(before.cardText) && before.nowWordShown === true,
        'the Bills account card reads a bank reading dated Aug 20 and says now', before.cardText);
      await pass(page, '2026-08-22');
      const after = await look(page);
      ok(after.dayPassed === '2026-08-20', 'two household days after the reading the page marks itself dated', String(after.dayPassed));
      ok(after.nowWordShown === false && !/\bnow\b/.test(after.cardText), 'the word now is gone from the balance', after.cardText);
      ok(/Bank reading Aug 20/.test(after.cardText) && /\$1,373/.test(after.cardText), 'the evidence date and the amount stay', after.cardText);
      ok(after.chipShown === false && /^This page is from Aug 20\./.test(after.noticeText || ''), 'the period chip expires with it and the notice names the day');
      ok(requests() === 1, 'reloading stays the owner’s click: no request after the load', String(requests()));
      ok(errors.length === 0, 'no page errors', errors.join('; '));
      await page.close();
    }

    console.log('3. Control (OD-068): one household day after the reading is still current');
    {
      const { page, errors } = await open(browser, { start: '2026-08-20', expectBillsNow: true });
      await pass(page, '2026-08-21');
      const after = await look(page);
      ok(after.dayPassed === null && after.noticeText === null, 'nothing is marked and there is no notice', JSON.stringify(after));
      ok(after.chipShown === true && after.nowWordShown === true && /\$1,373 now$/.test(after.cardText),
        'the chip and the word now are still shown', after.cardText);
      ok(errors.length === 0, 'no page errors', errors.join('; '));
      await page.close();
    }
  } finally {
    await browser.close();
  }
  console.log(`\nPASS ${checks} checks: page-day labels expire together (#2308 finding 6)`);
})().catch(e => { console.error(e); process.exit(1); });
