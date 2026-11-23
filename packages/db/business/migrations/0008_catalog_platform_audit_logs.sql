-- 0008 · target: catalog · kind: DDL — expand
-- catalog.platform_audit_logs — spec 03 §2 PlatformAuditLog: platform-
-- domain audit (operator logins, provisioning actions, entitlement and
-- tenant-lifecycle changes). Same hash-chained shape as the tenant
-- AuditLog (§8): prev_hash links each row to its predecessor so a tamper
-- breaks the chain.
CREATE TABLE catalog.platform_audit_logs (
  id              uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_id        uuid,                      -- null: pre-auth/system events
  actor_type      text        NOT NULL
                  CHECK (actor_type IN ('user', 'apikey', 'system')),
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

GRANT SELECT, INSERT, UPDATE, DELETE ON catalog.platform_audit_logs TO app_runtime;
