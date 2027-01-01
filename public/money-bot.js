/* The chat with Money: a small green triangle in the corner that opens into a writing bar (design: the walkable trial Dale
 * approved, 2026-12-29). server.js sends the page this file only while the chat is set up there (scripts/money-bridge.js);
 * without its mark in the head this file does nothing.
 *
 * It stands beside the Budget page, never in it: its own elements at the end of <body>, its own stylesheet, and a listener
 * that takes a tap on the page only while the bar is open. It draws no figure of the page and changes none.
 *
 *   Quick answers   A question about a figure on the page is answered here at once, from what Forecast published for the pay
 *                   period on screen: printed as published, never added up or worked out. Every word of the question has to
 *                   be understood; one word more and the message goes to Money.
 *   Money           Everything else is posted to this server, which hands it on. The page asks for the answer every few
 *                   seconds while one is awaited, rarely otherwise, and never while hidden.
 *
 * Every text is set as text (textContent): no markup, no links. This device keeps a name, a corner, two switches and the
 * number of the last answer seen and IDs whose refresh finished; never a message or a figure. */
(function () {
'use strict';

/* ---------------------------------------------------------------- quick answers (no page access, so a test can run it) */
const Quick = (() => {
  const words = text => String(text).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/['\u2019`\u00b4]/g, '')
    .replace(/[^a-z0-9]+/g, ' ').trim().split(' ').filter(Boolean);
  const set = text => new Set(text.split(' '));
  const PERIOD = /\b(?:(?:in |for )?this (?:pay )?period|right now|so far|at the moment|please)\b/g;
  const LEFT = set('how much is are there do does we i have has got still left remaining whats what the a in on for of our to spend can money budget');
  const SPENT = set('how much did do we i you have has what whats was is the a in on at for of our spent spend spending');
  const PAID = set('is are was has have did do we the been paid pay for our yet already bill');
  // "We paid hydro" and "hydro paid" tell Money something; only a question is answered here.
  const ASKS_PAID = /^(?:is|was|has|have|did|are) (?!paid\b|pay\b)/;
  const SURPLUS = set('what whats is the our how much surplus now');
  const HERE = set('here it this that these those them');
  const same = (a, b) => a === b || a + 's' === b || a === b + 's';
  const within = (some, all) => some.every(a => all.some(b => same(a, b)));
  const isNum = v => typeof v === 'number' && Number.isFinite(v);
  const cents = v => Math.round(v * 100);

  // The one thing the leftover words name, or null: its whole name, else a part of a name that only one thing has.
  function named(rest, things) {
    if (!rest.length) return null;
    const groups = new Map();
    for (const thing of things) groups.set(thing.group, [...(groups.get(thing.group) || []), thing]);
    const list = [...groups.values()], tokens = g => words(g[0].name);
    const whole = list.filter(g => within(rest, tokens(g)) && within(tokens(g), rest));
    if (whole.length) return whole.length === 1 ? whole[0] : null;
    const part = rest.some(w => w.length > 3) ? list.filter(g => within(rest, tokens(g))) : [];
    return part.length === 1 ? part[0] : null;
  }

  // What the page shows for the pay period on screen, as Forecast published it. Null when that is not a current reading:
  // another period, a saved close, a plan without a reading.
  function reading({ ctx, savedClose, stale }) {
    const view = !savedClose && ctx && ctx.recommendation && Array.isArray(ctx.recommendation.payPeriodViews)
      ? ctx.recommendation.payPeriodViews.find(v => v && v.start === ctx.selectedPeriodKey) : null;
    if (!view || view.role !== 'active' || view.capturedClose || view.lookback) return null;
    const list = (view.stackSummary && view.stackSummary.budgetRows) || view.householdBudget;
    const rows = (Array.isArray(list) ? list : []).filter(row => row && row.id != null && row.label && !row.informational);
    const overlay = ctx.data && ctx.data.liveOverlay;
    return { view, rows, asOf: stale || !overlay || overlay.applied !== true || overlay.retainedRefresh ? ctx.data.meta.asOf : null };
  }
  const known = row => isNum(row.spent) && !row.withheldReason && row.projected !== true && !/subtotal/i.test(row.label);
  const DAY = new Intl.DateTimeFormat('en-CA', { month: 'short', day: 'numeric', timeZone: 'UTC' });
  const day = iso => (/^\d{4}-\d{2}-\d{2}$/.test(iso || '') ? DAY.format(new Date(iso + 'T12:00:00Z')) : null);

  /* text: what was typed. picks: [{ kind, ref, name }], what is pointed at. money: the page's money format.
   * billName: the page's printed bill name. when: the date line the page prints for a bill, or ''.
   * Returns the answer, or null: the message is for Money. */
  function answerTo(text, { ctx, savedClose = false, stale = false, picks = [], money, billName = x => x, when = () => '' }) {
    if (String(text).length > 120) return null;
    const now = reading({ ctx, savedClose, stale });
    if (!now) return null;
    const { view, rows } = now, print = v => money(v, { cents: true });
    const asked = words(words(text).join(' ').replace(PERIOD, ' '));
    const has = (...list) => list.some(w => asked.includes(w));
    const rest = allowed => asked.filter(w => !allowed.has(w));
    // "here", "it", "these": what is pointed at. Without such a word the question has to name nothing either.
    const pointed = (left, kind) => (left.every(w => HERE.has(w)) && picks.length && picks.every(p => p.kind === kind) ? picks : null);
    const say = lines => (lines.length && lines.every(Boolean)
      ? (now.asOf ? 'As of ' + (day(now.asOf) || now.asOf) + ': ' : '') + lines.join('\n') : null);
    const rowOf = pick => rows.find(row => pick.ref === 'budget:' + row.id);
    const rowThings = rows.map(row => ({ group: row.id, name: row.label, row }));

    if (has('surplus')) {
      const amount = view.stackSummary && view.stackSummary.surplus && view.stackSummary.surplus.amount;
      return !rest(SURPLUS).length && isNum(amount) ? say(['The surplus for this pay period is ' + print(amount) + '.']) : null;
    }

    if (has('left', 'remaining') || /\b(?:can|do) (?:we|i) still spend\b|\bstill have\b/.test(asked.join(' '))) {
      const leftOf = row => {
        if (!row || !known(row) || !isNum(row.planned)) return null;
        // A check only, never printed. Forecast's "remaining" can hold back more than the page shows for the row (unsorted
        // spending, say): then the two printed figures are the answer, and what would be left is not worked out here.
        const agrees = (figure, apart) => isNum(figure) && cents(figure) === apart, apart = cents(row.planned) - cents(row.spent);
        return row.overspend > 0 && agrees(row.overspend, -apart) ? row.label + ' is ' + print(row.overspend) + ' over its ' + print(row.planned) + '.'
          : agrees(row.remaining, apart) ? row.label + ' has ' + print(row.remaining) + ' left of ' + print(row.planned) + '.'
            : row.label + ': ' + print(row.spent) + ' of ' + print(row.planned) + ' is spent.';
      };
      const over = rest(LEFT), here = pointed(over, 'budget row');
      if (here) return say(here.map(pick => leftOf(rowOf(pick))));
      const found = named(over, rowThings);
      return found ? say([leftOf(found[0].row)]) : null;
    }

    if (has('spent', 'spend', 'spending')) {
      const spentOn = row => (row && known(row) ? print(row.spent) + ' spent on ' + row.label + (isNum(row.planned) ? ', of ' + print(row.planned) : '') + '.' : null);
      // The purchases Forecast counted, the ones each row's sheet lists. One row that cannot be listed whole makes the list of a shop unsure.
      const listed = rows.every(row => known(row) && (row.reconMatchesSpent === true || row.spent === 0));
      const buys = !listed ? [] : rows.flatMap(row => (Array.isArray(row.recon) ? row.recon : [])
        .filter(r => r && isNum(r.amount) && !(r.pendingPostedDuplicate === true && r.pending === true && r.pendingAmountEstimated !== true))
        .map(r => ({ name: String(r.displayedPayee || r.originalMerchant || '').trim(), row: row.label, date: r.date, amount: r.amount })))
        .filter(buy => buy.name).map(buy => ({ ...buy, group: words(buy.name).join(' ') })).filter(buy => buy.group);
      // Each purchase with its own amount: what several come to is not published, so it is not said.
      const spentAt = found => {
        if (found.length > 8 || !found.every(buy => day(buy.date))) return null;
        const line = buy => day(buy.date) + ', ' + print(buy.amount) + ' in ' + buy.row;
        return found.length === 1 ? 'One purchase at ' + found[0].name + ' in the budget: ' + line(found[0]) + '.'
          : found.length + ' purchases at ' + found[0].name + ' in the budget:\n'
            + [...found].sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0)).map(line).join('\n');
      };
      const over = rest(SPENT), rowsHere = pointed(over, 'budget row'), buysHere = pointed(over, 'purchase');
      if (rowsHere) return say(rowsHere.map(pick => spentOn(rowOf(pick))));
      if (buysHere) {
        const names = [...new Set(buysHere.map(pick => words(pick.name).join(' ')))];
        const found = names.length === 1 ? buys.filter(buy => buy.group === names[0]) : [];
        return found.length ? say([spentAt(found)]) : null;
      }
      const row = has('at') ? null : named(over, rowThings), shop = named(over, buys);
      // One shop's whole name can be a word of another's ("Cafe", "Cafe Luna"): which one is meant is for Money to ask.
      const many = new Set(buys.filter(buy => within(over, words(buy.name))).map(buy => buy.group)).size > 1;
      return row && (shop || many) && !(within(words(row[0].name), over)) ? null : many && !row ? null
        : row ? say([spentOn(row[0].row)]) : shop ? say([spentAt(shop)]) : null;
    }

    if (has('paid', 'pay')) {
      if (!/\?\s*$/.test(text) && !ASKS_PAID.test(asked.join(' '))) return null;
      const bills = (Array.isArray(view.bills) ? view.bills : []).filter(b => b && b.label && b.id != null
        && (b.stackBillPart === 'other' || b.stackBillPart === 'mortgage'));
      const state = bill => {
        const evidence = bill.stackBillPaymentEvidence, name = billName(bill.label), line = when(bill);
        const amount = isNum(bill.stackBillAmount) ? ', ' + print(bill.stackBillAmount) + ',' : '';
        if (evidence === 'pending-tied') return null; // the page marks it as on its way
        if (bill.stackBillPaid === true) return 'Yes, ' + name + amount + ' is paid' + (/^Paid /.test(line) ? ' (' + line.slice(5) + ')' : '') + '.';
        // Part paid, a different amount, a payment still on its way: more than a yes or a no.
        if (bill.stackBillPaid !== false || bill.partlyPaidRemainder === true || evidence !== 'none') return null;
        return 'Not yet. ' + name + amount + ' is not marked paid' + (/^Due /.test(line) ? ', due ' + line.slice(4) : '') + '.';
      };
      const over = rest(PAID), here = pointed(over, 'bill') || pointed(over, 'mortgage');
      const found = here ? here.map(pick => bills.find(b => pick.ref === (b.stackBillPart === 'mortgage' ? 'mortgage:' : 'bill:') + b.id + '@' + b.date))
        : (named(over, bills.map(bill => ({ group: bill.id, name: billName(bill.label), bill }))) || []).map(thing => thing.bill);
      return found.length && found.every(Boolean) ? say(found.map(state)) : null;
    }
    return null;
  }
  return { answer: answerTo };
})();
if (typeof module !== 'undefined' && module.exports) { module.exports = Quick; return; }
if (typeof document === 'undefined' || !document.querySelector('meta[name="atlas-money"][content="on"]')) return;

/* ---------------------------------------------------------------- the page's half: everything below runs only when the chat is set up */
const root = document.documentElement;
const h = (tag, props, ...kids) => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === 'on') e.addEventListener('click', v); else e.setAttribute(k, v === true ? '' : v);
  }
  e.append(...kids.flat().filter(x => x != null && x !== false && x !== ''));
  return e;
};
const s = (tag, props, ...kids) => {
  const e = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(props || {})) e.setAttribute(k, v);
  e.append(...kids);
  return e;
};
const stroke = width => ({ fill: 'none', stroke: 'currentColor', 'stroke-width': width, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' });
const cross = () => s('svg', { viewBox: '0 0 14 14', 'aria-hidden': 'true' }, s('path', { d: 'M3 3l8 8M11 3l-8 8', ...stroke(1.8) }));
const fine = matchMedia('(hover: hover) and (pointer: fine)'), calm = matchMedia('(prefers-reduced-motion: reduce)');
const PEOPLE = { dale: 'Dale', amanda: 'Amanda' };

/* what this device remembers: settings only, one key */
const KEY = 'atlas.money.v1';
const mine = { name: 'Money', side: 'right', anim: null, who: 'dale', seen: '', refreshedYes: [] };
let savedSettings = false;
const messageId = id => typeof id === 'string' && /^msg-[0-9a-f]{32}$/.test(id);
try {
  const stored = localStorage.getItem(KEY), kept = JSON.parse(stored) || {};
  savedSettings = !!stored;
  if (typeof kept.name === 'string' && kept.name.trim()) mine.name = kept.name.trim().slice(0, 12);
  if (kept.side === 'left') mine.side = 'left';
  if (typeof kept.anim === 'boolean') mine.anim = kept.anim;
  if (Object.hasOwn(PEOPLE, kept.who)) mine.who = kept.who;
  if (messageId(kept.seen)) mine.seen = kept.seen;
  if (Array.isArray(kept.refreshedYes)) mine.refreshedYes = kept.refreshedYes.filter(messageId).slice(-120);
} catch { /* blocked or unreadable: the defaults */ }
const keep = () => {
  const { name, side, anim, who, seen, refreshedYes } = mine;
  try { localStorage.setItem(KEY, JSON.stringify({ name, side, anim, who, seen, ...(refreshedYes.length ? { refreshedYes } : {}) })); return true; }
  catch { return false; /* this visit only */ }
};
const moving = () => mine.anim ?? !calm.matches;

/* the elements */
const el = {};
el.perch = h('span', { id: 'money-perch' });
el.handle = h('button', { id: 'money-handle', type: 'button', hidden: true });
el.log = h('ul', { id: 'money-log', hidden: true, tabindex: '0' });
el.picks = h('div', { id: 'money-picks', role: 'group', 'aria-label': 'Selected', hidden: true });
el.hints = h('div', { id: 'money-hints', class: 'money-quick', role: 'group', 'aria-label': 'Suggestions', hidden: true });
el.whoMark = h('span');
el.who = h('button', { id: 'money-who', type: 'button' }, el.whoMark);
el.msg = h('textarea', { id: 'money-msg', rows: '1', autocomplete: 'off', autocapitalize: 'sentences', enterkeyhint: 'send' });
el.long = h('p', { id: 'money-long', role: 'status', hidden: true });
el.gear = h('button', { id: 'money-gear', class: 'money-rb', type: 'button', 'aria-label': 'Settings' }, h('span', {},
  s('svg', { viewBox: '0 0 18 18', 'aria-hidden': 'true', ...stroke(1.8) }, s('path', { d: 'M2 5h6M13 5h3M2 13h3M10 13h6' }),
    s('circle', { cx: '10.5', cy: '5', r: '2.3' }), s('circle', { cx: '7.5', cy: '13', r: '2.3' }))));
el.send = h('button', { id: 'money-send', class: 'money-rb', type: 'submit', 'aria-label': 'Send' }, h('span', {},
  s('svg', { viewBox: '0 0 20 20', 'aria-hidden': 'true', ...stroke(2.4) }, s('path', { d: 'M10 16V4M5 9l5-5 5 5' }))));
el.bar = h('form', { id: 'money-bar' }, el.who, el.msg, el.gear, el.send);
el.comp = h('section', { id: 'money-comp', hidden: true }, el.handle, el.log, el.picks, el.hints, el.long, el.bar);
const INK = '#0f2417', GREEN = '#22d45c';
el.eyes = s('g', { class: 'money-eyes', fill: INK }, s('ellipse', { cx: '39', cy: '60', rx: '4.6', ry: '8.6' }), s('ellipse', { cx: '61', cy: '60', rx: '4.6', ry: '8.6' }));
el.bot = h('button', { id: 'money-bot', type: 'button', 'data-mood': 'idle' }, h('span', { id: 'money-kid' },
  s('svg', { viewBox: '0 0 100 100', 'aria-hidden': 'true' },
    s('g', { class: 'money-zz', ...stroke(4), stroke: '#f4f3ef' }, s('path', { d: 'M80 8h11l-11 12h11' }), s('path', { d: 'M91-9h8l-8 9h8' })),
    s('g', { class: 'money-roll' }, s('g', { class: 'money-bod' },
      s('path', { d: 'M50 25Q67 46 79 73Q50 77 21 73Q33 46 50 25Z', fill: GREEN, stroke: GREEN, 'stroke-width': '28', 'stroke-linejoin': 'round' }),
      el.eyes, s('g', { ...stroke(4.5), stroke: INK }, s('path', { class: 'money-shut', d: 'M33 62q6 4 12 0M55 62q6 4 12 0' }),
        s('path', { class: 'money-joy', d: 'M33 62q6-9 12 0M55 62q6-9 12 0' })))))), h('span', { class: 'money-dot' }));
el.stage = h('div', { id: 'money-stage' }, el.perch, el.comp, el.bot);
el.live = h('div', { id: 'money-live', role: 'status', 'aria-live': 'polite' });

/* state: chat holds { who, text, picks, remote, state, nonce, id, since, node }, a message of ours also line (Money's line a
 * tapped Yes or No answers) going (this page is delivering it),
 * known (the server's own last word on it) and unsure (from which question to the server on its list decides), a line of Money's also to (the message it answers) and past (the server
 * no longer has it) */
const ui = { comp: false, box: false, used: false, answering: 0, set: false, unseen: false, signedOut: false, claimOpen: false };
let chat = [], picks = [];
const WAIT_MS = 5 * 60 * 1000;
// James stands in for Money: by on a message of ours says he has it, on an answer that it is his. The server ends his waiting itself
// (scripts/money-bridge.js); this is only for a page that cannot reach it.
const JAMES_MS = 65 * 60 * 1000;
const limitOf = m => (m.by === 'james' ? JAMES_MS : WAIT_MS);
const withJames = () => chat.some(m => m.by === 'james' && open(m) && !m.overdue && Date.now() - m.since < JAMES_MS);
const open = m => m.remote && ['sending', 'sent', 'held'].includes(m.state);
const waiting = () => chat.some(m => (open(m) || m.remote && m.state === 'maybe') && !m.overdue && Date.now() - m.since < limitOf(m));
// The yes or no Money has not answered yet: what is written after it waits on the server (state 'held') until it has.
const JAMES = 'James';
const LATE_MS = 90 * 1000;
const late = () => chat.findLast((m, i) => !m.claimPending && m.remote && m.decides && ['sent', 'maybe'].includes(m.state) && (m.by === 'james' ? m.overdue : Date.now() - m.since >= LATE_MS)
  && !chat.slice(i + 1).some(x => x.remote && x.who !== 'money' && !x.line && SAYS.test(x.text))); // not once something else was typed to it
const busy = () => ui.answering > 0 || waiting();

/* ---------------------------------------------------------------- what can be pointed at: what the page shows, read from the page */
const TAPS = '.stack-sheet-tx > li, .sc-acct, #stack-root [data-stack-sheet], #stack-root .wf-card, #stack-root .wf-line:not(:has(> .wf-toggle)), #stack-root .wf-line > .wf-toggle, #stack-root .wf-slab, '
  + '#stack-root [data-stack-card] > summary, #stack-root .stack-credit-head';
const KIND = { budget: 'budget row', bill: 'bill', mortgage: 'mortgage', savings: 'savings goal', card: 'credit card' };
// The printed text of an element, without its decoration (aria-hidden marks and drawings).
function printed(node) {
  if (!node) return '';
  const read = n => (n.nodeType === 3 ? n.data : n.nodeType !== 1 || n.getAttribute('aria-hidden') === 'true' || n.tagName === 'svg' ? '' : [...n.childNodes].map(read).join(''));
  return read(node).replace(/\s+/g, ' ').trim();
}
// { key, kind, ref, name, date, amount, row } of one element, or null. Only a purchase, a bill and a budget row carry their printed
// amount: a goal, a card and a line of the summary go by name alone, since their figures can be an account's balance.
function thing(node) {
  if (!node) return null;
  const at = sel => printed(node.querySelector(sel)), out = {};
  const put = (kind, fields) => { out.kind = kind; for (const [k, v] of Object.entries(fields)) if (v) out[k] = v.length > 80 ? v.slice(0, 79) + '\u2026' : v; };
  const ref = node.getAttribute('data-stack-sheet');
  if (node.matches('.stack-sheet-tx > li')) {
    const sheet = node.closest('.stack-sheet'), kind = sheet && sheet.getAttribute('data-kind');
    put('purchase', { name: at('.stack-sheet-txl'), date: at('.stack-sheet-txd'), amount: at('.stack-sheet-txa'), row: printed(sheet && sheet.querySelector('h3')) });
    if (kind === 'card' && out.row) out.row = out.row.slice(0, 74) + ' card';
  } else if (node.matches('.sc-acct')) put('purchase', { name: at('.sc-n'), date: at('.sc-d'), amount: at('.sc-a') });
  else if (ref) {
    const kind = KIND[ref.slice(0, ref.indexOf(':'))];
    if (!kind) return null;
    put(kind, { name: at('.sc-n') || at('.stack-credit-top') || at('.lab') || at('.wf-name b'),
      date: kind === 'bill' ? at('.sc-when') : '', amount: kind === 'bill' || kind === 'budget row' ? at('.sc-a') : '' });
    if (/^[a-z]+:[\w@:.-]{1,100}$/.test(ref)) out.ref = ref;
  } else if (node.matches('summary, .stack-credit-head')) put('card', { name: at('.sc-t') || at('.stack-credit-title') });
  // A line that opens into its cards is its own head: never the name of one of them.
  else put('line', { name: node.matches('.wf-card') ? at('.wf-name b') || at('.wf-name') : at('.lab') || at('.sl') });
  if (!out.name) return null;
  const twins = out.kind === 'purchase' ? [...node.parentNode.children].filter(n => n === node || n.textContent === node.textContent).indexOf(node) : 0;
  out.key = [out.kind, out.ref || '', out.name, out.date || '', out.amount || '', out.row || '', twins].join('|');
  return out;
}
const tapOf = target => (target instanceof Element ? target.closest(TAPS) : null);
const sheetOpen = () => document.querySelector('.stack-sheet');
const isPicked = key => picks.some(p => p.key === key);
function mark() {
  document.querySelectorAll('.money-picked').forEach(e => { if (!ui.comp) e.classList.remove('money-picked'); });
  if (ui.comp) document.querySelectorAll(TAPS).forEach(e => { const t = thing(e); e.classList.toggle('money-picked', !!t && isPicked(t.key)); });
  // While the bar is open it is part of what can be used beside an open sheet.
  sheetOpen()?.setAttribute('aria-modal', String(!ui.comp));
}

/* ---------------------------------------------------------------- the bar and the box above it */
const EASE = 'cubic-bezier(.2,.8,.2,1)';
let folding = null, hintAt = 0;
function openComp(type) {
  if (!ui.comp) {
    folding?.cancel(); folding = null;
    ui.comp = true; atEnd = true; ui.box = chat.length > 0; root.classList.add('money-picking'); el.comp.hidden = false;
    watch.observe(document.getElementById('stack-root'), { childList: true, subtree: true });
    for (const b of still.keys()) stand(b); // whatever stood here before the bar was closed
    looking = setInterval(look, LOOK_MS);
    drawComp(true); mark(); Bot.place(); seen(); ask(true);
    if (moving()) el.comp.animate(fold(), { duration: 440, direction: 'reverse', easing: 'cubic-bezier(.8,0,.8,.2)' });
  }
  if (type || fine.matches) el.msg.focus({ preventScroll: true });
  Bot.mood();
}
// From the open bar to the spot where the figure sits.
function fold() {
  const stage = el.stage.getBoundingClientRect(), a = el.perch.getBoundingClientRect(), l = el.comp.offsetLeft, w = el.comp.offsetWidth;
  const shape = (left, width, height, o) => ({ left: left + 'px', right: 'auto', width: width + 'px', height: height + 'px', opacity: o });
  return [shape(l, w, el.comp.offsetHeight, 1), { ...shape(a.left - stage.left + 4, 52, 54, 1), offset: .92 }, shape(a.left - stage.left + 4, 52, 54, 0)];
}
function closeComp(focus = true) {
  if (!ui.comp) return;
  el.msg.blur();
  const move = moving() ? el.comp.animate(fold(), { duration: 440, easing: EASE }) : null;
  const done = () => { if (folding === move && !ui.comp) { folding = null; el.comp.hidden = true; } };
  if (move) { folding = move; move.onfinish = done; setTimeout(done, 480); } else el.comp.hidden = true;
  clearInterval(looking); ui.comp = false; ui.used = false; picks = []; watch.disconnect(); root.classList.remove('money-picking');
  document.querySelectorAll('.money-hov').forEach(e => e.classList.remove('money-hov'));
  root.style.removeProperty('--money-pad'); mark(); Bot.place(); Bot.mood(); plan();
  if (focus) el.bot.focus({ preventScroll: true });
}
// The page redraws its blocks and sheets as it likes; what is pointed at is marked again.
let redraw = 0;
const watch = new MutationObserver(() => { cancelAnimationFrame(redraw); redraw = requestAnimationFrame(() => { if (ui.comp) mark(); }); });

/* A tap that Money may act on counts only on a button that has stood still in view for STILL_MS. An answer can arrive just before the
 * finger lands and put another question's Yes in that very place: a new button, a moved one and one scrolled by anybody begin anew.
 * The time runs from the last change, counted from when the screen has shown it; how often a busy phone gets to look does not matter.
 * The press has to begin and to end on it; Enter on a focused button waits the same time. A tap that comes too early is never sent
 * later by itself, for it may have been meant for what stood there before: the button says so, and a second tap counts. */
const STILL_MS = 700, LOOK_MS = 100;
const still = new Map(); // button -> { at, since }: where it was seen last, and since when it has been shown there
let looking = 0, press = null;
// Two frames on, the one with the change in it has been drawn. A page that is held up draws none, so the time does not run either.
function stand(b, at = null) {
  const now = { at, since: Infinity }; still.set(b, now);
  if (at) requestAnimationFrame(() => requestAnimationFrame(() => { now.since = performance.now(); }));
}
function spot(b) {
  const r = b.getBoundingClientRect(), box = el.log.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2;
  if (document.hidden || !r.width || r.top < box.top - 1 || r.bottom > box.bottom + 1) return null;
  return b.contains(document.elementFromPoint(x, y)) ? { x, y } : null;
}
const sameSpot = (a, b) => !!a && !!b && Math.abs(a.x - b.x) <= 1 && Math.abs(a.y - b.y) <= 1;
function look() {
  for (const [b, was] of still) {
    if (!b.isConnected) { still.delete(b); continue; }
    const at = spot(b);
    if (!sameSpot(at, was.at)) stand(b, at);
  }
}
document.addEventListener('visibilitychange', look);
// By the time of the finger, not of the moment the page gets to it.
const steady = (b, e) => { const was = still.get(b); return !!was && Math.min(e.timeStamp, performance.now()) - was.since >= STILL_MS && sameSpot(spot(b), was.at); };
// Too early: seen on the button until its time is over. One that stands half out of sight is brought into it.
function early(b) {
  const r = b.getBoundingClientRect(), box = el.log.getBoundingClientRect(), t = performance.now();
  if (el.log.contains(b)) el.log.scrollTop += r.bottom > box.bottom ? r.bottom - box.bottom + 8 : r.top < box.top ? r.top - box.top - 8 : 0;
  look(); b.classList.add('money-early'); el.live.textContent = ''; setTimeout(() => { el.live.textContent = 'Just moved. Tap again.'; }, 40);
  const over = () => { const was = still.get(b), now = performance.now(); if (b.isConnected && now - t < 3000 && !(was && now - was.since >= STILL_MS)) return setTimeout(over, LOOK_MS); b.classList.remove('money-early'); };
  setTimeout(over, STILL_MS);
}
function carefully(b, act) {
  stand(b);
  b.addEventListener('pointerdown', e => { press = { b, ok: steady(b, e) }; });
  b.addEventListener('click', e => {
    const p = press; press = null;
    if (steady(b, e) && !(e.detail > 0 && p && (p.b !== b || !p.ok))) act(); else early(b);
  });
  return b;
}
// Only Money's fixed question, the last word of its line. "What would you like me to do?" is no yes or no.
const asksYes = m => !!m && m.who === 'money' && !m.over && /(?:^|\s)OK\?$/.test(m.text.trim());
// Money's questions that still wait for a yes or a no. A tapped answer closes the one it names. A typed yes or no
// closes a question only when it is the only one: with two open, Money asks which one is meant. Any other message closes none.
const SAYS = /^(?:y|yes|yep|yeah|yup|ok|okay|sure|no|nope|nah|do it|go ahead|please do|cancel|stop|leave it|wait|hold on|not that one|dont|don['\u2019]t)\b/i;
// What Money has or may have. The server's word counts beside this page's: a second try that got nowhere takes nothing back.
const CLOSES = new Set(['sending', 'sent', 'held', 'maybe', 'answered', 'gone']);
// The question that a typed yes or no answers: the only one open here, the last thing Money said, and in sight for STILL_MS. Not a no
// while a yes is under way, which is meant to stop that one. The server names none by itself (scripts/money-bridge.js).
const PLAIN = /^(?:y|yes|yep|yeah|yup|ok|okay|sure|do it|go ahead|please do|no|nope|nah)[\s.!]*$/i;
function meant(text) {
  if (!PLAIN.test(text)) return null;
  const open = questions(), q = open[0];
  return open.length === 1 && chat.findLast(m => m.who === 'money') === q && ui.box && performance.now() - q.drawn >= STILL_MS && !(/^n/i.test(text) && chat.some(m => m.remote && m.decides && ['sending', 'sent', 'maybe'].includes(m.state))) ? q : null;
}
function questions(upTo = chat, without = null) {
  let list = [];
  for (const m of upTo) {
    if (m === without) continue;
    if (m.who === 'money') { if (m.to && !m.over) list = list.filter(q => q.to !== m.to); if (m.to && !m.past && asksYes(m)) list.push(m); }
    else if (m.remote && (CLOSES.has(m.state) || CLOSES.has(m.known))) list = m.line ? list.filter(q => q.id !== m.line) : list.length === 1 && SAYS.test(m.text) ? [] : list;
  }
  return list;
}
// May this undelivered message still be sent? An answer only while it is the last word on a question that is as it was: nothing
// from Money about it since, and no other answer to it, whatever became of that one. A typed yes or no names no question, so
// it goes stale with anything new from Money as well.
function sameWindow(before, after) {
  const a = (before || '').split('.'), b = (after || '').split('.');
  return a.length === 3 && b.length === 3 && a[0] === b[0] && a[2] === b[2];
}
function hasRetryProof(m) {
  if (m.firstRefused) return true; // the first 429 was before admission
  const proof = m.retryMark || m.attemptMark;
  return !!proof && (m.id ? !!m.retryMark && (!seenMark || proof.split('.')[0] === seenMark.split('.')[0]) : sameWindow(proof, seenMark));
}
function canAgain(m) {
  if (m.claimPending || !hasRetryProof(m)) return false;
  if (m.state !== 'failed' && m.state !== 'busy' && m.state !== 'maybe') return false;
  const typed = !m.line && SAYS.test(m.text);
  if (!m.line && !typed) return true;
  const isAnswer = x => x.who !== 'money' && x.remote && (x.line || SAYS.test(x.text));
  // A typed yes or no, whatever became of it, can only have meant this question when it was the one open question then.
  const meantIt = x => { const were = questions(chat.slice(0, chat.indexOf(x)), m); return !x.line && isAnswer(x) && were.length === 1 && were[0].id === m.line; };
  return !chat.slice(chat.indexOf(m) + 1).some(x => (typed ? x.to || isAnswer(x) : x.line === m.line && x.state !== 'changed' || meantIt(x)))
    && (typed || questions(chat, m).some(q => q.id === m.line));
}
function suggestions() {
  if (busy() || questions().length) return [];
  const kinds = new Set(ui.used ? [] : picks.map(p => p.kind));
  if (kinds.size !== 1) return [];
  return { 'budget row': ['How much is left?', 'What did we spend here?'], bill: ['Is it paid?'], mortgage: ['Is it paid?'],
    purchase: [picks.length > 1 ? 'They were presents' : 'It was a present', 'We are returning this', 'What was this?'] }[[...kinds][0]] || [];
}
function hint() {
  const tap = fine.matches ? 'Click' : 'Tap', n = mine.name;
  const list = picks.length && !ui.used ? ['Tell ' + n + ' about ' + (picks.length > 1 ? 'them' : 'it'), fine.matches ? 'Hold Ctrl to pick more' : 'Hold to pick more',
    ...(picks.length === 1 && picks[0].kind !== 'purchase' ? [tap + ' again to open'] : [])] : ['Ask ' + n + ' anything', tap + ' anything to select', 'Left for groceries?'];
  return list[hintAt % list.length];
}
setInterval(() => { if (!ui.comp || document.hidden || el.msg.value) return; hintAt++; el.msg.placeholder = hint(); }, 3400);

const NOTE = { held: 'Sent after the answer.', failed: 'Not delivered.', maybe: 'Maybe not delivered.', busy: 'Too many at once. Try again in a few minutes.', out: 'You are signed out.', refused: 'This could not be sent.', gone: 'No answer came. Please ask again.', changed: 'This question has changed. Please look again.' };
const noteOf = m => (!m.remote || m.who === 'money' ? '' : NOTE[open(m) && !m.decides && m.state !== 'held' && Date.now() - m.since >= limitOf(m) ? 'gone' : m.state] || '');
const firstWords = text => { const all = text.replace(/\s+/g, ' '); return all.length <= 40 ? all : all.slice(0, 40).replace(/\s\S*$/, '') + '\u2026'; };
function draw(m, before) {
  const me = m.who !== 'money', last = me ? before.findLast(x => x.who !== 'money') : null;
  const about = m.picks && m.picks.length ? m.picks.join(', ') : '';
  // An answer says which message it is for unless it stands right under it, or under another answer to it: Money can be late.
  const asked = m.to && before.find(x => x.id === m.to), above = before.at(-1), apart = asked && above !== asked && above.to !== m.to;
  const question = asked && asked.line && before.find(x => x.id === asked.line);
  const quote = !apart ? '' : (question ? asked.text + ' to' : 'About') + ' \u201c' + firstWords(question ? question.text : asked.text) + '\u201d';
  // James's name stands on his answers, and Money's on one that comes after them.
  const spoke = !me && before.findLast(x => x.who === 'money'), named = !me && (m.by === 'james' ? JAMES : spoke && spoke.by === 'james' ? mine.name : '');
  const node = h('li', { class: 'money-line ' + (me ? 'money-me' : 'money-it'), 'data-who': m.who },
    h('small', { class: (me ? about || !last || last.who !== m.who : named || quote) ? '' : 'money-sr' }, me ? PEOPLE[m.who] + (about ? ' about ' + about : '') : [named, quote].filter(Boolean).join(' \u00b7 ') || mine.name),
    h('p', {}, m.text));
  m.node = node; m.note = null; m.drawn = Infinity;
  requestAnimationFrame(() => requestAnimationFrame(() => { m.drawn = performance.now(); })); // as in stand()
  return node;
}
const signOf = m => noteOf(m) + (canAgain(m) ? '+' : '');
function drawNote(m) {
  const note = noteOf(m), sign = signOf(m);
  if (m.note === sign) return;
  m.note = sign;
  m.node.querySelector('.money-note')?.remove();
  if (note) m.node.append(h('div', { class: 'money-note' }, h('span', {}, note),
    m.state === 'out' && h('button', { type: 'button', on: () => document.querySelector('[data-manual-refresh]')?.click() }, 'Sign in'), // the page's own refresh leads there
    canAgain(m) && carefully(h('button', { type: 'button' }, 'Send again'), () => { if (!canAgain(m)) return; m.state = 'sending'; m.going = true; m.since = Date.now(); deliver(m); drawComp(); })));
}
let lateShown = null;
function drawComp(jump) {
  if (!ui.comp) return Bot.mood();
  const h0 = el.comp.offsetHeight, log = el.log, box = ui.box && chat.length > 0;
  el.comp.setAttribute('aria-label', mine.name);
  el.handle.hidden = !chat.length; el.handle.setAttribute('aria-expanded', String(box)); el.handle.setAttribute('aria-label', box ? 'Hide the conversation' : 'Show the conversation');
  log.hidden = !box; log.setAttribute('aria-label', 'Conversation with ' + mine.name);
  const asked = questions();
  // The buttons of a question stay the same ones as long as it is open, so that a redraw does not take one from under a finger.
  log.querySelectorAll('.money-wait, .money-late, .money-quick, .money-claim-open').forEach(e => { if (!asked.some(q => q.chips === e)) e.remove(); });
  log.querySelectorAll('.money-line').forEach(e => { if (!chat.some(m => m.node === e)) e.remove(); });
  chat.forEach((m, i) => { if (!m.node?.isConnected) { log.append(draw(m, chat.slice(0, i))); if (!jump) m.node.classList.add('money-new'); } drawNote(m); });
  for (const q of asked) {
    q.chips ||= h('li', { class: 'money-quick', role: 'group', 'aria-label': 'Answer to: ' + q.text.slice(0, 80) }, ['Yes', 'No'].map(t =>
      carefully(h('button', { type: 'button', class: t === 'Yes' ? 'money-yes' : '' }, t), () => { if (questions().includes(q)) say(t, q); })));
    for (const b of q.chips.children) if (!still.has(b)) stand(b);
    if (q.node.nextSibling !== q.chips) q.node.after(q.chips);
  }
  if (withJames()) log.append(h('li', { class: 'money-line money-it money-wait money-james' }, h('span', {}, 'Money isn\u2019t answering, James has it. A few minutes.')));
  else if (busy()) log.append(h('li', { class: 'money-line money-it money-wait', 'aria-hidden': 'true' }, h('span', { class: 'money-dots' }, h('i'), h('i'), h('i'))));
  // At the bottom, where it is seen, and not at the old message. The same yes goes out again, under the same number.
  if (ui.claimOpen) log.append(h('li', { class: 'money-line money-it money-claim-open' }, h('span', {}, 'A change is still open. You can ask questions; another change must wait for the outcome.')));
  const slow = late(); lateShown = slow || null;
  if (slow) log.append(h('li', { class: 'money-line money-it money-late' }, h('span', {}, 'No answer to your ' + (/^n/i.test(slow.text) ? 'No' : 'Yes') + ' yet.' + (slow.by === 'james' ? '' : ' Money may be waiting for an OK in Grok Bot.')),
    slow.by !== 'james' && hasRetryProof(slow) && carefully(h('button', { type: 'button' }, 'Ask again'), () => { if (late() !== slow || !hasRetryProof(slow)) return; slow.going = true; slow.since = Date.now(); deliver(slow); drawComp(); })));
  const quick = suggestions().map(t => h('button', { type: 'button', on: () => say(t) }, t));
  if (box && quick.length) log.append(h('li', { class: 'money-quick', role: 'group', 'aria-label': 'Suggestions' }, quick));
  el.hints.hidden = box || !quick.length; el.hints.replaceChildren(...(box ? [] : quick));
  // With the keyboard up every line counts: the message already names what was picked.
  el.picks.hidden = !picks.length || ui.used;
  el.picks.replaceChildren(...picks.map(p => h('span', { class: 'money-pk' }, h('span', {}, p.name), h('button', { type: 'button', 'aria-label': 'Remove ' + p.name,
    on: () => { picks = picks.filter(x => x.key !== p.key); mark(); drawComp(); if (fine.matches) el.msg.focus(); } }, cross()))));
  el.who.dataset.who = mine.who; el.whoMark.textContent = PEOPLE[mine.who][0];
  el.who.setAttribute('aria-label', PEOPLE[mine.who] + ' is writing. Switch to ' + (mine.who === 'dale' ? 'Amanda' : 'Dale'));
  el.msg.placeholder = hint(); el.msg.setAttribute('aria-label', 'Message to ' + mine.name); ready();
  toEnd();
  const h1 = tall(); pad();
  if (!jump && h0 && Math.abs(h1 - h0) > 1 && moving()) {
    el.comp.animate([{ height: h0 + 'px' }, { height: h1 + 'px' }], { duration: 300, easing: EASE });
    const t = performance.now(), follow = () => { toEnd(); if (performance.now() - t < 330) requestAnimationFrame(follow); };
    if (box) follow();
  }
  look(); Bot.mood();
}
// To the newest line, but never while a finger is on the conversation: then as soon as it has gone.
let finger = false, missed = false;
// Nor while somebody reads further up: only from the end itself (within 40 px), or for what was just written here.
let atEnd = true;
function toEnd() { if (!atEnd) return; if (finger) missed = true; else el.log.scrollTop = el.log.scrollHeight; }
const nearEnd = () => el.log.scrollHeight - el.log.scrollTop - el.log.clientHeight <= 40;
// Only a person leaves the end. The box itself changes size when the bar opens, the field grows or the keyboard comes: a scroll event
// from before that has been taken in (logBox) says nothing about the reader, and who was at the end is kept there.
let logBox = '';
const boxNow = () => el.log.clientWidth + 'x' + el.log.clientHeight;
el.log.addEventListener('scroll', () => { look(); if (boxNow() === logBox) atEnd = nearEnd(); }, { passive: true });
new ResizeObserver(() => { logBox = boxNow(); if (!ui.comp) return; if (nearEnd()) atEnd = true; else toEnd(); }).observe(el.log);
el.log.addEventListener('pointerdown', () => { finger = true; });
for (const end of ['pointerup', 'pointercancel']) document.addEventListener(end, () => { if (finger && missed) setTimeout(toEnd, 60); finger = missed = false; }, true);
// How tall the bar is once every movement has ended: never more than half of what is visible.
const tall = () => Math.min(el.stage.offsetHeight / 2, [...el.comp.children].reduce((t, e) => t + (e === el.log ? (e.hidden ? 0 : e.scrollHeight) : e.offsetHeight), 0));
const pad = () => { if (ui.comp) root.style.setProperty('--money-pad', tall() + 44 + 'px'); };
const MAX_TEXT = 500; // as the server takes it (scripts/money-bridge.js)
function ready() {
  const text = el.msg.value.trim(), over = text.length - MAX_TEXT, h0 = el.comp.offsetHeight, read = el.log.scrollTop;
  el.send.setAttribute('aria-disabled', String(!text || over > 0)); el.gear.hidden = !!text;
  el.long.hidden = over <= 0; el.long.textContent = over > 0 ? (over === 1 ? '1 character' : over + ' characters') + ' too long. Please shorten it.' : '';
  // The field grows with the text up to four lines, then it scrolls (money-bot.css, max-height).
  el.msg.style.height = 'auto'; el.msg.style.height = el.msg.scrollHeight + 'px';
  // Measuring it moved the conversation: back to where it was read, or to the end.
  if (atEnd) toEnd(); else el.log.scrollTop = read;
  if (ui.comp && el.comp.offsetHeight !== h0) pad();
}
const setBox = open => { if (ui.box !== open) { ui.box = open; drawComp(); } };
// Bring something into the part of the screen that the bar leaves free.
function reveal(node) {
  const box = node.closest('.stack-sheet'), r = node.getBoundingClientRect(), top = (box ? box.getBoundingClientRect().top : 0) + 14;
  const end = el.stage.getBoundingClientRect().bottom - tall() - 26;
  const d = r.bottom > end ? Math.min(r.bottom - end, r.top - top) : r.top < top ? r.top - top : 0;
  if (Math.abs(d) > 1) (box || window).scrollBy({ top: d, behavior: moving() ? 'smooth' : 'auto' });
}

el.bot.addEventListener('click', () => (ui.set ? closeSet() : ui.comp ? closeComp() : openComp()));
el.who.addEventListener('click', () => { mine.who = mine.who === 'dale' ? 'amanda' : 'dale'; keep(); drawComp(); el.msg.placeholder = PEOPLE[mine.who] + ' is writing'; if (fine.matches) el.msg.focus(); });
el.msg.addEventListener('input', ready);
// Enter sends, as the key says; Shift and Enter begin a new line. A word still being composed is not sent by the Enter that ends it.
// A message that is too long is not submitted at all: whoever keeps the unsent text forgets it at the "submit" (public/stack-shell.js).
const tooLong = () => el.msg.value.trim().length > MAX_TEXT;
el.msg.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.keyCode !== 229) { e.preventDefault(); if (!tooLong()) el.bar.requestSubmit(); } });
el.send.addEventListener('click', e => { if (tooLong()) { e.preventDefault(); el.msg.focus(); } });
el.bar.addEventListener('submit', e => { e.preventDefault(); const t = el.msg.value.trim(); if (!t || tooLong()) return el.msg.focus(); el.msg.value = ''; say(t); });
{
  let y0 = null, moved = false; const k = el.handle;
  k.addEventListener('pointerdown', e => { y0 = e.clientY; moved = false; k.setPointerCapture(e.pointerId); });
  k.addEventListener('pointermove', e => { if (y0 === null || moved) return; const d = e.clientY - y0; if (Math.abs(d) > 22) { moved = true; setBox(d < 0); } });
  for (const end of ['pointerup', 'pointercancel']) k.addEventListener(end, () => { y0 = null; });
  k.addEventListener('click', () => { if (!moved) setBox(!ui.box); moved = false; });
}

/* ---------------------------------------------------------------- the conversation */
// The one place where a question is offered to an answering module before it goes to Money: window.AtlasMoneyAnswers.answer(given),
// asked at once, with what it is given here and nothing else. A text is shown as the answer and Money hears nothing of the
// question; anything else, an error too, and it goes to Money. Without such a module Quick, above, is asked with the same.
// A tapped Yes or No never comes here (say, below).
function quickAnswer(text, about) {
  try {
    const ctx = StackBlocks.context();
    const when = bill => printed(document.querySelector('#stack-root [data-stack-sheet="' + CSS.escape('bill:' + bill.id + '@' + bill.date) + '"] [data-bill-when]'));
    const given = { ctx, picks: about, when, money: (v, o) => StackBlocks.money(v, o), billName: label => StackBlocks.billName(label),
      savedClose: !!document.querySelector('#stack-root [data-saved-close]'), stale: root.hasAttribute('data-page-day-passed') };
    const module = window.AtlasMoneyAnswers, answer = module ? module.answer({ ...given, text, who: mine.who }) : Quick.answer(text, given);
    return typeof answer === 'string' && answer.trim() ? answer : null;
  } catch { return null; }
}
function say(text, question = null) {
  text = text.trim(); if (!text) return;
  question ||= meant(text);
  // A yes or no is about its question and nothing else: what is pointed at waits for the next message.
  const about = ui.used || question ? [] : picks, m = { who: mine.who, text, picks: about.map(p => p.name), line: question && question.id };
  const answer = question ? null : quickAnswer(text, about.length ? about : picks);
  chat.push(m); ui.box = true; atEnd = true; if (!question) ui.used = true;
  if (answer) {
    ui.answering++;
    setTimeout(() => { ui.answering--; arrive({ who: 'money', text: answer }); }, 450);
  } else {
    m.remote = m.going = true; m.state = 'sending'; m.since = Date.now();
    m.nonce = [...crypto.getRandomValues(new Uint8Array(16))].map(b => b.toString(16).padStart(2, '0')).join('');
    // Only the printed fields and the page's own row reference; the key is this page's.
    m.about = about.map(({ key, ...shown }) => shown);
    if (!question && PLAIN.test(text) && !/^n/i.test(text)) m.saw = questions(chat, m).map(q => q.id);
    deliver(m);
  }
  drawComp();
}
// Money has answered a yes, so the ledger can have changed: what was picked is let go, and the page refreshes once, by its own
// button. Never twice within two minutes: a change in between is shown by the refresh after them.
const AGAIN_MS = 2 * 60 * 1000;
let refreshed = -Infinity, refreshing = 0;
const awaitingRefresh = new Set();
function pressRefresh() {
  clearTimeout(refreshing);
  for (const id of awaitingRefresh) if (mine.refreshedYes.includes(id)) awaitingRefresh.delete(id);
  if (!awaitingRefresh.size) return;
  // A quiet status follower is still following an earlier refresh. A manual
  // click would merely wake it and lose this decision's own completion.
  const left = refreshed + AGAIN_MS - Date.now(), button = document.querySelector('[data-manual-refresh]');
  if (!button) return;
  if (left > 0 || button.disabled || document.hidden || button.moneyRefreshBusy?.() || root.getAttribute('data-refresh-says') === 'updating') { refreshing = setTimeout(pressRefresh, Math.max(left, 5000)); return; }
  refreshed = Date.now();
  const included = [...awaitingRefresh]; awaitingRefresh.clear();
  // The ordinary button captures this callback for this particular attempt.
  // A failed or interrupted refresh leaves the IDs unrecorded.
  button.moneyRefreshFinished = () => {
    mine.refreshedYes = [...new Set([...mine.refreshedYes, ...included])].slice(-120);
    keep();
  };
  try { button.click(); } finally { delete button.moneyRefreshFinished; }
}
function afterYes(m) {
  const yes = m.to && chat.find(x => x.id === m.to);
  if (!yes || !yes.decides || /^n/i.test(yes.text) || yes.claimPending || m.over && !m.claimOutcome) return;
  if (mine.refreshedYes.includes(yes.id)) return;
  awaitingRefresh.add(yes.id);
  if (chat.findLast(x => x.who !== 'money') === yes) { picks = []; mark(); } // not what is picked for a newer message meanwhile
  clearTimeout(refreshing); refreshing = setTimeout(pressRefresh, 1500); // the answer can be read first
}
function arrive(m) {
  chat.push(m); trim(); afterYes(m);
  el.live.textContent = ''; setTimeout(() => { el.live.textContent = (m.by === 'james' ? JAMES : mine.name) + ': ' + m.text; }, 40);
  if (ui.comp) seen(); else if (m.id) ui.unseen = true;
  drawComp();
  if (/^(?:done|fixed|moved|noted|all set)\b/i.test(m.text)) Bot.happy(); else Bot.mood();
}
const trim = () => { if (chat.length > 120) chat = chat.slice(-90); };
function seen() {
  ui.unseen = false;
  const last = chat.findLast(m => m.who === 'money' && m.id);
  if (last && last.id !== mine.seen) { mine.seen = last.id; keep(); }
}

/* the server: this page's own address, with the session cookie, and a header no other site can add */
const HEADERS = { 'X-Atlas-Money': 'same-origin' };
const talk = options => fetch('/money/messages' + (options.seen ? '?seen=' + options.seen : ''), { redirect: 'manual', cache: 'no-store', ...options, headers: { ...HEADERS, ...options.headers } });
// A message or a tapped answer that is not settled, whatever became of it: app.js asks before it loads a newer Atlas. Nothing of it is
// ever put back into the field: a Yes sent a second time could confirm another question.
window.AtlasMoneyUnsettled = () => ui.claimOpen || chat.some(m => m.remote && m.who !== 'money' && m.state !== 'answered' && m.state !== 'changed');
let line = Promise.resolve(); // one after the other, in the order they were written
function deliver(m) {
  line = line.then(async () => {
    // A typed yes that names no question here: one that came in unseen, in the last seconds, must not be the one it confirms.
    if (m.saw) {
      const saw = m.saw; // recheck the same original question set on every attempt
      await Promise.race([refresh(), new Promise(done => setTimeout(done, 4000))]);
      if (questions(chat, m).some(q => !saw.includes(q.id))) { m.state = 'changed'; m.going = false; drawComp(); return plan(); }
    }
    const repeating = m.attempted === true && !m.firstRefused;
    if (repeating && !hasRetryProof(m)) { m.state = 'maybe'; m.going = false; drawComp(); return plan(); }
    const retry = repeating ? { retryMark: m.retryMark || m.attemptMark, retryId: m.id || null } : {};
    m.attempted = true; m.firstRefused = false;
    if (!repeating) m.attemptMark = seenMark; // keep the original window across repeats
    let state = null; // this page does not know: the message or only its reply was lost on the way
    try {
      const r = await talk({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ who: m.who, text: m.text, picks: m.about || [], nonce: m.nonce, line: m.line || null, ...retry }) });
      if (r.type === 'opaqueredirect' || r.status === 401) state = 'out';
      else if (r.status === 429) { const body = await r.json(); m.firstRefused = !repeating && body.status === 'refused'; state = m.firstRefused ? 'busy' : 'maybe'; }
      else if (r.status === 409) {
        const body = await r.json();
        if (body.status === 'unknown') { state = 'maybe'; m.retryMark = m.attemptMark = null; }
        else state = 'changed';
      }
      else if (r.status === 400 || r.status === 403 || r.status === 404) state = repeating ? 'maybe' : 'refused';
      else if (r.ok) { const { message, mark } = await r.json(); posts++; m.retryMark = mark || null; m.id = message.id; m.decides = message.decides; m.line = message.line || null; m.by = message.by; m.overdue = message.overdue; m.claimPending = message.claimPending; m.known = state = message.state; }
    } catch { /* no connection, or it broke */ }
    // An answer that came while this was on its way has already closed it.
    if (m.state !== 'answered') m.state = m.known === 'sent' && (!state || state === 'maybe' || state === 'out') ? 'sent' : state || (m.state === 'sent' ? 'sent' : 'maybe');
    m.going = false; m.unsure = state ? 0 : asks + 1;
    // The server knows better: this page's question is over. What it has, the newer question or the other answer, comes at once.
    if (m.state === 'changed') { const q = chat.find(x => x.id === m.line); if (q) q.past = true; await refresh(); }
    else if (m.unsure) void refresh(); // not waited for: on a bad line it would hold up the next message
    drawComp(); plan();
  });
}
let clock = 0, seenMark = '', lastAsk = 0, asking = false, asks = 0, posts = 0;
const pause = () => (waiting() ? (chat.some(m => m.by !== 'james' && (open(m) || m.remote && m.state === 'maybe') && Date.now() - m.since < WAIT_MS) ? 3000 : 10000) : ui.comp ? 20000 : 120000);
function plan() { clearTimeout(clock); if (!document.hidden && !ui.signedOut) clock = setTimeout(ask, pause()); }
async function refresh() { while (asking) await new Promise(done => setTimeout(done, 50)); lastAsk = 0; await ask(true); }
async function ask(soon) {
  clearTimeout(clock);
  if (document.hidden || ui.signedOut || asking || (soon && Date.now() - lastAsk < 2000)) return plan();
  asking = true; lastAsk = Date.now();
  const n = ++asks, priorPosts = posts;
  try {
    const r = await talk({ seen: seenMark });
    if (r.type === 'opaqueredirect' || r.status === 401) ui.signedOut = true;
    else if (r.status === 200) { const page = await r.json(); if (posts === priorPosts) { take(page); decide(n); } }
    else if (r.status === 204 && posts === priorPosts) decide(n);
  } catch { /* the next time */ }
  asking = false; plan(); Bot.mood();
  if (el.comp.querySelector('.money-wait') && !busy() || chat.some(m => m.node && signOf(m) !== m.note) || (late() || null) !== lateShown) drawComp();
}
// A read can prove that a nonce was admitted, but its absence cannot prove
// non-delivery: the POST may still arrive after the read. Keep uncertainty.
function decide(n) {
  for (const m of chat) {
    if (!m.unsure || m.unsure > n || m.going) continue;
    m.unsure = 0;
  }
}
function take({ mark: now, messages, claimOpen }) {
  ui.claimOpen = claimOpen === true;
  const first = !seenMark, another = !first && now.split('.')[0] !== seenMark.split('.')[0];
  seenMark = now;
  // Unrelated list changes don't retire proof. A prune or another process
  // can have lost the nonce and therefore cannot admit a blind repeat.
  for (const m of chat) if (m.remote && !messages.some(x => x.id === m.id || (x.nonce && x.nonce === m.nonce))) {
    m.claimPending = false;
    if (m.id || !sameWindow(m.retryMark || m.attemptMark, now)) m.retryMark = m.attemptMark = null;
  }
  const fresh = [];
  for (const m of messages) {
    const have = chat.find(x => x.id === m.id || (m.nonce && x.nonce === m.nonce));
    if (have) { const priorFailure = m.state === 'failed' && have.state === 'maybe' && have.known === 'failed'; have.id = m.id; have.by = m.by; have.over = m.over; have.overdue = m.overdue; const newOutcome = m.claimOutcome && !have.claimOutcome; have.claimOutcome = m.claimOutcome; have.claimPending = m.claimPending; if (m.who !== 'money') { have.firstRefused = false; have.decides = m.decides; have.line = m.line || null; have.known = m.state; have.retryMark = now; } if (m.state && !priorFailure && (!have.going && have.state !== 'changed' || m.state === 'answered')) have.state = m.state; if (newOutcome) afterYes(have); continue; }
    fresh.push({ id: m.id, who: m.who, text: m.text, picks: m.picks, by: m.by, over: m.over, overdue: m.overdue, claimPending: m.claimPending, claimOutcome: m.claimOutcome, ...(m.who === 'money' ? { to: m.to } : { line: m.line, decides: m.decides, remote: true, attempted: true, retryMark: now, state: m.state, known: m.state, nonce: m.nonce, about: null, since: Date.now() - m.ago }) });
  }
  // The server began anew and no longer knows what was asked: no answer to it can come.
  if (another) for (const m of chat) if (open(m) && !m.going && !messages.some(x => x.id === m.id)) m.state = 'gone';
  for (const m of chat) if (m.who === 'money' && m.id) m.past = !messages.some(x => x.id === m.id);
  if (first && fresh.length) {
    chat = [...fresh, ...chat];
    // A recent answer may have arrived just before a reload. Only recover
    // one such decision, and only on a device that can preserve the receipt.
    const answered = messages.findLast(m => m.who === 'money' && messageId(m.to) && (!m.over || m.claimOutcome)
      && messages.some(yes => yes.id === m.to && yes.state === 'answered' && yes.decides && !yes.claimPending
        && !/^n/i.test(yes.text)));
    if (savedSettings && answered && Number.isFinite(answered.ago) && answered.ago >= 0
      && answered.ago < 10 * 60 * 1000 && !mine.refreshedYes.includes(answered.to) && keep()) afterYes(answered);
    ui.unseen = !ui.comp && !!fresh.findLast(m => m.who === 'money') && fresh.findLast(m => m.who === 'money').id !== mine.seen;
    if (ui.comp) { ui.box = true; seen(); }
    el.log.replaceChildren(); drawComp(true);
  } else {
    if (!chat.length && fresh.length) ui.box = true; // begun on the other phone while this bar stood open
    for (const m of fresh) if (m.who === 'money') arrive(m); else { chat.push(m); trim(); }
    drawComp();
  }
  Bot.mood();
}
document.addEventListener('visibilitychange', () => { if (document.hidden) clearTimeout(clock); else ask(true); });

/* ---------------------------------------------------------------- pointing: with the bar open a tap picks, a second tap opens */
function pick(node, add) {
  const t = thing(node); if (!t) return;
  if (ui.used) { if (!add) picks = []; ui.used = false; }
  if (isPicked(t.key)) picks = picks.filter(p => p.key !== t.key);
  else if (add) picks = [...picks, t].slice(-12);
  else picks = t.kind === 'purchase' && !fine.matches ? [...picks.filter(p => p.kind === 'purchase'), t].slice(-12) : [t];
  hintAt = 0; mark(); drawComp(); reveal(node); Bot.lookAt(node, 1600);
  if (fine.matches) el.msg.focus({ preventScroll: true });
}
const ours = target => target instanceof Element && !!target.closest('#money-stage, #money-set');
// The page's own controls keep working while the bar is open.
const LEAVE = '[data-manual-refresh], .stack-sheet-close, .stack-chip, .stack-now, .stack-refresh, .sc-go, [data-stack-move], [data-boot-notice], '
  + '.page-day-notice, .stack-retry, .sc-completed > summary, .stack-credit-issues, a[href]';
let held = false, hold = 0, from = null, inside = false;
document.addEventListener('click', e => {
  if (!ui.comp || !(e.target instanceof Element) || ours(e.target)) return;
  if (inside) { inside = false; return; }
  if (held) { held = false; e.preventDefault(); e.stopPropagation(); return; }
  if (e.target.closest(LEAVE) || e.target.matches('[data-stack-sheet-scrim]')) return;
  const node = tapOf(e.target), t = thing(node), add = e.ctrlKey || e.metaKey || e.shiftKey;
  if (!t) { if (!sheetOpen()) closeComp(false); return; }
  if (!add && !ui.used && isPicked(t.key) && t.kind !== 'purchase' && (t.kind !== 'line' || node.matches('.wf-toggle, summary'))) return;
  e.preventDefault(); e.stopPropagation(); pick(node, add);
}, true);
document.addEventListener('pointerdown', e => {
  held = false; clearTimeout(hold); inside = ours(e.target);
  if (!ui.comp || inside || !(e.target instanceof Element)) return;
  const node = tapOf(e.target);
  if (!node || e.target.closest(LEAVE)) return;
  e.stopPropagation(); // the page's own press-and-hold (moving a card) waits until the bar is closed
  if (e.pointerType === 'mouse') return;
  from = [e.clientX, e.clientY];
  hold = setTimeout(() => { held = true; const t = thing(node); if (t && !isPicked(t.key)) pick(node, true); try { navigator.vibrate?.(12); } catch { /* optional */ } }, 430);
}, { passive: true, capture: true });
document.addEventListener('pointermove', e => {
  if (from && Math.hypot(e.clientX - from[0], e.clientY - from[1]) > 9) clearTimeout(hold);
  if (!ui.comp || e.pointerType !== 'mouse') return;
  const node = tapOf(e.target);
  document.querySelectorAll('.money-hov').forEach(x => { if (x !== node) x.classList.remove('money-hov'); });
  if (node && thing(node)) node.classList.add('money-hov');
}, { passive: true });
for (const end of ['pointerup', 'pointercancel', 'scroll']) document.addEventListener(end, () => clearTimeout(hold), { passive: true, capture: true });
document.addEventListener('contextmenu', e => { if (ui.comp && !fine.matches && tapOf(e.target)) e.preventDefault(); });
document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && (ui.set || ui.comp)) { e.stopPropagation(); if (ui.set) closeSet(); else closeComp(); } // the bar first, then the sheet behind it
  else if (e.key === 'Tab' && ours(e.target)) { e.stopPropagation(); if (ui.set) roundTheSheet(e); }
}, true);

/* ---------------------------------------------------------------- the figure */
const Bot = (() => {
  const bot = el.bot, timers = {}; let glee = 0, slept = false, rest = 0, lastPointer = -9999, at = { x: 0, y: 0, k: 1 }, sy = 0;
  const gaze = (x, y) => { el.eyes.style.transform = 'translate(' + x.toFixed(1) + 'px,' + y.toFixed(1) + 'px)'; };
  const point = (x, y) => {
    if (slept) return;
    const stage = el.stage.getBoundingClientRect(), dx = x - stage.left - at.x - 30 * at.k, dy = y - stage.top - at.y - 36 * at.k, d = Math.hypot(dx, dy) || 1, r = Math.min(1, d / 70);
    gaze(dx / d * 11 * r, dy / d * (dy < 0 ? 13 : 8) * r);
  };
  function mood() {
    const news = ui.unseen && !ui.comp, m = busy() ? 'think' : glee > performance.now() ? 'happy' : slept ? 'sleep' : news ? 'perk' : 'idle';
    if (bot.dataset.mood !== m) { bot.dataset.mood = m; bot.classList.remove('money-tip', 'money-lean'); if (m === 'think') gaze(4, -10); }
    bot.classList.toggle('money-news', news);
    bot.setAttribute('aria-label', ui.comp ? 'Close ' + mine.name : news ? mine.name + ' has an answer for you' : 'Open ' + mine.name); bot.setAttribute('aria-expanded', String(ui.comp));
  }
  const happy = () => { glee = performance.now() + 1500; slept = false; mood(); clearTimeout(timers.g); timers.g = setTimeout(mood, 1550); };
  const lookAt = (node, ms) => { const r = node.getBoundingClientRect(); rest = performance.now() + ms; if (!busy()) point(r.left + r.width * .4, r.top + r.height / 2); };
  function wake() { if (slept) { slept = false; mood(); } clearTimeout(timers.s); timers.s = setTimeout(() => { if (busy()) return wake(); slept = true; mood(); }, 40000); }
  // On a phone the figure steps aside to the edge of the screen while the page moves. Once the page stands still it always comes back
  // whole (owner, Dale, 2026-12-29: "most times it doesn't come back and stays out of frame"), a little higher where that keeps it clear
  // of an amount or an arrow. Only over an open drawer it stays aside while it would lie on an amount: those are read line by line.
  const PRINTED = '.n, .stack-n, .sc-a, .sc-f, .sc-go, .stack-credit-go, .stack-chip-value, .stack-sheet-txa, .stack-sheet-close, .stack-refresh';
  let still = true;
  const covers = a => { const sheet = document.documentElement.classList.contains('stack-sheet-open') && document.querySelector('.stack-sheet'); // what lies behind an open drawer is not seen
    return [.08, .36, .64, .92].some(x => [.06, .28, .5, .72, .94].some(y => document.elementsFromPoint(a.left + a.width * x, a.top + a.height * y).some(e => !el.stage.contains(e) && (!sheet || sheet.contains(e)) && e.closest(PRINTED)))); };
  function step(a) {
    if (innerWidth >= 700 || ui.set) return { x: 0, y: 0 };
    const y = still ? [0, -10, -20, -30].find(y => !covers({ left: a.left, width: a.width, top: a.top + y, height: a.height })) : undefined;
    if (y !== undefined || (still && !document.documentElement.classList.contains('stack-sheet-open'))) return { x: 0, y: y || 0 };
    return { x: mine.side === 'left' ? -48 : 48, y: 0 };
  }
  function place() {
    const stage = el.stage.getBoundingClientRect(), a = el.perch.getBoundingClientRect();
    root.style.setProperty('--money-cw', (stage.width >= 700 ? 520 : stage.width - 24) + 'px');
    if (ui.comp) { const low = parseFloat(getComputedStyle(el.comp).bottom), k = .64; at = { x: (stage.width >= 700 ? stage.width / 2 - 260 : 12) + 11, y: stage.height - low - 27 - 30 * k - 1, k }; }
    else { const by = step(a); at = { x: a.left - stage.left + by.x, y: a.top - stage.top + by.y, k: 1 }; }
    const to = 'translate(' + at.x.toFixed(1) + 'px,' + at.y.toFixed(1) + 'px) scale(' + at.k + ')';
    if (bot.style.transform !== to) bot.style.transform = to;
  }
  const lively = () => moving() && !document.hidden && !slept;
  const shut = ms => { bot.classList.add('money-blink'); setTimeout(() => bot.classList.remove('money-blink'), ms); };
  const blink = () => { if (lively()) { shut(130); if (Math.random() < .25) setTimeout(() => shut(110), 270); } setTimeout(blink, 2000 + Math.random() * 3400); };
  const wander = () => {
    // The page's notices stand at the foot of the screen too: the corner moves above one, and the figure with it.
    if (!document.hidden && !ui.comp) place();
    const t = performance.now();
    if (lively() && !busy() && t > rest && t - lastPointer > 2600) { const a = Math.random() * 6.28, r = Math.random() < .3 ? 0 : 1; gaze(Math.cos(a) * 10 * r, Math.sin(a) * (Math.sin(a) < 0 ? 11 : 6) * r); }
    setTimeout(wander, 900 + Math.random() * 2000);
  };
  const play = kind => { bot.classList.remove('money-tip', 'money-lean'); void bot.offsetWidth; bot.classList.add(kind); clearTimeout(timers.t); timers.t = setTimeout(() => bot.classList.remove('money-tip', 'money-lean'), kind === 'money-tip' ? 2950 : 1950); };
  const trick = () => { if (lively() && bot.dataset.mood === 'idle') play(Math.random() < .6 ? 'money-tip' : 'money-lean'); setTimeout(trick, 9000 + Math.random() * 9000); };
  function start() {
    // The horizontal period strip centres itself during a render and when fonts settle; the page itself has not moved.
    // A bot that steps aside on that scroll can lose a tap aimed at its visible corner.
    addEventListener('scroll', e => { if (ui.comp || e.target instanceof Element && e.target.matches('[data-stack-chips]')) return; if (still) { still = false; place(); } clearTimeout(timers.p); timers.p = setTimeout(() => { still = true; place(); }, 250); }, { passive: true, capture: true });
    // A drawer that opens, a card that unfolds, a period that changes.
    document.addEventListener('click', () => { if (!ui.comp) for (const ms of [30, 450]) setTimeout(place, ms); });
    addEventListener('pointermove', e => { wake(); if (e.pointerType !== 'mouse' || busy() || performance.now() < rest) return; lastPointer = performance.now(); if (moving()) point(e.clientX, e.clientY); }, { passive: true });
    addEventListener('pointerdown', e => { wake(); if (busy()) return; rest = performance.now() + (e.pointerType === 'mouse' ? 0 : 1700); point(e.clientX, e.clientY); }, { passive: true, capture: true });
    addEventListener('scroll', e => { wake(); const y = e.target === document ? scrollY : e.target.scrollTop || 0, d = y - sy; sy = y; if (!moving() || busy() || performance.now() < rest - 1500 || Math.abs(d) > 400) return; lastPointer = performance.now() - 1600; gaze(0, Math.max(-12, Math.min(8, d * 1.2))); }, { passive: true, capture: true });
    addEventListener('keydown', wake, true);
    el.msg.addEventListener('input', () => { if (!busy()) lookAt(el.msg, 700); });
    mood(); wake(); setTimeout(blink, 1200); setTimeout(wander, 700); setTimeout(trick, 5000);
  }
  return { mood, happy, lookAt, place, play, start };
})();

/* ---------------------------------------------------------------- settings */
el.nameBox = h('input', { type: 'text', maxlength: '12', autocomplete: 'off', autocapitalize: 'words', enterkeyhint: 'done' });
const choice = (label, attr, list, on) => h('div', { class: 'money-opt' }, label, h('div', { class: 'money-seg', role: 'group', 'aria-label': label },
  list.map(([value, text]) => h('button', { type: 'button', ['data-' + attr]: value, on: () => on(value) }, h('span', {}, text)))));
el.anim = h('button', { class: 'money-sw', type: 'button', role: 'switch', 'aria-label': 'Animation', on: () => { mine.anim = !moving(); keep(); drawSet(); if (moving()) Bot.play('money-tip'); } });
el.sheet = h('section', { class: 'money-sheet', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Settings', tabindex: '-1' },
  h('header', {}, h('h3', {}, 'Settings'), h('button', { class: 'money-x', type: 'button', 'aria-label': 'Close', on: () => closeSet() }, h('span', {}, cross()))),
  h('label', { class: 'money-opt' }, 'Name', el.nameBox),
  choice('Writing now', 'who', Object.entries(PEOPLE), value => { mine.who = value; keep(); drawSet(); }),
  choice('Corner', 'side', [['left', 'Left'], ['right', 'Right']], value => { mine.side = value; keep(); drawSet(); Bot.place(); }),
  h('div', { class: 'money-opt' }, 'Animation', el.anim));
el.set = h('div', { id: 'money-set', hidden: true }, h('div', { class: 'money-scrim', on: () => closeSet() }), el.sheet);
function drawSet() {
  el.set.querySelectorAll('[data-side]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.side === mine.side)));
  el.set.querySelectorAll('[data-who]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.who === mine.who)));
  root.classList.toggle('money-left', mine.side === 'left'); el.stage.classList.toggle('money-still', !moving());
  el.anim.setAttribute('aria-checked', String(moving()));
  if (document.activeElement !== el.nameBox) el.nameBox.value = mine.name;
}
function openSet() { closeComp(false); ui.set = true; drawSet(); el.set.hidden = false; el.sheet.focus({ preventScroll: true }); }
function closeSet() { ui.set = false; el.set.hidden = true; Bot.mood(); el.bot.focus({ preventScroll: true }); }
function roundTheSheet(e) {
  const stops = [...el.sheet.querySelectorAll('button, input')], first = stops[0], last = stops.at(-1);
  if (document.activeElement === (e.shiftKey ? first : last) || !stops.includes(document.activeElement)) { e.preventDefault(); (e.shiftKey ? last : first).focus(); }
}
el.gear.addEventListener('click', openSet);
el.nameBox.addEventListener('input', () => { mine.name = el.nameBox.value.trim() || 'Money'; keep(); Bot.mood(); });
el.nameBox.addEventListener('keydown', e => { if (e.key === 'Enter') el.nameBox.blur(); });
el.nameBox.addEventListener('blur', () => { el.nameBox.value = mine.name; });
calm.addEventListener?.('change', drawSet);

/* ---------------------------------------------------------------- the keyboard, the start */
const vv = window.visualViewport;
function fit() {
  const kb = !!vv && vv.scale < 1.05 && root.clientHeight - vv.height > 110;
  root.classList.toggle('money-kb', kb);
  if (kb) { root.style.setProperty('--money-vh', vv.height + 'px'); root.style.setProperty('--money-vt', vv.offsetTop + 'px'); }
  else { root.style.removeProperty('--money-vh'); root.style.removeProperty('--money-vt'); }
  Bot.place(); if (ui.comp) { pad(); toEnd(); }
}
// Once, when the page has drawn its figures and this file's stylesheet is there. Without either there is no figure in the corner.
let styled = false, begun = false;
function begin() {
  if (begun || !styled || !document.querySelector('#stack-root [data-stack-period]')) return;
  begun = true;
  root.classList.add('money-on'); document.body.append(el.stage, el.set, el.live);
  drawSet(); Bot.place(); Bot.start(); requestAnimationFrame(() => requestAnimationFrame(() => el.bot.classList.add('money-fly')));
  vv?.addEventListener('resize', () => { fit(); const p = document.querySelector('.money-picked'); if (p && ui.comp) reveal(p); });
  vv?.addEventListener('scroll', fit); addEventListener('resize', fit);
  ask();
}
const safely = () => { try { begin(); } catch (error) { el.stage.remove(); console.error('money chat could not start', error); } };
const sheet = h('link', { rel: 'stylesheet', href: '/money-bot.css' });
sheet.addEventListener('load', () => { styled = true; safely(); });
document.head.append(sheet);
App.register(() => setTimeout(safely)); // once the page has drawn its data (its own hooks run after this one); begin() runs once
})();
