'use strict';
// Which parts of a page the household can see, read from markup alone (#1725). An independent tag walker, not the
// page's own code: enough for the repository's static and generated markup (elements, void elements, comments,
// text). Content of <script>, <style> and <template> is skipped. An element whose own attributes carry the boolean
// `hidden` attribute (not aria-hidden, not a data-* name) hides itself and everything inside it.
const fs = require('node:fs');
const path = require('node:path');

const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']);
const RAW = new Set(['script', 'style', 'template']);
// Attribute names and values, read one attribute at a time, so a word inside a quoted value (class="panel hidden",
// title='x hidden') is never taken for an attribute name.
function attributes(raw) {
  const out = new Map();
  const attr = /([^\s"'>\/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let m;
  while ((m = attr.exec(raw))) {
    const name = m[1].toLowerCase();
    if (!out.has(name)) out.set(name, m[2] ?? m[3] ?? m[4] ?? '');
  }
  return out;
}
const hasHidden = attrs => attributes(attrs).has('hidden');
const idOf = attrs => { const value = attributes(attrs).get('id'); return value == null || value === '' ? null : value; };
const decode = text => text.replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
  .replace(/&#39;/g, "'").replace(/&#x27;/g, "'").replace(/&minus;/g, '−').replace(/&amp;/g, '&');

// ids: every id with whether it is hidden (itself or by an ancestor) and its raw attributes.
// text: the shown text runs, whitespace-collapsed, joined with ' | '.
function walk(html) {
  const stack = [], ids = new Map(), shown = [];
  const token = /<!--[\s\S]*?-->|<\/([a-zA-Z][\w-]*)\s*>|<([a-zA-Z][\w-]*)((?:"[^"]*"|'[^']*'|[^'">])*)>|([^<]+)|</g;
  let m;
  while ((m = token.exec(html))) {
    if (m[1]) {
      const name = m[1].toLowerCase();
      for (let i = stack.length - 1; i >= 0; i--) if (stack[i].name === name) { stack.length = i; break; }
    } else if (m[2]) {
      const name = m[2].toLowerCase(), attrs = m[3] || '';
      const self = hasHidden(attrs), under = stack.some(row => row.hidden);
      const id = idOf(attrs);
      if (id) ids.set(id, { hidden: self || under, self, attrs, names: attributes(attrs) });
      if (RAW.has(name)) {
        const end = new RegExp('</' + name + '\\s*>', 'ig');
        end.lastIndex = token.lastIndex;
        const close = end.exec(html);
        token.lastIndex = close ? end.lastIndex : html.length;
        continue;
      }
      if (!VOID.has(name) && !/\/\s*$/.test(attrs)) stack.push({ name, hidden: self });
    } else if (m[4] != null) {
      if (!stack.some(row => row.hidden) && m[4].trim()) shown.push(decode(m[4]).replace(/\s+/g, ' ').trim());
    }
  }
  return { ids, text: shown.join(' | ') };
}

// The Budget page document `/` serves (server.js sends public/index.html with one build-label replacement; the
// suite that relies on this checks that source shape itself).
function servedBudget(root = path.join(__dirname, '..', '..')) {
  return walk(fs.readFileSync(path.join(root, 'public', 'index.html'), 'utf8'));
}

// The mounts the plan page writes its diagnostic estimates into. On the served page each sits under a hidden root.
const DIAGNOSTIC_MOUNTS = ['status-band', 'cap-headline', 'budget-out', 'hero-ledger', 'hero-tiles', 'major-plans-list', 'risk-list',
  'payday-answer-body', 'plan-mission', 'nextmove-card', 'score-note', 'priorities-ledger', 'cap-split', 'agenda-14', 'wk-cards'];

const money = n => (n < 0 ? '−$' : '$') + Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

module.exports = { walk, attributes, servedBudget, DIAGNOSTIC_MOUNTS, money };
