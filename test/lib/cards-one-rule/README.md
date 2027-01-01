# The one card rule: hand-over of December 30

Ten open issues look like one fault: how a card payment, its minimum, what it repays and the period are counted. This folder holds a design for one rule, not a cure. No program is changed. Every figure is invented.

| File | What |
|---|---|
| `RULE.md` | the rule in ten sentences, four questions, what it would replace |
| `table.js` | 50 small households with their figures by hand (48, and two for the Credit row) |
| `rule.js`, `further.js` | the rule as arithmetic, against the table and 33 figures others worked out |
| `household.js`, `play.js` | plays the table through the real refresh, the page and the refresh saver |
| `shown-main-17c7b4c3d.jsonl`, `shown-refunds-3af071eaa.jsonl` | what Atlas showed: `node play.js --show <file>` |
| `random-returns.js` | the random player of #2785, a start for one with minimums |

**After the attack (`ATTACK.md`):** the rule stood, its arithmetic did not everywhere and is corrected; 50 of 50, 33 of 33, 53 of 53, and no cent lost or doubled in 60,000 random households (`random-rule.js`). `attack.js` and `attack.json` are the new households. What follows is the hand-over as it was.

**Done**
- The rule gives 49 of the 50 and 33 of 33. It was written knowing these cases: that shows it does not contradict itself, not that it holds for new ones.
- Main `17c7b4c3d`: 20 of 50 right. Wrong are rows of #2719, #2738, #2605, #2708, #2525, #2737, #2554, #2556 and #2785. #2588 is right for cards in all four rows; the line of credit was not played.
- With #2785 at `3af071eaa`: 42 of 50 played, 16 right. The figures of those 42 are the same as on main.

**Open**
1. The last 8 rows on #2785 (`payer b` to `e`, `2785 a` to `d`): `play.js` goes on where its file ends.
2. The timer. Only `2719 a` to `f` on main were surely played with both savers; the rest with the refresh saver alone.
3. The four questions in `RULE.md`. Rows marked Q in `table.js` hang on them.
4. The line of credit, bounced payments, pending payments, two pays, a plan not fully spent: in neither the table nor `rule.js`.
5. Proof before any build: this table as a test; a random player with cards, minimums, early, late, split and part payments and the check in `RULE.md`; and a comparison that no ordinary household moves.
6. The coordinator's case (80 bought, 100 paid, the row shows 80 / 80 when the card shows the payment a day later) did **not** appear here: both `row` cases show 100 / 80. Something else in that household must matter.

**Where the rule does not reach**
- **#2556**, a card name nobody knows: it is about which card was paid. A fuller name in the ledger cures it; guessing a name released minimums without proof.
- **#2741**: no figure differs, the server refuses a reading because its copy is in another order or lacks a field. Its cure stands on `agent/2741-one-order-of-bills`.
- **#2554** in part: Surplus follows from sentence 8, the card's row also needs its receipt.

**Traps**
- Wording decides whether a payment is tied to its card. "TFR-TO C/C" counts only for the bank's own cards; the card being paid down needs its full name in the note. My first plays had this wrong and read up to 120 too low; they are thrown away.
- Never pair by equal amounts within some days: equal payments a few days apart are ordinary, and a cure for #2737 broke right figures that way.
- Commit `public/` and `scripts/` before playing, or nothing is saved. Keep runs short, one at a time.
- A minimum due on day 30 also falls on November 30, before the table begins.
- A refund of this period for an earlier purchase (`2785 d`) needs #2785 first. Build on top of it.
- Do not change an expected figure to get green. If one is wrong, write down the sum and why.
