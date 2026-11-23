-- 0009 · target: catalog · kind: DDL — expand
-- catalog.platform_settings — spec 03 §2 PlatformSetting: key/value
-- platform configuration.
CREATE TABLE catalog.platform_settings (
  id         uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  key        text        NOT NULL UNIQUE,
  value      jsonb       NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

GRANT SELECT, INSERT, UPDATE, DELETE ON catalog.platform_settings TO app_runtime;
