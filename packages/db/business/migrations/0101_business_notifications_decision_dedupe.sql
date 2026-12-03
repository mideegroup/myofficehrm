-- 0101 · target: business · kind: DDL — expand
-- P5-T3 review (PR #93): leave decision notifications dedupe per
-- DECISION, not per event. The converted workflow emits two outbox
-- events for one decision (the canonical leave.approved/leave.rejected
-- domain event + the graph's workflow.notification.requested), and a
-- rolling-deploy overlap lets an N−1 worker derive from the domain
-- event while an N worker derives from the workflow event. Both write
-- the same (tenant, user, type, taskId) row shape — taskId is the
-- decision identity both payloads already carry — so the partial
-- unique makes exactly-once structural instead of best-effort: the
-- loser's insert is a no-op (ON CONFLICT DO NOTHING), never a second
-- row. Scoped to the two decision types: they are the only vocabulary
-- with a two-events-one-decision emission shape. Expand-only — no row
-- rewrites, no constraint tightening on writes that were legal before
-- (a duplicate decision notification was always a defect, never a
-- shape).
CREATE UNIQUE INDEX notifications_leave_decision_dedupe_idx
  ON business.notifications (tenant_id, user_id, type, (payload ->> 'taskId'))
  WHERE type IN ('leave.approved', 'leave.rejected')
    AND payload ->> 'taskId' IS NOT NULL;
