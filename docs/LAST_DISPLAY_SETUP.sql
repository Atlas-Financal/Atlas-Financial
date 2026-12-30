-- Run manually only after the owner approves the additive display cache.
-- No existing archive or retained-picture relation is altered.
CREATE TABLE atlas_retained_picture.last_display (
  slot smallint PRIMARY KEY CHECK (slot = 1),
  checked_at timestamptz NOT NULL,
  record text NOT NULL CHECK (octet_length(record) <= 4096)
);
GRANT SELECT, INSERT, UPDATE ON atlas_retained_picture.last_display TO atlas_period_history_writer;
