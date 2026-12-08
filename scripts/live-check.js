'use strict';

// With ATLAS_PW set in the caller's environment, run: node scripts/live-check.js
const LIVE_ORIGIN = 'https://atlas-financial-o6w1.onrender.com';
const TIMEOUT = 180_000; // The Budget boot allows this long for its ordinary read.

function allowedRead(request, origin) {
  const url = new URL(request.url());
  if (request.method() !== 'GET' || url.origin !== origin) return false;
  if (url.pathname === '/data.json') return url.search === '' || url.search === '?refresh=status';
  return url.search === '' && (['/', '/index.html', '/periods.json', '/balance-history.json',
    '/running-build.json', '/settlement/capability', '/manifest.webmanifest'].includes(url.pathname)
    || /^\/(?:[\w-]+\.(?:js|css|png|svg|jpg|avif|ico)|fonts\/[\w.-]+\.woff2)$/.test(url.pathname));
}

// Runs in the page. Open and measure in one turn so an optional feed or a background
// refresh cannot replace some of the cards halfway through a report.
function budgetStatus() {
  const pile = document.querySelector('#stack-root [data-stack-pile]');
  if (!pile || document.querySelector('[data-stack-retry-state], [data-boot-notice].crit')) {
    throw new Error('Budget unavailable');
  }
  const visible = el => el && el.checkVisibility({ visibilityProperty: true, opacityProperty: true });
  // A value can contain two fields ("paid / target"). An omitted value cell renders
  // as a blank. Decorative checks, bars, names, and the row's drill-down are not fields.
  function missingFields(cell) {
    if (!cell) return 1;
    if (!visible(cell)) return 0;
    return cell.innerText.trim().split(/\s*\/\s*|\s+of\s+/i)
      .filter(part => !part.trim() || /(?:^|\s)[-–—−](?=\s|$)/u.test(part)).length;
  }
  const sections = [
    ['Bills', '[data-stack-card="bills"]'],
    ['Budget', '[data-stack-card="budget"]'],
    ['Credit', '[data-stack-credit]'],
    ['Savings', '[data-stack-card="savings"]'],
    ['Bills account', '[data-stack-card="billsacct"]'],
  ].map(([section, selector]) => {
    const card = pile.querySelector(selector);
    if (!visible(card)) return { section, present: false, rowCount: null, dashOrBlankCount: null };
    if (card.matches('details')) {
      if (!card.open) card.querySelector(':scope > summary').click();
      if (!card.open) throw new Error('Section did not expand');
    } else {
      const toggle = card.querySelector('[data-stack-credit-toggle]');
      if (toggle.getAttribute('aria-expanded') === 'false') toggle.click();
      if (toggle.getAttribute('aria-expanded') !== 'true') throw new Error('Section did not expand');
    }
    const rows = [...card.querySelectorAll('.sc-row, .stack-credit-line')].filter(visible);
    let dashOrBlankCount = missingFields(card.querySelector('.sc-f, [data-stack-credit-total]'));
    for (const row of rows) dashOrBlankCount += missingFields(row.querySelector('.sc-a, .stack-credit-fig'));
    for (const placeholder of card.querySelectorAll('.sc-unavailable')) dashOrBlankCount += missingFields(placeholder);
    return { section, present: true, rowCount: rows.length, dashOrBlankCount };
  });

  const updating = [...document.querySelectorAll('[data-boot-notice], [data-stack-refresh-status]')]
    .some(el => visible(el) && /^updating\b/i.test(el.innerText.trim()));
  const stamp = document.querySelector('#stack-root [data-stack-updated]');
  const label = visible(stamp) ? stamp.innerText.trim().replace(/\s+/g, ' ') : '';
  // stack-shell.lastUpdated uses en-CA month/day and a 12-hour time. Never return
  // arbitrary DOM text if the page changes the contents of this slot.
  const stampFormat = /^as of (?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sept?|Oct|Nov|Dec)\.? (?:[1-9]|[12]\d|3[01]), (?:[1-9]|1[0-2])(?::[0-5]\d)? ?[ap]\.?m\.?$/i;
  return { sections, updating, asOf: stampFormat.test(label) ? label : null };
}

async function checkBudget(browser, origin, password) {
  // Loopback is the invented test fixture. The command has no target override.
  if (origin !== LIVE_ORIGIN && !/^http:\/\/127\.0\.0\.1:\d+$/.test(origin)) return { error: 'Unsupported Atlas origin' };
  const context = await browser.newContext({ serviceWorkers: 'block', acceptDownloads: false, reducedMotion: 'reduce' });
  try {
    // This in-memory request shares the context's cookie jar. The password never
    // enters a page, a URL, a browser launch argument, or a saved storage state.
    const login = await context.request.post(origin + '/login', {
      form: { password }, maxRedirects: 0, timeout: TIMEOUT,
    });
    if (login.status() !== 302 || login.headers().location !== '/') return { error: 'Atlas sign-in failed' };
    await context.routeWebSocket('**/*', socket => socket.close());
    await context.route('**/*', async route => {
      if (!allowedRead(route.request(), origin)) return route.abort();
      // Browser routing sees only the first hop of a redirect. Fetch that one
      // allowed GET and deliver its response without following it to another route.
      try {
        const response = await route.fetch({ maxRedirects: 0, timeout: TIMEOUT });
        try {
          if (response.status() >= 300 && response.status() < 400) await route.abort();
          else await route.fulfill({ response });
        } finally {
          await response.dispose();
        }
      } catch {
        await route.abort().catch(() => {}); // The context may already have closed.
      }
    });
    const page = await context.newPage();
    const home = await page.goto(origin + '/', { waitUntil: 'domcontentloaded', timeout: TIMEOUT });
    if (!home?.ok() || page.url() !== origin + '/') return { error: 'Budget page unavailable' };
    await page.waitForFunction(() => !!document.querySelector('[data-stack-retry-state], [data-boot-notice].crit')
      || (!!document.querySelector('#stack-root [data-stack-pile]')
        && !document.querySelector('[data-boot-static], [data-boot-notice].is-loading')), null, { timeout: TIMEOUT });
    return await page.evaluate(budgetStatus);
  } finally {
    await context.close();
  }
}

async function main() {
  const password = process.env.ATLAS_PW;
  delete process.env.ATLAS_PW; // Chromium and its subprocesses must not inherit it.
  if (!password) return { error: 'ATLAS_PW is required' };
  // Protocol/HTTP debugging can log request bodies and session cookies.
  if (['DEBUG', 'DEBUG_FILE', 'PWDEBUG', 'PWDEBUGIMPL', 'NODE_DEBUG', 'SSLKEYLOGFILE'].some(key => process.env[key])) {
    return { error: 'Disable diagnostic logging to run the live check' };
  }
  const { chromium } = require('playwright');
  const browser = await chromium.launch();
  try {
    return await checkBudget(browser, LIVE_ORIGIN, password);
  } finally {
    await browser.close();
  }
}

if (require.main === module) {
  main().catch(() => ({ error: 'Live check unavailable' })).then(report => {
    if (report.error) {
      process.exitCode = 1;
      console.error(report.error);
    } else {
      console.log(JSON.stringify(report, null, 2));
    }
  });
}

module.exports = { checkBudget };
