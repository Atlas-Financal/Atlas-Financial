'use strict';
// A reading, and a later one with another purchase in it.
const fx = require('./budget-surface-data');
const first = JSON.parse(JSON.stringify(fx.served({ mortgageObligation: true }))), at = first.liveOverlay.fetchedAt;
const next = JSON.parse(JSON.stringify(first).split(at).join(new Date(Date.parse(at) + 3600000).toISOString()));
const bought = next.liveOverlay.currentPeriodActuals.transactions.find(tx => tx.amount > 0 && tx.pending !== true && /Groceries/.test(tx.categoryLabel));
bought.amount = Math.round((bought.amount + 7) * 100) / 100;
module.exports = { BUILD: 'Running commit abc1234', first, next, at };
