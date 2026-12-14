-- 0031 · target: business · kind: DDL — expand + RLS posture
-- business.legal_entities — spec 03 §4 LegalEntity (P2-T5): the legal-
-- entity tree (§4.1 — a forest; self-FK parent). `code` uniqueness
-- holds on the NORMALIZED form (upper + trim — §4.1's decided rule):
-- a generated column carries the normal form and the UNIQUE binds it,
-- so a raw SQL write can't bypass normalization. Org-internal FKs are
-- ON DELETE RESTRICT — §10's four-state lifecycle (active/deleted_at/
-- purged_at) means product paths archive rows instead of deleting
-- them, so a raw delete of a referenced entity fails loudly instead
-- of silently taking a subtree. The UNIQUE carries no state predicate
-- — codes stay reserved by archived/purged rows (§10 code-reservation).
CREATE TABLE business.legal_entities (
  tenant_id                    uuid NOT NULL,
  id                           uuid NOT NULL DEFAULT gen_random_uuid(),
  name                         text NOT NULL,
  code                         text NOT NULL,
  code_normalized              text GENERATED ALWAYS AS (upper(btrim(code))) STORED,
  business_registration_number text,
  tax_number                   text,
  -- value ref → FileObject (lands P2-T7)
  logo_file_object_id          uuid,
  country                      text NOT NULL,
  currency_code                text NOT NULL,
  timezone                     text NOT NULL,
  parent_entity_id             uuid,
  active                       boolean NOT NULL DEFAULT true,
  rowversion   bigint      NOT NULL DEFAULT 1,
  created_by   uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_by   uuid,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  deleted_by   uuid,
  deleted_at   timestamptz,
  -- Purged: retention-terminal marker (§10)
  purged_at                    timestamptz,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, code_normalized),
  FOREIGN KEY (tenant_id, parent_entity_id)
      REFERENCES business.legal_entities (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT legal_entities_created_by_actor_fkey
    FOREIGN KEY (tenant_id, created_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT legal_entities_updated_by_actor_fkey
    FOREIGN KEY (tenant_id, updated_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT legal_entities_deleted_by_actor_fkey
    FOREIGN KEY (tenant_id, deleted_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT
);

CREATE INDEX legal_entities_tenant_parent_idx
  ON business.legal_entities (tenant_id, parent_entity_id);

ALTER TABLE business.legal_entities ENABLE ROW LEVEL SECURITY;
ALTER TABLE business.legal_entities FORCE ROW LEVEL SECURITY;

CREATE POLICY legal_entities_tenant_isolation ON business.legal_entities
  FOR ALL TO PUBLIC
  USING     (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON business.legal_entities TO app_runtime;
