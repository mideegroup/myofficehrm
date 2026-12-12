-- 0027 · target: business · kind: DDL — expand + RLS posture
-- business.grades — spec 03 §4 Grade (P2-T5): the seniority/banding
-- ladder positions hang off. Canon fields are id/name/rank; `active`
-- rides along per §4.3 — referenced org entities retire by
-- deactivation, and Grade is a reference target (positions.grade_id),
-- so the flag must exist to flip. `deleted_at`/`purged_at` carry the
-- §10 Archived/Purged states.
CREATE TABLE business.grades (
  tenant_id  uuid NOT NULL,
  id         uuid NOT NULL DEFAULT gen_random_uuid(),
  name       text NOT NULL,
  rank       integer NOT NULL,
  active     boolean NOT NULL DEFAULT true,
  rowversion   bigint      NOT NULL DEFAULT 1,
  created_by   uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_by   uuid,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  deleted_by   uuid,
  deleted_at   timestamptz,
  purged_at  timestamptz,
  PRIMARY KEY (tenant_id, id),
  CONSTRAINT grades_created_by_actor_fkey
    FOREIGN KEY (tenant_id, created_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT grades_updated_by_actor_fkey
    FOREIGN KEY (tenant_id, updated_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT grades_deleted_by_actor_fkey
    FOREIGN KEY (tenant_id, deleted_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT
);

ALTER TABLE business.grades ENABLE ROW LEVEL SECURITY;
ALTER TABLE business.grades FORCE ROW LEVEL SECURITY;

CREATE POLICY grades_tenant_isolation ON business.grades
  FOR ALL TO PUBLIC
  USING     (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON business.grades TO app_runtime;
