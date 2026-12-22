# Parked: equal payments to two cards, one with a note

Not applied. For after the switch. Invented figures only. Base: 5741591655ba840f34306d92fd3088e09673f724.

- Fault: two cards are paid the same amount within 3 days, both receipts are there, and exactly one payment has its note. The other
  payment is dropped as ambiguous, so Surplus misses what it paid beyond that card's purchases (34.35 in the first example). It
  lasts until the note is there. The line is in `pairLegs`, `public/forecast-card-purchase-matching.js`.
- `trial.patch`: the small change. All 6 high cases in `cases.json` become right and none of the 34 gets worse. Of 70 card test
  files one turns red: `test-card-payment-reverse-destination`, section 3, which then needs a new expectation.
- Not cured, and low, never high: equal payments on one card, or on two cards with no note at all.
- `four-equal.json`: four equal payments on one day, two to each of two cards. Right with a note on all four, also when two end in
  "(by amount)". Low with no notes, and with only one card's two noted. The same with and without the change.
- To run: apply `world-notes.patch`, then `node cases.js <repository root> <cases file>`, with a `pipe.cjs` beside it that blocks
  the network. `cases.js` also needs `node_modules`.
- Not run: ledger simulator cases, the whole suite, a browser.
