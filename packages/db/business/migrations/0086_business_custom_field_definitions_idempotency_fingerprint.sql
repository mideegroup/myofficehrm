-- 0086 · target: business · kind: DDL — expand
-- The replay comparison must name the ORIGINAL request, not the row's later
-- mutable state. Store the normalized payload fingerprint beside the
-- tenant-scoped idempotency key so post-create edits cannot change which
-- retry is a replay.
ALTER TABLE business.custom_field_definitions
  ADD COLUMN idempotency_fingerprint text;
