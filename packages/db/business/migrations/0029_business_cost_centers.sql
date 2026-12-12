-- 0029 · target: business · kind: DDL — expand + RLS posture
-- business.cost_centers — spec 03 §4 CostCenter (P2-T5): the budget
-- bucket. `code` takes the §4.3 normalized-unique convention
-- (generated column + UNIQUE — global across all lifecycle states so
-- archived/purged rows keep reserving their codes, §10). `legal_entity_id`
-- is optional — a cost center may sit org-wide. RESTRICT like every
-- org-internal FK; lifecycle columns are §10's four-state model.
CREATE TABLE business.cost_centers (
  tenant_id        uuid NOT NULL,
  id               uuid NOT NULL DEFAULT gen_random_uuid(),
  code             text NOT NULL,
  code_normalized  text GENERATED ALWAYS AS (upper(btrim(code))) STORED,
  name             text NOT NULL,
  legal_entity_id  uuid,
  active           boolean NOT NULL DEFAULT true,
  rowversion   bigint      NOT NULL DEFAULT 1,
  created_by   uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_by   uuid,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  deleted_by   uuid,
  deleted_at   timestamptz,
  purged_at        timestamptz,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, code_normalized),
  FOREIGN KEY (tenant_id, legal_entity_id)
      REFERENCES business.legal_entities (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT cost_centers_created_by_actor_fkey
    FOREIGN KEY (tenant_id, created_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT cost_centers_updated_by_actor_fkey
    FOREIGN KEY (tenant_id, updated_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT cost_centers_deleted_by_actor_fkey
    FOREIGN KEY (tenant_id, deleted_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT
);

CREATE INDEX cost_centers_tenant_legal_entity_idx
  ON business.cost_centers (tenant_id, legal_entity_id);

ALTER TABLE business.cost_centers ENABLE ROW LEVEL SECURITY;
ALTER TABLE business.cost_centers FORCE ROW LEVEL SECURITY;

CREATE POLICY cost_centers_tenant_isolation ON business.cost_centers
  FOR ALL TO PUBLIC
  USING     (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON business.cost_centers TO app_runtime;
