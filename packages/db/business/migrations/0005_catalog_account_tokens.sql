-- 0005 · target: catalog · kind: DDL — expand
-- catalog.account_tokens — spec 03 §2 AccountToken (adr/0008): the
-- Account's password-reset, email-verify and email-change tokens (the
-- tenant invite token stays tenant-side — business.user_tokens). Raw
-- token never stored — sha256 only; single-use status transitions
-- pending → used | revoked | expired. target_email is the address the
-- token was delivered to / verifies. 'emailChangeRevoke' is RESERVED,
-- dormant vocabulary: the reversal design was removed before release
-- (adr/0008) and no writer or consumer exists — the type set is the
-- design vocabulary, not a feature list.
CREATE TABLE catalog.account_tokens (
  id               uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  platform_user_id uuid        NOT NULL
                   REFERENCES catalog.platform_users (id)
                   ON DELETE RESTRICT,
  type             text        NOT NULL
                   CHECK (type IN ('passwordReset', 'emailVerify',
                                 'emailChange', 'emailChangeRevoke')),
  target_email     text,                 -- normalized delivery/verify target
  token_hash       text        NOT NULL, -- sha256; raw never stored
  expires_at       timestamptz NOT NULL,
  used_at          timestamptz,          -- null until used/revoked
  status           text        NOT NULL
                   CHECK (status IN ('pending', 'used', 'revoked', 'expired')),
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT account_tokens_token_hash_key UNIQUE (token_hash)
);

CREATE INDEX account_tokens_platform_user_id_type_idx
  ON catalog.account_tokens (platform_user_id, type);

GRANT SELECT, INSERT, UPDATE, DELETE ON catalog.account_tokens TO app_runtime;
