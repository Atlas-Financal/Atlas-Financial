# New Lunch Money categories appear in Budget without a PR

Source: owner decision OD-091 (#821, 2026-12-04) and the design note on #2141. Lunch Money
keeps the ledger; Atlas reads it and builds no naming or matching of its own (rule 17).

## What Budget does

A category or group is found by its stable Lunch Money id and its type. Its name is a display
label only. Each is in exactly one place:

| Case | Where it is |
|---|---|
| The group has a plan row (`lunchMoneyCategoryGroupId`), or the name is one a plan row found by its name alone answers to (or the read did not carry the category's group) | The incumbent row, as before. Never listed again. |
| An eligible id with no mapping | A named detail under **Other spending**, active or not, with no target of its own. A group lists its children beneath it; the group's figure is theirs, deducted once. A live group with nothing in it yet is listed too, at 0; an archived empty one is not. |
| An id the owner-approved map names | Its own **dedicated row**. Its purchases leave Other in the same pass, and a card purchase it holds is offset in Credit exactly as one held in Other is, so mapping never changes the combined deduction. |
| Income, transfer, bill, interest, card-minimum or excluded categories | Never listed. |

An archived category is listed only while it still holds spending in the open period, under
its last name, and an archived id given a row shows no row without spending. A rename changes
only the label; the id keeps its row. A different id with an old name is a new, unmapped entry.
Ownership is by id, not by name. A mapped id renamed to a name a plan row answers to keeps its dedicated row, and a new id whose name only matches a row that a Lunch Money group owns is read by its id: its purchases are published under the plan's neutral no-group label (the one a category known to be in no group already gets, OD-018), so they reach Other spending or the dedicated row and never the incumbent row. Exclusions are Forecast's, not a name list kept here: a category is listed when an ordinary cash purchase in it would reach Other spending. Whether a purchase is an exclusion (a card's interest, a card payment, a transfer) is decided per purchase by its own account and evidence, and such a purchase never reaches Other or a dedicated row, so an eligible cash category whose name merely resembles one keeps its row and class; income, excluded flags and a card's minimum category are never listed, and and a label that merely collides but classifies as an ordinary purchase is discovered and can be mapped by its id.
Known limit (LEAD 15 ruling, option A): a plan row with no stored category id is found by its name alone. So is a row whose group the ledger read does not carry (the group cannot be resolved by id). The data cannot tell its category from a new id with the same name in an unclaimed group, so both stay with that row, as before, and no figure moves. An owner-approved list of the ids such a row owns is not built.
A closed period keeps its saved close: it is read from the capture, never rebuilt from the
current catalog.

A dedicated row plans nothing unless Lunch Money holds a budget for it: the group's own budget
when set, otherwise the sum of the live children it still owns, never both: a child on its own row, or one not listed at all, is no part of the group's figure. A child split out on its own
row, when only its group's budget is known, gets no share of it. With no target the row holds
what is spent. Its class stays `unclassified` until the owner chooses; the class is published
for the page and changes no essential reserve.

## The private map

The owner-approved map is an optional block on the private `atlas-provider-account-map/v1`
document, beside `savingsLinks`. Raw Lunch Money ids live only there. An invented example:

```json
{
  "categoryRows": {
    "version": 1,
    "rows": [
      { "rowId": "kayaking", "categoryIds": [301] },
      { "rowId": "outdoors", "label": "Outdoors", "class": "discretionary", "categoryIds": [9300, 305] }
    ]
  }
}
```

`rowId` is an Atlas row id (lower-case words and hyphens) that no plan row, reserved row
(`other-spending`, `other-spend`, `shopping`, `uncategorised`) or other mapping uses. `label`
is required for more than one id, otherwise the row takes the category's name. `class` is
`essential` or `discretionary` and is optional. An id may appear on one row only. A malformed
block refuses the refresh (`category-rows-invalid`), as a malformed `savingsLinks` does.

## What the packet carries

`currentPeriodActuals.categoryDiscovery` holds, per discovered category, an Atlas reference
(`cat-` and twelve hex digits of a digest of its type and id), its name, whether it is a group
or a category, its parent reference, whether it is archived and the dedicated row it was
given, if any; and per dedicated row its id, name, class, archived flag and monthly budget
periods. A purchase in a discovered category carries only `categoryRef`. No Lunch Money id,
payee text or descriptor leaves the reader.

Lunch Money's `/categories` read is part of every qualified refresh, and a failed read rejects
the whole refresh (ATLAS-067). The previous qualified picture stays; no mapping is guessed from
a partial catalog. A catalog the read did not carry at all (an absent collection) publishes no
`categoryDiscovery`, and Other spending reads as it did before.

## Proof

`test/ledger-simulator/new-categories-by-id.js` (gate case, before the fixed sample) on an
invented household with every expected figure worked by hand.
