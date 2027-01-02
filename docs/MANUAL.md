# Atlas manual

This guide is for the household that uses the Atlas page and for whoever keeps it running.

It describes the rules as of January 1, 2027. A change shows on the live page only after the new version has gone live. Every amount, date and shop here, in the text and in the pictures, is invented.

Three things to know first:

- **Atlas only reads.** It never moves money and holds no bank login.
- **The ledger decides what a purchase is.** The ledger is Lunch Money. Atlas reads it and does the sums. Correct a wrong entry there, not in Atlas.
- **A figure is as complete as what the bank has delivered.** A purchase the bank has not sent yet is not in any figure. A fresh time at the top does not prove that every bank is current.

## 1. What the page shows

### The top line and the row of pay periods

The round arrow at the top left refreshes the page. Beside it stands the time of the figures you see. While a refresh runs, it says **Updating** and the page stays readable.

Below it is a row of pay periods, each with its Surplus. A dot marks the running one. Tap another to see it. Tap **Now** to come back.

### The income panel

One pay, the other pay and other income make the total income. Bills, Budget, Mortgage and Credit come off. What is left is **Surplus after deductions**. Tap a line with a small arrow to see what is in it. A finished period may say **Transferred** instead: see [Surplus](#surplus). In an old record you may see one line, **Bills and debt payments**, instead of separate Bills, Mortgage and Credit lines.

### The cards below

| Card | The two amounts |
|---|---|
| Bills | paid / planned |
| Budget | spent / planned |
| Credit | paid back / spent |
| Savings | money in Savings / what open goals still need |
| Bills account | one amount: the bank's balance, with its date |

![The whole Budget page on a phone](manual/budget-page.png)

- Tap the two amounts to see what is left, over, or still to go. Tap again to go back.
- Tap the round arrow to open or close a card. Tap a row for its details. Close them with the X, or pull them down.
- Press and hold a card, then drag it, to change the order. Each phone remembers its own order.

### Bills

A paid bill has a check mark. An unpaid bill shows **Due** and its date. Tap a bill to see earlier payments. A bill shows here only in the pay period it is due in, a yearly bill too. The paid amount adds up the bills with a check mark and the part already paid of a bill paid in part. A bill showing … is pending and may or may not be in it yet. In a saved period, a bill paid for less than planned can have a check without being in that amount. The mortgage has its own line in the income panel. Its details show the next payment date.

### Budget

Each row can gather several ledger categories, for example different kinds of eating out. Tap the amounts in a row to see what is left or over. Tap the rest of the row to see the purchases, newest first, when the figures and purchases agree. A saved period has the figures but not the list of purchases.

![A Budget row opened: spent, planned and the purchase behind it](manual/budget-row.png)

A category with no row of its own goes into **Other spending**.

![Other spending opened, with two purchases](manual/other-spending.png)

### Credit

![The Credit line opened: every card with paid back and spent](manual/credit-list.png)

Each card shows what was paid back and what was spent in this period, or the minimum if it is larger. The smaller amount under the name is the whole balance, which can hold older debt. **Still owing** in the card's details is what Atlas counts as left to pay for the period, not that whole balance; it can include unpaid older purchases or money over the limit. A saved period usually shows a dash there. Tap a card to see its purchases, its payments and the date its minimum is due. A saved period has no purchase list in a card's details. If its own minimum date is not known, no date is shown.

![A card opened: spent, paid back, still owing and the minimum's due date](manual/card.png)

A line of credit shows paid back against its **minimum**, not purchases.

![A line of credit opened: a dash where the payment is not known](manual/line-of-credit.png)

### Savings

The big amount is what is really in Savings. Below it are the goals, earliest first. A goal shows its date, what it has and what it costs. **Funded** means its money is all there. A goal can have a start day. Before that day it is not shown and counts in no total. The next occurrence of a yearly bill paid by card stays hidden until the first day of the month six months before it is due; its date appears on later cards. The first payment of a yearly bill is never held back. The six-month wait applies to the ones after it. A yearly bill that is not paid on its date stays on the card for 14 more days and keeps its money. This is on the running card; later cards assume the bill is paid on its due date.

To change a goal's planned cost, tell the Atlas maintainer which exact goal and its new target. This changes the plan, not its ledger tag or its funded amount. It moves no money.

A finished goal stands under **Completed** on the running period's Savings card from the day after its last day. It leaves the card after 14 more days. While it still has tagged spending, it stays under Completed on the running card, holding no money. The next period's card may still list it if its last day was less than two weeks before that period starts. A group or an open goal with a pending part does not get that badge just because a date passed.

![A goal opened: what came from Savings, what the household paid, and what remains](manual/savings-goal.png)

**Later pay periods have a Savings card too.** The card of the next period still shows what Savings holds today. From the period after that on, a card shows what Savings would hold on that period's first day if the household stays on budget. It is a plan, not a balance.

## 2. How each figure is worked out

### Income

Each pay counts once. Before payday it is the expected amount. When the pay arrives, the real deposit takes its place. Other income counts when it arrives and does not repeat by itself. An expected amount on a later period, such as a bonus, is a plan, not a deposit.

Money moved between the household's own accounts is not income. One exception: money one of you earned elsewhere and moves into Bills or Weekly from your own outside account. Filed in the ledger as income other than pay, it counts once as Other income, if the bank's reference is on both sides. Not filed that way, it stays a transfer. Never file a pay that way, or it counts twice.

*Example: one pay of $3,000, the other pay of $1,000 and a $200 repayment from a friend make $4,200.*

### Bills

The whole planned amount for the period comes off at the start. Paying a bill then changes nothing in Surplus, because the money was already set aside.

A linked payment that arrives up to two days after the bill's planned day pays that bill, once. This holds across a payday too. The payment does not show again as spending.

A bill charged to a card counts as paid once the charge is known to be that bill, even while it is still pending. It also shows on the card, but counts once.

*Example: a $120 bill is planned for the 12th. Its linked payment arrives on the 14th. The bill is paid. Nothing more comes off.*

### Budget

The Budget is one pot. While a period runs, the larger of these two comes off: everything planned, or everything spent. Room in one row makes up for overspending in another. When the period is over, only what was really spent comes off.

*Example: $800 is planned. With $600 spent, $800 comes off. With $850 spent, $850 comes off.*

A pending purchase counts straight away. The posted one then takes its place.

### Credit

One rule covers all cards: **every purchase, every card minimum and every older debt comes off Surplus exactly once.**

- A purchase already in Budget does not come off again when the card is paid.
- For one card in one period, Atlas holds the larger of two amounts: the purchases to pay back, or the minimum. It does not add them together.
- Paying off older debt that never came off before does lower Surplus, once.
- A minimum nobody paid also comes off once.
- A payment that names no card comes off in full, once, until the ledger says which card it paid. Surplus may then rise again.

*Example: Card A has $100 of groceries that are already in Budget, and a $25 minimum. Atlas holds $100 in all, not $125. Paying the $100 takes nothing more off.*

*Example: Card B has a $50 minimum and no purchases. Nobody pays it, and $50 comes off this period. While it stays open, the next period keeps holding it; paying it then replaces the hold and takes nothing more off.*

The Credit line in the income panel is what comes off. The Credit card lower down shows payments and purchases. The two are meant to differ.

### Surplus

For a running or later period, income less its deductions. A finished period with a proved move from Bills to Savings on payday or within the next three days shows that move as its Surplus. The page says `Transferred <date>: the amount moved to savings`. The lines above it need not add up to that amount. If the period ended short and no money was moved, it shows the calculated minus figure. Do not move money from Bills to Savings on payday or in those next three days if the period ended short: Atlas would read that move as the period's Surplus. If evidence is missing, Atlas may show a last-known figure or a dash.

*Example: $4,200 less $1,200 for Bills, $800 for Budget, $1,000 for Mortgage and $300 for Credit leaves $900.*

Surplus is a plan, not a bank balance. It can be positive while the Bills account is low.

An item that is not sorted yet makes Surplus read low rather than high. But if a card's purchases never reach the ledger, Surplus can read too high.

### Savings goals

Money in Savings fills the earliest goal first. What is left goes to the next one.

*Example: Savings holds $1,000. The first goal costs $700 and gets $700. The second costs $500 and gets $300. It still needs $200.*

A purchase for a goal can be paid from Savings or from pay:

- **From Savings:** it counts only in the goal. Surplus does not change.
- **From pay:** it counts once in its ordinary Budget category (Other spending if it has none), and it also shows in the goal as **Paid by us**. It does not use up Savings.

A goal's purchase on a card, dated on or before the goal's date, stays owed by Savings until Atlas can prove the card was paid. Until then that money goes to no other goal, also after the goal's date. A purchase dated after it only shows in the goal and moves no other goal. This applies to goals dated January 1, 2027 or later.

To prove it paid, send the card the exact amount of the purchase from Savings, or that amount rounded up to the next dollar, as its own transfer with the `card payment:` note. If a round amount was sent, no note or tag can prove it: split the payment in the ledger, both the Savings row and the card's row, into the exact amount of the purchase and the rest. Keep the note on both Savings parts.

What remains in a goal is what it was given, less what was spent from Savings. [Running Atlas, page 4](RUNNING_ATLAS.md#4-read-a-savings-item) has an example.

### Savings on later pay periods

![A later pay period with its Savings card opened](manual/later-savings.png)

Atlas starts with what is in Savings now and walks forward, one period at a time:

- A period's Surplus goes to Savings on the next payday.
- A short period does not take money out of Savings. The next surpluses make it up first. Only the rest is saved.
- A bonus counts once, as Other income: the expected amount, until the real deposit takes its place. On later cards it goes to Savings before a short period is made up. Only the household moves the money; that move is not new income.
- Money moved to Savings early counts once.
- A goal that falls due on the way is paid and leaves the card. If it costs more than Savings holds, the next surpluses make up what is missing first, as for a short period.

*Example: Savings holds $5,000 and no goal falls due. Three periods end $300 over, $100 short and $250 over. The next period's card still shows today's $5,000. The cards after it show $5,300 and then $5,450: $100 of the $250 makes up the short period first. If $200 of the first $300 was moved early, the result is the same.*

## 3. The ledger: notes, links and tags

Atlas reads four things on a ledger row. A correction shows after the next refresh.

- **A category** says what was bought. File each purchase under what it really is. Atlas itself sends a category without a row to Other spending.
- **A link** ties a payment to a recurring bill in the ledger. It says which bill was paid.
- **A tag** says what a purchase was for, or who paid. A goal's tag puts the purchase in that goal. With the goal's tag alone, Savings paid.
- **A note** says what the bank's text does not, such as which card a payment went to.

None of these moves money or changes a saved period. A note is not proof that a payment arrived. The ledger keeper changes nothing on an earner's own outside account.

When a pending bill row arrives, categorize and link it to the matching recurring bill. Use the original purchase's tags on a pending refund if that purchase was tagged. Pending does not mean posted. But Atlas may already count a pending bill payment as paid: the row then shows a check mark, or … until it posts. The … alone does not show that it is counted.

### The exact note forms

Put each note on its own line, with no space in front, and keep the lines already there. Write the words exactly as shown. Replace only the parts in `< >`.

| When | Write |
|---|---|
| A card was paid, and the card is certain | `card payment: <exact card name>` |
| A card was paid, and the amount shows which | `card payment: <exact card name> (by amount); seen <date time>` |
| A bill was paid and the row has no link | `bill paid: <exact name of the recurring bill>` |
| A pay row | `source: <source of pay>`, without the words coach, business, refund, reversal or reimbursement |
| Pay came before payday | `early pay for scheduled payday <YYYY-MM-DD>` |
| The shop's name does not say what was bought | `item: <what it was>` |
| A goal purchase paid from Savings | `goal: <goal name> \| paid from: Savings` |
| A goal purchase paid from pay | `goal: <goal name> \| paid from: pay` |
| Which statement's minimum a payment was for | `minimum: <card>, <YYYY-MM-DD> statement` |

When the only name on a purchase is PayPal and there is no item note, it shows as `PayPal *`. Long item names from notes are shortened with “…” on the page. For a PayPal purchase, put these two lines in its note:

```text
item: <what was bought>
PayPal: <shop> (receipt <date>)
```

- Atlas knows only certain spellings of the card names. Keep that list private. An unknown spelling counts as no card.
- Never name two cards in one note.
- A `goal:` line only describes the purchase. The tag is what makes it count for the goal, and the tag wins if the two disagree.
- `card payment:` and `minimum:` each have their own accepted spelling of a card's name. Use the one from the private list for that line.
- "By amount" is a good guess, not proof. The card's minimum stays held until the card's own side shows the payment.
- To match by amount, look at charges of the last three days, including bill charges and pending charges as well as purchases. The payment must equal the charge, or the charge rounded up to the next $5 or $10. If two cards fit, or none does, name the household's default card, still as a guess.
- Add a `minimum:` line only when the owner asks for it, and always beside a `card payment:` line.
- Do not add a `goal:` line to a bill.

### The tags

| Tag | What it does |
|---|---|
| The goal's own tag | Puts the purchase, or its refund, in that goal |
| `Paid by us`, beside the goal's tag | Says it was paid from pay, not from Savings |
| `bill verified` | Confirms every linked bill when it settles; if it cannot be linked, use the exact `bill paid:` note, and add this tag too when it cost much more than planned |

The tag decides who paid. The `goal:` line should say the same. Do not tag a card payment or a transfer as a goal purchase.

*Example: a $40 present has the goal's tag and `Paid by us`. Its Budget category rises by $40, and the goal shows $40 paid by us. Savings does not change.*

## 4. Payday, and when a period is saved

The new period starts on the calendar's payday, even if the pay is late.

On payday:

1. Refresh once and check that the pay arrived.
2. Open the period that just ended. Its Surplus can change, because planned money that was not spent is released.
3. Wait until its Bills card says **At close**. That means the period has been saved with complete evidence after it ended. A pending row keeps the period open.
4. Look at the Bills account. If the period ended short, make no move from Bills to Savings on payday or in the next three days. If there is a positive Surplus and you have not moved it yet, move it yourself, in your bank, in one transfer. Make any other move from Bills to Savings after payday and the three days that follow, or it can be counted as Surplus.

Atlas saves a period only when the evidence is in:

- **A purchase or payment is still pending.** Atlas waits until the bank settles it.
- **A pending row disappeared.** Atlas waits for five more days on which the bank delivers.
- **A card minimum was not paid.** It comes off once. The period is saved after five days of bank deliveries.
- **The other pay is missing or only partly there.** Atlas waits up to three business days. Pay that comes later counts where it lands.

Five days of deliveries can take longer than five calendar days. The full steps are in [Running Atlas, page 3](RUNNING_ATLAS.md#3-check-payday-and-save-the-ended-period).

**A saved period is never rewritten.** A later correction in the ledger does not change the record.

**Something that arrives after a save.** The saved record itself never changes. A purchase that the bank sends late still belongs to the finished period and can lower its shown Surplus. It never rises above the saved amount. A refund that arrives after the save can only make up for purchases that arrived late. The card debt is lower either way, and the running period shows it.

*Example: a $60 purchase is in a saved period. A $60 refund arrives a week later. The saved period keeps the $60. The card owes $60 less now.*

## 5. What the signs mean

| Sign | What it means | What to do |
|---|---|---|
| A dash (—) | Atlas does not know this amount. It does not mean zero. A dash at the top of a finished card means the amount was not recorded or cannot be proved from that period. A last-known value is used only when the same period and its evidence still qualify; if required evidence or history is unavailable, the figure may be a dash until it is read. | Refresh once. If it stays, ask what is missing for that period and row. |
| `$0` in the Credit list | No activity is known. | Open the card. A dash there means unknown. |
| `*` beside a card's name | The bank's news about this card is late, or its connection failed. | Check the connection in the ledger. Do not pay again because of it. |
| `*` beside an amount in a goal | The household paid this from pay. | Nothing. |
| `*` beside a shop, a card payment or a transfer | The item, the card or the account is not known. | Add the right note if you know it. |
| **Updating** | A refresh is running. | Wait. You can keep reading. |
| **Not updated** | The last refresh brought nothing new. The time is that of older figures. | Refresh once more later. If it stays, check whether a bank needs a new sign-in. |
| **New version** | A newer Atlas is ready. | Tap the arrow to load it. |
| A check mark | This bill is paid. | Nothing. |
| **At close** | This period is saved. | Go by its Surplus; **Transferred** means it was already moved. |

A card without a star can still be behind. If a bank asks for a new sign-in, do it the same day. Only the household signs in, never an assistant.

Other common surprises:

- **Surplus is low, then rises.** A payment was not sorted yet. Once the ledger names it, Surplus corrects itself.
- **One purchase shows in Budget and in Credit.** That is normal.
- **A purchase is missing.** Look in the ledger. If it is not there, it has not been delivered.
- **A bill looks unpaid.** Check its link, its date and the payment before you pay again.

[Running Atlas, page 5](RUNNING_ATLAS.md#5-work-through-a-problem-without-changing-the-books) lists more.

## 6. The chat

The green triangle opens and closes the chat. It floats above the page; scroll a little if it covers something. The assistant there is called **Money**. The letter beside the text box shows who is writing. Tap it to switch.

- **Ask about a row.** With the chat open, tap a row or a purchase, then ask. Hold to choose more than one. The page itself answers simple questions, such as how much is left.
- **Correct something.** Say what is wrong. Money says exactly what it would change and asks first. Nothing changes until you say **Yes**. If the change is not right, say **No**.
- **After a Yes.** Money reports back, and the page refreshes.

![Money asks before it changes anything](manual/chat-question.png) ![After the Yes, Money reports back](manual/chat-done.png)

*Example: you tap a $40 purchase and write "This was a present, we paid for it." Money offers to add the goal's tag and `Paid by us`. You say Yes.*

An answer can take a minute or more. If none comes after a Yes, do not repeat it. The change may have been made. Ask Money to look it up first.

Money changes the ledger, not Atlas, and it moves no money. Never write passwords, codes or account numbers there. Messages disappear after two days, or sooner.

## 7. Who to ask, and the other guides

| Question | Who |
|---|---|
| Something is filed wrong, or a payment has no card | The ledger assistant, in the chat |
| The ledger is right, but Atlas shows something else | Claude |
| A household fact, a new rule, or a change to the live page | The owner |

**To report a problem,** give the pay period, the row, the time at the top, what you saw and what you expected. Send real figures only in private. On GitHub, use invented amounts.

**For whoever keeps it running:** first ask whether a ledger correction solves it. If not, make one small repair. Check its sums by hand, then follow the review rules in [`AGENTS.md`](../AGENTS.md), section 6. When the owner changes a rule, update its text, example and picture here together.

| Guide | What it is for |
|---|---|
| [Running Atlas](RUNNING_ATLAS.md) | The weekly check, payday, problems, pausing and the settings |
| [Go live and back](GO_LIVE_AND_BACK.md) | Putting a new version live, backups, and going back |
| [Last display after a restart](LAST_DISPLAY_ON_RESTART.md) | The optional view of the last totals while the page loads |
| [Repair guide](REPAIR_GUIDE.md) | Getting one problem fixed |
