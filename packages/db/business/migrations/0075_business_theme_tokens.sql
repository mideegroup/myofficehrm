-- 0075 · target: business · kind: DDL — expand + RLS posture
-- business.theme_tokens — config-engine §2.6 (D-th-4 resolved): the
-- token/value override pair for exactly one theme version (parent version
-- row CASCADE). `token` is one of the permitted non-colour override names
-- (radius/fontFamily/baseSize/headingScale/sidebarWidth/contentWidth/
-- logoFileObjectId — registry-validated at write); `value` is text because
-- the taxonomy spans px bounds, font names, and FileObject ids. No FK for
-- value-carried refs (§15's JSONB/ref-value posture applies even where
-- this pair carries the ref as text). Per-parent token unique as §15
-- decides; schema_version NOT NULL on the child too.
CREATE TABLE business.theme_tokens (
  tenant_id            uuid NOT NULL,
  id                   uuid NOT NULL DEFAULT gen_random_uuid(),
  theme_definition_id  uuid NOT NULL,
  token                text NOT NULL,
  value                text NOT NULL,
  schema_version       integer NOT NULL,
  rowversion    bigint      NOT NULL DEFAULT 1,
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  created_by           uuid, -- value ref → users; NULL = system
  deleted_at           timestamptz,
  purged_at            timestamptz,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, theme_definition_id, token),
  CHECK (schema_version > 0),
  FOREIGN KEY (tenant_id, theme_definition_id)
    REFERENCES business.theme_definitions (tenant_id, id)
    ON DELETE CASCADE
);

CREATE INDEX theme_tokens_tenant_theme_definition_idx
  ON business.theme_tokens (tenant_id, theme_definition_id);

ALTER TABLE business.theme_tokens ENABLE ROW LEVEL SECURITY;
ALTER TABLE business.theme_tokens FORCE ROW LEVEL SECURITY;

CREATE POLICY theme_tokens_tenant_isolation
  ON business.theme_tokens
  FOR ALL TO PUBLIC
  USING     (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON business.theme_tokens TO app_runtime;
