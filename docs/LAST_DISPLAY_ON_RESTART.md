# Last Display after restart (#2242, #2859)

**Owner setup only. Off by default.** This optional display remembers only the last admitted active-period answer: seven scalar totals, period dates, observation time and trust, with household/plan fingerprints and an integrity hash. It is not a forecast, saved period, bank feed, backup, or permission to spend. It cannot admit a refresh or change figures. A missing/refused cache is harmless. The row stays in the owner's private database; never copy its contents, screenshots, credentials or financial values into GitHub or logs.

## 1. Create the private one-row table

Start with the existing private period-history database and its restricted `atlas_period_history_writer` role already configured as described in [Private period history](PRIVATE_PERIOD_HISTORY.md). This reuses the same database, direct TLS-verified URL and role, not a new secret or database. In that database's SQL Editor as the database owner (not the application writer), run this block once, before enabling the flag. `atlas_retained_picture` may already exist: the existing `picture` relation is deliberately untouched. If `last_display` already exists or setup errors, stop; do not drop or replace it. Nothing migrates at startup.

```sql
BEGIN;
CREATE SCHEMA IF NOT EXISTS atlas_retained_picture;
CREATE TABLE atlas_retained_picture.last_display (
  slot smallint PRIMARY KEY CHECK (slot = 1),
  checked_at timestamptz NOT NULL,
  record text NOT NULL CHECK (octet_length(record) BETWEEN 1 AND 4096)
);
REVOKE ALL PRIVILEGES ON TABLE atlas_retained_picture.last_display
  FROM PUBLIC, atlas_period_history_writer;
GRANT USAGE ON SCHEMA atlas_retained_picture TO atlas_period_history_writer;
GRANT SELECT, INSERT ON TABLE atlas_retained_picture.last_display
  TO atlas_period_history_writer;
GRANT UPDATE (checked_at, record) ON TABLE atlas_retained_picture.last_display
  TO atlas_period_history_writer;
COMMIT;
```

The primary key plus slot check allows **zero or one row**, not a row per refresh. A later eligible answer replaces slot 1 by the guarded upsert; an older/equal answer cannot overwrite a valid newer one (a stored future timestamp can be repaired by a valid current answer). The app reads the slot and record, uses the timestamp for the comparison, inserts all three columns, and updates only timestamp and record. Do not grant ownership, schema CREATE, table-wide UPDATE, slot UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER, grant options, or any new rights on `picture`, `revisions` or `capture_window_claims`. Leave the existing archive and its append-only grants as they are.

Before enabling, run this read-only check in the SQL Editor. Every result must be `true`; otherwise stop and have the database owner correct the unexpected grant without broadening any other privileges.

```sql
SELECT
  has_schema_privilege('atlas_period_history_writer',
    'atlas_retained_picture', 'USAGE') AS schema_usage,
  NOT has_schema_privilege('atlas_period_history_writer',
    'atlas_retained_picture', 'CREATE') AS no_schema_create,
  NOT has_database_privilege('atlas_period_history_writer',
    current_database(), 'CREATE') AS no_database_create,
  has_table_privilege('atlas_period_history_writer',
    'atlas_retained_picture.last_display', 'SELECT') AS can_read,
  has_table_privilege('atlas_period_history_writer',
    'atlas_retained_picture.last_display', 'INSERT') AS can_insert,
  has_column_privilege('atlas_period_history_writer',
    'atlas_retained_picture.last_display', 'checked_at', 'UPDATE')
    AND has_column_privilege('atlas_period_history_writer',
      'atlas_retained_picture.last_display', 'record', 'UPDATE') AS can_replace,
  NOT has_table_privilege('atlas_period_history_writer',
    'atlas_retained_picture.last_display', 'UPDATE')
    AND NOT has_column_privilege('atlas_period_history_writer',
      'atlas_retained_picture.last_display', 'slot', 'UPDATE') AS no_other_update,
  NOT has_table_privilege('atlas_period_history_writer',
    'atlas_retained_picture.last_display', 'DELETE')
    AND NOT has_table_privilege('atlas_period_history_writer',
      'atlas_retained_picture.last_display', 'TRUNCATE')
    AND NOT has_any_column_privilege('atlas_period_history_writer',
      'atlas_retained_picture.last_display', 'REFERENCES')
    AND NOT has_table_privilege('atlas_period_history_writer',
      'atlas_retained_picture.last_display', 'TRIGGER') AS no_extra_table_rights,
  NOT has_schema_privilege('atlas_period_history_writer',
    'atlas_retained_picture', 'USAGE WITH GRANT OPTION')
    AND NOT has_table_privilege('atlas_period_history_writer',
      'atlas_retained_picture.last_display', 'SELECT WITH GRANT OPTION')
    AND NOT has_table_privilege('atlas_period_history_writer',
      'atlas_retained_picture.last_display', 'INSERT WITH GRANT OPTION')
    AND NOT has_any_column_privilege('atlas_period_history_writer',
      'atlas_retained_picture.last_display', 'UPDATE WITH GRANT OPTION') AS no_grant_options;
```

## 2. Enable

In Render, open the existing Atlas service's Environment settings. Set `ATLAS_LAST_DISPLAY_CACHE` to exactly `on`. Keep the existing `ATLAS_PERIOD_HISTORY_DATABASE_URL` secret unchanged. Do not change the period-history, capture, feed or refresh settings; the cache does not require turning any saver on. The app must be the ordinary authenticated live Atlas, not demo or an injected settlement composition. Apply the setting and restart the service in the ordinary owner-approved way.

## 3. Check that it works

1. In your own authenticated Atlas page, open the active period normally and allow a full qualified live answer to appear. Give its background cache write time to finish (a saver takes priority). Do not force a failure or alter financial information. Incomplete or held readings deliberately do not seed the cache.
2. In your private SQL Editor, run this small check; it reports only row count and validity flags, no figures, record text or fingerprints:

```sql
SELECT count(*) AS rows,
       coalesce(bool_and(slot = 1 AND octet_length(record) BETWEEN 1 AND 4096), true)
         AS bounded,
       coalesce(bool_and(checked_at <= now()), true) AS not_future
FROM atlas_retained_picture.last_display;
```

One row and both flags true show an eligible answer reached the table. Zero rows before a qualified answer is normal. A persistent zero is a setup/eligibility check, not proof that the financial app failed; check the flag, database privileges and that the ordinary live answer really qualified. Never insert invented test rows into this private database.

3. During the same pay period, restart only when you are ready. In a fresh authenticated page open, while the new answer is not ready and the current household/plan identity has been independently proved, a matching cache may briefly show a separate **As of** panel: income, bills, budget, mortgage, credit, savings items when nonzero, and surplus. The time is the previous answer's time, not the restart time. It should disappear as the live page becomes ready; the dated panel is not interactive and must not replace the real page numbers. A fast live answer can replace it before you see it, and an expired period, changed plan/household, absent proof or unavailable cache shows nothing. The browser asks its same-origin `/last-display.json` only during ordinary initial loading for up to 30 seconds; a valid matching response is 200, absent optional display is 204, auth failure never grants display. If inspecting the Network panel, check status only, not the private response body. Ordinary current figures and saved periods continue independently.

## 4. Disable

Remove `ATLAS_LAST_DISPLAY_CACHE` or set it to `off` (only exact `on` enables it), then restart the service. A fresh open makes no Last Display request and the optional read/write stops. Do not change the database URL or period-history settings. Turning it off does not delete the existing private row. If the owner wants additional lockout, the database owner may revoke only the new table's grants below; do not revoke schema USAGE needed by the existing retained picture. The row remains private unless the owner separately decides to remove it.

```sql
REVOKE UPDATE (checked_at, record) ON TABLE atlas_retained_picture.last_display
  FROM atlas_period_history_writer;
REVOKE SELECT, INSERT ON TABLE atlas_retained_picture.last_display
  FROM atlas_period_history_writer;
```

To re-enable after revoking grants, restore just the grants from step 1 (do not rerun CREATE TABLE), recheck privileges, then turn on the flag. No application startup DDL, production connection or deployment is part of this guide's verification.

## Proof boundary

Source at `5043a21362787bc09e5a7ced85a6e2aee4cd9245`: `scripts/private-period-history-postgres.js` (`checkDisplayShape`, `readDisplay`, `writeDisplay`, `openLastDisplayPostgres`), `scripts/last-display-store.js`, `scripts/settlement-evidence-postgres-connection.js`, `server.js`, `public/app.js`. The exact adapter's catalog check and guarded upsert are exercised using invented data by `test/test-last-display-store.js`; the startup/date/UI behavior has native focused tests. The focused startup UI fixture passed. The exact SQL was also exercised in a disposable in-memory PostgreSQL engine (PGlite 0.6.4, WebAssembly): all nine privilege checks, catalog shape, newer/older/equal/future timestamp upserts, one-slot and 4,096-byte limits, denied extra rights and revocation passed. This is SQL-level verification, not native PostgreSQL container, TLS, Neon, Render or production integration validation; no local native server/container runtime was available. No production credential or household data was accessed.
