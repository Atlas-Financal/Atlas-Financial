# Private figures evidence

The public figures comment reports counts, not acceptance. A comparison may
succeed only when no compared field moved, no invented input was added, edited
or removed, and every declared field class is observed by at least one input; a
declared class that no input observes reads INCOMPLETE and fails. Changed
figures or a missing baseline remain incomplete until the owner has seen the
figure-level diff and reconciled every intended change against the merge card,
as CLAUDE.md requires (its pace rule 16 names the cases where that look is
not needed: the owner's earlier direct approval of the exact change, or a
private diff showing 0 household fields moved, recorded by a non-builder). A green count formatter, an evidence receipt, and a
builder's assertion do not perform that owner look.

Two owner decisions of 2026-11-30 narrow when this private route is needed
(`CLAUDE.md`, rule 16). First, an exact-head public comment reading
`Comparison: unchanged` with `Coverage: complete` is the zero comparison for
rule 16 and B3, so no private comparison is made for it (#821 7279617313).
This private route stays for a changed, withheld or incomplete result. Second,
while no private comparison is available, a changed or withheld result may
merge after its review of record and green required checks if household
fields were compared with complete coverage, and is then live-checked
promptly after deploy, with any movement shown privately to the owner and a
revert at once on "no" or an unexpected movement (#821 7284497262). The
"Published figures review" workflow and its "Which published figures moved"
job are informational, not a required check (the lead's verified reading,
#1620 7287180359, not Dale's words): the evidence the rules require is the
report's content on the exact head, and a red "acceptance withheld" status is
read as evidence, not as a block by itself. Neither
decision changes the owner's figures look or rule 15.

An unchanged public result says only that no captured field moved on the
household dated opening and the invented inputs. It does not cover household
figures at a live opening, page rendering or page-side decisions, or a branch
the inputs do not reach. It never replaces the owner's look on a figures-moved
pull request. When a figures-moved change lands on no input, record the
affected surface and input on the card and obtain scope-specific evidence
through this private route; an unchanged comment is not evidence for that move.

Invented inputs in `test/fixtures/figures-inputs/` are genuinely synthetic, so
their figure-level detail may be discussed publicly (for example in a merge
card); the CI comment still carries counts only. A household-derived shape is
never added to that public tree, not even as an input whose output is only
counted: it stays on this private route.

Use an already authorized local private location. Do not upload these files to
GitHub comments, logs, checks, artifacts, or the repository. On Windows, verify
that the destination parent's ACL grants only the authorized owner and system;
POSIX mode bits alone do not establish that boundary. No private delivery service
or credentials are provisioned by this change.

1. Read the live PR metadata through the authorized read-only connection and
   record its full 40-character base and head SHAs privately. Fetch those objects
   and check out the exact head in an isolated full-history clone/worktree.
2. In that checkout run `node scripts/figures-private-diff.js prepare BASE_SHA
   HEAD_SHA ABSOLUTE_PRIVATE_DIRECTORY`, using a new child directory of the
   approved private location. The helper runs each revision's **own** snapshot
   script in a detached checkout, with repository tokens removed. Its private
   `figures.md` preserves identifiers, before/after values and deltas, and names
   both exact revisions, in separate sections for household dated-opening
   figures, invented-input (synthetic) fields, and coverage and input metadata.
   Raw snapshot files and the digest receipt stay private.
   Missing snapshot code, execution/storage failure, an existing output directory
   or a checkout not on the supplied head returns 78 and does not claim review.
3. Re-read live PR metadata. If either SHA moved, discard the comparison as stale
   and prepare fresh evidence. Run `node scripts/figures-private-diff.js verify
   BASE_SHA HEAD_SHA ABSOLUTE_PRIVATE_DIRECTORY` with the newly verified SHAs;
   missing, modified or stale evidence returns 78. Verification proves bytes and
   revisions, not owner reconciliation.
4. Through that authorized private location, the owner looks at every changed
   row and reconciles it against the card. Record the existing review's outcome
   and exact base/head privately; public records may state only that reconciliation
   occurred, its exact revisions and any sanitized disposition. This is the
   existing owner look, not another approval ceremony.

   A changed `savings.capture.*` entry is not a reconciled figure on its own.
   Pair it with the itemized rows that moved. Where only capture entries
   moved, an observation row names the page, state, consumer route, context
   and result type, and a result's part digests say which top-level part of the
   packet changed; per-advice anchor rows (`savings.capture.advice.*`), per-state gate rows
   (`savings.capture.gate.*`) and
   identity subparts (`r<k>.identity`) say which verdict, period class or view
   binding moved. That change stays unexplained, and acceptance withheld, until
   the packet difference is examined privately. The validators' guarantee is
   bounded (schema, relationships, constants and internal consistency; see
   `docs/RISK_LABELS.md`): a valid capture is not proof that every nested value
   was encoded faithfully or that the evidence was not replaced as a whole. The declared limits in
   `docs/RISK_LABELS.md` (From-today proposals, the no-packet Balance After
   Deductions, the inventory pools gate) are not captured at all: an unchanged
   capture is not evidence about them.

There is currently no verified confidential cross-job delivery/receipt mechanism.
The hosted changed/missing-baseline job therefore stays incomplete; it does not
consume a self-attested receipt or automatically turn acceptance green. If the
owner cannot access the approved private evidence, report that delivery blocker
and keep acceptance withheld. An unchanged and complete job requires no new
evidence route for the captured fields; it is not evidence for anything listed
as not covered.
