# A card payment first seen after the save (a fault no issue names, too high)

40 leaves Bills on December 30 for a card. Atlas saves December on January 1 and first sees the row on January 2 or later. It comes off nowhere: December 800, January 800, by hand January 760. Invented figures, both savers, played day by day (`day-by-day.js`) and in 21 variants (`cases.js`).

| Case, December / January | By hand | main `5b0a54fe` | #2787 `fae7fffa` | #2796 `8c1c3cb4` |
|---|---|---|---|---|
| save after the row arrived | 760 / 800 | right | right | right |
| save before, never listed until January 2 or 5 | 800 / 760 | 800 / 800 | 800 / 800 | 800 / 800 |
| pending from December 30, posts January 4 | 760 / 800 | 800 / 800 | 800 / 800 | right, the save waits |
| the feed of Bills stands still until January 3 | 760 / 800 | right | right | right |
| the card shows it December 30, the debit comes January 4 | 800 / 760 | 800 / 800 | 800 / 800 | 800 / 800 |

`late-payment.patch` is the trial of a cure, on main; it applies to #2787 and #2796 as well. The running period takes off what December, read today, takes for cards beyond what its close took. The close is not touched. It is no finished change: no test of its own, no generated records, no review.

Left as they are: Weekly's payment beyond the purchases (question 1), and a finished period with an open minimum, which is not saved at all today (#2719).
