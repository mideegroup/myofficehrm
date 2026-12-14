-- 0077 · target: business · kind: DDL — expand + RLS posture
-- business.menu_items — config-engine §2.4: one item in exactly one menu
-- version (parent version row CASCADE). `parent_item_id` is the bounded
-- self-FK for the shipped group→item depth (≤2 is grammar/app-enforced —
-- SQL cannot count depth without recursion); its delete posture is
-- CASCADE under §10's dependent-children rule. The self-FK is the
-- COMPOSITE (tenant_id, menu_definition_id, parent_item_id): children
-- are content rows of exactly one version (§10) — a tree spanning
-- versions is incoherent in the model (revise copies the tree into the
-- new version, §7.1), and a cross-version parent would let one
-- version's delete cascade silently into another version's items. The
-- (tenant_id, menu_definition_id, id) unique exists as the FK target —
-- a superset of the PK, kept narrow-table cheap. `route_id`,
-- `required_permission`, `required_module`, `badge` and `icon` are
-- registry references/value blobs — membership-checked at write, never
-- free paths or executable content, and never FKs into code registries.
--
-- Consolidated expand-contract decisions folded into this create migration:
-- P4-T8 review: key-matched overrides of route-less builtin menu items are
-- display-only rows and therefore have no route of their own. Tenant-authored
-- new links still require a registry route at the write-validation layer.

CREATE TABLE business.menu_items (
  tenant_id           uuid NOT NULL,
  id                  uuid NOT NULL DEFAULT gen_random_uuid(),
  menu_definition_id  uuid NOT NULL,
  key                 text NOT NULL,
  label               text NOT NULL,
  icon                text,
  position            integer NOT NULL,
  parent_item_id      uuid,
  route_id            text,
  badge               jsonb,
  required_permission text,
  required_module     text,
  schema_version      integer NOT NULL,
  rowversion   bigint      NOT NULL DEFAULT 1,
  created_by   uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_by   uuid,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  deleted_by   uuid,
  deleted_at   timestamptz,
  purged_at           timestamptz,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, menu_definition_id, key),
  UNIQUE (tenant_id, menu_definition_id, id),
  CHECK (key ~ '^[a-z][a-z0-9-]{0,63}$'),
  CHECK (schema_version > 0),
  FOREIGN KEY (tenant_id, menu_definition_id)
      REFERENCES business.menu_definitions (tenant_id, id)
      ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, menu_definition_id, parent_item_id)
      REFERENCES business.menu_items (tenant_id, menu_definition_id, id)
      ON DELETE CASCADE,
  CONSTRAINT menu_items_created_by_actor_fkey
    FOREIGN KEY (tenant_id, created_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT menu_items_updated_by_actor_fkey
    FOREIGN KEY (tenant_id, updated_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT menu_items_deleted_by_actor_fkey
    FOREIGN KEY (tenant_id, deleted_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT
);

CREATE INDEX menu_items_tenant_menu_definition_idx
  ON business.menu_items (tenant_id, menu_definition_id);
CREATE INDEX menu_items_tenant_parent_item_idx
  ON business.menu_items (tenant_id, parent_item_id);

ALTER TABLE business.menu_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE business.menu_items FORCE ROW LEVEL SECURITY;

CREATE POLICY menu_items_tenant_isolation
  ON business.menu_items
  FOR ALL TO PUBLIC
  USING     (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON business.menu_items TO app_runtime;
