'use strict';
// Invented cases. Every expected figure is worked out by hand in test-refresh-and-closes.js.
// Oct 2 period: 2400 pay - 155 bills - 1300 mortgage - larger of 790 budget and spending - 60 line-of-credit minimum.
const { day } = require('./house');
const due = (id, date) => e => e.econ && e.econ.id === id && e.econ.due === day(date);
const big = at => ({ acct: 'chequing-b', date: '2026-10-10', cents: 100000, from: at('2026-10-11', 8) });
const phone = (date, at, more) => ({ acct: 'chequing-a', date, cents: 7000, cat: 'Phone', payee: 'Invented Phone Co', from: at(date, 8), ...more });
module.exports = {
  // Finding 1: the phone bill is proved only by its earlier payments.
  provedByHistory: { drop: due('phone', '2026-10-15'), rows: at => [big(at), phone('2026-10-15', at)],
    reads: [['2026-10-02', 12], ['2026-10-15', 21], ['2026-10-16', 9], ['2026-10-19', 12], ['2026-10-31', 12]] },
  provedByHistoryRestart: { drop: due('phone', '2026-10-15'), rows: at => [big(at), phone('2026-10-15', at)],
    reads: [['2026-10-15', 12], ['2026-10-20', 12], ['2026-11-28', 12]] },
};
