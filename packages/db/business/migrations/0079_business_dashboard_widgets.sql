-- 0079 · target: business · kind: DDL — expand + RLS posture
-- business.dashboard_widgets — config-engine §2.5: one widget cell in
-- exactly one dashboard version (parent version row CASCADE).
-- `component_id` is a WIDGET_REGISTRY member; `position` is the bounded
-- grid object {x,y,w,h}; `data_config` validates against the component's
-- registered propSchema at write. Both are JSONB data, never query/SQL or
-- executable content; registry membership stays app-side. Per-parent key
-- unique as §15 decides.
CREATE TABLE business.dashboard_widgets (
  tenant_id                uuid NOT NULL,
  id                       uuid NOT NULL DEFAULT gen_random_uuid(),
  dashboard_definition_id  uuid NOT NULL,
  key                      text NOT NULL,
  component_id             text NOT NULL,
  position                 jsonb NOT NULL,
  title                    text,
  data_config              jsonb,
  required_permission      text,
  required_module          text,
  schema_version           integer NOT NULL,
  rowversion   bigint      NOT NULL DEFAULT 1,
  created_by   uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_by   uuid,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  deleted_by   uuid,
  deleted_at   timestamptz,
  purged_at                timestamptz,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, dashboard_definition_id, key),
  CHECK (key ~ '^[a-z][a-z0-9-]{0,63}$'),
  CHECK (schema_version > 0),
  FOREIGN KEY (tenant_id, dashboard_definition_id)
      REFERENCES business.dashboard_definitions (tenant_id, id)
      ON DELETE CASCADE,
  CONSTRAINT dashboard_widgets_created_by_actor_fkey
    FOREIGN KEY (tenant_id, created_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT dashboard_widgets_updated_by_actor_fkey
    FOREIGN KEY (tenant_id, updated_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT dashboard_widgets_deleted_by_actor_fkey
    FOREIGN KEY (tenant_id, deleted_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT
);

CREATE INDEX dashboard_widgets_tenant_dashboard_definition_idx
  ON business.dashboard_widgets (tenant_id, dashboard_definition_id);

ALTER TABLE business.dashboard_widgets ENABLE ROW LEVEL SECURITY;
ALTER TABLE business.dashboard_widgets FORCE ROW LEVEL SECURITY;

CREATE POLICY dashboard_widgets_tenant_isolation
  ON business.dashboard_widgets
  FOR ALL TO PUBLIC
  USING     (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON business.dashboard_widgets TO app_runtime;
