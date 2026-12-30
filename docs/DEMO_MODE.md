# Run the Atlas demo

From the source checkout, run `node scripts/package-demo.js <new-directory>`.
This assembles the Budget assets and the `stack-card-summary` figures fixture.
The fixture shows one invented household, dated August 20, 2026.
The packager removes household payroll evidence, exact transaction matches,
and household display exceptions from the browser assets. It uses Atlas's
privacy fingerprints and checks the approved SHA-256 records for the prepared
assets and fixture. Startup verifies those records before opening the port.

Each asset has one approved record, `scripts/demo-asset-digests/<asset-path>.sha256`.
A text asset's record is the ordered list of its line hashes, byte for byte; an
image or font has one whole-file hash. A changed, added, removed, reordered or
repeated line is refused by the check, the packager and demo startup, and so is a
missing, stray, symlinked or malformed record.

Two branches that change different lines of one asset merge in Git together with
their records, and the combined asset passes with no new approval. Each of its
lines was approved on one of the two branches, and the privacy guard, which
judges an asset one line at a time, runs on the combined asset again. If
preparing the combined asset gives a line that neither branch approved (every
date in a file is replaced in date order, for example), the check refuses it
until it is reviewed and refreshed.

When a shared asset changes, review the prepared asset before updating its
digest:
- `node scripts/demo-asset-digests.js --check` reports any asset whose prepared
  output differs from `scripts/demo-asset-digests/` (read-only; exits 1 on diff).
- `node scripts/demo-asset-digests.js --write` checks privacy on every prepared
  asset, prints the exact assets that changed, and updates only their `.sha256`
  records. A record of a retired name or asset is removed. Review the prepared
  demo asset before committing. CI never runs `--write`.
- A branch that still carries one-hash records resolves them once: merge `main`,
  take `main`'s copy of the records
  (`git checkout origin/main -- scripts/demo-asset-digests test/fixtures/savings-consumer-manifest`),
  run `node scripts/catch-up-records.js` and review the printed diff.
- A branch created before the directory layout that still carries the retired
  `scripts/demo-asset-digests.json` resolves the rename once after merging
  `main` with `git rm -f scripts/demo-asset-digests.json` and then running
  `node scripts/demo-asset-digests.js --write` after reviewing its prepared
  asset diff.

In the new directory, install dependencies with `npm ci --ignore-scripts`.
Run `node server.js` directly with `ATLAS_DEMO=1` in the process environment
and `PORT` if the service supplies one. The startup allowlist accepts only
those settings, `NODE_ENV`, `PATH`, and the Windows runtime keys listed in
`scripts/demo-server.js`. Check inherited environment keys in the demo service
if startup refuses. Use a dedicated service with a fresh environment.

The demo refuses to boot beside `data.json`, `public/periods.json`, `raw`,
`derived`, `snapshots`, `statements/`, `statements-*/`, `.env`, dotenv variants,
or the repository's local credential files. It checks the packaged application directories and the
working directory before loading fixtures or opening a port.
Use the packaged directory as the service root.
`GET /healthz` reports readiness. The Budget is available at `/` without a
login. Data, assets, and page responses are read-only and kept out of caches.
