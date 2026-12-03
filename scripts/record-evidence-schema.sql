-- Inert schema contract. The repository's disposable PostgreSQL proof installs
-- it in an empty namespace. No runtime migration or service login is granted.
CREATE SCHEMA atlas_record_evidence;
REVOKE ALL ON SCHEMA atlas_record_evidence FROM PUBLIC;

CREATE TABLE atlas_record_evidence.revisions (
  caller_ref uuid NOT NULL,
  event_id uuid NOT NULL,
  operation_id uuid NOT NULL,
  revision integer NOT NULL CHECK (revision > 0),
  previous_revision integer GENERATED ALWAYS AS (nullif(revision - 1, 0)) STORED,
  request_digest text NOT NULL CHECK (request_digest ~ '^[0-9a-f]{64}$'),
  recorded_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  kind text NOT NULL CHECK (kind IN ('purchase', 'bill-payment', 'card-repayment')),
  target_ref uuid NOT NULL,
  amount_cents bigint NOT NULL CHECK (amount_cents BETWEEN 1 AND 9007199254740991),
  currency text NOT NULL CHECK (currency = 'CAD'),
  event_date date NOT NULL CHECK (event_date BETWEEN DATE '0001-01-01' AND DATE '9999-12-31'),
  description text NOT NULL CHECK (description = kind OR description ~
    '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'),
  source_kind text NOT NULL CHECK (source_kind IN ('owner-word', 'bank-confirmation', 'invoice', 'e-transfer')),
  confidence text NOT NULL CHECK (confidence IN ('high', 'medium', 'low')),
  note text CHECK (CASE WHEN kind = 'purchase' THEN note = 'completed-purchase'
    ELSE note IN ('paid-in-full', 'part-payment') END),
  PRIMARY KEY (caller_ref, event_id, revision),
  UNIQUE (caller_ref, operation_id),
  FOREIGN KEY (caller_ref, event_id, previous_revision)
    REFERENCES atlas_record_evidence.revisions (caller_ref, event_id, revision)
);

CREATE ROLE atlas_record_evidence_writer NOLOGIN;
GRANT USAGE ON SCHEMA atlas_record_evidence TO atlas_record_evidence_writer;
GRANT SELECT (caller_ref, event_id, operation_id, revision, request_digest, recorded_at, kind),
  INSERT (caller_ref, event_id, operation_id, revision, request_digest,
  kind, target_ref, amount_cents, currency, event_date, description, source_kind, confidence, note)
  ON atlas_record_evidence.revisions TO atlas_record_evidence_writer;
