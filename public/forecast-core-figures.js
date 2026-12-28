'use strict';
/* CORE1: the page's Budget, Credit and Surplus display figures, from the reference calculator arithmetic (CALC1 v33)
   with the owner defaults (ADDENDUM-D1: D1-D4) and the tech lead's unsorted-reserve definition (ADDENDUM-D2).
   Pure: integer cents in, integer cents out. No engine reads, no state, no dates. The engine's own ledger reading feeds
   it; its results are display figures only and never reach cash, spend permission, available-now, the sweep,
   minimum-paid or saved history. */
(function (root, factory) {
  if (typeof module !== 'undefined' && module.exports) module.exports = factory();
  else root.ForecastCoreFigures = factory();
})(typeof window !== 'undefined' ? window : globalThis, function createCoreFigures() {
  const isCents = v => Number.isSafeInteger(v);
  const toCents = v => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v * 100) : null);

  // Scope 2 (per-row doubt), owner default on pending/posted pairs: a pending row and the posted row(s) the engine's
  // own pendingPosted flags link to it count ONCE, at the larger amount. Posted rows count in full; the pending row adds
  // only what it exceeds its largest linked posted row by, in that posted row's category. Rows without an engine link
  // (look-alikes) are not passed here and stay separate purchases.
  //   groups: [{ pending: { cents, row, counted }, posted: [{ cents, row }] }]  (counted: cents the reading already
  //   included for the pending row, 0 when the engine withheld it as a possible replacement)
  //   returns Map(row -> delta cents) to apply to each row's spent.
  function pairDeltas(groups) {
    const delta = new Map();
    const add = (row, cents) => { if (cents) delta.set(row, (delta.get(row) || 0) + cents); };
    for (const group of groups || []) {
      const posted = (group.posted || []).filter(p => isCents(p.cents) && p.cents > 0);
      const pend = group.pending;
      if (!pend || !isCents(pend.cents) || !posted.length) continue;
      const largest = posted.reduce((a, b) => (b.cents > a.cents ? b : a));
      add(pend.row, -(isCents(pend.counted) ? pend.counted : 0));
      add(largest.row, Math.max(0, pend.cents - largest.cents));
    }
    return delta;
  }

  // Scope 1 + D1/D2: the Budget reserve.
  //   rows: [{ id, planned (cents | null), spent (cents), hold (cents | null: the reading's own row reserve, kept when
  //            the row is not adjusted), adjusted (bool), other (bool), unsorted (cents of unsorted items in it) }]
  // A row's reserve is max(plan, spent). For the Other row, unsorted items show in its spent and nowhere else.
  // CORE1-r4 R32 (N4-U, TL 2026-12-18): the unsorted set's reserve joins the pot and is NEVER added on top (ADDENDUM-D2's
  // max(0, U - dOther) is withdrawn): the Budget deduction is max(total budgeted, total spent), the unsorted items counted once,
  // in Other's spent. unsortedReserve is kept in the result, always 0.
  // pot (R28): the reading held these rows as one pot. A pair that changes a row's spending changes what the rows over their
  // plan draw, so the room is lent again from the corrected spending, never kept as the reading lent it.
  //   held: the spending the row's hold stands for (Shopping with no plan is held on Other spending: folded, 0)
  function budgetReserve(rows, pot = false) {
    let reserve = 0, spent = 0, unsortedReserve = 0;
    const out = [];
    if (pot && rows.some(row => row.adjusted)) {
      const planOf = row => (!row.folded && isCents(row.planned) ? Math.max(0, row.planned) : 0);
      // A bill paid a second time (row.repeat) is never lent unused room (#2505, #2548).
      const drawn = row => row.held - (row.repeat || 0);
      let left = rows.reduce((sum, row) => sum + Math.max(0, drawn(row) - planOf(row)), 0);
      for (const row of rows) {
        const lent = Math.min(left, Math.max(0, planOf(row) - drawn(row)));
        const hold = Math.max(planOf(row), drawn(row)) + (row.repeat || 0) - lent;
        left -= lent;
        reserve += hold;
        spent += row.spent;
        out.push({ id: row.id, spent: row.spent, hold, lent, unsortedReserve: 0,
          remaining: isCents(row.planned) ? Math.max(0, row.planned - row.spent - lent) : null,
          overspend: isCents(row.planned) ? Math.max(0, row.spent - row.planned) : null });
      }
      return isCents(reserve) ? { rows: out, reserve, spent, unsortedReserve } : null;
    }
    for (const row of rows || []) {
      // A row the reading publishes without a spent figure (an informational row) keeps its own reserve as read.
      if (!isCents(row.spent)) {
        if (row.adjusted || (row.hold !== null && row.hold !== undefined && !isCents(row.hold))) return null;
        reserve += row.hold || 0;
        out.push({ id: row.id, spent: null, hold: row.hold ?? null, unsortedReserve: 0, remaining: null, overspend: null });
        continue;
      }
      const plan = isCents(row.planned) ? Math.max(0, row.planned) : 0;
      const hold = row.adjusted || !isCents(row.hold) ? Math.max(plan, row.spent) : row.hold;
      const own = 0; // CORE1-r4 R32 (N4-U): never added on top
      reserve += hold + own;
      spent += row.spent;
      out.push({ id: row.id, spent: row.spent, hold, unsortedReserve: own,
        remaining: isCents(row.planned) ? Math.max(0, row.planned - row.spent) : null,
        overspend: isCents(row.planned) ? Math.max(0, row.spent - row.planned) : null });
    }
    return isCents(reserve) ? { rows: out, reserve, spent, unsortedReserve } : null;
  }

  // Scope 1, Credit: one card's deduction when the engine publishes none for it (CALC1 v33 per-card hold, payments not
  // applied, so it can only read low): its unpaid non-budget charges plus its known unsatisfied minimum; with no known
  // minimum, the planned minimum (D2: a plan figure, for plan figures only).
  function cardDeductionFallback(card) {
    const charges = isCents(card.nonBudgetCharges) ? Math.max(0, card.nonBudgetCharges) : 0;
    const minimum = isCents(card.minimumOpen) ? Math.max(0, card.minimumOpen)
      : isCents(card.plannedMinimum) ? Math.max(0, card.plannedMinimum) : null;
    return minimum === null ? null : charges + minimum;
  }

  // Scope 5 (3.3): Surplus = income - Bills - mortgage - Budget reserve - Credit deduction - savings items
  //   - unidentified posted card payments (counted once, in full). Unknown-purpose card credits are not an input.
  // A number whenever every term is known; null otherwise (never an "at least" figure).
  function surplus(terms) {
    const keys = ['income', 'bills', 'mortgage', 'household', 'credit', 'savingsItem', 'unassigned'];
    if (!keys.every(k => isCents(terms[k]))) return null;
    const cents = terms.income - terms.bills - terms.mortgage - terms.household - terms.credit
      - terms.savingsItem - terms.unassigned;
    return isCents(cents) ? cents : null;
  }

  return { toCents, pairDeltas, budgetReserve, cardDeductionFallback, surplus };
});
