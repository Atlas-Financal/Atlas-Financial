'use strict';
/* B4, the Stack Credit card and bottom sheet, in a real browser: real App.boot, the real public/ files, invented data
 * only (test/fixtures/budget-surface-data.js served for /data.json by route interception; no server, no household data).
 *
 * Until A6b (Forecast.stackCreditLines) is on main, the served forecast.js gains an invented stackCreditLines that
 * returns a hand-written publication; once A6b lands, the real function is used and only the shape checks apply.
 *
 *   1. ?view=stack: the Credit card prints "Credit" and the published paid / spent only for a complete total (a partial
 *      or missing total prints no figure and no bar; owner, 2026-11-20).
 *   2. Tapping the card opens the list: one row per line, HELOC minimum only.
 *   3. Tapping a row opens the sheet with that line; Escape closes it and focus returns to the row.
 *   4. No ratio or percent text and no explanatory word in the page or any sheet; no page errors.
 *
 * Optional: STACK_CREDIT_SHOTS=<dir> writes screenshots (390 and 1440, light and dark: closed, open, sheet).
 * `node test/browser-stack-credit.js`
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
const fx = require('./fixtures/budget-surface-data');

const root = path.join(__dirname, '..');
const shots = process.env.STACK_CREDIT_SHOTS || null;
let checks = 0;
const ok = (cond, label, detail = '') => { assert.ok(cond, label + (detail ? ' — ' + detail : '')); checks++; console.log('  PASS  ' + label); };

// Invented, hand-written: names and amounts made up for the proof.
const STUB = `;(function (F) {
  if (!F || typeof F.stackCreditLines === 'function') return;
  window.__stackCreditStub = true;
  const fig = (amount, trust) => ({ amount, trust: trust || 'calculated', reasons: [] });
  const covered = value => ({ value, trust: value === 'unknown' ? 'unknown' : 'calculated', reasons: [] });
  const withTarget = l => {
    const target = l.target || (l.minimum && l.minimum.amount != null ? { amount: l.minimum.amount, trust: l.minimum.trust, reasons: [], newCharges: null, minimum: l.minimum.amount, overLimitBy: 0 } : { amount: 0, trust: 'calculated', reasons: [], newCharges: null, minimum: 0, overLimitBy: 0 });
    // OD-033: Paid back (posted, here the line's paid) and whether it has reached the target, as Forecast publishes them.
    const paidToward = l.paid && l.paid.amount != null ? fig(l.paid.amount) : { amount: null, trust: 'unavailable', reasons: [] };
    const known = paidToward.amount != null && target.amount != null;
    // #2281 (b): the row's proved repayment of current spending, as Forecast publishes it beside paid: here the line's posted paid (a withheld paid
    // withholds it). The HELOC is not a spend card and carries none.
    const currentPurchaseRepayment = l.id === 'heloc' ? undefined : paidToward;
    // The part of the payments to the minimum and the posted payments sent, as Forecast publishes them for the sheet's rows (here the
    // stub's own covered flag and paid, worked by hand).
    const cv = l.minimumCovered && l.minimumCovered.value;
    const minimumPaid = l.minimum && l.minimum.amount != null && cv === true ? fig(l.minimum.amount)
      : l.minimum && l.minimum.amount != null && cv === false && l.paid && l.paid.amount != null ? fig(Math.min(l.paid.amount, l.minimum.amount))
        : { amount: null, trust: 'unavailable', reasons: [] };
    const postedPaymentSent = l.id !== 'heloc' && l.paid && l.paid.amount > 0 ? fig(l.paid.amount) : null;
    // The sheet's current-purchase remainder (spent minus the current-purchase repayment), as Forecast publishes it, worked by hand here.
    const remainderKnown = l.id !== 'heloc' && l.spent && l.spent.amount != null && paidToward.amount != null && paidToward.amount <= l.spent.amount;
    const currentPurchaseRemainder = l.id === 'heloc' ? undefined : remainderKnown
      ? { amount: Math.round((l.spent.amount - paidToward.amount) * 100) / 100, trust: l.spent.trust === 'estimated' ? 'estimated' : 'calculated', reasons: [] }
      : { amount: null, trust: 'unavailable', reasons: ['current-purchase-remainder-unavailable'] };
    return { ...l, target, paidToward, paidBack: paidToward, minimumPaid, ...(currentPurchaseRemainder ? { currentPurchaseRemainder } : {}), ...(postedPaymentSent ? { postedPaymentSent } : {}), ...(currentPurchaseRepayment ? { currentPurchaseRepayment } : {}), targetCovered: { value: known ? target.amount > 0 && paidToward.amount >= target.amount : 'unknown', trust: known ? 'calculated' : 'unavailable', reasons: [] },
      stillToPayBack: known ? fig(Math.max(0, target.amount - paidToward.amount)) : { amount: null, trust: 'unavailable', reasons: [] } };
  };
  const lines = () => ({
    lines: [
      { id: 'travelvisa', label: 'Blue Visa', paid: fig(400), spent: fig(400), net: fig(0), minimum: fig(25), toGo: fig(0),
        status: 'paid-back', minimumCovered: covered(true), transactions: [
          { date: '2026-08-11', name: 'Corner Grocer', amount: 150, kind: 'purchase', payment: false, pending: false },
          { date: '2026-08-14', name: 'Hardware Shop', amount: 250, kind: 'purchase', payment: false, pending: false },
          { date: '2026-08-18', name: 'Payment thank you', amount: -400, kind: 'payment', payment: true, pending: false },
          { date: '2026-08-19', name: 'Pending Cafe', amount: 12.5, kind: 'purchase', payment: false, pending: true }] },
      { id: 'cashback', label: 'Green Card', paid: fig(100), spent: fig(260, 'estimated'), net: fig(160, 'estimated'), minimum: fig(30), toGo: fig(160, 'estimated'),
        target: { amount: 260, trust: 'estimated', reasons: [], newCharges: 260, minimum: 30, overLimitBy: 18 }, status: 'to-go', minimumCovered: covered(false), transactions: [] },
      { id: 'tdcc', label: 'Red Card', paid: fig(null, 'unknown'), spent: fig(null, 'unknown'), net: fig(null, 'unknown'),
        minimum: fig(15), toGo: fig(null, 'unknown'), status: null, minimumCovered: covered('unknown'), transactions: [] },
      { id: 'mbna', label: 'Gold Card', paid: fig(0), spent: fig(0), net: fig(0), minimum: fig(10), toGo: fig(null),
        status: 'upcoming', minimumCovered: covered('unknown'), transactions: [] },
      { id: 'heloc', label: 'Line of credit', paid: null, spent: null, net: null, minimum: fig(210), toGo: fig(null),
        state: 'not-a-spend-card', status: null, minimumCovered: covered('unknown'), transactions: [] },
    ],
    totals: { paid: 500, spent: 660, trust: 'calculated', completeness: 'partial', excluded: ['tdcc'], reasons: [],
      minimumsPaid: { amount: 500, trust: 'estimated', reasons: [] }, minimumsDue: { amount: 60, trust: 'calculated', reasons: [] }, minimumsDueCount: 4, minimumsCoveredCount: 2, minimumsCoveredTrust: 'calculated',
      paidBack: fig(500), target: fig(60), targetCovered: { value: false, trust: 'calculated', reasons: [] },
      // #2281 (b): the head's two current-spending totals, stated published here (500 repaid of 660 spent, by hand) so the head's print is exercised;
      // Forecast's own withholding rule for them is pinned in the Ledger simulator.
      currentRepaid: fig(500), currentSpent: fig(660) },
  });
  // Each invented line's target is its minimum here (the simplest case, OD-028); the page prints what Forecast publishes.
  // The row pair, worked by hand from the row rule: paid / the larger of spent and the minimum due, $0 where nothing is known.
  // Paid 400 + 100 = 500; totals 400 + 260 + 15 + 10 + 210 = 895.
  const pairs = { travelvisa: [400, 400], cashback: [100, 260], tdcc: [0, 15], mbna: [0, 10], heloc: [0, 210] };
  F.stackCreditLines = () => { const r = lines(); return { ...r, totals: { ...r.totals, rowTotals: { paid: 500, total: 895 } },
    lines: r.lines.map(withTarget).map(l => ({ ...l, creditRow: { paid: pairs[l.id][0], total: pairs[l.id][1], held: false, exact: false } })) }; };
  // Desk ruling (E): the page reads each view's published lines (stackSummary.credit); forced, the invented lines are
  // published there by Forecast's own recommend, as Forecast would.
  if (window.__stackCreditForce) {
    const recommend = F.recommend;
    F.recommend = function () {
      const r = recommend.apply(this, arguments);
      for (const v of (r && Array.isArray(r.payPeriodViews) ? r.payPeriodViews : [])) v.stackSummary = { ...(v.stackSummary || {}), credit: F.stackCreditLines() };
      return r;
    };
  }
})(window.Forecast);\n`;

const TYPES = { '.js': 'application/javascript', '.css': 'text/css', '.html': 'text/html', '.woff2': 'font/woff2' };
async function open(browser, { width = 390, theme = 'light', force = false } = {}) {
  const page = await browser.newPage({ viewport: { width, height: 1000 }, colorScheme: theme, reducedMotion: 'reduce' });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/*', route => {
    const u = new URL(route.request().url());
    if (u.origin !== 'http://stack.test') return route.abort();
    if (u.pathname === '/data.json') return route.fulfill({ json: fx.served({ mortgageObligation: true }) });
    if (['/periods.json', '/balance-history.json', '/running-build.json'].includes(u.pathname)) return route.fulfill({ json: null });
    const file = path.join(root, 'public', u.pathname === '/' ? 'index.html' : u.pathname.slice(1));
    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) return route.fulfill({ status: 404, body: '' });
    let body = fs.readFileSync(file);
    if (u.pathname === '/forecast.js') body = body.toString('utf8') + (force ? ';window.__stackCreditForce = true;' + STUB.replace("if (!F || typeof F.stackCreditLines === 'function') return;", 'if (!F) return;') : STUB);
    return route.fulfill({ body, contentType: TYPES[path.extname(file)] || 'application/octet-stream' });
  });
  await page.goto('http://stack.test/?view=stack');
  await page.waitForSelector('#stack-root [data-stack-credit]', { timeout: 30000 });
  await page.evaluate(() => document.fonts.ready);
  return { page, errors };
}
// Spent 150 + 250 = 400; the pending $12.50 is listed and not yet spent.
const SHEET = /^Credit Blue Visa Minimum due Sep 22 Spent \$400 Paid back \$400 Still owing \$0 Transactions Aug 19 Pending Cafe \$12\.50 Aug 18 Payment - thank you \+\$400 Aug 14 Hardware Shop \$250 Aug 11 Corner Grocer \$150$/;
const settle = page => page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
const textOf = (page, sel) => page.$eval(sel, el => el.innerText.replace(/\s+/g, ' ').trim());

(async () => {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_PATH });
  try {
    const { page, errors } = await open(browser);
    const stub = await page.evaluate(() => window.__stackCreditStub === true);
    console.log(stub ? '(invented stackCreditLines: A6b not on this tree)' : '(real Forecast.stackCreditLines)');

    console.log('1. closed card');
    const head = await textOf(page, '.stack-credit-head');
    ok(/^Credit/.test(head), 'the card is titled Credit', head);
    if (stub) {
      ok(/^Credit paid back \/ spent this pay period \$500 \/ \$895$/.test(head) && !!(await page.$('.stack-credit-bar')),
        'the published repaid over spent (#2281 b; it read the paid toward the minimums over the minimums due), whatever the totals\' completeness', head);
    } else {
      const complete = await page.evaluate(() => !!document.querySelector('[data-stack-credit-total]'));
      // stack-credit.js CR1 and rules R29/R31: the paid back / spent pair always shows on this head, the sum of its rows, no dash.
      ok(/^Credit paid back \/ spent this pay period \$[\d,.]+ \/ \$[\d,.]+$/.test(head),
        'the head is "Credit", its subtitle and the total paid back over the total of its rows', head);
    }
    ok(!(await page.$('[data-stack-credit-excludes]')), 'no "excludes" line');

    console.log('2. open list');
    await page.click('[data-stack-credit-toggle]', { position: { x: 10, y: 20 } });
    await settle(page);
    const expanded = await page.$eval('[data-stack-credit-toggle]', el => el.getAttribute('aria-expanded'));
    ok(expanded === 'true' && !(await page.$eval('.stack-credit-exp', el => el.hasAttribute('inert'))), 'the list opens');
    const rows = await page.$$eval('.stack-credit-line', els => els.map(el => el.innerText.replace(/\s+/g, ' ').trim()));
    if (stub) {
      ok(JSON.stringify(rows) === JSON.stringify(['Blue Visa $400 / $400', 'Green Card $100 / $260',
        'Red Card $0 / $15', 'Gold Card $0 / $10', 'Line of credit $0 / $210']), 'one row per published line, each repaid over spent (#2281 b; the HELOC keeps its minimum)', JSON.stringify(rows));
      ok(!(await page.$('.stack-credit-x.is-bad')), 'no red net on any row: a card behind reads its paid back, plain');
      const green = await page.$eval('.stack-credit-x.is-good', el => getComputedStyle(el).color);
      ok(green === 'rgb(15, 122, 67)', 'a card paid back to its target is green', green);
      ok(!(await page.$('.stack-credit-tick')) && (await page.$$eval('.stack-credit-name small', els => els.every(e => e.classList.contains('stack-credit-bal')))), 'a row prints no check mark; the only second line is a published balance (owner, Dale, 2026-12-10, which replaces the 2026-12-02 rule)');
    } else ok(rows.length === 6, 'six lines', String(rows.length));
    // Row layout (the shell's bare button reset must not zero a row's divider or padding), and the text keeps its lines at the
    // design's card width (a 414px viewport gives the 358px card the mock uses; the page gutter itself is DISPLAY's).
    const layout = await page.$$eval('.stack-credit-line', els => els.map(el => { const cs = getComputedStyle(el);
      return { border: parseFloat(cs.borderTopWidth), pad: parseFloat(cs.paddingTop) }; }));
    ok(layout.length === rows.length && layout.every(l => l.border > 0 && l.pad >= 10), 'every row has its divider and its padding', JSON.stringify(layout));
    await page.setViewportSize({ width: 414, height: 1000 });
    await settle(page);
    const wrapped = await page.$$eval('.stack-credit-name small', els => els.filter(el => {
      const r = document.createRange(); r.selectNodeContents(el);
      return new Set([...r.getClientRects()].map(x => Math.round(x.top))).size > 1; }).map(el => el.textContent));
    ok(wrapped.length === 0, 'at the design\'s 358px card width no row line wraps', wrapped.join(' | '));
    await page.setViewportSize({ width: 390, height: 1000 });
    await settle(page);

    console.log('3. sheet');
    await page.click('[data-stack-sheet="card:travelvisa"]');
    await page.waitForSelector('.stack-sheet');
    const sheet = await textOf(page, '.stack-sheet');
    if (stub) {
      ok(SHEET.test(sheet) && !/estimated|calculated|≈/i.test(sheet), 'the sheet prints Spent, Paid back, Still owing and one list, newest first, no tag', sheet);
      ok(!(await page.$('.stack-sheet-big')), 'the card sheet has no second big figure');
    }
    await page.keyboard.press('Escape');
    ok(!(await page.$('.stack-sheet')), 'Escape closes the sheet');
    ok(await page.evaluate(() => document.activeElement && document.activeElement.getAttribute('data-stack-sheet') === 'card:travelvisa'),
      'focus returns to the row');

    console.log('3b. the designed figures, always against the invented lines (Dale, 2026-11-20: green when covered, red when behind)');
    {
      const forced = await open(browser, { force: true });
      const fp = forced.page;
      await fp.click('[data-stack-credit-toggle]', { position: { x: 10, y: 20 } });
      await settle(fp);
      const frows = await fp.$$eval('.stack-credit-line', els => els.map(el => el.innerText.replace(/\s+/g, ' ').trim()));
      // The sign belongs to the activity rows and the pair is unsigned. Amendment 3.6: a side with nothing known reads $0 on a row,
      // never a dash, and a known minimum due is the total (Red Card 15, Gold Card 10); the sheet below keeps the dash.
      ok(JSON.stringify(frows) === JSON.stringify(['Blue Visa $400 / $400', 'Green Card $100 / $260',
        'Red Card $0 / $15', 'Gold Card $0 / $10', 'Line of credit $0 / $210']), 'each row reads paid / total only: the larger of spent and the minimum, $0 where nothing is known', JSON.stringify(frows));
      ok(/^Credit paid back \/ spent this pay period \$500 \/ \$895$/.test(await textOf(fp, '.stack-credit-head')), 'the head is the sum of the rows', await textOf(fp, '.stack-credit-head'));
      const colour = sel => fp.$eval(sel, el => getComputedStyle(el).color);
      ok(!(await fp.$('.stack-credit-x.is-bad')) && (await colour('.stack-credit-x.is-good')) === 'rgb(15, 122, 67)',
        'no red; a card paid back to its target is green');
      const plain = await fp.$$eval('.stack-credit-fig', els => els.map(el => { const x = el.querySelector('.stack-credit-x'); return !x ? 'none' : (x.classList.contains('is-good') ? 'is-good' : x.classList.contains('is-bad') ? 'is-bad' : 'plain'); }));
      ok(JSON.stringify(plain) === JSON.stringify(['is-good', 'plain', 'plain', 'plain', 'plain']), 'only the card paid back in full is coloured', plain.join());
      ok(!(await fp.$('.stack-credit-tick')) && (await fp.$$eval('.stack-credit-name small', els => els.every(e => e.classList.contains('stack-credit-bal')))), 'no row prints a check mark; the only second line is a published balance (owner, Dale, 2026-12-10, which replaces the 2026-12-02 rule)');
      const pairInk = await fp.$$eval('.stack-credit-fig', els => els.map(el => ['.stack-credit-x', '.stack-credit-of'].map(q => {
        const cs = getComputedStyle(el.querySelector(q)); return cs.fontWeight + ' ' + cs.fontSize; })));
      ok(pairInk.length === 5 && pairInk.every(([x, of]) => x === '700 18px' && of === '500 18px'), 'paid leads and the total is quieter, as on the other cards (Dale, January 1, 2027)', JSON.stringify(pairInk));
      await fp.click('[data-stack-sheet="card:travelvisa"]');
      await fp.waitForSelector('.stack-sheet');
      // A card's sheet is Forecast's three figures and the activity, with no big pair above them (stack-credit.js takes all three
      // from Forecast; rule R5: Still owing is max(0, printed Spent - printed Paid back)). Worked by hand: 400 - 400 = 0.
      const figures = () => fp.$$eval('.stack-sheet dl > div', els => els.map(el => el.innerText.replace(/\s+/g, ' ').trim()));
      ok((await fp.$$('.stack-sheet-big')).length === 0 && (await figures()).join(' | ') === 'Spent $400 | Paid back $400 | Still owing $0',
        'the sheet shows Spent, Paid back and Still owing, once each', (await figures()).join(' | '));
      const listed = await fp.$$eval('.stack-sheet-tx li', els => els.map(li => li.querySelector('.stack-sheet-txd').textContent + ' ' + li.querySelector('.stack-sheet-txa').textContent));
      ok(listed.length === 4 && /19 .*12\.50$/.test(listed[0]) && /18 \+\$400/.test(listed[1]) && /14 .*250/.test(listed[2]) && /11 .*150/.test(listed[3]),
        'its activity is newest first, the payment with its + (rule R10b)', listed.join(' | '));
      const sh = await textOf(fp, '.stack-sheet');
      ok(SHEET.test(sh), 'the sheet: Spent 400, Paid back 400, Still owing 400 - 400 = 0, then every transaction newest first', sh);
      // A pending row: dimmed, with a drawn hollow dot named "pending" (rule B5: no printed word); posted rows have none.
      const dots = await fp.$$eval('.stack-sheet-tx li', els => els.map(li => {
        const d = li.querySelector('.stack-sheet-txp');
        const cs = d && getComputedStyle(d);
        const box = d && d.getBoundingClientRect();
        return { pending: li.classList.contains('is-pending'), dot: !!d, name: d ? d.getAttribute('aria-label') : null,
          drawn: !!d && box.width >= 8 && box.height >= 8 && cs.borderTopStyle === 'solid' && cs.borderRadius === '50%',
          oneLine: (() => { const r = document.createRange(); r.selectNodeContents(li.querySelector('.stack-sheet-txl').lastChild);
            return new Set([...r.getClientRects()].map(x => Math.round(x.top))).size <= 1; })(),
          opacity: getComputedStyle(li).opacity };
      }));
      ok(dots.length === 4 && dots.every(r => r.pending === r.dot) && dots.filter(r => r.pending).every(r => r.name === 'pending' && r.drawn && r.oneLine && r.opacity === '0.62'),
        'in the browser the pending row is dimmed and shows a drawn hollow dot named "pending", on one line; posted rows show none', JSON.stringify(dots));
      await fp.keyboard.press('Escape');
      const assertSheetOrder = async (id, expected, hasTransactions) => {
        await fp.click(`[data-stack-sheet="card:${id}"]`);
        await fp.waitForSelector('.stack-sheet');
        const rows = await fp.$$eval('.stack-sheet dl > div', els => els.map(el => el.innerText.replace(/\s+/g, ' ').trim()));
        ok(JSON.stringify(rows) === JSON.stringify(expected), `390px sheet rows and figures, in order: ${id}`, rows.join(', '));
        const afterSummary = await fp.$('.stack-sheet dl + h4[aria-label="Card transactions"]');
        ok(Boolean(afterSummary) === hasTransactions, `390px transaction heading after summary: ${id}`);
        await fp.keyboard.press('Escape');
      };
      await assertSheetOrder('travelvisa', ['Spent $400', 'Paid back $400', 'Still owing $0'], true);
      await assertSheetOrder('cashback', ['Spent $260', 'Paid back $100', 'Over the limit by $18', 'Still owing $160'], true);
      await assertSheetOrder('heloc', ['Minimum $210', 'Paid back \u2014', 'Still owing \u2014'], false);
      await fp.click('[data-stack-sheet="card:tdcc"]');
      await fp.waitForSelector('.stack-sheet');
      ok(/Red Card (?:Minimum due [A-Z][a-z]{2} \d{1,2} )?Spent \u2014 Paid back \u2014 Still owing \u2014 Transactions$/.test(await textOf(fp, '.stack-sheet')), 'an unpublished paid and spent: a dash on every row, never a made-up $0', await textOf(fp, '.stack-sheet'));
      ok(forced.errors.length === 0, 'no page errors', forced.errors.join('; '));
      await fp.close();
    }

    console.log('4. no ratio text, no explanatory words, no errors');
    // The whole Stack page with the waterfall's Credit row, the Credit card and every sheet opened in turn (owner,
    // 2026-11-20: names, numbers, bars and the ✓ only).
    // The design's Credit wording (Paid back, $X to go, covered / not yet, the sheet's Spent on it / Paid onto it) is allowed now (Dale,
    // 2026-11-20); every other explanatory word still fails.
    const FORBIDDEN = /Upcoming|excludes|\bDue\b|Comes out|unavailable|withheld|estimated|projected|≈/i;
    const seen = [];
    const wfToggle = await page.$('[data-wf-toggle="credit"]:not([disabled])');
    if (wfToggle) await wfToggle.click();
    seen.push(await page.$eval('#stack-root', el => el.innerText));
    for (const key of await page.$$eval('[data-stack-sheet]', els => [...new Set(els.map(el => el.getAttribute('data-stack-sheet')))])) {
      const target = await page.$(`[data-stack-sheet="${key}"]`);
      if (!target || !(await target.isVisible())) continue;
      await target.click();
      await page.waitForSelector('.stack-sheet');
      seen.push(await textOf(page, '.stack-sheet'));
      await page.keyboard.press('Escape');
    }
    // the Credit head's subtitle (OD-052), exactly, and a sheet's one due day are the allowed wording
    const clean = t => t.split('paid back / spent this pay period').join(' ').split('Not due this period').join(' ')
      .replace(/Minimum due [A-Z][a-z]{2} \d{1,2}(?= )/g, ' '); // under a card's name, the day its minimum is due (Dale, December 30, 2026)
    const hits = seen.filter(t => FORBIDDEN.test(clean(t))).map(t => clean(t).match(FORBIDDEN)[0]);
    ok(seen.length > 3 && hits.length === 0, `no explanatory word on the page or in ${seen.length - 1} sheets`, hits.join(', '));
    ok(FORBIDDEN.test('Upcoming $5') && FORBIDDEN.test('Due Mar 5') && !FORBIDDEN.test('Paid back $5 to go Minimum $5 covered ✓'),
      'control: the word check catches the removed words and passes the page names');
    const all = await page.$eval('#stack-root', el => el.innerText);
    ok(!/%/.test(all), 'no percent text on the page');
    ok(errors.length === 0, 'no page errors', errors.join('; '));
    await page.close();

    if (shots) {
      fs.mkdirSync(shots, { recursive: true });
      for (const theme of ['light', 'dark']) for (const width of [390, 1440]) {
        const p = (await open(browser, { width, theme })).page;
        const card = await p.$('[data-stack-credit]');
        await card.scrollIntoViewIfNeeded();
        await settle(p);
        await p.screenshot({ path: path.join(shots, `credit-closed-${width}-${theme}.png`) });
        await p.click('[data-stack-credit-toggle]', { position: { x: 10, y: 20 } });
        await p.waitForTimeout(50); await settle(p);
        await (await p.$('[data-stack-credit]')).screenshot({ path: path.join(shots, `credit-open-${width}-${theme}.png`) });
        await p.click('[data-stack-sheet="card:travelvisa"]');
        await settle(p);
        await p.screenshot({ path: path.join(shots, `sheet-card-${width}-${theme}.png`) });
        await p.close();
      }
      console.log('  screenshots written to ' + shots);
    }
  } finally {
    await browser.close();
  }
  console.log(`\nPASS Stack credit card and sheet in a browser (${checks})`);
})().catch(error => { console.error(error); process.exit(1); });
