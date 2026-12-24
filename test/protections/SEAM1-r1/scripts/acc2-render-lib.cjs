'use strict';
// Read-only render + field collector: lines 107-363 of ACC2-r1/run-acc2.cjs copied verbatim (VM Stack render, HTML readers,
// collectActuals), wrapped in a factory over one tree's public/ and Forecast. Used by the SEAM1-r2 drill only.
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
module.exports = function createRenderLib(PUB, F) {
// ---------------------------------------------------------------- VM stack ---
function makeEnv() {
  const W = { pageYOffset: 0, scrollTo() {}, addEventListener() {} };
  const el = () => ({ style: {}, dataset: {}, classList: { add() {}, remove() {}, contains() { return false; }, toggle() {} },
    setAttribute() {}, getAttribute() { return null; }, appendChild() {}, addEventListener() {}, removeAttribute() {},
    querySelector() { return null; }, querySelectorAll() { return []; }, innerHTML: '', textContent: '' });
  const doc = { addEventListener() {}, removeEventListener() {}, getElementById() { return null; }, querySelector() { return null; },
    querySelectorAll() { return []; }, createElement() { return el(); }, createTextNode() { return el(); },
    body: el(), head: el(), readyState: 'complete',
    documentElement: { style: { setProperty() {}, removeProperty() {} }, classList: { add() {}, remove() {}, contains() { return false; } }, scrollTop: 0 } };
  W.document = doc;
  const sandbox = { window: W, document: doc, console, Intl, Date, Number, Math, String, Array, Object, JSON, Map, WeakMap, Set,
    RegExp, Promise, Symbol, Error, parseInt, parseFloat, isNaN, isFinite, Reflect };
  vm.createContext(sandbox);
  const read = f => fs.readFileSync(path.join(PUB, f), 'utf8');
  vm.runInContext(read('stack-shell.js'), sandbox, { filename: 'stack-shell.js' });
  const B = W.StackBlocks;
  sandbox.StackBlocks = B; sandbox.globalThis = sandbox;
  const regs = {};
  B.register = (name, fn) => { regs[name] = fn; };
  for (const f of ['stack-waterfall.js', 'stack-cards.js', 'stack-credit.js', 'stack-sheet.js'])
    if (fs.existsSync(path.join(PUB, f))) vm.runInContext(read(f), sandbox, { filename: f });
  return { W, regs, sandbox };
}
let ENV = null;
function renderStack(r) {
  if (!ENV) ENV = makeEnv();
  const { W, regs } = ENV;
  const ctx = { recommendation: r.advice, selectedPeriodKey: r.view.start, data: r.data, plan: r.data.plan, Forecast: F, paydayMarker: null };
  const out = { creditHtml: '', wfHtml: '', cardsHtml: '', errors: [] };
  for (const [name, fnKey] of [['creditHtml', 'credit'], ['wfHtml', 'waterfall'], ['cardsHtml', 'cards']]) {
    const cont = { innerHTML: '', addEventListener() {}, querySelector() { return null; } };
    if (!regs[fnKey]) { out.errors.push(fnKey + ': not registered'); continue; }
    try { regs[fnKey](cont, ctx); out[name] = cont.innerHTML || ''; }
    catch (e) { out.errors.push(fnKey + ': ' + (e && e.message)); out[name] = '<!--ERROR ' + String(e && e.message) + '-->'; }
  }
  out.sheet = key => { try { return W.StackSheet && W.StackSheet.html(ctx, key); } catch (e) { return '<!--ERROR ' + (e && e.message) + '-->'; } };
  return out;
}

// ---------------------------------------------------------------- html readers ---
const textOf = html => String(html == null ? '' : html).replace(/<[^>]*>/g, ' ').replace(/&amp;/g, '&').replace(/&#39;/g, "'")
  .replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();
const smallsOf = html => [...String(html).matchAll(/<small[^>]*>([\s\S]*?)<\/small>/g)].map(m => textOf(m[1])).filter(Boolean);
function parsePairs(html) {
  const out = {};
  for (const m of String(html || '').matchAll(/<dt[^>]*>([\s\S]*?)<\/dt>\s*<dd[^>]*>([\s\S]*?)<\/dd>/g)) out[textOf(m[1])] = textOf(m[2]);
  return out;
}
function parseCredit(html) {
  const res = { headPair: 'NO_CREDIT_BLOCK', headNotes: '', headPartial: 'no', rows: {}, issuesText: '' };
  if (!html) return res;
  if (html.startsWith('<!--ERROR')) { res.headPair = html; return res; }
  const hm = html.match(/<button class="stack-credit-head"[^>]*>([\s\S]*?)<\/button>/) || html.match(/data-stack-credit-toggle[^>]*>([\s\S]*?)<\/button>/);
  if (hm) {
    const headHtml = hm[1];
    res.headNotes = smallsOf(headHtml).join(' ; ');
    const clean = headHtml.replace(/<span class="stack-credit-title">[\s\S]*?<\/span>/, ' ').replace(/<span class="stack-credit-sr">[\s\S]*?<\/span>/, ' ')
      .replace(/<small[^>]*>[\s\S]*?<\/small>/g, ' ');
    res.headPair = textOf(clean);
    res.headPartial = (/Subtotal/.test(headHtml) || /data-stack-credit-partial/.test(headHtml)) ? 'yes' : 'no';
  }
  const rowRe = /<li><button class="stack-credit-line"[^>]*data-stack-sheet="card:([^"]+)"[^>]*>([\s\S]*?)<\/button><\/li>/g;
  for (const m of html.matchAll(rowRe)) {
    const id = m[1], inner = m[2];
    const label = textOf((inner.match(/<b>([\s\S]*?)<\/b>/) || [])[1] || '');
    const balM = inner.match(/data-stack-credit-row-balance[^>]*>([\s\S]*?)<\/small>/);
    let fig = 'NO_FIG';
    const fs = inner.indexOf('<span class="stack-credit-fig stack-n">');
    if (fs >= 0) fig = textOf(inner.slice(fs + '<span class="stack-credit-fig stack-n">'.length));
    res.rows[id] = { label, fig, balance: balM ? textOf(balM[1]) : '' };
  }
  const im = html.match(/<details class="stack-credit-issues"[\s\S]*?<\/details>/);
  if (im) res.issuesText = textOf(im[0]);
  return res;
}
function parseWaterfall(html) {
  const res = { 'wf.pair': 'NO_WATERFALL', 'wf.notes': '', 'wf.creditDed': 'none', 'wf.budget': '', 'wf.bills': '', 'wf.total': '', 'wf.mortgage': '', 'wf.surplus': '' };
  if (!html) return res;
  if (html.startsWith('<!--ERROR')) { res['wf.pair'] = html; return res; }
  const rowAmount = row => {
    const m = html.match(new RegExp(`<li class="wf-line[^"]*" data-row="${row}">([\\s\\S]*?)<\\/li>`));
    if (!m) return 'MISSING';
    let frag = m[1].replace(/<span class="op"[^>]*>[\s\S]*?<\/span>/, '').replace(/<span class="lab">[\s\S]*?<\/span>/, '');
    const n = frag.match(/<span class="n[^"]*"[^>]*>([\s\S]*?)<\/span>/);
    if (n && textOf(n[1])) return textOf(n[1]);
    const t = textOf(frag); const tok = t.match(/[+\u2212]?\$[\d,]+(?:\.\d+)?/);
    return tok ? tok[0] : (t.includes('\u2014') ? '\u2014' : t || '');
  };
  res['wf.budget'] = rowAmount('budget'); res['wf.bills'] = rowAmount('bills'); res['wf.total'] = rowAmount('total'); res['wf.mortgage'] = rowAmount('mortgage');
  const sm = html.match(/<span class="n[^"]*"[^>]*data-source="stackSummary\.surplus\.amount"[^>]*>([\s\S]*?)<\/span>/);
  if (sm && textOf(sm[1])) res['wf.surplus'] = textOf(sm[1]);
  else {
    const si = html.indexOf('data-row="surplus"');
    if (si >= 0) {
      const t = textOf(html.slice(si, si + 1600));
      res['wf.surplus'] = t.includes('\u2014') ? '\u2014' : (t.includes('Waiting for confirmation') ? 'Waiting for confirmation' : 'NO_AMOUNT');
    }
  }
  const ci = html.indexOf('data-row="credit"');
  if (ci >= 0) {
    const seg = html.slice(ci, ci + 2500);
    const bm = seg.match(/<button[^>]*data-wf-toggle="credit"[^>]*>([\s\S]*?)<\/button>/);
    if (bm) {
      const full = bm[0], inner = bm[1];
      const tm = full.match(/title="([^"]*)"/);
      const title = tm ? tm[1] : '';
      const d = title.match(/Credit deduction:\s*(\$[\d,.]+)/);
      res['wf.creditDed'] = d ? d[1] : (/Credit deduction unavailable/.test(title) ? 'unavailable' : (title ? title : 'none'));
      res['wf.notes'] = smallsOf(inner).join(' ; ');
      let clean = inner.replace(/<small[^>]*>[\s\S]*?<\/small>/g, ' ');
      clean = clean.replace(/<span class="lab">[\s\S]*?<\/span>/, ' ');
      const t = textOf(clean).replace(/^[\u2212+\-]\s*/, '').replace(/^Credit\s*/, '').trim();
      res['wf.pair'] = t;
    }
  }
  return res;
}
function parseCards(html) {
  const fields = {};
  const savTargets = [];
  if (!html) return { fields, savTargets };
  if (html.startsWith('<!--ERROR')) { fields['cards'] = html; return { fields, savTargets }; }
  const re = /<details class="sc-card sc-([a-z]+)"/g;
  const starts = [...html.matchAll(re)].map(m => ({ kind: m[1], idx: m.index }));
  for (let i = 0; i < starts.length; i++) {
    const kind = starts[i].kind;
    const chunk = html.slice(starts[i].idx, i + 1 < starts.length ? starts[i + 1].idx : html.length);
    const sumEnd = chunk.indexOf('</summary>');
    const sum = sumEnd >= 0 ? chunk.slice(0, sumEnd) : chunk;
    const figM = sum.match(/<span class="sc-f[^"]*">([\s\S]*?)<\/span>/);
    const fig = figM ? textOf(figM[1]) : '';
    const subM = sum.match(/<span class="sc-s">([\s\S]*?)<\/span>/);
    const sub = subM ? textOf(subM[1]) : '';
    if (kind === 'bills') { fields['bills.head'] = fig; fields['bills.sub'] = sub; }
    if (kind === 'billsacct') { fields['billsacct.head'] = fig; fields['billsacct.sub'] = sub; }
    if (kind === 'budget') {
      fields['budget.head'] = fig; fields['budget.sub'] = sub; fields['budget.cardText'] = textOf(chunk);
      const body = sumEnd >= 0 ? chunk.slice(sumEnd) : '';
      for (const m of body.matchAll(/<li class="sc-row[^"]*"([^>]*)>([\s\S]*?)<\/li>/g)) {
        const attrs = m[1], inner = m[2];
        const lab = textOf((inner.match(/class="sc-n">([\s\S]*?)<\/b>/) || inner.match(/<span class="sc-n">([\s\S]*?)<\/span>/) || [])[1] || '');
        const aM = inner.match(/<span class="sc-a"[^>]*>([\s\S]*)$/);
        const amt = aM ? textOf(aM[1]) : '';
        if (/data-row="budget-reserve"/.test(attrs)) { fields['budget.reserve'] = amt; continue; }
        const idM = attrs.match(/data-stack-sheet="budget:([^"]+)"/);
        const id = idM ? idM[1] : null;
        if (id) fields['budget.row.' + id] = amt;
        if (id === 'other-spending' || lab === 'Other spending') fields['budget.otherRow'] = amt;
      }
    }
    if (kind === 'savings') {
      fields['savings.head'] = fig; fields['savings.sub'] = sub; fields['savings.cardText'] = textOf(chunk);
      const dm = chunk.match(/<p class="sc-d">([\s\S]*?)<\/p>/);
      fields['savings.detail'] = dm ? textOf(dm[1]) : '';
      const body = sumEnd >= 0 ? chunk.slice(sumEnd) : '';
      for (const m of body.matchAll(/<li class="sc-row[^"]*"([^>]*)>([\s\S]*?)<\/li>/g)) {
        const attrs = m[1], inner = m[2];
        const tM = attrs.match(/data-stack-sheet="(savings:[^"]+)"/);
        const target = tM ? tM[1] : null;
        const lab = textOf((inner.match(/class="sc-n">([\s\S]*?)<\/b>/) || inner.match(/<span class="sc-n">([\s\S]*?)<\/span>/) || [])[1] || '');
        const id = target ? target.split(':').pop() : (lab || '').toLowerCase().replace(/[^a-z0-9]+/g, '-');
        const txt = textOf(inner);
        fields['savings.row.' + id + '.text'] = txt;
        fields['savings.row.' + id + '.detail'] = txt;
        if (target) savTargets.push({ id, target });
      }
    }
  }
  return { fields, savTargets };
}

function collectActuals(r, rendered) {
  const A = {}; const { data, advice, view } = r; const ss = (view && view.stackSummary) || {};
  const cr = parseCredit(rendered.creditHtml);
  A['credit.headPair'] = cr.headPair; A['credit.headNotes'] = cr.headNotes; A['credit.headPartial'] = cr.headPartial; A['credit.issuesText'] = cr.issuesText;
  for (const [id, row] of Object.entries(cr.rows)) {
    A['credit.row.' + id] = row.fig; A['credit.row.' + id + '.label'] = row.label; A['credit.row.' + id + '.balance'] = row.balance;
  }
  const credit = ss.credit || {};
  for (const line of (credit.lines || [])) {
    if (!line || !line.id) continue;
    const html = rendered.sheet('card:' + line.id);
    if (html && !String(html).startsWith('<!--ERROR')) {
      for (const [k, v] of Object.entries(parsePairs(html))) A['credit.sheet.' + line.id + '.' + k] = v;
      if (line.minimum && typeof line.minimum.amount === 'number' && line.minimum.amount > 0 && !A['credit.row.' + line.id + '.minimumText']) {
        const m = html.match(/<dt[^>]*>Minimum[\s\S]*?<\/dt>\s*<dd[^>]*>([\s\S]*?)<\/dd>/);
        if (m) A['credit.row.' + line.id + '.minimumText'] = textOf(m[1]);
      }
    } else A['credit.sheet.' + line.id + '.ERROR'] = String(html).slice(0, 120);
  }
  Object.assign(A, parseWaterfall(rendered.wfHtml));
  const cards = parseCards(rendered.cardsHtml);
  Object.assign(A, cards.fields);
  for (const t of cards.savTargets) {
    const html = rendered.sheet(t.target);
    if (html && !String(html).startsWith('<!--ERROR')) for (const [k, v] of Object.entries(parsePairs(html))) A['savings.sheet.' + t.id + '.' + k] = v;
    else A['savings.sheet.' + t.id + '.ERROR'] = String(html).slice(0, 120);
  }
  const surplus = ss.surplus || {};
  A['pub.surplus.amount'] = surplus.amount === undefined ? null : surplus.amount;
  A['pub.surplus.trust'] = surplus.trust === undefined ? null : surplus.trust;
  A['pub.surplus.reason'] = surplus.reason || (Array.isArray(surplus.reasons) ? surplus.reasons.join(',') : '') || '';
  const unconf = Array.isArray(credit.unconfirmedPayments) ? credit.unconfirmedPayments : [];
  A['pub.unassigned'] = Math.round(unconf.reduce((s, p) => s + (p && typeof p.amount === 'number' && p.amount > 0 ? p.amount : 0), 0) * 100) / 100;
  A['pub.postedSent.amount'] = credit.postedSent && typeof credit.postedSent.amount === 'number' ? credit.postedSent.amount : null;
  A['pub.postedSent.unassigned'] = credit.postedSent && typeof credit.postedSent.unassigned === 'number' ? credit.postedSent.unassigned : null;
  const hh = (view.budgetProgress && view.budgetProgress.household) || {};
  A['pub.budget.spent'] = hh.actual && typeof hh.actual.amount === 'number' ? hh.actual.amount : null;
  A['pub.budget.planned'] = hh.planned && typeof hh.planned.amount === 'number' ? hh.planned.amount : null;
  const hb = Array.isArray(view.householdBudget) ? view.householdBudget : [];
  const otherRow = hb.find(x => x && (x.id === 'other-spending' || x.otherSpending === true));
  A['pub.budget.other'] = otherRow ? (typeof otherRow.spent === 'number' ? otherRow.spent : null) : 0;
  const tot = credit.totals || {};
  for (const k of ['deduction', 'minimumsDue', 'minimumsPaid', 'paidBack', 'target']) {
    const f = tot[k];
    A['pub.totals.' + k] = f && typeof f === 'object' && typeof f.amount === 'number' ? f.amount : null;
  }
  for (const line of (credit.lines || [])) {
    if (!line || !line.id) continue;
    for (const k of ['spent', 'paidBack', 'paidToward', 'currentPurchaseRepayment', 'minimum', 'minimumPaid', 'target', 'deduction', 'balance', 'confirmedPaymentSent', 'observedCharges', 'paymentAboveSpending', 'currentPurchaseRemainder', 'stillToPayBack']) {
      const f = line[k];
      A['pub.line.' + line.id + '.' + k] = f && typeof f === 'object' ? (typeof f.amount === 'number' ? f.amount : null) : (typeof f === 'number' ? f : null);
    }
  }
  const bills = ss.bills || {};
  A['pub.bills.other'] = typeof bills.other === 'number' ? bills.other : null;
  let cash = null;
  if (ss.billsAccount && ss.billsAccount.now && typeof ss.billsAccount.now.amount === 'number') cash = ss.billsAccount.now.amount;
  if (cash == null && view.billsAccountPeriodBalance) {
    const bp = view.billsAccountPeriodBalance;
    if (typeof bp.observedCash === 'number') cash = bp.observedCash; else if (typeof bp.amount === 'number') cash = bp.amount;
  }
  if (cash == null && data.liveOverlay && data.liveOverlay.observedCash && Array.isArray(data.liveOverlay.observedCash.accounts)) {
    const a = data.liveOverlay.observedCash.accounts.find(x => x && (x.id === 'chequing-a' || x.accountId === 'chequing-a'));
    if (a && typeof a.value === 'number') cash = a.value;
  }
  if (cash == null && data.plan && data.plan.startingCash && Array.isArray(data.plan.startingCash.breakdown)) {
    const a = data.plan.startingCash.breakdown.find(x => x && x.id === 'chequing-a');
    if (a && typeof a.value === 'number') cash = a.value;
  }
  A['pub.bills.cash'] = cash;
  const ftf = view.fromTodayFunding && typeof view.fromTodayFunding === 'object' ? view.fromTodayFunding : null;
  let availNow = null;
  if (ftf && ftf.availableNow !== undefined) availNow = ftf.availableNow;
  else if (advice.availableNow !== undefined) availNow = advice.availableNow;
  A['pub.availNow'] = availNow;
  let sweep = null;
  if (view.paydaySweep !== undefined) sweep = view.paydaySweep;
  else if (advice.paydaySweep !== undefined) sweep = advice.paydaySweep;
  A['pub.sweep'] = sweep;
  A['(debug.fromTodayFundingKeys)'] = ftf ? Object.keys(ftf).join(',') : 'absent';
  A['(debug.view.paydaySweep)'] = view.paydaySweep === undefined ? 'undefined' : String(view.paydaySweep);
  for (const b of (Array.isArray(view.bills) ? view.bills : [])) if (b && b.id) A['pub.bill.' + b.id + '.date'] = b.date === undefined ? null : b.date;
  return A;
}

  return { renderStack, collectActuals };
};
