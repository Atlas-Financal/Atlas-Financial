'use strict';

// Reads back what the Budget page printed, as text a person would see. Works out no figure.
const path = require('node:path');
const { ROOT } = require('./world');
const { stripMarkup } = require(path.join(ROOT, 'test', 'lib', 'budget-page-harness'));

const attr = (html, name) => (html.match(new RegExp(`${name}="([^"]*)"`)) || [])[1] ?? null;
// '+$1,250.50' -> 125050. A dash, or nothing, -> null.
function cents(text) {
  const m = /([+\u2212\u2013-]?)\s*\$\s*([\d,]+)(?:\.(\d{1,2}))?/.exec(text || '');
  if (!m) return null;
  const value = Number(m[2].replaceAll(',', '')) * 100 + Number((m[3] || '').padEnd(2, '0'));
  return m[1] && m[1] !== '+' ? -value : value;
}
const pair = text => { const [a, b] = String(text || '').split('/'); return { text: String(text || '').trim(), a: cents(a), b: b === undefined ? null : cents(b) }; };
// Items in one list, without being misled by lists inside them.
function rows(html, open) {
  const out = [];
  const starts = [...html.matchAll(open)].map(m => m.index);
  starts.forEach((start, i) => out.push(html.slice(start, starts[i + 1] ?? html.length)));
  return out;
}

// The Bills list has two forms. An open period prints "Paid $50 · Left $38" in whole dollars. A saved one prints each bill with
// its Actual and Remaining to the cent. A row in neither form is kept by its words, so it fails as a row nobody expected.
function readBills(html) {
  const bills = {};
  for (const row of rows(html, /<li class="sc-row|<li><details/g)) {
    const text = stripMarkup(row), sheet = attr(row, 'data-stack-sheet') || '', saved = attr(row, 'data-period-bill');
    const fact = name => cents(stripMarkup((row.match(new RegExp(`<dt>${name}</dt><dd>([^<]*)</dd>`)) || [])[1]));
    let id = 'a row that is not a bill: ' + text, bill = { text, part: { paid: null, left: null }, amount: null, paid: false };
    if (saved) {
      const face = stripMarkup((row.match(/<summary[^>]*>([\s\S]*?)<\/summary>/) || [])[1]), headline = cents(face), left = fact('Remaining');
      id = saved + '@' + attr(row, 'data-bill-date');
      bill = { saved: true, text: face, part: { paid: fact('Actual'), left }, amount: headline === null ? null : Math.abs(headline), paid: attr(row, 'data-bill-status') === 'PAID' && left === 0 };
    } else if (sheet.startsWith('bill:')) {
      id = sheet.slice(5);
      bill = { text, part: { paid: cents((/\bPaid (\$[\d,.]+)/.exec(text) || [])[1]), left: cents((/\bLeft (\$[\d,.]+)/.exec(text) || [])[1]) },
        amount: cents(stripMarkup((row.match(/<span class="sc-a"[^>]*>([\s\S]*?)<\/span>/) || [])[1])), paid: /aria-label="Paid">/.test(row) };
    }
    bills[id in bills ? id + ' a second time' : id] = bill;
  }
  return bills;
}

function readPage(page) {
  const wf = page.blockHtml('waterfall'), cards = page.blockHtml('cards'), credit = page.blockHtml('credit'), timeline = page.blockHtml('timeline');
  const out = { key: page.selectedKey(), lines: {}, unnamed: [], bills: {}, budget: {}, savings: {}, cards: {}, account: null, chips: {}, words: '' };

  for (const row of rows(wf, /<li class="wf-line[^>]*data-row="[^"]+"/g)) {
    const name = attr(row, 'data-row');
    if (name === 'credit') {
      for (const card of rows(row, /<li class="wf-card"/g)) {
        const text = stripMarkup(card).split(' = ')[0];
        if (/^Card payment\b|unidentified/i.test(text)) out.unnamed.push({ text, amount: cents(text) });
      }
      // The line is all Surplus takes off for Credit, or the pair on a closed period that has no such amount. The card payments no card is
      // known for are part of that amount and stand below it by name; they are checked on their own, so they are set apart here.
      const pairText = row.match(/<span class="wf-of">([\s\S]*?)<\/button>/);
      if (pairText) out.creditPair = pair(stripMarkup(pairText[1]));
      const line = pairText ? null : cents(stripMarkup((row.split('</button>')[0].match(/<span class="n"[^>]*>([\s\S]*?)<\/span>/) || [])[1]));
      out.lines.credit = line === null ? null : line - out.unnamed.reduce((sum, u) => sum + (u.amount || 0), 0);
    } else out.lines[name] = cents(stripMarkup((row.match(/<span class="n"[^>]*>([\s\S]*?)<\/span>/) || [])[1]));
  }
  const slab = wf.split('data-row="surplus"')[1] || '';
  out.lines.surplus = cents(stripMarkup((slab.match(/data-source="stackSummary\.surplus\.amount"[^>]*>([\s\S]*?)<\/span>/) || [])[1]));
  out.surplusText = stripMarkup('<div ' + slab);

  const box = name => { const at = cards.indexOf(`data-stack-card="${name}"`); if (at < 0) return null;
    const next = cards.indexOf('data-stack-card="', at + 20); return '<details ' + cards.slice(at, next < 0 ? undefined : next).replace(/<details[^>]*$/, ''); };
  const head = html => html && pair(stripMarkup((html.match(/<span class="sc-f">([\s\S]*?)<\/span>/) || [])[1] || ''));
  const boxes = Object.fromEntries(['bills', 'budget', 'savings', 'billsacct'].map(name => [name, box(name)]));
  out.heads = Object.fromEntries(Object.entries(boxes).map(([name, html]) => [name, head(html)]));
  out.bills = readBills(boxes.bills || '');
  for (const row of rows(boxes.budget || '', /<li class="sc-row[^>]*data-stack-sheet="budget:/g)) {
    const text = stripMarkup(row);
    out.budget[attr(row, 'data-stack-sheet').slice(7)] = { text, ...pair(text.slice(text.search(/[$\u2014]/))) };
  }
  for (const row of rows(boxes.savings || '', /<li class="sc-row/g)) {
    const text = stripMarkup(row), id = attr(row, 'data-stack-sheet');
    if (id) out.savings[id.replace('savings:commitment:', '')] = { text, spent: cents((text.match(/(\S+) spent of/) || [])[1]),
      goal: cents((text.match(/spent of (\S+)/) || [])[1]), a: cents((text.match(/(\S+) of /) || [])[1]), b: cents((text.match(/ of (\S+)/) || [])[1]), funded: /Funded|Completed|^\S+ \S+ Spent/.test(text) };
    else if (/^Unallocated/.test(text)) out.unallocated = cents(text);
  }
  if (boxes.billsacct) out.account = { balance: out.heads.billsacct.a, label: stripMarkup((boxes.billsacct.match(/<span class="sc-s">([\s\S]*?)<\/span>/) || [])[1] || ''),
    rows: rows(boxes.billsacct, /<li class="sc-row/g).map(row => ({ text: stripMarkup(row), into: /Money in/.test(row), amount: cents(stripMarkup(row).match(/[+$][^ ]*\$?[\d,.]+$/)?.[0]) })) };

  out.creditHead = pair(stripMarkup((credit.match(/data-stack-credit-total[^>]*>([\s\S]*?)<\/span><\/span>/) || [])[1] || ''));
  for (const row of rows(credit, /<button class="stack-credit-line"/g)) {
    const id = (attr(row, 'data-stack-sheet') || '').replace('card:', '');
    out.cards[id] = { balance: cents(stripMarkup((row.match(/<small class="stack-credit-bal"[^>]*>([\s\S]*?)<\/small>/) || [])[1])),
      ...pair(stripMarkup((row.match(/<span class="stack-credit-fig[^>]*>([\s\S]*?)<\/button>/) || [])[1] || '')) };
  }
  // What each card was used for, from its own detail sheet: a dash is null, and a sheet with no such line is undefined.
  for (const [id, row] of Object.entries(out.cards)) {
    const spent = /\bSpent (\$[\d,.]+|\u2014)/.exec(stripMarkup(page.sandbox.StackSheet.html(page.context(), 'card:' + id)));
    row.spent = spent ? cents(spent[1]) : undefined;
  }
  for (const chip of rows(timeline, /<button[^>]*data-stack-period="/g))
    out.chips[attr(chip, 'data-stack-period')] = cents(stripMarkup((chip.match(/data-stack-chip-amount[^>]*>([\s\S]*?)<\/span>/) || [])[1]));
  const all = [wf, cards, credit, timeline].join(' ');
  out.words = stripMarkup(all) + ' ' + [...all.matchAll(/(?:aria-label|aria-description|title)="([^"]*)"/g)].map(m => m[1]).join(' ');
  return out;
}

// Every detail sheet the rows on the page open, as the app itself builds it when a row is pressed.
function sheets(page) {
  const keys = new Set(['waterfall', 'cards', 'credit'].flatMap(block => [...page.blockHtml(block).matchAll(/data-stack-sheet="([^"]+)"/g)].map(m => m[1])));
  return [...keys].map(key => {
    let html = null;
    try { html = page.sandbox.StackSheet.html(page.context(), key.replaceAll('&amp;', '&')); } catch (error) { return { key, error: error.message, words: '' }; }
    return { key, opens: !!html, words: stripMarkup(html) + ' ' + [...String(html || '').matchAll(/(?:aria-label|aria-description|title)="([^"]*)"/g)].map(m => m[1]).join(' ') };
  });
}

// Every printed figure by name, to compare one page with another.
function facts(p) {
  const out = {};
  const put = (name, value) => { out[name] = value; };
  for (const [name, value] of Object.entries(p.lines)) put('line ' + name, value);
  p.unnamed.forEach(row => put('line ' + row.text, row.amount));
  for (const name of ['bills', 'budget', 'savings', 'billsacct']) put('card ' + name, p.heads[name]?.text || null);
  put('card credit', p.creditHead.text || null);
  for (const kind of ['bills', 'budget', 'savings', 'cards']) for (const [id, row] of Object.entries(p[kind])) put(`${kind} row ${id}`, kind === 'cards' ? `${row.balance === null ? '\u2014' : '$' + (row.balance / 100).toFixed(2)} owed, ${row.text}` : row.text);
  if (p.unallocated !== undefined) put('savings unallocated', p.unallocated);
  return out;
}

// The same, with each bill in few words and whole dollars, to compare an open page with a saved one.
function brief(p) {
  const out = facts(p), whole = c => (c === null ? '\u2014' : '$' + Math.round(c / 100));
  for (const [id, b] of Object.entries(p.bills)) out['bills row ' + id] = b.paid ? 'paid ' + whole(b.amount)
    : b.part.paid && b.part.left ? `paid ${whole(b.part.paid)}, left ${whole(b.part.left)}` : 'due ' + whole(b.amount);
  return out;
}

module.exports = { brief, readBills, sheets, readPage, facts, cents };
