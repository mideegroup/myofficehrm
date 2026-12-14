-- 0006 · target: catalog · kind: DDL — expand
-- catalog.account_password_history — spec 03 §2 AccountPasswordHistory
-- (adr/0008): the outgoing hash is appended on every password set; the
-- platform credential policy (catalog.platform_settings
-- `account.password_policy`) checks the newest historyCount on reuse.
-- One credential, one history — tenant password history is retired.
--
-- Append-only for app_runtime (SELECT, INSERT): a history row is never
-- edited or pruned at runtime. Owner-tier Account erasure deletes the
-- rows (03 §11) — policy-coverage.json grantExceptions records the set.
CREATE TABLE catalog.account_password_history (
  id               uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  platform_user_id uuid        NOT NULL
                   REFERENCES catalog.platform_users (id)
                   ON DELETE RESTRICT,
  password_hash    text        NOT NULL,
  created_at       timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX account_password_history_platform_user_id_idx
  ON catalog.account_password_history (platform_user_id, created_at);

GRANT SELECT, INSERT ON catalog.account_password_history TO app_runtime;
REVOKE UPDATE, DELETE ON catalog.account_password_history FROM app_runtime;
