-- vN−1 query surface — outbox_events (D14's transactional outbox):
-- the same-tx INSERT, the pending-drain read, and the dispatch UPDATE.
INSERT INTO business.outbox_events
  (tenant_id, type, payload, occurred_at)
VALUES
  (nullif(current_setting('app.current_tenant_id', true), '')::uuid,
   'compat.probe', '{"compat":true}', now());

SELECT id, type, payload, occurred_at, dispatched_at, attempts,
       last_error
  FROM business.outbox_events
 WHERE dispatched_at IS NULL
 ORDER BY occurred_at;

UPDATE business.outbox_events
   SET dispatched_at = now()
 WHERE type = 'compat.probe'
   AND dispatched_at IS NULL;
