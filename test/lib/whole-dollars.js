'use strict';
// What the top of the Budget page prints for an amount (owner, Dale, 2026-12-29): whole dollars, half away from zero, $0 without a
// sign. Worked out here by hand, not with the page's own formatter, so that a test can compare the two.
const wholeCents = cents => Math.sign(cents) * Math.floor((Math.abs(cents) + 50) / 100) * 100 || 0;
const whole = amount => wholeCents(Math.round(amount * 100)) / 100;
module.exports = { whole, wholeCents };
