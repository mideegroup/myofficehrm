-- vN−1 query surface — lifecycle_events (append-only, §3.1): the event
-- record INSERT + pending read, plus the lifecycle_events.applied_at recorded seam — the
-- pending-apply sweep's UPDATE on the bounded column grant
-- (applied_at). The UPDATE shape is the grant's regression gate: if the
-- column grant ever lapses this replay fails loudly.
INSERT INTO business.lifecycle_events
  (tenant_id, employee_id, type, effective_date, payload, reason)
VALUES
  (nullif(current_setting('app.current_tenant_id', true), '')::uuid,
   (SELECT id FROM business.employees
     WHERE employee_number_normalized = 'COMPAT-1'),
   'hire', '2025-01-01', '{"compat":true}', 'compat probe');

SELECT id, employee_id, type, effective_date, payload, reason,
       actor_id, applied_at, created_at
  FROM business.lifecycle_events
 ORDER BY effective_date;

UPDATE business.lifecycle_events
   SET applied_at = now()
 WHERE employee_id = (SELECT id FROM business.employees
                       WHERE employee_number_normalized = 'COMPAT-1')
   AND applied_at IS NULL;
