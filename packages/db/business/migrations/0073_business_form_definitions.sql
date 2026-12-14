-- 0073 · target: business · kind: DDL — expand + RLS posture
-- business.form_definitions — config-engine §2.3 + §7: the versioned
-- composite form def. `key` IS the FORM_TARGETS member ('employee' in
-- Phase 4) — one logical form per target per tenant. Version rows carry
-- draft|published|superseded; drafts are mutable working state, published
-- content is immutable, superseded is history/rollback source. The child
-- tree lands in the next two tables; publish itself is a later service
-- transaction. `schema_version NOT NULL`; published_at/by are the version
-- row's audit fields (value refs, no FK).
--
-- Consolidated expand-contract decisions folded into this create migration:
-- business.form_definitions idempotency — config-engine §10.1 carries
-- `Idempotency-Key` on composite-definition mints with the same replay
-- posture as custom fields: a retry resolves to the FIRST version-one draft,
-- while reuse with a different payload 409s `STUDIO_IDEMPOTENCY_CONFLICT`.
-- The fingerprint stores the original normalized payload so post-create
-- lifecycle transitions cannot change which retry is a replay. Additive
-- nullable columns plus a tenant-scoped partial unique.

CREATE TABLE business.form_definitions (
  tenant_id      uuid NOT NULL,
  id             uuid NOT NULL DEFAULT gen_random_uuid(),
  key            text NOT NULL,
  version        integer NOT NULL,
  status         text NOT NULL DEFAULT 'draft',
  schema_version integer NOT NULL,
  idempotency_key  text,
  idempotency_fingerprint text,
  published_at   timestamptz,
  -- value ref → users
  published_by   uuid,
  rowversion   bigint      NOT NULL DEFAULT 1,
  created_by   uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_by   uuid,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  deleted_by   uuid,
  deleted_at   timestamptz,
  purged_at      timestamptz,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, key, version),
  CHECK (key ~ '^[a-z][a-z0-9-]{0,63}$'),
  CHECK (version > 0),
  CHECK (status IN ('draft', 'published', 'superseded')),
  CHECK (schema_version > 0),
  CONSTRAINT form_definitions_created_by_actor_fkey
    FOREIGN KEY (tenant_id, created_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT form_definitions_updated_by_actor_fkey
    FOREIGN KEY (tenant_id, updated_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT form_definitions_deleted_by_actor_fkey
    FOREIGN KEY (tenant_id, deleted_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT form_definitions_published_by_actor_fkey
    FOREIGN KEY (tenant_id, published_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT
);

-- §7.1: at most ONE open draft per logical def. Archive/purge are stamps
-- that leave status='draft', so "open" must mean live — unpredicated stamps
-- would occupy the slot forever and wedge revise.
CREATE UNIQUE INDEX form_definitions_one_draft_per_key
  ON business.form_definitions (tenant_id, key)
  WHERE status = 'draft' AND deleted_at IS NULL AND purged_at IS NULL;

-- Target-bound kinds: publish IS apply — at most ONE published version per
-- logical def (the publish race resolves here, §7.1).
CREATE UNIQUE INDEX form_definitions_one_published_per_key
  ON business.form_definitions (tenant_id, key)
  WHERE status = 'published';

CREATE UNIQUE INDEX form_definitions_tenant_idempotency_key
  ON business.form_definitions (tenant_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

ALTER TABLE business.form_definitions ENABLE ROW LEVEL SECURITY;
ALTER TABLE business.form_definitions FORCE ROW LEVEL SECURITY;

CREATE POLICY form_definitions_tenant_isolation
  ON business.form_definitions
  FOR ALL TO PUBLIC
  USING     (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

-- §15: defs are admin content — standard DML; superseded immutability is
-- app-enforced, with audit_logs carrying the trail.
GRANT SELECT, INSERT, UPDATE, DELETE ON business.form_definitions TO app_runtime;
