-- 0016 · target: catalog · kind: DDL — expand
-- catalog.platform_audit_logs — spec 03 §2 PlatformAuditLog: platform-
-- domain audit (operator logins, provisioning actions, entitlement and
-- tenant-lifecycle changes, Account-security changes — MFA, credential,
-- erasure). actor_type aligns with the principal vocabulary
-- (business.users.user_type) plus `operator` (adr/0009); actor_id is an
-- Account id, or NULL for system writes. Same hash-chained shape as the tenant
-- AuditLog (§8): prev_hash links each row to its predecessor so a tamper
-- breaks the chain.
--
-- Consolidated expand-contract decisions folded into this create migration:
-- catalog.platform_audit_logs amendments for the P1-T7 writer:
--
-- `seq` — the per-chain sequence, matching business.audit_logs.
-- Nullable is the honest expand: the table shipped in its original create migration with no
-- writer, so every real deployment holds zero rows — but a hand-inserted
-- row is the one case expand-contract must not break. New writes always
-- carry seq; the unique index admits any number of NULL (pre-chain)
-- rows while making a forked head a constraint violation. Verifiers
-- treat a NULL seq as divergence (a chain row can never lack order).
--
-- Grant posture — same P1-T7 append-only exception as business.audit_logs: the original
-- GRANT handed app_runtime full DML. UPDATE is the tamper vector the
-- hash chain exists to detect and a tail DELETE is the tamper it CANNOT
-- detect (no anchor) — the runtime role must hold neither. Owner
-- (app_migration) and superuser rights are unaffected; fixture teardown
-- and any future retention job run owner credentials.

CREATE TABLE catalog.platform_audit_logs (
  id              uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  seq             bigint,
  actor_id        uuid,                      -- null: pre-auth/system events
  actor_type      text        NOT NULL
                  CHECK (actor_type IN ('user', 'api_user', 'system_job',
                                        'support', 'operator')),
  action          text        NOT NULL,
  entity_type     text,
  entity_id       uuid,
  "timestamp"     timestamptz NOT NULL DEFAULT now(), -- spec 03 §8 field name
  changed_fields  jsonb,                     -- field names touched
  previous_values jsonb,                     -- redacted where encrypted
  new_values      jsonb,                     -- redacted where encrypted
  request_id      text,
  ip              inet,
  user_agent      text,
  prev_hash       text,                      -- hash of the previous row
  hash            text        NOT NULL       -- hash-chain member
);

CREATE INDEX platform_audit_logs_timestamp_idx
  ON catalog.platform_audit_logs ("timestamp");

CREATE UNIQUE INDEX platform_audit_logs_seq_key
  ON catalog.platform_audit_logs (seq);

GRANT SELECT, INSERT ON catalog.platform_audit_logs TO app_runtime;
REVOKE UPDATE, DELETE ON catalog.platform_audit_logs FROM app_runtime;
