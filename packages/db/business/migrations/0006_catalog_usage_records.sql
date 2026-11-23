-- 0006 · target: catalog · kind: DDL — expand
-- catalog.usage_records — spec 03 §2 UsageRecord: metering for PEPM
-- billing and plan enforcement.
CREATE TABLE catalog.usage_records (
  id          uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid        NOT NULL
              REFERENCES catalog.tenants (id),
  period      text        NOT NULL,  -- e.g. '2026-11'
  metric      text        NOT NULL,  -- activeEmployees | adminUsers |
                                     -- storageBytes | ...
  value       numeric     NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX usage_records_tenant_period_idx
  ON catalog.usage_records (tenant_id, period);

GRANT SELECT, INSERT, UPDATE, DELETE ON catalog.usage_records TO app_runtime;
