-- 0094 · target: business · kind: DDL — expand (rolling-compat write shape)
-- P4-T11/D-P3-5 follow-through: 0093's universal NOT VALID predicate was
-- correct for NEW writers but not for a rolling N/N−1 deploy — an old
-- binary can still legitimately write the previous sparse address shape
-- while it remains in the fleet. The expand shape therefore versions the
-- row shape instead of weakening the write contract:
--
--   shape_version 1 — legacy/pre-hardening writer shape (default, so old
--                     binaries keep their exact INSERT surface)
--   shape_version 2 — hardened writer shape; the four fields must be
--                     present and non-empty
--
-- Current application writers stamp 2 after the service has validated the
-- effective row against the ISO catalogs. Legacy rows stay 1 until a real
-- write supplies authoritative values. The predicate remains NOT VALID:
-- adding it never scans or rejects pre-existing rows, while rows already
-- carrying shape 2 cannot regress through subsequent updates. A later
-- contraction can retire shape 1 only after old writers and incomplete
-- rows converge — no address data is fabricated here.
ALTER TABLE business.addresses
  ADD COLUMN shape_version integer NOT NULL DEFAULT 1;

ALTER TABLE business.addresses
  ADD CONSTRAINT addresses_shape_version_check
  CHECK (shape_version IN (1, 2));

ALTER TABLE business.addresses
  DROP CONSTRAINT addresses_required_fields_check;

ALTER TABLE business.addresses
  ADD CONSTRAINT addresses_required_fields_check
  CHECK (
    shape_version = 1
    OR (
      city IS NOT NULL AND btrim(city) <> ''
      AND state IS NOT NULL AND btrim(state) <> ''
      AND postal_code IS NOT NULL AND btrim(postal_code) <> ''
      AND country IS NOT NULL AND btrim(country) <> ''
    )
  ) NOT VALID;
