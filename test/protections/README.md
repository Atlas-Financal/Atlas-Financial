# Protections kit

The strongest guard against a published figure that disagrees with itself. It runs invented worlds through
the real Forecast and page-rendering code and checks that the protections hold: no spend permission while a card
is held, no "at least" Surplus, no changed saved history, and so on.

**Invented data only.** Every fixture and baseline here is made up. Nothing in this folder may contain, or be
generated from, household figures, `data.json`, snapshots, `raw/` or `derived/`. Do not add any.

It runs as one registered test, `test/test-protections-kit.js` (registration `test/suites/test-protections-kit.json`),
as part of `npm test`. Run it alone with `node test/test-protections-kit.js`. It needs only node: no bash, no
`--permission`, no network, and it writes only to a fresh temp directory. It reads this repository as the tree.
The allowed budget is **180 seconds** (TL ruling D17a). Measured runtime, Windows laptop, node 24.18: 15 seconds on an idle machine (PROT1e, three runs of 14.9 to 15.2 s), 36 to 76 seconds on a moderately busy one, and up to 163 seconds with the CPU at 100% from other jobs (the drill step is about two thirds of it). The test prints the total and the time per step on every run, and prints a `WARN` line (it does not fail) if a run goes over 180 seconds. Record the measured time here when it changes.

## What the test does

It runs the four checks that `run-protections.sh` runs (the script is kept as the original reference), against the
repository root, then verifies the kit's own checksums. It fails (exit 1, with the differing lines printed) when any of these hold:

| Step | Script | Fails when |
|---|---|---|
| 1. drill | `SEAM1-r1/scripts/drill-emit-r3.cjs` | it exits non-zero, emits no world-path, or a world-path line carries an error |
| 2. invariants | `SEAM1-r1/scripts/invariants-r3.cjs` | its `INV-SUMMARY` line is missing or shows `FAIL` above 0, or any `INV |` FAIL/ERROR line prints. The script never sets a failing exit code itself, so the test parses the summary |
| 3. INVLINE | `CORE1-r3/checks/invariants-lines-r3.cjs` | any `INVLINE` line differs from `baselines/invlines-base.txt` (as a sorted set), or a line is not `PASS` |
| 4. history | `CORE1-r1/checks/history-core1.cjs` | any `HIST`/`INPUT` line differs from `baselines/history-base.txt` (in order) |
| 5. kit sums | `KIT-SHA256SUMS.txt` | any listed kit file is missing or its sha256 differs, the sums file is unreadable, or a file sits in the kit that is neither listed nor `KIT-SHA256SUMS.txt`, `README.md` or `.gitattributes` |

It prints the counts: world-paths, invariants PASS and FAIL, INVLINE lines, history lines, kit files verified. On the tree this was
shipped with: 166 world-paths, PASS=734, FAIL=0, 734 INVLINE lines, 616 history lines, 46 kit files verified.

## The baselines

- `baselines/invlines-base.txt`: one `INVLINE | <world>|<path> | <invariant> | PASS` line per applicable protection check, 734 lines.
  It records which protections apply to which invented world and that each holds.
- `baselines/history-base.txt`: one `HIST` line (sha256 prefix of a whole saved-history view) and one `INPUT` line
  (the saved-history input was not mutated) per invented world and path, 616 lines. It records that a saved pay
  period's figures stay byte-identical when a later payment is identified.

Both were produced by the scripts in this folder on the tree they were taken from, and were verified equal to the
output of the checkers that ran at the time (PROTECT-Q).

## When a baseline line changes

A change in the protections (a new world, a changed figure, a removed check) moves these lines. The test then fails
and shows exactly which. That failure is the point: someone must decide whether the new behaviour is right.

**A baseline is regenerated only with the TL's approval and a written explanation of every changed line.** Say for each
added, removed or changed line what changed in the code and why the new line is correct. A changed `HIST` hash
means a saved figure moved: explain it as a figure change. Do not regenerate a baseline to make the test pass.
Do not weaken or skip a check, and do not edit a baseline by hand. To regenerate, run the script
that wrote it (`invariants-lines-r3.cjs` for the INVLINE file, `history-core1.cjs` for the history file) over the
approved tree, keep the `INVLINE` / `HIST` / `INPUT` lines, and review the diff line by line.

## Layout and integrity

The internal layout is unchanged from the kit as it was approved (the scripts find each other by relative path),
so do not rename folders inside it. `KIT-SHA256SUMS.txt` lists the sha256 of the kit's fixtures, baselines and scripts, and
step 5 of the test checks it on every run (by hand: `cd test/protections && sha256sum -c KIT-SHA256SUMS.txt`).
Changing a fixture or script changes the figures the protections see, so it takes the same approval as a baseline,
and the sums file is updated in the same change. `.gitattributes` here (`* -text`) stops git rewriting line endings in
the kit, so the checked-out bytes are the hashed bytes on every platform.

`acc1-world-lib.cjs` hashes the product code the checks load (`public/`, `scripts/`, `test/acceptance/`; 225 files, the 226 tracked ones minus `public/periods.json`) when it
starts, and exports the list as `treeFiles`. The recorded tree hash over those 225 files is `189891b4c4a40cc2523e442680b64cd3594925b013b0a8f5882d59cbcc105202`; a change in it means a product file changed (it is never printed or used by the test). It never walks or reads `public/periods.json` (the household periods file; the harness treats it as absent for the same reason) or `scripts/local-config.json` (a credential path), both matched by relative path, not bare name, so a test or suite named `*periods.json` is unaffected (PROT1e). It also never walks or reads `node_modules`, `.git`, `data.json`, `positions.csv`, `snapshots/`,
`raw/`, `derived/`, `PRIVATE-QUARANTINE/`, `.env*` or `*.local.*` files, in any letter case, so `Data.json`, `.ENV` or `SNAPSHOTS/` are skipped too (TL rulings D17b and PROT1c). Per path segment, a trailing dot or space (`data.json.`, `SNAPSHOTS./`), a colon (an NTFS stream such as `data.json::$DATA`) or an 8.3 short-name shape (`DATA~1.JSO`) is denied outright, and every other name is tested both as read and with trailing dots and spaces stripped (PROT1d). No tracked product file has such a name. A segment that starts with a private name is denied too, because a backup of a private file is private (`data.JSON.old`, `data.json.bak`, `positions.csv.old`, `snapshots-2025/`; `.git` only as `.git` or `.git.` forms). Names that are not private-equivalent are not denied: a name that merely contains a private name (`xdata.json`), a look-alike letter from another script, or a leading space. A new product file whose name starts with `raw`, `derived`, `snapshots` or the other private names would be left out of the hash list (the hash is never used), so name it otherwise; the same holds for an ordinary future product name containing a tilde and digit (`app~1.js`), which looks like an 8.3 short name and is left out. The scripts
only read; nothing is written to the repository.

## What the checksum step does and does not guard

`KIT-SHA256SUMS.txt` guards against accidental edits to the kit. It is not a defence against intent: a change that weakens a
kit file and updates that file's line in the sums file passes all five steps by design. Review guards intent, so every change under
`test/protections/` (including the sums file) needs a reviewer who reads the diff, and a baseline change also needs the TL's approval.
