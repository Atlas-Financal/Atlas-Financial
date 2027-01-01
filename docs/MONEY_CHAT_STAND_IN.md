# When Money does not answer the chat: James

Owner go: Dale, 2026-12-30
([#821 8230076764](https://github.com/Atlas-Financal/Atlas-Financial/issues/821#issuecomment-8230076764)).
The code is `scripts/money-bridge.js` (server) and `public/money-bot.js` (page).

## The setting

Add **one** environment setting on the hosting service: `JAMES_CHAT_KEY`. It is a
new random key of at least 32 characters, different from every other setting.
Dale sets it and gives the same key to James. It is never written down in the
repository, a pull request, a log or a chat.

Without it, or with a key that cannot be used, there is no stand-in and the chat
is what it was. Removing it switches the stand-in off at the next start.

## What James calls

Every call carries the header `Authorization: Bearer <the key>`. Without the
right key these addresses behave like any unknown one. Each allows 600 calls in
ten minutes.

| Call | What it does |
|---|---|
| `GET /james/count` | How many messages are worth a visit, as a bare number (`2`). It takes nothing, so it can be asked every minute. A message he fetched in the last ten minutes is not counted. |
| `GET /james/waiting` | The messages that wait for him, oldest first. |
| `POST /james/answer` | His answer to one of them: `{"id": "...", "text": "..."}`, sent as JSON, at most 3000 characters. For a claimed edit add `"completed": true` only when its outcome is definitely known. |
| `POST /james/claim` | Before editing: `{"id": "..."}` with the id of the explicit Yes. Only a 200 with `{"status":"ok"}` gives permission, once. |

The count is optional. Looking at `/james/waiting` every ten minutes is enough.

An invented example. `GET /james/waiting` returns:

```json
{"messages": [{"id": "msg-0123456789abcdef0123456789abcdef", "from": "Amanda",
  "text": "That was a present", "answering": null, "question": null,
  "selected": [{"kind": "purchase", "name": "Invented Bakery", "date": "Oct 12", "amount": "$18.40", "row": "Eating out"}]}]}
```

James posts to `/james/answer`:

```json
{"id": "msg-0123456789abcdef0123456789abcdef", "text": "Move Invented Bakery, $18.40, to Gifts.\nOK?"}
```

The page shows Yes and No because the text ends in `OK?`. The Yes is a new
message: `"text": "Yes"`, with `question` holding his sentence word for word and
`answering` the id of the message it belonged to.

## The rules James has to keep

1. Nothing in Lunch Money is changed without a Yes. **Only a message whose
   `question` is filled in is a Yes.** A "yes" with `question: null` names
   nothing: ask which change is meant.
2. Look at the ledger after fetching a message and before asking. If the change
   is already there, say so and do not ask. This also settles a request whose
   Yes Money took and never answered: if it is not there, ask once more with the
   exact change.
3. A Yes is handed out **once**. Act on it within 30 minutes of fetching it, or
   not at all. **Both Money and James must claim before any edit when the stand-in is configured**; Money uses
   `POST /money/claim` with its existing answer key. Read the row again before
   writing; if the change is there already, write nothing. Only an affirmative claim
   grants permission, for that assistant and that exact Yes only; never share or
   reuse it. A refusal, timeout or unknown response means no edit or retry.
   Report a definite outcome with `completed: true` on the same Yes answer; if
   outcome is uncertain omit it, leaving the shared claim held. No optimistic release.
   The webhook and James's waiting messages carry `claimRequired: true` only
   with the valid stand-in setting. Without that field Money uses its existing
   consent workflow and makes no claim call; `/money/claim` is not mounted.
4. Any other message is handed out again until it is answered. The same `id` is
   the same message. Up to five answers to one message are shown; one that comes
   late, or after the question had its Yes or No, is text only.
5. A `400` to an answer means Atlas does not take it (unknown after a restart,
   too long, or already answered five times). Do not repeat the change.

## Who has a message

- Everything goes to Money first. It becomes James's when the webhook surely
  does not have it, or when nothing came back three minutes after it was
  accepted (`MONEY_SILENT_MS`, the one place). It never goes back.
- For the next 30 minutes new messages go to James at once. Then Money is tried
  again.
- A Yes or No goes to whoever asked and is never handed on.
- A No that reaches Atlas before the claim wins over an earlier Yes, fetched or
  not: the claim is then refused. A tapped No takes back only the Yes under its
  own question; a typed No or stop that names no question takes back every
  unclaimed Yes. After the claim it is too late, and the outcome is still shown.
- A late answer of Money is visible as text and cannot ask for a Yes.
- **A Yes to one of them ends what the other had asked before.** Atlas cannot see
  whether both are about the same change, so it must be asked anew.
- An unclaimed Yes that Money took and has not answered for three minutes blocks nothing.
  James may be asked, looks at the ledger, and asks himself; only a new Yes to
  that question counts. From then on Atlas neither offers the old Yes nor sends it
  to Money again.
- A new Yes to James closes Money’s unanswered, unclaimed Yes; a claim on it is
  then refused. If Money has claimed it first, Atlas refuses another Yes for an
  edit while that claim is outstanding. The one shared claim is checked and taken
  synchronously; another actor or replay receives no grant. A claim is held until
  its actor confirms the outcome or the message reaches the existing 48-hour
  conversation expiry, even when the answer is lost or overdue. It blocks
  further changes, not ordinary questions and answers. The page says a change
  is still open. An outcome reported after the wait still appears as text.
- If James does not fetch a message within 30 minutes, or fetches it and does not
  answer within 30, the chat says so. A Yes he never fetched can be sent again,
  to him; one he fetched cannot.

All of it is in the server's memory only. After a restart nothing is known: an
older question can no longer be answered or claimed, and James is given nothing from before.
The claim is an in-process guard, not a persistent provider lock. Two server
processes do not share the claim. Both clients
must adopt the claim protocol before enabling overlapping edits. Never carry a
permit across a restart. An uncertain outcome must be looked up in the ledger
by the other assistant, not repeated; reconcile it before allowing a new edit
(including after expiry or restart). Atlas cannot revoke a permit already delivered outside its
process or enforce it on a client that bypasses the protocol.
