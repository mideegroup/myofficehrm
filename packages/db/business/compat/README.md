# `compat/` — the vN−1 query surface

Plain `.sql` files replayed in name order by
`pnpm -F @myofficehrm/db-business migrate compat` — the N/N−1 check
(spec 08 §3, `14` §3, `docs/architecture/migration-runner.md` §7).

**Direction (decided):** OLD application code against the EXPANDED new
schema. During a rolling deploy the expanded schema lands first; the
still-running vN−1 code keeps working. These files are the query shapes
the previous release ran — reads AND writes, exactly as repository code
issues them through `withTenant()` (tenant context is already set when
each file runs; do not filter `tenant_id` yourself — that is what RLS
is proving).

**Convention:** when a contract-affecting expand lands, add the
pre-expand query shapes here before shipping it. A replay failure means
the expand breaks the previous release — the defect expand-contract
exists to catch. Fixture rows written by probes are removed with the
check tenant at teardown; write files should use clearly-fake probe
values (`compat-` prefixes, `.invalid` addresses — spec 10 §8).

**Identity surface (adr/0008 — pre-release consolidation):** `001`–`004`
replay the global-Account shapes: principals carry no credential columns
(`001`/`002` — invite creates an `invited` principal, acceptance links an
Account by value ref), `003` is the tenant-session create-or-reuse +
active-sessions list (no refresh hash — refresh is the catalog platform
session), and `004` is the invite-only token with `accepted_platform_user_id`.
Account credentials, platform sessions and recovery codes are catalog
rows and never appear in this business-surface replay.
