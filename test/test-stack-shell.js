'use strict';
/* B1, the Stack Wallet page shell: the static and mount guarantees, checked in CI without a browser.
 * (test/browser-stack-shell.js is the real-browser proof: chips print published values only.)
 *
 *   1. By default (B7), and with ?view=stack or any other view, stack-shell.js defines window.StackBlocks, registers
 *      every block name, registers exactly one App render hook, and adds the Stack stylesheets.
 *   2. Every rule in public/stack.css and the four block stylesheets is scoped to html.stack-view.
 *   3. index.html loads the shell and then the four block files, after every other script.
 *   4. L-001: the shell prints money only from stackSummary.surplus.amount; it does no arithmetic on a figure.
 *      One exception, held word for word: what is left of a card head's two amounts (StackBlocks.leftOf).
 *   5. StackBlocks.money, the page's one money format: whole dollars, half away from zero; cents only on a transaction
 *      line; no block formats money itself.
 * `node test/test-stack-shell.js`
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const read = rel => fs.readFileSync(path.join(root, rel), 'utf8');
let checks = 0;
const ok = (cond, label, detail = '') => { assert.ok(cond, label + (detail ? ' — ' + detail : '')); checks++; console.log('  PASS  ' + label); };
const BLOCKS = ['waterfall', 'cards', 'credit', 'sheet'];

function sandbox(search) {
  const touched = [];
  const hooks = [];
  const ctx = { console, URLSearchParams, Intl, Map, Number, String, Object, Array, JSON,
    location: { search }, document: {
      documentElement: { classList: { add: c => touched.push('class:' + c) } },
      head: { appendChild: el => touched.push('link:' + el.href) },
      createElement: () => ({ addEventListener: () => {} }), querySelector: () => null, getElementById: () => null, body: null,
    },
    App: { register: fn => hooks.push(fn) } };
  ctx.window = ctx;
  vm.createContext(ctx);
  vm.runInContext(read('public/stack-shell.js'), ctx);
  for (const name of BLOCKS) vm.runInContext(read(`public/stack-${name}.js`), ctx);
  return { ctx, touched, hooks };
}

console.log('1. the default: no view, ?view=stack, or any other view');
for (const search of ['', '?view=stack', '?view=other', '?a=1']) {
  const { ctx, touched, hooks } = sandbox(search);
  if (search === '') {
    ok(typeof ctx.window.StackBlocks.register === 'function', 'window.StackBlocks is defined for the block files');
    ok(ctx.window.StackBlocks.names().join() === BLOCKS.join(), 'each block registers its own block name', ctx.window.StackBlocks.names().join());
  }
  ok(hooks.length === 1, `${search || '(no query)'}: exactly one App render hook is registered`);
  ok(touched.join() === ['class:stack-view', 'link:/budget-stack-fonts.css', 'link:/stack.css',
    ...BLOCKS.map(n => `link:/stack-${n}.css`)].join(),
  `${search || '(no query)'}: the page is marked and the font, shell and four block stylesheets are added, nothing more`, touched.join());
}

console.log('3. the stylesheet is scoped');
{
  const css = ['stack', ...BLOCKS.map(n => 'stack-' + n)].map(f => read(`public/${f}.css`)).join('\n')
    .replace(/\/\*[\s\S]*?\*\//g, '');
  const selectors = [];
  const walk = text => {
    let depth = 0, start = 0;
    for (let i = 0; i < text.length; i++) {
      if (text[i] === '{') {
        const head = text.slice(start, i).trim();
        if (depth === 0 && head.startsWith('@media')) { const end = matching(text, i); walk(text.slice(i + 1, end)); i = end; start = i + 1; continue; }
        // An animation's name is no selector; ours start with "stack-".
        if (depth === 0 && !/^@keyframes stack-/.test(head)) selectors.push(...head.split(',').map(s => s.trim()));
        depth++;
      } else if (text[i] === '}') { depth--; if (depth === 0) start = i + 1; }
    }
  };
  const matching = (text, open) => { let d = 0; for (let i = open; i < text.length; i++) { if (text[i] === '{') d++; else if (text[i] === '}' && --d === 0) return i; } return text.length; };
  walk(css);
  const loose = selectors.filter(s => s && !s.startsWith('html.stack-view'));
  ok(selectors.length > 20 && loose.length === 0, `all ${selectors.length} selectors in the shell and block stylesheets start with html.stack-view`, loose.join(' | '));
}

console.log('4. index.html');
{
  const html = read('public/index.html');
  const scripts = [...html.matchAll(/<script src="([^"]+)"><\/script>/g)].map(m => m[1]);
  const want = ['/stack-shell.js', ...BLOCKS.map(n => `/stack-${n}.js`)];
  ok(JSON.stringify(scripts.slice(-5)) === JSON.stringify(want), 'the shell and then the four block files load last', scripts.slice(-5).join(' '));
  ok(!/stack\.css|budget-stack-fonts/.test(html), 'index.html links no Stack stylesheet (the shell adds them only under the flag)');
}

console.log('5. L-001: no arithmetic on money in the shell');
{
  const whole = read('public/stack-shell.js').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  // The one exception (owner, Dale, 2026-12-30): what is left of a card head's two amounts, on a tap. Its whole text is held here,
  // with the one line that prints it; any other arithmetic, in it or beside it, is still found below.
  const LEFT = `    leftOf({ part, whole, still, word = 'left', over = false }) {
      const known = value => typeof value === 'number' && Number.isFinite(value);
      if (!known(part) || !known(whole) || (still !== undefined && !known(still))) return null;
      const cents = still !== undefined ? Math.round(still * 100) : Math.round(whole * 100) - Math.round(part * 100);
      return over && cents < 0 ? { amount: -cents / 100, word: 'over' } : { amount: Math.max(0, cents) / 100, word };
    },
`, PRINTS = "      const printed = left ? StackBlocks.pairMoney(left.amount, 0) : '\\u2014';\n";
  ok(whole.split(LEFT).length === 2 && whole.split(PRINTS).length === 2, 'the one difference of money is StackBlocks.leftOf, as written here, printed in one place');
  const src = whole.replace(LEFT, '').replace(PRINTS, '');
  const lines = src.split('\n').filter(line => /\.amount\b/.test(line));
  // Tech lead ruling, 2026-12-22: the chip may also read Forecast's own estimated Surplus while the main one is blank. Exactly these three
  // lines read a figure: the published Surplus, whether the estimate stands in for it, and which of the two the chip prints.
  ok(lines.length === 3 && /s && typeof s\.amount === 'number' && Number\.isFinite\(s\.amount\) \? s\.amount : null/.test(lines[0])
    && lines[1].trim() === '&& published?.amount === null && Number.isFinite(published.planningEstimate?.amount);'
    && lines[2].trim() === 'const amount = estimate ? surplus.amount : surplusOf(view);'
    && src.includes('const surplus = estimate ? published.planningEstimate : published;')
    && src.includes('published = view.stackSummary?.surplus;') && (src.match(/planningEstimate/g) || []).length === 2,
  'the only figures read are stackSummary.surplus.amount and, when that is blank, its planningEstimate.amount, passed through as published', String(lines.length));
  // An operator applied to a figure: a +, -, * or / with whitespace or a bracket before it (so an attribute name such as
  // data-stack-chip-amount is not one), next to amount, view.<field> or v.<field>.
  ok(!/\.reduce\(|Math\.(round|abs|floor|ceil)\(|[\s)][+\-*/]\s*(amount\b|view\.|v\.)|\b(amount|view\.\w+|v\.\w+)\s*[+\-*/]\s/.test(src),
    'no sum, rounding or arithmetic on a figure');
}

console.log('6. the period chip and the chip strip follow the design (owner, Dale, 2026-11-20: "Follow the design")');
{
  const src = read('public/stack-shell.js').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  ok(/'This pay period'/.test(src) && /'Last pay period'/.test(src) && /'Past'/.test(src) && !/Projected/.test(src),
    'the period chip uses the design\'s three labels and never prints "Projected"');
  const css = read('public/stack.css').replace(/\/\*[\s\S]*?\*\//g, '');
  const chipRules = css.match(/[^{}]*stack-chip[^{}]*\{[^}]*\}/g) || [];
  ok(chipRules.length > 0 && chipRules.every(r => !/dashed|dotted/.test(r)) && !/is-projected/.test(css + src),
    'no chip is drawn with a dashed or dotted outline (owner, Dale, 2026-11-20 walk)');
  ok(/html\.stack-view \.stack-root \.stack-chip \{[^}]*background: var\(--stack-t-chip\)/.test(css)
    && /html\.stack-view \.stack-root button \{[^}]*background: none/.test(css),
    'the chip fill is scoped under .stack-root, so the page\'s button reset cannot strip it');
  ok(/\.blend-ambient[^{]*\{ display: none !important; \}/.test(css), 'the current page\'s background art is hidden on the Stack page');
}

console.log('7. phone layout rules (the browser proof is test/browser-stack-layout.js, local)');
{
  const pile = read('public/stack.css').replace(/\/\*[\s\S]*?\*\//g, '');
  ok(!/\.stack-bare \+ \.stack-bare/.test(pile), 'Credit overlaps the cards like every block in the pile (no stand-apart override)');
  const cards = read('public/stack-cards.css').replace(/\/\*[\s\S]*?\*\//g, '');
  const pad = /html\.stack-view \.sc-card\{[^}]*padding:\d+px \d+px (\d+)px/.exec(cards);
  ok(pad && Number(pad[1]) >= 38 + 16 && /\.sc-card\{[^}]*margin-top:-38px/.test(cards) && /\.sc-card\{[^}]*border-radius:38px/.test(cards),
    'each card overlaps the one above by 38px with at least 54px of bottom padding, so the next card covers only padding, never the head', pad && pad[1]);
  // Every card keeps its full foot wherever it sits, the last included (Dale, 2026-11-25: the bottom card read shorter):
  // no rule trims a card's or Credit's bottom padding by position. The heights are measured in browser-stack-last-card-full-height.
  ok(!/\.sc-card:last-of-type[^{]*\{[^}]*padding-bottom/.test(cards) && !/:last-child[^{]*\.sc-card[^{]*\{[^}]*padding-bottom/.test(cards),
    'no rule trims the last card\'s bottom padding');
  ok(/\[data-stack-block="credit"\]\.stack-slot \.stack-credit \{ padding-bottom: 56px; \}/.test(pile) && !/:not\(:last-child\) \.stack-credit/.test(pile),
    'Credit keeps 56px of bottom padding in every position, the last included');
  const wf = read('public/stack-waterfall.css').replace(/\/\*[\s\S]*?\*\//g, '');
  const slab = /\.wf-slab \{[^}]*container-type: inline-size;/.test(wf);
  const size = /\.wf-slab \.n, html\.stack-view \.stack-waterfall \.wf-slab \.wf-dash \{ font-size: min\(66px, (\d+(?:\.\d+)?)cqi\); white-space: nowrap; \}/.exec(wf);
  ok(slab && size && Number(size[1]) <= 16 && !/\.wf-slab \.n[^{]*\{[^}]*font-size: \d+px/.test(wf),
    'the surplus is sized to its slab (at most 16cqi, never a fixed px size that can spill past the edge)');
  // The narrow-phone rows: one block, below 375px only, that keeps each label on one line with a gap before its amount.
  const narrow = /@media \(max-width: (\d+(?:\.\d+)?)px\) \{([\s\S]*?)\n\}/.exec(wf);
  ok(narrow && Number(narrow[1]) < 375 && /\.lab \{ white-space: nowrap; \}/.test(narrow[2]) && /column-gap: \d+px/.test(narrow[2]),
    'the waterfall rows tighten only below 375px (labels on one line, a column gap before the amount)', narrow && narrow[1]);
}

console.log('7. The one money format: whole dollars, printed by StackBlocks.money and nothing else');
{
  const ctx = { console, URLSearchParams, Intl, Map, Number, String, Object, Array, JSON, location: { search: '' } };
  ctx.window = ctx;
  vm.createContext(ctx);
  vm.runInContext(read('public/stack-shell.js'), ctx);
  const money = ctx.StackBlocks.money;
  // Written out by hand, independent of the shell: whole dollars, half away from zero, a true minus, no sign on $0.
  const cases = [
    [0, '$0'], [-0, '$0'], [0.49, '$0'], [-0.49, '$0'], [0.5, '$1'], [-0.5, '−$1'], [1.5, '$2'], [2.5, '$3'], [-2.5, '−$3'],
    [64, '$64'], [112.4, '$112'], [888.88, '$889'], [999.5, '$1,000'], [1234.49, '$1,234'], [-12345.67, '−$12,346'],
    [3000.5, '$3,001'], [1e6, '$1,000,000'],
  ];
  const bad = cases.filter(([v, want]) => money(v) !== want).map(([v, want]) => v + ' → ' + money(v) + ', expected ' + want);
  ok(!bad.length, 'whole dollars, half away from zero ($2.50 → $3, −$2.50 → −$3, $0.49 → $0), with a true minus', bad.join('; '));
  const signed = [[865.25, '+$865'], [-120.4, '−$120'], [0, '$0'], [0.4, '$0'], [-0.4, '$0'], [0.5, '+$1'], [1000, '+$1,000']];
  const badSigned = signed.filter(([v, want]) => money(v, { signed: true }) !== want).map(([v, want]) => v + ' → ' + money(v, { signed: true }) + ', expected ' + want);
  ok(!badSigned.length, 'signed: a plus on a positive amount, never on one that prints as $0', badSigned.join('; '));
  const cents = [[12.5, '$12.50'], [150, '$150'], [-10, '−$10'], [-400, '−$400'], [22.99, '$22.99'], [0.004, '$0.00'], [-0.004, '$0.00']];
  const badCents = cents.filter(([v, want]) => money(v, { cents: true }) !== want).map(([v, want]) => v + ' → ' + money(v, { cents: true }) + ', expected ' + want);
  ok(!badCents.length, 'cents: to the cent when the amount has cents, whole when it has none', badCents.join('; '));
  const empty = [null, undefined, NaN, Infinity, -Infinity, '12', '', {}, [], true];
  ok(empty.every(v => money(v) === '' && money(v, { signed: true }) === '' && money(v, { cents: true }) === ''),
    'nothing for anything that is not a published number (never $0)');
  // One home: no block formats money itself; each prints through StackBlocks.money.
  const own = BLOCKS.filter(n => {
    const src = read(`public/stack-${n}.js`).replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    return /NumberFormat|toLocaleString|toFixed\(2\)|'currency'/.test(src) || !/StackBlocks\.money\(/.test(src);
  });
  ok(!own.length, 'every block prints money through StackBlocks.money and formats none itself', own.join(', '));
  // fixedCents (every amount to the cent, whole ones too) is a separate opt-in, off by default: it changes nothing for cents:true or the
  // default, keeps the sign and zero rules, and rejects what is not a published number.
  const fixed = [[150, '$150.00'], [80, '$80.00'], [20.5, '$20.50'], [-10, '\u2212$10.00'], [0, '$0.00'], [0.004, '$0.00'], [-0.004, '$0.00']];
  const badFixed = fixed.filter(([v, want]) => money(v, { fixedCents: true }) !== want).map(([v, want]) => v + ' \u2192 ' + money(v, { fixedCents: true }) + ', expected ' + want);
  ok(!badFixed.length, 'fixedCents: every published amount to the cent, with the same sign and zero rules', badFixed.join('; '));
  ok(money(150) === '$150' && money(150, { cents: true }) === '$150' && money(12.5, { cents: true }) === '$12.50' && money(150, { fixedCents: false }) === '$150',
    'fixedCents is off by default and leaves the default and cents:true unchanged');
  ok([null, undefined, NaN, Infinity, '12', {}, true].every(v => money(v, { fixedCents: true }) === ''), 'fixedCents prints nothing for anything that is not a published number');
  // The one permitted opt-in: only the card sheet's three-row group (public/stack-credit.js, one call) uses it.
  const optIns = BLOCKS.flatMap(n => (read(`public/stack-${n}.js`).match(/fixedCents: true/g) || []).map(() => n));
  ok(JSON.stringify(optIns) === JSON.stringify(['credit']), 'fixedCents: true is used once, by the credit sheet group, and nowhere else', optIns.join(', '));
  const cuts = BLOCKS.flatMap(n => (read(`public/stack-${n}.js`).match(/cents: true/g) || []).map(() => n));
  ok(JSON.stringify(cuts) === JSON.stringify(['waterfall', 'cards', 'cards', 'cards', 'sheet']),
    'the five named formatting points; every head and the top card print whole dollars (Dale, 2026-12-29)', cuts.join(', '));
  // Cards request cents only for Bills-account transactions and, by the tech
  // lead's ruling of 2026-12-22, the two lines that explain a Budget over its
  // category limits and the caption of a finished goal.
  const cardsSrc = read('public/stack-cards.js').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  const txMoneyFn = /function txMoney\([^)]*\)\s*\{[^}]*\}/.exec(cardsSrc);
  const accountRowFn = /function accountRow\([^)]*\)\s*\{[^}]*\}/.exec(cardsSrc);
  ok(!!txMoneyFn && /cents: true/.test(txMoneyFn[0]) && (cardsSrc.match(/txMoney\(/g) || []).length === 2
    && !!accountRowFn && /txMoney\(/.test(accountRowFn[0]),
  'in stack-cards.js, cents: true lives in txMoney (called only by accountRow) and not reused by other rows');
  const centsUses = (cardsSrc.match(/cents: true/g) || []).length;
  // The heads print whole dollars (Dale, 2026-12-29): the Budget reserve and the Bills balance as well.
  const wholeHeads = cardsSrc.includes('? money(reserveFigure) : null;') && cardsSrc.includes('var now = money(amount);');
  const overLimitCents = /function explanation\(label, amount\) \{[^}]*esc\(root\.StackBlocks\.money\(amount, \{ cents: true \}\)\)/.test(cardsSrc)
    && cardsSrc.includes("var breakdown = adjusted ? explanation('Original plan', planned) + explanation('Over category limits', extra) : '';")
    && (cardsSrc.match(/explanation\(/g) || []).length === 3;
  const finishedCents = cardsSrc.includes('var fundedText = isNum(funded) || byPlan ? root.StackBlocks.money(byPlan ? plan : funded, { cents: true }) : DASH;');
  ok(centsUses === 3 && wholeHeads && overLimitCents && finishedCents,
    'only transaction, over-limit lines and finished-goal caption use cents: true', String(centsUses));
}

console.log('8. a sheet holds the page still (the browser proof is test/browser-stack-sheet-scroll.js, local; iOS Safari bug, owner phone, 2026-11-20)');
{
  const css = read('public/stack-sheet.css').replace(/\/\*[\s\S]*?\*\//g, '');
  const js = read('public/stack-sheet.js').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  ok(/html\.stack-view\.stack-sheet-open body \{[^}]*position: fixed[^}]*top: var\(--stack-lock-top, 0\)/.test(css),
    'while a sheet is open the body is position:fixed at top:-scrollY (overflow:hidden alone does not hold the page on iOS Safari)');
  ok(/\.stack-sheet \{[^}]*max-height: 90vh; max-height: 90dvh; overflow-y: auto; overscroll-behavior: contain;[^}]*-webkit-overflow-scrolling: touch/.test(css),
    'the sheet is capped at 90dvh (90vh where dvh is unknown) and scrolls inside itself, contained, with momentum');
  ok(/lockY = window\.pageYOffset/.test(js) && /classList\.add\('stack-sheet-open'\)/.test(js) && /classList\.remove\('stack-sheet-open'\)/.test(js)
    && /window\.scrollTo\(/.test(js), 'the sheet locks on open, and unlock restores the scroll position');
  // test-stack-sheet-lifecycle.js exercises the close and redraw paths through the real scripts.
}

console.log('9. The top, decluttered, and dark always (owner, Dale, 2026-11-20)');
{
  const css = read('public/stack.css').replace(/\/\*[\s\S]*?\*\//g, '');
  ok(!/prefers-color-scheme|data-theme/.test(css) && /html\.stack-view \{\s*color-scheme: dark;/.test(css),
    'one palette: no light/dark switch in the Stack stylesheet, and the page declares color-scheme dark');
  ok(/html\.stack-view \.site-head \{ display: none !important; \}/.test(css), 'the site header bar is hidden on the Stack page');
  ok(/\.stack-root \{[^}]*padding: calc\(18px \+ env\(safe-area-inset-top, 0px\)\)/.test(css), 'the top clears the phone\'s safe area');
  const shell = read('public/stack-shell.js'), app = read('public/app.js');
  const zone = (/const AS_OF_ZONE = '([^']+)'/.exec(shell) || [])[1];
  const appZone = (/function formatCompleteRefreshTime[\s\S]*?timeZone: '([^']+)'/.exec(app) || [])[1];
  ok(zone && zone === appZone, '"as of" uses the household\'s zone, the same as the previous page\'s refresh time', zone + ' / ' + appZone);
  ok(/document\.querySelector\('\[data-manual-refresh\]'\)/.test(shell) && !/fetch\(/.test(shell),
    'the refresh icon presses the page\'s one refresh control; the shell fetches nothing itself');
}

// Tech lead ruling, 2026-12-22 (section 5): the chip and the large figure print one Surplus, whichever of the two Forecast published.
async function chipReadsTheLargeFigure() {
  console.log('10. the period chip prints the same Surplus as the large figure');
  const Forecast = require('../public/forecast');
  const { loadStackPage } = require('./lib/budget-page-harness');
  const data = require('../scripts/live-plan').fromObservation(require('./fixtures/card-coverage-aggregate-world').world([])).data;
  // Invented figures, handed to the page as Forecast's own publication.
  for (const [label, surplus, want] of [
    ['a published Surplus', { amount: 845.25 }, '+$845'],
    ['a blank Surplus with an estimate', { amount: null, planningEstimate: { amount: 612.4, credit: 0, savings: 0 } }, '+$612'],
    ['a blank Surplus with an estimate below zero', { amount: null, planningEstimate: { amount: -34, credit: 0, savings: 0 } }, '\u2212$34'],
    ['a blank Surplus with no estimate', { amount: null }, '\u2014'],
  ]) {
    const page = await loadStackPage({ data, Forecast: { ...Forecast, recommend(...args) {
      const result = Forecast.recommend(...args), view = result.payPeriodViews.find(row => row.role === 'active');
      view.stackSummary = { ...view.stackSummary, surplus: { ...view.stackSummary.surplus, ...surplus } };
      return result;
    } } });
    const current = page.context()?.recommendation.payPeriodViews.find(row => row.role === 'active');
    const timeline = page.document.__root.querySelector('[data-stack-block="timeline"]').innerHTML;
    const chip = timeline.split('<button').find(part => part.includes(`data-stack-period="${current?.start}"`)) || '';
    const printed = html => html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
    const chipText = printed((/<span[^>]*data-stack-chip-amount[^>]*>[^<]*<\/span>/.exec(chip) || [''])[0]);
    const large = printed((/data-row="surplus"><div class="sl">[\s\S]*?<\/div>([\s\S]*?)<\/div>/.exec(page.blockHtml('waterfall')) || [])[1] || '');
    ok(page.status() === 'rendered' && chipText === want && large === want, `${label}: both print ${want}`, JSON.stringify([page.status(), chipText, large]));
  }
}

chipReadsTheLargeFigure().then(() => console.log(`\nPASS Stack shell static checks (${checks})`))
  .catch(error => { console.error(error); process.exitCode = 1; });
