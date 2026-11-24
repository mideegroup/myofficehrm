-- 0026 · target: catalog · kind: DDL — expand + grant exception
-- catalog.platform_audit_logs amendments for the P1-T7 writer:
--
-- `seq` — the per-chain sequence, matching business.audit_logs (0025).
-- Nullable is the honest expand: the table shipped at 0008 with no
-- writer, so every real deployment holds zero rows — but a hand-inserted
-- row is the one case expand-contract must not break. New writes always
-- carry seq; the unique index admits any number of NULL (pre-chain)
-- rows while making a forked head a constraint violation. Verifiers
-- treat a NULL seq as divergence (a chain row can never lack order).
--
-- Grant posture — same P1-T7 append-only exception as 0025: the 0008
-- GRANT handed app_runtime full DML. UPDATE is the tamper vector the
-- hash chain exists to detect and a tail DELETE is the tamper it CANNOT
-- detect (no anchor) — the runtime role must hold neither. Owner
-- (app_migration) and superuser rights are unaffected; fixture teardown
-- and any future retention job run owner credentials.
ALTER TABLE catalog.platform_audit_logs ADD COLUMN seq bigint;

CREATE UNIQUE INDEX platform_audit_logs_seq_key
  ON catalog.platform_audit_logs (seq);

REVOKE UPDATE, DELETE ON catalog.platform_audit_logs FROM app_runtime;
