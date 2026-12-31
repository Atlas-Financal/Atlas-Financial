'use strict';
// The one rule as plain arithmetic (its sentences: RULE.md), to see whether it gives every figure by hand. No program of Atlas is used.
// It knows no pending rows, no payment that bounces, no line of credit and no plan that is not spent. Every card's statement closes on the 8th.
// `node rule.js` = the table, `node further.js` = the further figures.
const P = [['2026-12-04', '2026-12-17'], ['2026-12-18', '2026-12-31'], ['2027-01-01', '2027-01-14']], SAVED = 0; // the first reading after the period's end saves it; what is seen later counts in the running one
// The four questions for the owner (RULE.md). Q1 stays as on main, not decided; other bench switches remain experimental.
const QUESTIONS = { weeklyBeyondComesOff: false, namedMinimumRepaysOlder: true, payDownCardIsLikeAnyCard: true, partPaidPlannedMinimumRolls: false };
// When does interest lower Surplus? On the line of credit when it is paid (decided December 30: the charge has not left the account). On cards when it is
// charged, as Atlas does and the tech lead ruled (D125); the same sentence would say when it is paid. Asked, not decided. { payDown, everyday }
const INTEREST_WHEN_PAID = { loan: true, payDown: false, everyday: false };
const add = (d, n) => new Date(Date.parse(d) + n * 864e5).toISOString().slice(0, 10), full = d => d.length === 2 ? '2026-12-' + d : d;
const per = d => d < P[0][0] ? -1 : P.findIndex(([, e]) => d <= e);
const nextClose = close => { const d = new Date(close.slice(0, 8) + '01T00:00:00Z'); d.setUTCMonth(d.getUTCMonth() + 1); return d.toISOString().slice(0, 8) + close.slice(8); }; // the statement after it
const closeOf = due => { const m = due.slice(0, 8) + '08'; return add(m, 7) <= due ? m : (() => { const d = new Date(due.slice(0, 7) + '-01T00:00:00Z'); d.setUTCMonth(d.getUTCMonth() - 1); return d.toISOString().slice(0, 8) + '08'; })(); };
function figures(x, sw = {}, ask = QUESTIONS) {
  const [base, extraPlan] = x.options.plan;
  // Per card: what earlier periods counted and is still owed, the same of this one, what is owed though a return landed elsewhere, goal purchases, minimums.
  const cards = {}, card = id => cards[id] ||= { old: 0, now: 0, away: 0, goal: 0, mins: [] };
  const interestWhenPaid = id => sw.interest?.[kindOf(id)] ?? INTEREST_WHEN_PAID[kindOf(id)], kindOf = id => id === 'heloc' ? 'loan' : id === 'triangle' ? 'payDown' : 'everyday';
  const isCard = id => !['chequing-a', 'chequing-b', 'savings'].includes(id), off = [0, 0, 0], spent = [200, 200, 200], bills = [0, 0, 0]; let goalByCash = 0, cash = 0, givenBack = 0, weeklyExcess = 0;
  for (const [id, day, amount, statement] of x.options.minimums || []) for (const mo of sw.jan && day < 28 ? ['2027-01'] : ['2026-12', '2027-01']) { const due = mo + '-' + String(day).padStart(2, '0'); card(id).mins.push({ due, close: closeOf(due), left: amount, amount, planned: !statement }); }
  for (const b of x.options.bills || []) { const p = per('2026-12-' + String(b.day).padStart(2, '0')); bills[p] += b.amount; }
  // A bill stands on its card's list from the day Bills counts it or the card shows it, whichever is first.
  const billAt = r => { const b = (x.options.bills || []).find(o => o.payingAccount === r.acct || o.card === r.acct); return b ? Math.min(per(r.date), per('2026-12-' + String(b.day).padStart(2, '0'))) : per(r.date); };
  const ev = x.rows.map((r, i) => ({ ...r, i, date: full(r.date), seen: full(r.from || r.date) }));
  const known = n => /note|payment: /.test(n || '') && !/Rewards/.test(n);
  // OD-044: a debit from Bills whose card no note tells belongs to the one card that shows the same amount within three days, or else to the
  // one card of which just this amount is expected. Two such cards: nobody's.
  const whose = (r, p) => { if (r.acct !== 'chequing-a') return null; const one = list => new Set(list).size === 1 ? list[0] : null;
    const shown = ev.filter(o => isCard(o.acct) && o.amount === -r.amount && /THANK/.test(o.payee) && Math.abs(Date.parse(o.date) - Date.parse(r.date)) <= 3 * 864e5
      && !ev.some(d => d !== r && known(d.notes) && d.amount === r.amount && x.cardOf(d.notes) === o.acct && Math.abs(Date.parse(o.date) - Date.parse(d.date)) <= 3 * 864e5)).map(o => o.acct);
    if (shown.length) return one(shown);
    return one(Object.entries(cards).filter(([, c]) => Math.max(0, c.old + c.now, ...c.mins.filter(m => per(m.due) >= 0 && m.due <= P[p][1]).map(m => m.left)) === r.amount).map(([id]) => id)); };
  const holds = p => Object.values(cards).reduce((s, c) => s + Math.max(0, Math.max(0, ...c.mins.filter(m => per(m.due) <= p && per(m.due) >= 0 && m.due <= P[p][1]).map(m => m.left)) - c.old - c.now), 0);
  const fig = {};
  for (let p = 0; p < 3; p++) {
    for (const c of Object.values(cards)) { c.old += c.now; c.now = 0; }
    const mine = ev.filter(r => { const q = per(r.date); return q === p || q < p && r.from && per(full(r.from)) === p && add(P[q][1], 1 + SAVED) < full(r.from); }).filter(r => !(r.from && per(r.date) === p && add(P[p][1], 1 + SAVED) < full(r.from)));
    // Everything the card was charged in the period stands before its payments; a return takes it off again.
    for (const r of mine) { if (!isCard(r.acct) || /THANK/.test(r.payee)) continue; const c = card(r.acct);
      if (r.amount > 0) { if (r.tag) c.goal += r.amount; else if (/Streaming|Power/.test(r.payee)) { /* on its list below, from billAt */ } else if (/INTEREST/.test(r.payee)) { if (interestWhenPaid(r.acct)) continue; c.now += r.amount; off[p] += r.amount; } else { c.now += r.amount; spent[p] += r.amount; } } }
    for (const r of ev) if (isCard(r.acct) && /Streaming|Power/.test(r.payee) && r.amount > 0 && billAt(r) === p) card(r.acct).now += r.amount;
    for (const r of mine) if (r.amount < 0 && r.group && isCard(r.acct)) { const n = -r.amount, b = ev.find(o => o.group === r.group && o.amount > 0), c = card(b.acct); let left = n;
      if (b.tag) { c.goal = Math.max(0, c.goal - n); continue; } // a present that comes back lowers its goal, never the Budget (#2785)
      spent[p] -= n;
      const lower = one => { let took = 0; for (const k of ['now', 'old']) { const t = Math.min(left, one[k]); one[k] -= t; left -= t; took += t; } return took; };
      // On another card the credit first repays what that card is owed; the purchase's own card stays owed whole.
      if (b.acct !== r.acct) { lower(card(r.acct)); c.away += lower(c); } else lower(c); givenBack += left; }
    const pays = mine.filter(r => !isCard(r.acct) && r.amount > 0 && (known(r.notes) || /TFR-TO C|card payment/.test(r.payee))).sort((a, b) => a.date.localeCompare(b.date) || a.i - b.i);
    for (const r of pays) { let left = r.amount; const id = (known(r.notes) ? x.cardOf(r.notes) : null) || whose(r, p), savings = r.acct === 'savings', weekly = r.acct === 'chequing-b'; if (!savings) cash += r.amount;
      if (!id) { if (!savings) off[p] += left; continue; }
      const c = card(id), stmt = /minimum: .*, (\d{4}-\d\d-\d\d) statement/.exec(r.notes)?.[1];
      const due = c.mins.filter(m => m.left > 0 && per(m.due) >= 0 && m.due <= P[p][1]), meets = stmt ? c.mins.filter(m => m.close === stmt) : due.length ? due : c.mins.filter(m => m.left > 0 && m.close <= r.date).slice(0, 1);
      const alike = ask.payDownCardIsLikeAnyCard || !x.payDown?.(id), take = k => { if (!alike && (k === 'old' || k === 'now')) return 0; const t = Math.min(left, c[k]); c[k] -= t; left -= t; return t; }, older = stmt && !meets.length && r.date >= nextClose(stmt);
      if (savings) take('goal'); else if (!stmt || older || ask.namedMinimumRepaysOlder) take('old'); if (!older && !savings) { take('now'); off[p] += take('away'); }
      const rest = Math.min(left, Math.max(0, Math.max(0, ...meets.map(m => m.left)) - (r.amount - left))); left -= rest; if (!savings) off[p] += rest;
      if (!savings) goalByCash += take('goal'); if (!savings && (!weekly || ask.weeklyBeyondComesOff)) off[p] += left; else if (weekly && !savings) weeklyExcess += left;
      for (const m of meets) m.left = Math.max(0, m.left - r.amount); }
    
    const fin = 1000 - bills[p] - off[p]; fig['run' + p] = fin - Math.max(base + extraPlan, spent[p]) - holds(p); fig['fin' + p] = fin - spent[p];
    if (!ask.partPaidPlannedMinimumRolls) for (const c of Object.values(cards)) for (const m of c.mins) if (m.planned && m.left < m.amount && m.due <= P[p][1]) m.left = 0;
  }
  // The check of RULE.md: what the cards took off in all = the cash that left for them + what their lists still hold - what repaid goal purchases
  // - what came back for purchases that were already repaid - the excluded Weekly excess (sentence 4).
  const sum = list => list.reduce((a, b) => a + b, 0), listed = sum(Object.values(cards).map(c => c.old + c.now));
  const out = [fig.fin0, fig.run1, fig.fin1, fig.run2, fig.fin2];
  Object.defineProperty(out, 'gap', { value: Math.round((sum(spent) - 600 + sum(bills) + sum(off) - (cash + listed - goalByCash - givenBack - weeklyExcess)) * 100) / 100 }); return out;
}
module.exports = figures;
if (require.main === module) { const h = require('./household.js'), T = require('./table.js')(h), { D, P: Q, C, NOTE_D } = h.cards; let ok = 0;
  for (const x of T) { x.cardOf = n => n.includes(NOTE_D) ? D : /Triangle/.test(n) ? Q : /HELOC/.test(n) ? h.cards.LOC : n.includes(C) ? C : null; const f = figures(x); if (JSON.stringify(f) === JSON.stringify(x.hand)) ok++; else console.log(x.issue, x.name, 'hand', x.hand.join(' '), 'rule', f.join(' ')); }
  console.log(ok, 'of', T.length, 'as by hand'); process.exit(0); }
