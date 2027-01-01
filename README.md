# Atlas Financial

Atlas is a private, password-protected web page for one household. It reads the household's ledger in Lunch Money, works out the current pay period, and answers one question: **what is left?**

Atlas only reads and calculates. It cannot move money or log in to a bank. The live page and the household's ledger are private.

## What the page shows

The Budget page shows one pay period: this one, an earlier one or a later one.

| Part | What it tells you |
|---|---|
| Top panel | Pay, what comes off it, and Surplus: what is left |
| Bills | What is due in this period and what has been paid |
| Budget | What was planned for everyday spending and what was spent |
| Credit | What the cards were charged, what was paid back, and which minimums are due |
| Savings | The goals: what is set aside, what was spent and what is still needed |

The time beside Refresh says when the picture was taken, not that every bank is up to date.

A small chat reaches the assistant that looks after the ledger. It changes something only after a clear yes.

## How the figures work

**A pay period** lasts 14 days and starts on payday.

**Surplus** is the pay of the period, less bills, the mortgage, the Budget, what the cards cost, and savings items paid from that pay. Every cent should count once. Moving money between the household's own accounts counts as nothing.

**While a period runs**, the whole planned Budget is already taken off. Ordinary spending lowers Surplus only when all of it together passes the whole plan.

**When a period has ended**, only what was really spent counts. Unused money comes back, so the final Surplus can be higher.

**Cards.** A purchase counts when it is made. Paying the card later does not count it again. Only a payment beyond what was already counted, such as one on older debt, lowers Surplus in the period the money leaves.

**Savings.** A purchase for a savings goal comes out of that goal, not out of the Budget. If the household paid for it from ordinary pay, it counts in the Budget instead.

**Pending purchases** count straight away. When the bank posts them, they do not count a second time.

**A dash** means Atlas does not know. It never means zero.

**An asterisk** beside a card means its bank connection is behind or has failed.

An invented example: pay is 2,000. Bills and mortgage take 900, the Budget is 600, and cards and savings take nothing extra. Surplus is 500. Spending 400 of the Budget leaves it at 500 while the period runs. If it ends that way, the final Surplus is 700.

**Saved periods.** When a period has ended and the bank has settled it, Atlas saves it. A complete save is never rewritten. If the bank sends a purchase later, the page shows that period's Surplus lower by the amount.

## How it is run

- **The ledger comes first.** Many wrong-looking figures are fixed by correcting the ledger, not the code.
- **The code** is a small Node server and a calculator that runs in the page. Every figure comes from `public/forecast*.js`.
- **Changes** go through a pull request with automatic checks. Depending on a setting at the hosting service, merging to `main` can update the live page within minutes.
- **Secrets** are kept in the hosting service's settings, never in this repository.

To look at the page with an invented household on Windows:

```powershell
npm ci
powershell -ExecutionPolicy Bypass -File scripts\preview.ps1
```

Then open `http://127.0.0.1:8899`.

## Guides

| You want to | Read |
|---|---|
| Understand every part of the page and every figure | [Manual](docs/MANUAL.md) |
| Use Atlas, check a payday, read a savings goal, know the settings | [Running Atlas](docs/RUNNING_ATLAS.md) |
| Put a new version live, or go back to the last one | [Go live and back](docs/GO_LIVE_AND_BACK.md) |
| Find out why something looks wrong | [Repair guide](docs/REPAIR_GUIDE.md) |
| Work on the code, as a person or an assistant | [AGENTS.md](AGENTS.md) |
| Know how the parts fit together | [Architecture](ARCHITECTURE.md) |

## What Atlas is not

It is not financial, tax, legal or investment advice.
