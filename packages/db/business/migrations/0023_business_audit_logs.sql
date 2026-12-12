-- 0023 · target: business · kind: DDL — expand + RLS posture + grant exception
-- business.audit_logs — spec 03 §8 AuditLog (org domain): the tenant-
-- scoped, hash-chained audit table P1-T7 writes. `prev_hash`/`hash` link
-- each row to its predecessor inside the PER-TENANT chain so an
-- out-of-band edit breaks verification.
--
-- `seq` (NOT NULL, UNIQUE (tenant_id, seq)): the per-chain sequence.
-- prev_hash linkage alone leaves head selection ambiguous under
-- timestamp ties; seq makes chain order deterministic, verification
-- unambiguous, and a fork structurally impossible — a second writer
-- that somehow skipped the advisory lock collides on the unique index
-- instead of silently forking the chain (spec-visible column: the
-- writer always supplies it, no DEFAULT).
--
-- `timestamp` carries NO DEFAULT: the writer must supply it. A row
-- whose timestamp came from now() would hash a microsecond-precision
-- value the verifier can never reproduce byte-identically — a
-- forgotten timestamp fails loudly at insert instead of landing an
-- unverifiable row.
--
-- Grant posture — the P1-T7 per-table exception (policy-coverage.json
-- `grantExceptions`): `app_runtime` gets SELECT + INSERT only, never
-- UPDATE/DELETE. The default-privileges net auto-grants full DML, so
-- the REVOKE below is load-bearing, not belt-and-braces: an append-only
-- log is the point — UPDATE is the tamper vector the chain exists to
-- detect, and DELETE of tail rows is the one tamper a hash chain can
-- NOT prove (no anchor past the tail). The runtime role must not hold
-- either. `app_migration` (owner) and superusers retain full rights —
-- fixture teardown and retention jobs run owner credentials, never the
-- runtime role.
CREATE TABLE business.audit_logs (
  tenant_id       uuid        NOT NULL,
  id              uuid        NOT NULL DEFAULT gen_random_uuid(),
  -- per-tenant chain order
  seq             bigint      NOT NULL,
  -- null: system events
  actor_id        uuid,
  actor_type      text        NOT NULL
    CHECK (actor_type IN ('user', 'api_user', 'system_job', 'support')),
  action          text        NOT NULL,
  entity_type     text,
  entity_id       uuid,
  -- writer-supplied (see header)
  "timestamp"     timestamptz NOT NULL,
  -- sorted field-name list
  changed_fields  jsonb,
  -- redacted: never secrets
  previous_values jsonb,
  -- redacted: never secrets
  new_values      jsonb,
  request_id      text,
  ip              inet,
  user_agent      text,
  -- hash of the previous row
  prev_hash       text,
  -- this row's chain hash
  hash            text        NOT NULL,
  rowversion   bigint      NOT NULL DEFAULT 1,
  created_by   uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_by   uuid,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  deleted_by   uuid,
  deleted_at   timestamptz,
  PRIMARY KEY (tenant_id, id),
  CONSTRAINT audit_logs_created_by_actor_fkey
    FOREIGN KEY (tenant_id, created_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT audit_logs_updated_by_actor_fkey
    FOREIGN KEY (tenant_id, updated_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT audit_logs_deleted_by_actor_fkey
    FOREIGN KEY (tenant_id, deleted_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT audit_logs_actor_id_actor_fkey
    FOREIGN KEY (tenant_id, actor_id)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT
);

-- The fork backstop: one seq per (tenant, chain position). The advisory
-- lock serializes writers; this index makes "two heads at seq N" a
-- constraint violation, not a silent chain split.
CREATE UNIQUE INDEX audit_logs_tenant_seq_key
  ON business.audit_logs (tenant_id, seq);

CREATE INDEX audit_logs_tenant_timestamp_idx
  ON business.audit_logs (tenant_id, "timestamp");

ALTER TABLE business.audit_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE business.audit_logs FORCE ROW LEVEL SECURITY;

CREATE POLICY audit_logs_tenant_isolation ON business.audit_logs
  FOR ALL TO PUBLIC
  USING     (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

-- Append-only for the runtime role (see header): grant reads + writes,
-- then strip the mutation rights the default-privileges net hands out.
GRANT SELECT, INSERT ON business.audit_logs TO app_runtime;
REVOKE UPDATE, DELETE ON business.audit_logs FROM app_runtime;
