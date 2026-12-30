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
 * number of the last answer seen; never a message or a figure. */
(function () {
'use strict';

/* ---------------------------------------------------------------- quick answers (no page access, so a test can run it) */
const Quick = (() => {
  const set = text => new Set(text.split(' '));
  const words = text => String(text).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/['\u2019`\u00b4]/g, '')
    .replace(/[^a-z0-9]+/g, ' ').trim().split(' ').filter(Boolean);
  const isNum = v => typeof v === 'number' && Number.isFinite(v);
  const cents = v => Math.round(v * 100);

  /* What the page prints, read back from its own markup (the blocks and the sheets are written as text by the page's own drawing
   * code): a small tree of tags. Read only; nothing here goes back to the page. */
  const SIGNS = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", nbsp: ' ' };
  const plain = text => text.replace(/&(amp|lt|gt|quot|#39|nbsp);/g, (_, name) => SIGNS[name]);
  function tree(html) {
    const top = { tag: '', attr: {}, kids: [] }, open = [top];
    for (const [, end, tag, rest, text] of String(html || '').matchAll(/<(\/?)([a-z][\w-]*)((?:[^>"]|"[^"]*")*)>|([^<]+)/gi)) {
      if (text !== undefined) { open.at(-1).kids.push(plain(text)); continue; }
      if (end) { const at = open.findLastIndex(node => node.tag === tag); if (at > 0) open.length = at; continue; }
      const node = { tag, attr: {}, kids: [] };
      for (const [, name, value] of rest.matchAll(/([\w-]+)(?:="([^"]*)")?/g)) node.attr[name] = plain(value || '');
      open.at(-1).kids.push(node);
      if (!/\/\s*$/.test(rest) && !/^(?:br|input|img|hr)$/.test(tag)) open.push(node);
    }
    return top;
  }
  const isA = (node, cls) => (' ' + (node.attr.class || '') + ' ').includes(' ' + cls + ' ');
  const all = (node, test) => node.kids.flatMap(kid => (typeof kid === 'string' ? [] : [...(test(kid) ? [kid] : []), ...all(kid, test)]));
  const by = (node, cls) => (node ? all(node, kid => isA(kid, cls)) : []);
  const print = node => {
    const read = n => (typeof n === 'string' ? n : n.tag === 'svg' || n.attr['aria-hidden'] === 'true' ? '' : n.kids.map(read).join(''));
    return node ? read(node).replace(/\s+/g, ' ').trim() : '';
  };
  const figure = text => (/^[+\u2212-]?\$[\d,]+(?:\.\d\d)?$/.test(text) ? text : null); // a printed amount; a dash is none
  const pair = text => { const m = /^([+\u2212-]?\$[\d,.]+) ?\/ ?([+\u2212-]?\$[\d,.]+)$/.exec(text); return m && figure(m[1]) && figure(m[2]) ? [m[1], m[2]] : null; };

  /* Words. Every word of a question has to be understood; a word nobody knows sends the message to Money. */
  const PERIOD = /\b(?:(?:in |for )?this (?:pay )?period|right now|so far|at the moment|please|pls|today|currently|thanks|thank you)\b/g;
  const ASK = 'how hows much is are whats what the a an in on for of our we i ive weve have has got do does did there theres still tell me us show';
  const TALK = {
    surplus: set(ASK + ' surplus my left after deductions look looks looking big'),
    due: set(ASK + ' due when whens bill bills next my to pay paid come comes coming go goes going out up date day be payment'),
    bills: set(ASK + ' bill bills which left remaining to come coming up upcoming due pay paid unpaid outstanding any other more all been get gets next my yet be total everything owe'),
    left: set(ASK + ' left leftover remaining over money my to spend spending can budget budgets go pay'),
    over: set(ASK + ' over which budget budgets line lines my any anything went'),
    spent: set(ASK + ' spent spend spending my at budget total altogether money'),
    paid: set(ASK + ' paid pay been get gets got yet already my bill bills payment back off card cards'),
    owe: set(ASK + ' owe owes owed owing still to pay paid back off left remaining my card cards balance minimum payment on spent spend'),
    goal: set(ASK + ' saved save saving savings funded need needed needs more goal to my left remaining spent money'),
    income: set(ASK + ' income incomes expected expect expecting coming come comes came in yet get gets got paid pay pays paycheck paycheque salary total my to be'),
    about: set(ASK + ' about looking doing going it this that these those my budget bill card'),
  };
  const HERE = set('here it this that these those them');
  // "I paid hydro" tells something, "did I pay hydro" asks: a sentence with a verb has to begin like a question or end with its mark.
  const OPENS = set('how hows what whats which when whens is are was has have did do does can any tell show spent left owed saved');
  const VERBS = set('is are was has have weve ive got did does do paid pay spent spend owe owes need needs');
  const TRIGGERS = 'surplus due left remaining over spent spend spending paid pay owe owed owing saved funded need needed income expected balance minimum bills bill'.split(' ');
  // Ordinary words that are one letter from one of ours: never corrected, so a sentence with one of them goes to Money.
  const COMMON = set('feel feels felt fell fall hear heard here there where were wear year your you care cart cars core came camp cash case pair said lift lent loft over ever send spin fill full till will well wall past part want went when then than them they need feed seed been bean seen dues duel wait paint point about above money honey month move moved make made more most must next text left lest list last late later water wafer gift gifts food good fool pool fuel bill bull ball deal dead good gold goal goat coal test rest best trip trim tire tired fire fires home hope house horse mouse saved shaved share short shirt sport spoke spare space store stone stole start state');
  const one = (a, b) => { // one letter wrong, missing, too many, or two swapped
    if (a === b || Math.abs(a.length - b.length) > 1) return false;
    let i = 0; while (i < a.length && a[i] === b[i]) i++;
    return a.slice(i + 1) === b.slice(i + 1) || a.slice(i) === b.slice(i + 1) || a.slice(i + 1) === b.slice(i)
      || (a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2));
  };
  const stem = w => w.replace(/(?:ies|ys)$/, 'y').replace(/([^s])s$/, '$1'); // bills and bill, groceries and grocerys
  const same = (a, b) => a === b || stem(a) === stem(b);
  const within = (some, every) => some.every(a => every.some(b => same(a, b)));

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

  const DAY = new Intl.DateTimeFormat('en-CA', { month: 'short', day: 'numeric', timeZone: 'UTC' });
  const day = iso => (/^\d{4}-\d{2}-\d{2}$/.test(iso || '') ? DAY.format(new Date(iso + 'T12:00:00Z')) : null);

  // The pay period on screen: what Forecast published for it (view) and what the page prints of it (html, sheet).
  function reading({ ctx, html, sheet, savedClose, stale, billName }) {
    const views = !savedClose && ctx && ctx.recommendation && Array.isArray(ctx.recommendation.payPeriodViews) ? ctx.recommendation.payPeriodViews : [];
    const view = views.find(v => v && v.start === ctx.selectedPeriodKey);
    if (!view) return null;
    const page = tree(html), list = (view.stackSummary && view.stackSummary.budgetRows) || view.householdBudget, overlay = ctx.data && ctx.data.liveOverlay;
    const rows = (Array.isArray(list) ? list : []).filter(row => row && row.id != null && row.label && !row.informational);
    const printed = kind => all(page, node => (node.attr['data-stack-sheet'] || '').startsWith(kind + ':'));
    const opened = (key, start) => tree(sheet(key, start));
    const facts = key => Object.fromEntries(all(opened(key), node => node.tag === 'dl').flatMap(dl => dl.kids.filter(kid => kid.tag === 'div'))
      .map(div => [print(div.kids[0]), figure(print(div.kids[1]))]));
    const line = name => all(page, node => node.attr['data-row'] === name && (isA(node, 'wf-line') || isA(node, 'wf-slab')))[0];
    const amount = name => { const n = by(line(name), 'n')[0]; return n ? figure(print(n)) : null; };
    const head = card => by(all(page, node => node.attr['data-stack-card'] === card)[0], 'sc-f')[0];
    const bills = printed('bill').map(node => ({ key: node.attr['data-stack-sheet'], name: print(by(node, 'sc-n')[0]), amount: figure(print(by(node, 'sc-a')[0])),
      when: print(by(node, 'sc-when')[0]), paid: by(node, 'sc-check').length > 0, pending: by(node, 'sc-pend').length > 0 }));
    const published = (Array.isArray(view.bills) ? view.bills : []).filter(b => b && b.id != null && b.date && (b.stackBillPart === 'other' || b.stackBillPart === 'mortgage'));
    for (const b of published) {
      const of = (b.stackBillPart === 'mortgage' ? 'mortgage:' : 'bill:') + b.id + '@' + b.date, shown = bills.find(x => x.key === of);
      if (shown) shown.row = b;
      else if (b.stackBillPart === 'mortgage') bills.push({ key: of, name: billName(b.label), amount: amount('mortgage'), when: day(b.date) ? 'Due ' + day(b.date) : '', paid: b.stackBillPaid === true, pending: false, row: b });
    }
    return { ctx, views, view, page, rows, bills, printed, opened, facts, line, amount, head,
      cards: printed('card').map(node => ({ id: node.attr['data-stack-sheet'], name: print(by(node, 'stack-credit-top')[0]), balance: figure(print(by(node, 'stack-credit-bal')[0])) })),
      goals: printed('savings').map(node => ({ id: node.attr['data-stack-sheet'], name: print(by(node, 'sc-n')[0]) })),
      running: view.role === 'active' && !view.capturedClose,
      asOf: stale || !overlay || overlay.applied !== true || overlay.retainedRefresh ? ctx.data.meta.asOf : null };
  }

  /* text: what was typed. picks: [{ kind, ref, name }], what is pointed at. money: the page's money format. html: the blocks as the
   * page has them. sheet(key, start): the page's own sheet of a row, in the pay period on screen or in the one that starts then.
   * billName: the page's printed bill name. rangeLabel: the page's name of a pay period.
   * Returns the answer, or null: the message is for Money. */
  function answerTo(text, { ctx, html = '', sheet = () => '', savedClose = false, stale = false, picks = [], money, billName = x => x, rangeLabel = v => v.start }) {
    if (String(text).length > 120) return null;
    const now = reading({ ctx, html, sheet, savedClose, stale, billName });
    if (!now) return null;
    const { view, rows, bills, cards, goals } = now, show = v => money(v, { cents: true });
    const known = row => isNum(row.spent) && !row.withheldReason && row.projected !== true && !/subtotal/i.test(row.label);

    // The purchases Forecast counted, the ones each row's sheet lists. One row that cannot be listed whole makes the list of a shop unsure.
    const listed = !view.capturedClose && rows.every(row => known(row) && (row.reconMatchesSpent === true || row.spent === 0));
    const buys = !listed ? [] : rows.flatMap(row => (Array.isArray(row.recon) ? row.recon : [])
      .filter(r => r && isNum(r.amount) && !(r.pendingPostedDuplicate === true && r.pending === true && r.pendingAmountEstimated !== true))
      .map(r => ({ name: String(r.displayedPayee || r.originalMerchant || '').trim(), row: row.label, date: r.date, amount: r.amount })))
      .filter(buy => buy.name).map(buy => ({ ...buy, group: 'shop:' + words(buy.name).join(' ') })).filter(buy => buy.group !== 'shop:');
    // Bills of the pay periods to come, for "when": a bill that is not in this one has its next date there.
    const ahead = now.views.filter(v => v && v.start > view.start && !v.capturedClose).sort((a, b) => (a.start < b.start ? -1 : 1)).flatMap(v => (Array.isArray(v.bills) ? v.bills : [])
      .filter(b => b && b.id != null && b.date && b.label && b.stackBillPart === 'other').map(b => ({ start: v.start, key: 'bill:' + b.id + '@' + b.date, id: b.id, name: billName(b.label) })));
    const T = { // everything a word can name
      row: rows.map(row => ({ kind: 'row', group: 'row:' + row.id, name: row.label, it: row })),
      bill: bills.map(bill => ({ kind: 'bill', group: 'bill:' + (bill.row ? bill.row.id : bill.name), name: bill.name, it: bill })),
      later: ahead.map(bill => ({ kind: 'later', group: 'bill:' + bill.id, name: bill.name, it: bill })),
      card: cards.map(card => ({ kind: 'card', group: card.id, name: card.name, it: card })), goal: goals.map(goal => ({ kind: 'goal', group: goal.id, name: goal.name, it: goal })),
      shop: buys.map(buy => ({ kind: 'shop', group: buy.group, name: buy.name, it: buy })),
      person: [['dale', 'Dale'], ['amanda', 'Amanda'], ['other', 'Other']].map(([id, name]) => ({ kind: 'person', group: id, name, it: id })),
    };

    // One wrong letter in a word of four or more: put right only when exactly one word of ours fits, and it begins the same.
    const ours = new Set([...Object.values(TALK).flatMap(talk => [...talk]), ...HERE, ...Object.values(T).flat().flatMap(thing => words(thing.name))]);
    const spell = w => {
      if (w.length < 4 || ours.has(w) || COMMON.has(w) || [...ours].some(o => same(o, w))) return w;
      const near = [...ours].filter(o => o.length > 3 && o[0] === w[0] && one(w, o));
      return near.length === 1 ? near[0] : w;
    };
    const asked = words(words(text).join(' ').replace(/^(?:hey|hi|hello) (?:money )?/, '').replace(/\bline of credit\b/g, 'heloc').replace(PERIOD, ' ')).map(spell);
    const has = (...list) => list.some(w => asked.includes(w));
    const rest = talk => asked.filter(w => !TALK[talk].has(w));
    const find = (left, ...kinds) => named(left, kinds.flatMap(kind => T[kind]));
    // "here", "it", "these": what is pointed at, all of one kind.
    const KINDS = { 'budget row': 'row', bill: 'bill', mortgage: 'bill', 'credit card': 'card', 'savings goal': 'goal', line: 'line', card: 'head', purchase: 'buy' };
    const pointed = (left, ...kinds) => {
      if (!picks.length || !left.every(w => HERE.has(w))) return null;
      const kind = KINDS[picks[0].kind];
      if (!kinds.includes(kind) || !picks.every(p => KINDS[p.kind] === kind)) return null;
      return picks.map(p => (kind === 'row' ? { kind, it: rows.find(row => p.ref === 'budget:' + row.id) } : kind === 'bill' ? { kind, it: bills.find(b => b.key === p.ref) }
        : kind === 'card' ? { kind, it: cards.find(c => c.id === p.ref) } : kind === 'goal' ? { kind, it: goals.find(g => g.id === p.ref) } : { kind, it: p })).map(x => (x.it ? x : null));
    };
    // The answer names its pay period when it is not the running one, and its day when the reading is an older one.
    const where = !now.running ? rangeLabel(view) + ': ' : now.asOf ? 'As of ' + (day(now.asOf) || now.asOf) + ': ' : '';
    const say = lines => (lines && lines.length && lines.every(Boolean) ? where + lines.join('\n') : null);

    /* one line about one thing, each from what is published or printed for it; null when a figure it needs is not there */
    const leftOf = row => {
      if (!known(row) || !isNum(row.planned)) return null;
      // A check only, never printed. Forecast's "remaining" can hold back more than the page shows for the row (unsorted
      // spending, say): then the two printed figures are the answer, and what would be left is not worked out here.
      const agrees = (value, apart) => isNum(value) && cents(value) === apart, apart = cents(row.planned) - cents(row.spent);
      return row.overspend > 0 && agrees(row.overspend, -apart) ? row.label + ' is ' + show(row.overspend) + ' over its ' + show(row.planned) + '.'
        : now.running && agrees(row.remaining, apart) ? row.label + ' has ' + show(row.remaining) + ' left of ' + show(row.planned) + '.'
          : row.label + ': ' + show(row.spent) + ' of ' + show(row.planned) + ' is spent.';
    };
    const spentOn = row => (known(row) ? show(row.spent) + ' spent on ' + row.label + (isNum(row.planned) ? ', of ' + show(row.planned) : '') + '.' : null);
    // The Budget as a whole: Forecast's own difference where it belongs to the two figures on the card, else those two figures.
    const whole = left => {
      const house = view.budgetProgress && view.budgetProgress.household, printed = pair(print(now.head('budget')));
      const words = by(all(now.page, node => node.attr['data-stack-card'] === 'budget')[0], 'sc-s')[0];
      if (!printed || words) return null; // "Subtotal", "Spent / set aside": more than one plain sentence
      const spent = house && house.actual && house.actual.amount, planned = house && house.planned && house.planned.amount, apart = house && house.delta;
      if (left && now.running && isNum(spent) && isNum(planned) && show(Math.round(spent)) === printed[0] && show(planned) === printed[1]
        && apart && isNum(apart.magnitude) && cents(apart.magnitude) === Math.abs(cents(planned) - cents(spent))) {
        return spent > planned ? 'The Budget is ' + show(apart.magnitude) + ' over its ' + printed[1] + '.' : 'The Budget has ' + show(apart.magnitude) + ' left of ' + printed[1] + '.';
      }
      return 'The Budget: ' + printed[0] + ' of ' + printed[1] + ' is spent.';
    };
    // Each purchase with its own amount: what several come to is not published, so it is not said.
    const spentAt = found => {
      if (found.length > 8 || !found.every(buy => day(buy.date))) return null;
      const line = buy => day(buy.date) + ', ' + show(buy.amount) + ' in ' + buy.row;
      return found.length === 1 ? 'One purchase at ' + found[0].name + ' in the budget: ' + line(found[0]) + '.'
        : found.length + ' purchases at ' + found[0].name + ' in the budget:\n'
          + [...found].sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0)).map(line).join('\n');
    };
    // Part paid, a different amount, a payment on its way: more than a yes or a no.
    const sure = bill => !!bill.row && !bill.pending && (bill.paid ? bill.row.stackBillPaid === true
      : bill.row.stackBillPaid === false && bill.row.partlyPaidRemainder !== true && bill.row.stackBillPaymentEvidence === 'none');
    const named$ = bill => bill.name + (bill.amount ? ', ' + bill.amount + ',' : '');
    const isPaid = bill => (!sure(bill) ? null : bill.paid ? 'Yes, ' + named$(bill) + ' is paid' + (/^Paid \w+ \d+$/.test(bill.when) ? ' (' + bill.when.slice(5) + ')' : '') + '.'
      : 'Not yet. ' + named$(bill) + ' is not marked paid' + (/^Due /.test(bill.when) ? ', due ' + bill.when.slice(4) : '') + '.');
    const isDue = bill => (!sure(bill) ? null : bill.paid ? named$(bill) + ' is already paid' + (/^Paid \w+ \d+$/.test(bill.when) ? ' (' + bill.when.slice(5) + ')' : '') + '.'
      : /^Due /.test(bill.when) ? named$(bill) + ' is due ' + bill.when.slice(4) + '.' : null);
    const nextDue = found => {
      const first = found[0].it, page = now.opened(first.key, first.start), plain$ = by(page, 'stack-sheet-plain').find(node => isA(node, 'stack-n'));
      const due = all(page, node => node.tag === 'div' && node.kids[0] && print(node.kids[0]) === 'Due date')[0], date = due ? print(due.kids[1]) : print(plain$);
      const amount = figure(print(by(page, 'stack-sheet-big')[0]));
      return /^\w+\.? \d+$/.test(date) ? 'Not in this pay period. ' + first.name + (amount ? ', ' + amount + ',' : '') + ' is next due ' + date + '.' : null;
    };
    const allBills = () => {
      const total = pair(print(now.head('bills')));
      if (!total || !bills.length || !bills.every(sure)) return null;
      const open = bills.filter(bill => !bill.paid);
      return 'Bills: ' + total[0] + ' of ' + total[1] + ' is paid' + (open.some(b => b.key.startsWith('mortgage:')) ? ', without the mortgage' : '') + '.\n'
        + (open.length ? 'Still to pay:\n' + open.map(bill => bill.name + (bill.amount ? ', ' + bill.amount : '') + (/^Due /.test(bill.when) ? ', due ' + bill.when.slice(4) : '')).join('\n') : 'Nothing is left to pay.');
    };
    const list = (facts, names) => names.filter(name => facts[name]).map(name => name.toLowerCase() + ' ' + facts[name]).join(', ');
    const CARD = ['Minimum', 'Spent', 'Charges', 'Paid back', 'Earlier purchases to repay', 'Over the limit by', 'Payment sent'];
    const owedOn = card => {
      const facts = now.facts(card.id);
      if (!facts['Still owing'] || !facts['Paid back']) return null;
      return card.name + ': still owing ' + facts['Still owing'] + (now.running ? ' in this pay period' : '') + ' (' + list(facts, CARD) + ').' + (card.balance ? ' Last balance ' + card.balance + '.' : '');
    };
    const allCards = () => { const total = pair(print(by(now.page, 'stack-credit-figure')[0])); return total && !by(now.page, 'stack-credit-subtotal').length ? 'Credit: ' + total[0] + ' paid back of ' + total[1] + '.' : null; };
    const goalOf = need => goal => {
      const facts = now.facts(goal.id);
      return need.every(name => facts[name]) ? goal.name + ': ' + list(facts, ['Goal', 'Funded', 'Spent', 'Remaining']) + '.' : null;
    };
    const incomeOf = who => {
      const amount = now.amount(who), name = { dale: 'Dale\u2019s income', amanda: 'Amanda\u2019s income', other: 'Other income' }[who];
      if (!amount) return null;
      const own = (Array.isArray(view.income) ? view.income : []).filter(x => x && (x.incomeClass === who || (who === 'other' && !['dale', 'amanda'].includes(x.incomeClass))) && day(x.date));
      const state = x => (x.status === 'received' ? 'in since ' + day(x.date) : (x.status === 'arriving' || x.status === 'planned') && x.settlement === 'upcoming' ? 'expected ' + day(x.date) : null);
      if (now.running && !own.every(state)) return null; // late, or not clear whether it came
      return name + ': ' + amount + (now.running && own.length ? ', ' + own.map(state).join(', ') : '') + '.';
    };
    const about = x => (!x ? null : x.kind === 'row' ? leftOf(x.it) || spentOn(x.it) : x.kind === 'bill' ? isDue(x.it) : x.kind === 'card' ? owedOn(x.it) : x.kind === 'goal' ? goalOf(['Goal', 'Funded'])(x.it)
      : x.kind === 'later' ? nextDue([x]) : x.kind === 'line' ? ofLine(x.it.name) : x.kind === 'head' ? { Budget: whole(true), Bills: allBills(), Credit: allCards() }[x.it.name] || null : null);
    const surplus = () => {
      const amount = now.amount('surplus'), note = print(by(now.line('surplus'), 'wf-asof')[0]);
      return amount ? 'The surplus' + (now.running ? ' for this pay period' : '') + ' is ' + amount + '.' + (note ? ' ' + note + '.' : '') : null;
    };
    const ofLine = name => {
      if (/^Surplus/.test(name)) return surplus();
      if (name === 'Credit') return allCards();
      const line = all(now.page, node => isA(node, 'wf-line') && print(by(node, 'lab')[0]) === name)[0], amount = line && now.amount(line.attr['data-row']);
      return amount ? name + ': ' + amount + '.' : null;
    };
    const each = (found, use) => say(found.map(x => (x ? use(x.it) : null)));

    const asks = /\?\s*$/.test(String(text)) || (OPENS.has(asked[0]) && !(/^ha(?:s|ve)$/.test(asked[0]) && VERBS.has(asked[1])));
    if (!asks && asked.some(w => VERBS.has(w))) return null;
    if (!asked.length || (!asked.some(w => TRIGGERS.includes(w)) && !has('whats', 'what', 'how', 'hows', 'about', 'when', 'whens'))) return null;
    if (has('surplus')) return !rest('surplus').length ? say([surplus()]) : null;

    if (has('income', 'incomes', 'salary', 'paycheck', 'paycheque') || (has('paid', 'pay') && has('dale', 'amanda') && !rest('income').filter(w => w !== 'dale' && w !== 'amanda' && w !== 'dales' && w !== 'amandas').length)) {
      const left = rest('income'), who = find(left, 'person');
      if (who) return say([incomeOf(who[0].it)]);
      return !left.length && now.amount('total') ? say([...['dale', 'amanda', 'other'].map(incomeOf), 'Total income: ' + now.amount('total') + '.']) : null;
    }

    if (has('due', 'when', 'whens') || (has('next') && has('bill'))) {
      const left = rest('due'), here = pointed(left, 'bill');
      if (here) return each(here, isDue);
      if (!left.length) return has('bills') || has('next') ? say([allBills()]) : null;
      const found = find(left, 'bill');
      if (found) return each(found, isDue);
      const later = now.running ? find(left, 'later') : null;
      return later ? say([nextDue(later)]) : null;
    }

    if (has('bills') && !rest('bills').length) return say([allBills()]);

    if (has('owe', 'owes', 'owed', 'owing', 'balance', 'minimum', 'card', 'cards') || (has('back', 'off') && has('pay', 'paid'))) {
      const left = rest('owe'), here = pointed(left, 'card'), found = find(left, 'card');
      const needed = card => (has('balance') && !card.balance ? null : owedOn(card));
      if (here) return each(here, needed);
      if (found) return each(found, needed);
      return !left.length && has('cards') && !has('balance', 'minimum') ? say([allCards()]) : null;
    }

    if (has('over') && !has('left', 'remaining') && !rest('over').length && has('which', 'what', 'any', 'anything', 'budgets', 'lines')) {
      const lines = rows.filter(row => isNum(row.planned)), over = lines.filter(row => row.overspend > 0);
      return lines.length && lines.every(known) ? say(over.length ? over.map(leftOf) : ['No budget line is over.']) : null;
    }

    if (has('left', 'leftover', 'remaining', 'over') || /\b(?:can|do) (?:we|i) still spend\b|\bstill have\b/.test(asked.join(' '))) {
      const left = rest('left'), here = pointed(left, 'row', 'goal', 'card', 'head');
      const use = x => (!x ? null : x.kind === 'goal' ? goalOf(['Remaining'])(x.it) : x.kind === 'row' ? leftOf(x.it) : about(x));
      if (here) return say(here.map(use));
      if (!left.length) return has('budget', 'spend') ? say([whole(true)]) : null;
      const found = find(left, 'row', 'goal', 'card');
      return found ? say([use(found[0])]) : null;
    }

    if (has('spent', 'spend', 'spending')) {
      const left = rest('spent'), here = pointed(left, 'row', 'goal', 'head');
      if (here) return say(here.map(x => (!x ? null : x.kind === 'row' ? spentOn(x.it) : x.kind === 'goal' ? goalOf(['Spent'])(x.it) : x.it.name === 'Budget' ? whole(false) : null)));
      if (pointed(left, 'buy')) {
        const names = [...new Set(picks.map(pick => words(pick.name).join(' ')))], found = names.length === 1 ? buys.filter(buy => buy.group === 'shop:' + names[0]) : [];
        return found.length ? say([spentAt(found)]) : null;
      }
      if (!left.length) return !has('at', 'on') && (has('spent') || has('how', 'what')) ? say([whole(false)]) : null;
      const row = has('at') ? null : find(left, 'row', 'goal'), shop = find(left, 'shop');
      if (row && shop && !within(words(row[0].name), left)) return null;
      return row ? say([row[0].kind === 'row' ? spentOn(row[0].it) : goalOf(['Spent'])(row[0].it)]) : shop ? say([spentAt(shop.map(x => x.it))]) : null;
    }

    if (has('paid', 'pay')) {
      const left = rest('paid'), here = pointed(left, 'bill', 'card'), found = here || find(left, 'bill', 'card'), later = !found && now.running ? find(left, 'later') : null;
      return later ? say([nextDue(later)]) : found ? say(found.map(x => (!x ? null : x.kind === 'bill' ? isPaid(x.it) : owedOn(x.it)))) : null;
    }

    if (has('saved', 'save', 'funded', 'need', 'needed', 'needs', 'goal')) {
      const left = rest('goal'), found = pointed(left, 'goal') || find(left, 'goal');
      return found ? each(found, goalOf(['Goal', 'Funded'])) : null;
    }

    const left = rest('about'), here = picks.length && has('this', 'that', 'it', 'these', 'those') ? pointed(left, 'row', 'bill', 'card', 'goal', 'line', 'head') : null;
    if (here) return say(here.map(about));
    const found = has('about', 'hows', 'how', 'whats', 'what') && !has('this', 'that', 'it', 'dale', 'amanda') ? find(left, 'row', 'bill', 'card', 'goal') : null;
    return found && found.length === 1 ? say([about(found[0])]) : null;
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
const mine = { name: 'Money', side: 'right', anim: null, who: 'dale', seen: '' };
try {
  const kept = JSON.parse(localStorage.getItem(KEY)) || {};
  if (typeof kept.name === 'string' && kept.name.trim()) mine.name = kept.name.trim().slice(0, 12);
  if (kept.side === 'left') mine.side = 'left';
  if (typeof kept.anim === 'boolean') mine.anim = kept.anim;
  if (Object.hasOwn(PEOPLE, kept.who)) mine.who = kept.who;
  if (/^msg-[0-9a-f]{32}$/.test(kept.seen)) mine.seen = kept.seen;
} catch { /* blocked or unreadable: the defaults */ }
const keep = () => {
  const { name, side, anim, who, seen } = mine;
  try { localStorage.setItem(KEY, JSON.stringify({ name, side, anim, who, seen })); } catch { /* this visit only */ }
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
el.msg = h('input', { id: 'money-msg', type: 'text', autocomplete: 'off', autocapitalize: 'sentences', enterkeyhint: 'send', maxlength: '500' });
el.gear = h('button', { id: 'money-gear', class: 'money-rb', type: 'button', 'aria-label': 'Settings' }, h('span', {},
  s('svg', { viewBox: '0 0 18 18', 'aria-hidden': 'true', ...stroke(1.8) }, s('path', { d: 'M2 5h6M13 5h3M2 13h3M10 13h6' }),
    s('circle', { cx: '10.5', cy: '5', r: '2.3' }), s('circle', { cx: '7.5', cy: '13', r: '2.3' }))));
el.send = h('button', { id: 'money-send', class: 'money-rb', type: 'submit', 'aria-label': 'Send' }, h('span', {},
  s('svg', { viewBox: '0 0 20 20', 'aria-hidden': 'true', ...stroke(2.4) }, s('path', { d: 'M10 16V4M5 9l5-5 5 5' }))));
el.bar = h('form', { id: 'money-bar' }, el.who, el.msg, el.gear, el.send);
el.comp = h('section', { id: 'money-comp', hidden: true }, el.handle, el.log, el.picks, el.hints, el.bar);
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
 * tapped Yes or No answers) and going (this page is delivering it), a line of Money's also to (the message it answers) and past (the server
 * no longer has it) */
const ui = { comp: false, box: false, used: false, answering: 0, set: false, unseen: false, signedOut: false };
let chat = [], picks = [];
const WAIT_MS = 5 * 60 * 1000;
const open = m => m.remote && (m.state === 'sending' || m.state === 'sent');
const waiting = () => chat.some(m => (open(m) || m.remote && m.state === 'maybe') && Date.now() - m.since < WAIT_MS);
const busy = () => ui.answering > 0 || waiting();

/* ---------------------------------------------------------------- what can be pointed at: what the page shows, read from the page */
const TAPS = '.stack-sheet-tx > li, .sc-acct, #stack-root [data-stack-sheet], #stack-root .wf-card, #stack-root .wf-line:not(:has(> .wf-toggle)), #stack-root .wf-line > .wf-toggle, #stack-root .wf-slab, '
  + '#stack-root [data-stack-card] > summary, #stack-root [data-stack-credit-toggle]';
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
  } else if (node.matches('summary, [data-stack-credit-toggle]')) put('card', { name: at('.sc-t') || at('.stack-credit-title') });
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
    ui.comp = true; ui.box = chat.length > 0; root.classList.add('money-picking'); el.comp.hidden = false;
    watch.observe(document.getElementById('stack-root'), { childList: true, subtree: true });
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
 * The press has to begin and to end on it; Enter on a focused button waits the same time. A tap that comes too early does nothing. */
const STILL_MS = 700, LOOK_MS = 100;
const GAP_MS = 7 * LOOK_MS; // a slow phone looks less often; after a longer gap nobody can say what was on the screen
const still = new Map(); // button -> { at, since }: where it was seen last, and since when it has been there
let looking = 0, looked = 0, press = null;
function spot(b) {
  const r = b.getBoundingClientRect(), box = el.log.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2;
  if (document.hidden || !r.width || r.top < box.top - 1 || r.bottom > box.bottom + 1) return null;
  return b.contains(document.elementFromPoint(x, y)) ? { x, y } : null;
}
const sameSpot = (a, b) => !!a && !!b && Math.abs(a.x - b.x) <= 1 && Math.abs(a.y - b.y) <= 1;
function look() {
  const now = performance.now(), blind = now - looked > GAP_MS; looked = now;
  for (const [b, was] of still) {
    if (!b.isConnected) { still.delete(b); continue; }
    const at = spot(b);
    if (blind || !sameSpot(at, was.at)) still.set(b, { at, since: now });
  }
}
const steady = b => { const was = still.get(b), now = performance.now(); return !!was && now - looked <= GAP_MS && now - was.since >= STILL_MS && sameSpot(spot(b), was.at); };
function carefully(b, act) {
  still.set(b, { at: null, since: performance.now() });
  b.addEventListener('pointerdown', () => { press = { b, ok: steady(b) }; });
  b.addEventListener('click', e => {
    const p = press; press = null;
    if (steady(b) && !(e.detail > 0 && p && (p.b !== b || !p.ok))) act();
  });
  return b;
}
// Only Money's fixed question, the last word of its line. "What would you like me to do?" is no yes or no.
const asksYes = m => !!m && m.who === 'money' && /(?:^|\s)OK\?$/.test(m.text.trim());
// Money's questions that still wait for a yes or a no. A tapped answer closes the one it names. A typed yes or no
// closes a question only when it is the only one: with two open, Money asks which one is meant. Any other message closes none.
const SAYS = /^(?:y|yes|yep|yeah|yup|ok|okay|sure|no|nope|nah|do it|go ahead|please do|cancel|stop|leave it)\b/i;
function questions(upTo = chat, without = null) {
  let list = [];
  for (const m of upTo) {
    if (m === without) continue;
    if (m.who === 'money') { if (m.to) list = list.filter(q => q.to !== m.to); if (m.to && !m.past && asksYes(m)) list.push(m); }
    else if (m.remote && ['sending', 'sent', 'maybe', 'answered', 'gone'].includes(m.state)) list = m.line ? list.filter(q => q.id !== m.line) : list.length === 1 && SAYS.test(m.text) ? [] : list;
  }
  return list;
}
// May this undelivered message still be sent? An answer only while it is the last word on a question that is as it was: nothing
// from Money about it since, and no other answer to it, whatever became of that one. A typed yes or no names no question, so
// it goes stale with anything new from Money as well.
function canAgain(m) {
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

const NOTE = { failed: 'Not delivered.', maybe: 'Maybe not delivered.', busy: 'Too many at once. Try again in a few minutes.', out: 'You are signed out. Reload the page and sign in.', refused: 'This could not be sent.', gone: 'No answer came. Please ask again.', changed: 'This question has changed. Please look again.' };
const noteOf = m => (!m.remote || m.who === 'money' ? '' : NOTE[open(m) && Date.now() - m.since >= WAIT_MS ? 'gone' : m.state] || '');
function draw(m, before) {
  const me = m.who !== 'money', last = me ? before.findLast(x => x.who !== 'money') : null;
  const about = m.picks && m.picks.length ? m.picks.join(', ') : '';
  const node = h('li', { class: 'money-line ' + (me ? 'money-me' : 'money-it'), 'data-who': m.who },
    h('small', { class: me && (about || !last || last.who !== m.who) ? '' : 'money-sr' }, me ? PEOPLE[m.who] + (about ? ' about ' + about : '') : mine.name),
    h('p', {}, m.text));
  m.node = node; m.note = null;
  return node;
}
const signOf = m => noteOf(m) + (canAgain(m) ? '+' : '');
function drawNote(m) {
  const note = noteOf(m), sign = signOf(m);
  if (m.note === sign) return;
  m.note = sign;
  m.node.querySelector('.money-note')?.remove();
  if (note) m.node.append(h('div', { class: 'money-note' }, h('span', {}, note),
    canAgain(m) && carefully(h('button', { type: 'button' }, 'Send again'), () => { if (!canAgain(m)) return; m.state = 'sending'; m.going = true; m.since = Date.now(); deliver(m); drawComp(); })));
}
function drawComp(jump) {
  if (!ui.comp) return Bot.mood();
  const h0 = el.comp.offsetHeight, log = el.log, box = ui.box && chat.length > 0;
  el.comp.setAttribute('aria-label', mine.name);
  el.handle.hidden = !chat.length; el.handle.setAttribute('aria-expanded', String(box)); el.handle.setAttribute('aria-label', box ? 'Hide the conversation' : 'Show the conversation');
  log.hidden = !box; log.setAttribute('aria-label', 'Conversation with ' + mine.name);
  const asked = questions();
  // The buttons of a question stay the same ones as long as it is open, so that a redraw does not take one from under a finger.
  log.querySelectorAll('.money-wait, .money-quick').forEach(e => { if (!asked.some(q => q.chips === e)) e.remove(); });
  log.querySelectorAll('.money-line').forEach(e => { if (!chat.some(m => m.node === e)) e.remove(); });
  chat.forEach((m, i) => { if (!m.node?.isConnected) { log.append(draw(m, chat.slice(0, i))); if (!jump) m.node.classList.add('money-new'); } drawNote(m); });
  for (const q of asked) {
    q.chips ||= h('li', { class: 'money-quick', role: 'group', 'aria-label': 'Answer to: ' + q.text.slice(0, 80) }, ['Yes', 'No'].map(t =>
      carefully(h('button', { type: 'button', class: t === 'Yes' ? 'money-yes' : '' }, t), () => { if (questions().includes(q)) say(t, q); })));
    for (const b of q.chips.children) if (!still.has(b)) still.set(b, { at: null, since: performance.now() });
    if (q.node.nextSibling !== q.chips) q.node.after(q.chips);
  }
  if (busy()) log.append(h('li', { class: 'money-line money-it money-wait', 'aria-hidden': 'true' }, h('span', { class: 'money-dots' }, h('i'), h('i'), h('i'))));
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
  Bot.mood();
}
// To the newest line, but never while a finger is on the conversation: then as soon as it has gone.
let finger = false, missed = false;
function toEnd() { if (finger) missed = true; else el.log.scrollTop = el.log.scrollHeight; }
el.log.addEventListener('pointerdown', () => { finger = true; });
for (const end of ['pointerup', 'pointercancel']) document.addEventListener(end, () => { if (finger && missed) setTimeout(toEnd, 60); finger = missed = false; }, true);
// How tall the bar is once every movement has ended: never more than half of what is visible.
const tall = () => Math.min(el.stage.offsetHeight / 2, [...el.comp.children].reduce((t, e) => t + (e === el.log ? (e.hidden ? 0 : e.scrollHeight) : e.offsetHeight), 0));
const pad = () => { if (ui.comp) root.style.setProperty('--money-pad', tall() + 44 + 'px'); };
const ready = () => { const empty = !el.msg.value.trim(); el.send.setAttribute('aria-disabled', String(empty)); el.gear.hidden = !empty; };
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
el.bar.addEventListener('submit', e => { e.preventDefault(); const t = el.msg.value.trim(); if (!t) return el.msg.focus(); el.msg.value = ''; say(t); });
{
  let y0 = null, moved = false; const k = el.handle;
  k.addEventListener('pointerdown', e => { y0 = e.clientY; moved = false; k.setPointerCapture(e.pointerId); });
  k.addEventListener('pointermove', e => { if (y0 === null || moved) return; const d = e.clientY - y0; if (Math.abs(d) > 22) { moved = true; setBox(d < 0); } });
  for (const end of ['pointerup', 'pointercancel']) k.addEventListener(end, () => { y0 = null; });
  k.addEventListener('click', () => { if (!moved) setBox(!ui.box); moved = false; });
}

/* ---------------------------------------------------------------- the conversation */
function quickAnswer(text, about) {
  try {
    const ctx = StackBlocks.context(), pile = document.querySelector('#stack-root [data-stack-pile]');
    return Quick.answer(text, { ctx, picks: about, html: pile && pile.outerHTML, sheet: (key, start) => StackSheet.html(start ? { ...ctx, selectedPeriodKey: start } : ctx, key),
      money: (v, o) => StackBlocks.money(v, o), billName: label => StackBlocks.billName(label), rangeLabel: v => StackBlocks.rangeLabel(v),
      savedClose: !!document.querySelector('#stack-root [data-saved-close]'), stale: root.hasAttribute('data-page-day-passed') });
  } catch { return null; }
}
function say(text, question = null) {
  text = text.trim(); if (!text) return;
  // A tapped yes or no is about its question and nothing else: what is pointed at waits for the next message.
  const about = ui.used || question ? [] : picks, m = { who: mine.who, text, picks: about.map(p => p.name), line: question && question.id };
  const answer = question ? null : quickAnswer(text, about.length ? about : picks);
  chat.push(m); ui.box = true; if (!question) ui.used = true;
  if (answer) {
    ui.answering++;
    setTimeout(() => { ui.answering--; arrive({ who: 'money', text: answer }); }, 450);
  } else {
    m.remote = m.going = true; m.state = 'sending'; m.since = Date.now();
    m.nonce = [...crypto.getRandomValues(new Uint8Array(16))].map(b => b.toString(16).padStart(2, '0')).join('');
    // Only the printed fields and the page's own row reference; the key is this page's.
    m.about = about.map(({ key, ...shown }) => shown);
    deliver(m);
  }
  drawComp();
}
function arrive(m) {
  chat.push(m); trim();
  el.live.textContent = ''; setTimeout(() => { el.live.textContent = mine.name + ': ' + m.text; }, 40);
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
let line = Promise.resolve(); // one after the other, in the order they were written
function deliver(m) {
  line = line.then(async () => {
    let state = 'failed';
    try {
      const r = await talk({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ who: m.who, text: m.text, picks: m.about || [], nonce: m.nonce, line: m.line || null }) });
      if (r.type === 'opaqueredirect' || r.status === 401) state = 'out';
      else if (r.status === 429) state = 'busy';
      else if (r.status === 409) state = 'changed';
      else if (r.status === 400 || r.status === 403 || r.status === 404) state = 'refused';
      else if (r.ok) { const { message } = await r.json(); m.id = message.id; state = message.state; }
    } catch { /* no connection: not delivered */ }
    // An answer that came while this was on its way has already closed it.
    if (m.state === 'sending') m.state = state;
    m.going = false;
    // The server knows better: this page's question is over. What it has, the newer question or the other answer, comes at once.
    if (m.state === 'changed') { const q = chat.find(x => x.id === m.line); if (q) q.past = true; await refresh(); }
    drawComp(); plan();
  });
}
let clock = 0, seenMark = '', lastAsk = 0, asking = false;
const pause = () => (waiting() ? 3000 : ui.comp ? 20000 : 120000);
function plan() { clearTimeout(clock); if (!document.hidden && !ui.signedOut) clock = setTimeout(ask, pause()); }
async function refresh() { while (asking) await new Promise(done => setTimeout(done, 50)); lastAsk = 0; await ask(true); }
async function ask(soon) {
  clearTimeout(clock);
  if (document.hidden || ui.signedOut || asking || (soon && Date.now() - lastAsk < 2000)) return plan();
  asking = true; lastAsk = Date.now();
  try {
    const r = await talk({ seen: seenMark });
    if (r.type === 'opaqueredirect' || r.status === 401) ui.signedOut = true;
    else if (r.status === 200) take(await r.json());
  } catch { /* the next time */ }
  asking = false; plan(); Bot.mood();
  if (el.comp.querySelector('.money-wait') && !busy() || chat.some(m => m.node && signOf(m) !== m.note)) drawComp();
}
function take({ mark: now, messages }) {
  const first = !seenMark, another = !first && now.split('.')[0] !== seenMark.split('.')[0];
  seenMark = now;
  const fresh = [];
  for (const m of messages) {
    const have = chat.find(x => x.id === m.id || (m.nonce && x.nonce === m.nonce));
    if (have) { have.id = m.id; if (m.state && (!have.going && have.state !== 'changed' || m.state === 'answered')) have.state = m.state; continue; }
    fresh.push({ id: m.id, who: m.who, text: m.text, picks: m.picks, ...(m.who === 'money' ? { to: m.to } : { line: m.line, remote: true, state: m.state, nonce: m.nonce, about: null, since: Date.now() - m.ago }) });
  }
  // The server began anew and no longer knows what was asked: no answer to it can come.
  if (another) for (const m of chat) if (open(m) && !m.going && !messages.some(x => x.id === m.id)) m.state = 'gone';
  for (const m of chat) if (m.who === 'money' && m.id) m.past = !messages.some(x => x.id === m.id);
  if (first && fresh.length) {
    chat = [...fresh, ...chat]; ui.unseen = !ui.comp && !!fresh.findLast(m => m.who === 'money') && fresh.findLast(m => m.who === 'money').id !== mine.seen;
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
const LEAVE = '.stack-sheet-close, .stack-chip, .stack-now, .stack-refresh, [data-stack-cash-info], .stack-cash-evidence, .sc-go, [data-stack-move], [data-boot-notice], '
  + '.page-day-notice, .app-release-notice, .stack-retry, .sc-completed > summary, .stack-credit-issues, a[href]';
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
  function place() {
    const stage = el.stage.getBoundingClientRect(), a = el.perch.getBoundingClientRect();
    root.style.setProperty('--money-cw', (stage.width >= 700 ? 520 : stage.width - 24) + 'px');
    if (ui.comp) { const low = parseFloat(getComputedStyle(el.comp).bottom), k = .64; at = { x: (stage.width >= 700 ? stage.width / 2 - 260 : 12) + 11, y: stage.height - low - 27 - 30 * k - 1, k }; }
    else at = { x: a.left - stage.left, y: a.top - stage.top, k: 1 };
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
  Bot.place(); if (ui.comp) { pad(); el.log.scrollTop = el.log.scrollHeight; }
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
