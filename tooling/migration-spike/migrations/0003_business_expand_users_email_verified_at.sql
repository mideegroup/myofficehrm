-- 0003 · target: business · kind: DDL — EXPAND step
-- spec 03 v0.5 §3: emailVerifiedAt — "null until verified" (v0.5
-- amendment). Pure expand: adds a nullable column; version-N−1 code that
-- doesn't know the column keeps working — the N/N−1 compat check
-- (spec 08 §3) replays exactly that query shape.
ALTER TABLE business.users
  ADD COLUMN email_verified_at timestamptz;
