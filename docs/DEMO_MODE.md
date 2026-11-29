# Run the Atlas demo

From the source checkout, run `node scripts/package-demo.js <new-directory>`.
This assembles the Budget assets and the `stack-card-summary` figures fixture.
The fixture shows one invented household, dated August 20, 2026.
The packager removes household payroll evidence, exact transaction matches,
and household display exceptions from the browser assets. It uses Atlas's
privacy fingerprints and checks the approved SHA-256 digests for the prepared
assets and fixture. Startup verifies those digests before opening the port.

Each asset has one approved whole-file SHA-256 digest under
`scripts/demo-asset-digests/`. Most records use `<asset-path>.sha256`.
Forecast and Plan use `public/forecast.js/<sha256>.sha256` and
`public/plan.js/<sha256>.sha256`. The hash in each filename must match the file
contents. Branches that make compatible source changes to the same asset
can merge in Git with both branches' digest records intact. The digest check,
packager, and demo startup refuse the two records. Review the combined
prepared asset and explicitly refresh its whole-file digest before the
combined revision can pass. Missing, stray, symlinked, multi-line, or
malformed digest files fail closed at packaging and startup.

When a shared asset changes, review the prepared asset before updating its
digest:
- `node scripts/demo-asset-digests.js --check` reports any asset whose prepared
  output differs from `scripts/demo-asset-digests/` (read-only; exits 1 on diff).
- `node scripts/demo-asset-digests.js --write` checks privacy on every prepared
  asset, prints the exact assets that changed, and updates only their `.sha256`
  records. For Forecast and Plan it writes the new approval and removes
  obsolete records. Review the prepared demo asset before committing. CI never
  runs `--write`.
- If a branch still edits `public/plan.js.sha256` after catching up, review
  the combined prepared Plan and run `--write`. The writer replaces the
  flat file with the matching approval record.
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
