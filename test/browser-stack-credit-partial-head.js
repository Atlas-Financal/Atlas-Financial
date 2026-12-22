'use strict';
/* The Credit head's partial subtotal (Dot's FINISH #2307 7636657465) in a real browser: the visible note "Subtotal for: {cards}" sits
 * directly UNDER the repaid / spent pair in both the collapsed and the expanded card, wraps at a narrow width, and never overlaps the pair.
 * The markup is the real stack-credit.js output (rendered in a vm from an invented publication), laid out by the real public/stack*.css.
 * Invented data only. `node test/browser-stack-credit-partial-head.js`
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { chromium } = require('playwright');

const root = path.join(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const fig = (amount, trust = 'calculated') => ({ amount, trust, reasons: [] });
const line = (id, label) => ({ id, label, paid: fig(0), spent: fig(40), currentPurchaseRepayment: fig(0), net: fig(0), minimum: fig(25), toGo: fig(0),
  target: { amount: 40, trust: 'calculated', reasons: [], newCharges: 40, minimum: 25, overLimitBy: 0 }, status: 'to-go',
  minimumCovered: { value: false, trust: 'calculated', reasons: [] }, paidBack: fig(0), paidToward: fig(0), transactions: [] });

function markup(totals) {
  const ctx = { console, URLSearchParams, Intl, Map, WeakMap, Number, String, Object, Array, JSON, Math, Date,
    document: { addEventListener: () => {}, getElementById: () => null } };
  ctx.window = ctx;
  vm.createContext(ctx);
  vm.runInContext(read('public/stack-shell.js'), ctx);
  const blocks = {};
  const register = ctx.StackBlocks.register.bind(ctx.StackBlocks);
  ctx.StackBlocks.register = (name, fn) => { blocks[name] = fn; register(name, fn); };
  vm.runInContext(read('public/stack-credit.js'), ctx);
  const lines = [line('a', 'Invented Card A'), line('b', 'Invented Card B with a rather long wrapping name'), line('c', 'Invented Card C')];
  const view = { start: '2031-03-01', end: '2031-03-14', role: 'active', stackSummary: { credit: { lines, totals } } };
  const el = { innerHTML: '', addEventListener: () => {}, querySelector: () => null };
  blocks.credit(el, { data: { debts: [], meta: { asOf: '2031-03-10' } }, plan: {}, selectedPeriodKey: view.start,
    recommendation: { payPeriodViews: [view] }, Forecast: { stackCreditLines: () => ({ lines, totals }) } });
  return el.innerHTML;
}
const none = { currentRepaid: { amount: null, trust: 'unavailable', reasons: [] }, currentSpent: { amount: null, trust: 'unavailable', reasons: [] } };
const partial = { ...none, currentSubtotal: { ids: ['a', 'b'], spent: fig(80), repaid: fig(0) } };

(async () => {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_PATH });
  let checks = 0;
  try {
    for (const width of [320, 390]) {
      for (const open of [false, true]) {
        const page = await browser.newPage({ viewport: { width, height: 900 }, reducedMotion: 'reduce' });
        const css = ['stack.css', 'stack-credit.css'].map(f => read('public/' + f)).join('\n');
        await page.setContent(`<!doctype html><html class="stack-view"><head><meta name="viewport" content="width=device-width"><style>${css}</style></head><body><div id="stack-root">${markup(partial)}</div></body></html>`);
        if (open) await page.evaluate(() => document.querySelector('[data-stack-credit]').classList.add('is-open'));
        const box = sel => page.$eval(sel, el => { const r = el.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, height: r.height }; });
        const title = await box('.stack-credit-title'), pair = await box('[data-stack-credit-total]'), note = await box('[data-stack-credit-subtotal]');
        const label = `${width}px ${open ? 'expanded' : 'collapsed'}`;
        assert.ok(note.top >= pair.bottom - 0.5, label + ': the note starts at or below the bottom of the pair', JSON.stringify({ pair, note }));
        assert.ok(note.left <= title.left + 1, label + ': the note starts at the left edge, under the head, not in the pair column', JSON.stringify({ title, note }));
        assert.ok(note.right <= width, label + ': the note stays inside the card (wraps, no overflow)');
        const noteText = await page.$eval('[data-stack-credit-subtotal]', el => el.innerText);
        // The note's words lost their colon; it now sits in the card list, so the closed head itself has to say "Subtotal"
        // (stack-credit.js cardHtml lists the individual cards only in the expanded list).
        const pairText = await page.$eval('[data-stack-credit-total]', el => el.innerText);
        assert.match(pairText, /^\$0 \/ \$80\s+Subtotal$/, label + ': the pair is marked as a subtotal, open or closed');
        assert.equal(await page.$eval('.stack-credit-exp', el => el.getBoundingClientRect().height > 0), open, label + ': the note shows with the open list');
        assert.equal(noteText, 'Subtotal for Invented Card A, Invented Card B with a rather long wrapping name');
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), true, label + ': no horizontal overflow');
        checks += 6;
        console.log('  PASS  ' + label);
        await page.close();
      }
    }
    // Control: the complete head and the empty head keep their existing layout (no partial class, no note).
    for (const [name, totals] of [['complete', { currentRepaid: fig(0), currentSpent: fig(80) }], ['empty', none]]) {
      const html = markup(totals);
      assert.equal(/is-partial|data-stack-credit-subtotal/.test(html), false, name + ' head has no partial layout or note');
      checks++; console.log('  PASS  ' + name + ' head unchanged');
    }
  } finally { await browser.close(); }
  console.log('\nPASS Stack Credit partial head layout (' + checks + ')');
})().catch(error => { console.error(error); process.exit(1); });
