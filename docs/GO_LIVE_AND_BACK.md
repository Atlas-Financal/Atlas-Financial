# Go live and back

Owner's release checklist, for one person without an agent. Based on main
`5043a21362787bc09e5a7ced85a6e2aee4cd9245`. This is what the repository
specifies, not proof of the live service, ruleset, backups or settings.
No deployment or recovery was performed while writing this guide.

Keep a private release note: previous working deployment and full commit SHA,
intended release commit, last complete reading time, last completed pay period,
any outstanding save, and backup verification date. Never put household
figures, account identifiers, database addresses, secrets, private screenshots
or raw logs in GitHub.

## 1. Decide whether it can go live

- [ ] Exact candidate head, current main and a complete Merge Card agree.
  Every moved figure is expected and independently reconciled. For a
  figures-moved PR the published-figures comparison must be against current
  main; update the branch once and re-check the comparison if main moved. An advisory comparison is not permission to ignore a
  discrepancy.
- [ ] On the PR, the trusted-default-branch `privacy-guard` and
  `risk-label/primary` statuses belong to that head and are green. Its
  required test results are green, not skipped, cancelled or timed out.
  A draft with skipped jobs is not ready. Leave permanent mailbox and
  test-only branches out of the release.
- [ ] Check relevant advisory proofs: phone layout and browser escaping
  for page changes, real PostgreSQL for storage/capture changes, Demo digest
  preflight on the exact head and fresh main for changed demo assets.
  The manually run acceptance scoreboard has known old-page scenarios:
  understand its limits; investigate actual regressions rather than calling
  them passes. Do not re-pin Savings guards or regenerate reviewed records
  just to clear a failure.
- [ ] No unresolved owner-reserved decision or blocker. Where
  `AGENTS.md` section 6 requires a second look, obtain **NO BLOCKERS FOUND**
  on the exact stable head from a fresh session on a different Claude model.
  A builder cannot review its own candidate. The mechanical Merge Card
  check is not that review. If a required review is unavailable, hold the
  release even when you are operating alone.
- [ ] Backup verified (below) and previous working deployment identified.
  If an ended period still waits for its save, a restart can delay that save:
  tell Dale, but do not wait for it (`AGENTS.md`, section 5). Pick a quiet time away
  from rollover and plan to test before the next release.

The [Risk labels and review gates](RISK_LABELS.md) document these six required
**merge queue** checks. Check the current owner's ruleset as well:

| Must be green | Meaning |
|---|---|
| `standard` | All 22 shards and the Savings consumer pin guard passed. |
| `refresh-isolation` | Both parts passed. |
| `Merge card mechanical fields` | Card structurally complete, not authenticated review. |
| `Exactly one primary risk label` | Card and label agree. |
| `Incumbent privacy guard` | Incoming files judged by the incumbent privacy guard. |
| `Ledger simulator gate` | Invented sample and gate self-tests passed against the known-failure ledger. |

The queue tests the actual combined commit that will land on main; an old
green result is not a substitute. If red, leave main alone, repair and re-test.
Never bypass the ruleset or loosen assertions to release.

## 2. Backup before touching production

Three different backups, none a substitute for the others.

- [ ] **Code and dated input revision.** Record the full currently deployed
  SHA and prior successful deployment; confirm the known-good code is
  retrievable. Preserve local work privately. Never force-push or reset main.
- [ ] **Private local evidence.** On the owner's Windows checkout, the existing
  `scripts/backup-raw.ps1` mirrors private raw evidence and, if present, local
  config. Use a separate versioned private destination, substituting your own
  protected path:
  
  ```powershell
  .\scripts\backup-raw.ps1 -Destination '<your private versioned backup folder>'
  ```

  Require exit 0 and its verification success: source and copy file/byte counts
  agree. It writes a manifest of **source** SHA-256 hashes; independently
  compare the destination hashes and confirm the private config copy if
  expected. Keep the previous verified copy separately. This is a **mirror**
  and can mirror deletions; do not use `-Force` to get past a shrink refusal.
  Keep filenames and manifests private. GitHub is not this backup.
- [ ] **Durable data and settings.** The application filesystem is ephemeral.
  The existing hosted private archive and retained picture, and any other
  approved durable stores, are *not* backed up by the raw mirror. In the
  owner's existing private provider console, verify a consistent backup of
  the live stores (latest final/provisional records, capture-window claims,
  retained picture and other enabled durable state). Record scope, backup
  time, and recovery point. Verify recovery into an isolated private
  destination, with record hashes and revision continuity checked against
  an independent receipt. Keep configuration recoverable in the owner's
  protected console/vault, without copying secret values into the note.
  Do not change app writer privileges or create new stores to do this.

The repo does not establish the live provider's backup retention, current
backup, restore button, or a tested disaster recovery for this deployment.
If its exact recovery capability cannot be verified, **hold the release**.
The app's archive writer is append-only; it is not a restore account.

## 3. Deploy the approved code

1. Put the reviewed PR in the main merge queue. Wait for all six checks on
   the queue commit. Once it lands, record that full SHA as the intended
   deployment. Pause other merges until the first reading passes.
2. Open the owner's existing Render Web Service Deploys/Events view privately.
   `render.yaml` declares `autoDeploy: true` and `/healthz`; its build is
   `npm ci --include=dev && node scripts/minify-public.js && npm prune --omit=dev`,
   then `npm start`. The repo describes automatic deploy on main updates,
   so merging can affect production immediately. Confirm the dashboard is
   actually deploying the intended commit. If auto-deploy is inactive, use
   the existing service's documented deploy control for that exact reviewed
   commit; don't deploy a different branch. Live button names and active
   service settings have not been inspected here.
3. Wait for the build, startup and health check. `/healthz` returning `ok`
   proves HTTP is up, not a financial reading. On the signed-in page,
   **Running PR** / **Running commit** must agree with the deployment record.
   A missing PR number can be legitimate; the code falls back to a commit
   label. A stale build needs investigating, not a guess from the latest PR.
4. Leave existing provider, security, mapping, storage and optional capture
   settings unchanged. Deployment does not authorize activation or changed
   access. Stop if a step fails; don't chase it with repeated deploys.

## 4. First reading and the log

Sign in on your own device and open the household page. Early in startup,
dashes or a compatible **dated** last good picture while the refresh runs
can be correct. They are not a new bank reading. Let the read finish; if
needed, press the normal refresh control once and wait.

- [ ] Running version and household day are right; the last complete reading
  time is current and no `Not updated` / `Refresh withheld` message remains.
- [ ] Privately reconcile the current income receipts, Bills, Budget, Credit,
  Savings and Surplus against the owner's independently known evidence.
  Open an expanded card and a row sheet. Check a pending/ambiguous item has
  not become posted or paid without proof. Unknown remains unknown.
- [ ] Select the last closed and next periods: the saved closed amount stays
  saved and a future plan remains a plan. A dated or withheld picture may
  be honest, but it does not pass the first-fresh-reading check.

In the private service log, find the lines for this start/refresh. The
following are selected example fields, not actual logs or financial figures.

| Good signal (where emitted) | What it means |
|---|---|
| `live-refresh-stages`: `source=provider`, `outcome=completed`, `qualified=true`, `workerComplete=true` | Provider attempt completed and qualified. A memory hit is not a new provider read. |
| `live-refresh-page-slot`: `slot=newest`, `reason=current` | Compatible current picture. `dated-view`, `refresh-pending`, `earlier-clear-selected` and `no-compatible-picture` are not fresh installation proof. |
| `live-refresh-page-admission`: `admission=eligible-for-display`, `reply=qualified`; then `atlas-refresh-install`: `outcome=installed` | Normal status polling admitted and installed a response; install telemetry is best-effort. Inspect the rendered page too. |
| `period-history-capture` / `period-history-auto-capture` | Separate archive outcomes, not refresh receipts. |

Not every opening emits every line. `qualified=false`, timeout, unavailable,
invalidated, `held-by-display` or `display-only` does not establish a new
complete reading. Neither health nor installed telemetry establishes the
figures. Record safe outcome codes and commit privately, not source data
or raw error/log content. A temporarily unavailable provider alone is not
a reason to restore data.

### Immediately after a version switch: the archive's one session

In the January 1 switch reported by the release lead, the old version still
held the archive writer's only database session. The successor's archive
connection was refused with SQLSTATE `53300` for about two minutes; the
page showed dashes until the old session cleared on its own. The lead reports
that the first complete reading reconciled to the same figures. That is one
observed transition, not a guaranteed recovery time or a live-service test
of this guide.

The archive role has a connection limit of one. Reads and captures take
turns within a process; during a deploy two processes can still compete.
On the current main source (reviewed at
`a493f3a7261f3937a08a72afc060e3dfc8821c71`), a cold archive starts a read
as the server begins listening and automatically asks again until it has
records. It pauses 15 seconds between the first 20 retry attempts, then
two minutes between later attempts, waiting for its own process's holder
to release the session. Connection and read work also takes time: these
are retry pauses, not a five-minute deadline. The ordinary boot provider
warm-up is a separate single attempt, not an archive retry loop.

What you may see is a healthy page with the intended running commit, but
dashes where the archive is needed (or an honestly dated retained picture),
while the provider refresh may already have completed. The saved periods
are unavailable, not zero, lost, or reconstructed from today's plan.
A private archive capture refusal can show
`history-store-unavailable` with sanitized diagnostic
`stage=connect, category=sql, code=53300`. A history read logs
`period-history-read` with an outcome such as
`history-store-unavailable`; after recovery it should report
`outcome=read`. The read log does not necessarily include the SQLSTATE.
The HTTP health check alone does not certify either the archive or the
provider reading.

- **First five minutes:** if the intended commit is healthy and the only
  problem is this brief overlapping-session refusal, pause further merges
  and let the retries run. Do not repeatedly refresh or redeploy.
  After about two minutes, look again; use one ordinary page refresh if
  needed after the archive read succeeds. Do not mark the release complete
  until the saved history is readable and the first qualified current
  reading passes all checks above.
- **Still refused at five minutes:** this is longer than the observed
  transition. Keep the release on hold, inspect the private deployment
  status (is the previous version still draining?) and the sanitized
  archive/read outcomes. Allow the later retry interval; do not infer
  that a worker has released its session merely from an HTTP timeout.
- **Still refusing or no successful archive read by ten minutes**, or
  earlier if a different error, integrity refusal, wrong version,
  security problem or unexplained figure movement appears: treat this
  as an incident, not an ordinary switch. Record the elapsed time,
  running SHA, safe codes and last verified reading privately; preserve
  both history and pending capture evidence. Have the lead establish
  the cause and confirm previous-version retirement before any recovery
  decision. The ten-minute point is an owner escalation threshold, not
  an application timeout or proof of data loss.

Do not kill a session, alter the role limit, remove locks, change archive or
capture settings, run a manual save or restore data to force the page to
fill in. In particular an uncertain write must be checked against the
private archive first. Resume normal release work only once the archive
read, previously completed periods and first qualified provider reading
all reconcile. If a pay period was waiting to close, use section 5 as
well.

## 5. While a pay period waits to be saved

Capture on a qualified refresh requires `ATLAS_PERIOD_HISTORY_CAPTURE=on`.
The independently scheduled rollover capture requires
`ATLAS_PERIOD_HISTORY_AUTO_CAPTURE=on` as well. That writer has bounded
four-hour windows in household time. Both use the same append-only archive.
A restart cannot force a new capture window. Do not change these switches
to repair a wait.

The two capture log types above have a `closing` outcome. `not-due` may be
normal, `duplicate` and `already-captured` need no second write.
`appended` still requires checking the intended period and a *complete*
record: a provisional entry is not final. `remaining: true` means more
work remains. `history-closing-incomplete` is an evidence refusal, not
permission to manufacture a close. A missing receipt, pending row or
incomplete source list can keep a finished period waiting. Older incomplete
periods may become provisional and later complete once. Check the private
archive and page agree on the last completed period.

While waiting:

- Prefer postponing unrelated merges/deploys; allow existing normal refresh
  and scheduled bounded retries. Preserve the running version, store,
  retained picture, capture claims, account/identity mapping, household
  clock/date and permissions.
- Do not delete or rewrite archive rows, clear the retained picture/claim
  windows, change canonical data or generated period inputs to complete a
  save, alter provider records, dates, credentials, capture flags or guards.
  Do not run a manual capture/append CLI or restore a database to force
  closure.
- If a write is uncertain, read and verify the private archive before any
  retry. A failure is not proof that nothing was saved. If still waiting,
  leave the picture honestly dated, trace the safe outcome codes and actual
  missing evidence under the existing owner rules, and hold the release.

## 6. Go back if the release is wrong

Pause further merges if the wrong commit is running, startup/security fails,
a verified same-input figure changes unexpectedly, or a normal safe reading
cannot be served. A legitimate pending save or transient provider refusal
calls for section 5, not a data restore.

**Code-only return:**

1. Preserve the latest private data, record the failed commit and safe logs,
   and identify the prior known-good deployment. Confirm its code is compatible
   with the *current* durable schemas, configuration and financial-input
   revision. If compatibility is uncertain, hold and choose an independently
   reviewed forward repair rather than starting old code on the current store.
2. If compatible, use the owner's existing service rollback/redeploy of the
   known-good revision **if available**, verifying the intended SHA. The repo
   does not prove that the live service exposes a rollback control. A hosting
   rollback is temporary: main is still newer and auto-deploy can supersede
   it. Keep merges paused. For a lasting correction, prepare a scoped revert
   or repair PR on current main, preserve later valid changes, review its
   figures/security/proofs and use the same merge queue. No force-push,
   direct main reset or gate bypass.
3. Repeat sections 3–4 for the version now running. Verify the current private
   store and last completed archive record: no saved period should disappear
   or be overwritten. Resume only when version, reading and history agree.

**Storage recovery is not code rollback:** genuine data loss requires a
separately authorized, rehearsed recovery. Preserve the latest durable state
and independent receipts; fence/stop writers under that verified recovery
procedure; recover and verify in an isolated private destination before any
live cutover. Do not restore an old snapshot over live data to make numbers
match code: even internally consistent old records can discard valid closes
or restore older authorization decisions. The offline
`scripts/rollback-qualification-harness.js` explicitly separates harness
success from qualification; not all checks can be executed offline. It is
not proof of production recovery or permission to restore. Without an
established safe recovery, stop and preserve current state.

### Source map

[Deployment README](../README.md), [blueprint](../render.yaml),
[package scripts](../package.json), [risk gates](RISK_LABELS.md),
[Merge Card](../.github/PULL_REQUEST_TEMPLATE.md), workflows in
`../.github/workflows/`, [running build provenance](../scripts/running-build.js),
[server](../server.js), [refresh log records](../scripts/refresh-stage-timing.js),
[page admission](../scripts/server-live-refresh.js),
[browser install diagnostic](../scripts/client-timing.js),
[raw backup](../scripts/backup-raw.ps1), [private history](PRIVATE_PERIOD_HISTORY.md),
[archive read and cold retries](../scripts/period-history-read.js),
[session gate](../scripts/period-history-session-gate.js),
[connection owner](../scripts/settlement-evidence-postgres-connection.js),
[boot refresh](../scripts/live-refresh-warmup.js),
[capture on refresh](../scripts/period-history-refresh-capture.js),
[capture at rollover](../scripts/period-history-auto-capture.js),
[rollback qualification](../scripts/rollback-qualification-harness.js).
