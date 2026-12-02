-- 0091 · target: business · kind: DDL — expand-contract posture hardening
-- P4-T10 (config-engine §14): the consistency lane gains the spec's error
-- grade for integrity classes S1/S3/S7. The change EXPANDS admitted shapes
-- — no stored row is rewritten and no previously valid row becomes invalid.
ALTER TABLE business.consistency_findings
  DROP CONSTRAINT consistency_findings_severity_check;
ALTER TABLE business.consistency_findings
  ADD CONSTRAINT consistency_findings_severity_check
  CHECK (severity IN ('drift', 'warning', 'error'));
