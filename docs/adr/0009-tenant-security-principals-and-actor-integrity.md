# 0009 — Tenant Security Principals & Referential Actor Integrity

<!--
status: accepted (owner sign-off 2026-12-12)
decides: 00 §6 D23 (tenant security principals + actor integrity),
         D25 (employment-stint-bound leave — decided, build deferred)
amends: 03 §10 (introduces the uniform ownership/audit tail on every
        tenant-scoped business table, actor columns as composite FKs),
        03 §11 (subject:user erasure → anonymisation)
depends-on: 0008 (Account vs principal split)
spec-of-record: 03 §3 (User / UserRole / ApiKey), 03 §10 (column
              conventions), 03 §11 (erasure), 07 §2 (authorization),
              07 §7 (audit), 14 §6 (support access)
date: 2026-12-12
-->

## Context

Actor tracking on business rows is partial and unconstrained (state of
`development`, 75 tenant-scoped business tables):

- **Partial coverage.** Every table has `rowversion` and most have
  `created_at`/`updated_at`, but only 45 carry `created_by` and none
  carry `updated_by` or `deleted_by`; `deleted_at` exists only on the 45
  lifecycle tables. There is no uniform answer to "who created, changed,
  or archived this row".
- **Unconstrained actor columns.** Every existing actor column
  (`created_by`, `actor_id`, `decided_by`, `published_by`, …) is a
  **value reference** — no FK — except `api_keys.created_by` (an
  ownership FK with `ON DELETE CASCADE`).
- **Orphan-able audit trails.** Subject:user erasure deletes the
  `business.users` row (cascading the subject's `api_keys` and
  `import_jobs`); every value-ref actor pointer at that user silently
  dangles.
- **Ambiguous actors.** Humans, API keys, background jobs, and platform
  support all write tenant rows; nothing in the schema says which kind
  of actor a uuid names, and system writes are just `NULL`.
- **Fragmented authorization.** `business.api_keys.scopes jsonb` grants
  permission keys outside `user_roles` — a second RBAC path.
- **Implicit tenant-wide grants.** An all-NULL `user_roles` scope row
  means "tenant-wide"; there is no explicit way to say "own records
  only", so ESS employees and alumni cannot safely receive
  `leave:read`/payslip keys without risking tenant-wide exposure.
- **Re-hire collisions.** Leave entitlements/balances/requests key on
  `employee_id` (one row per person), so a re-hired employee's new stint
  collides with the prior stint's history, and `ON DELETE CASCADE` on
  `employee_id` would destroy leave history with the employee row.

ADR 0008 makes `business.users` the tenant-owned access row (Account
credentials move to catalog). This ADR defines what that row is.

## Decision

### `business.users` = Tenant Security Principal

| `user_type` | Meaning | `platform_user_id` | `is_visible` | Interactive login |
|---|---|---|---|---|
| `user` | human tenant member | set once accepted (NULL while `invited`) | true | yes (via ADR 0008 exchange) |
| `api_user` | non-interactive service principal behind API keys | always NULL | true (API-key admin) | never |
| `system_job` | tenant automation principal, seeded per tenant | always NULL | false | never |
| `support` | platform support break-glass principal, one per operator per tenant | the operator's Account | false in directories, visible in audit | only within an audited break-glass window (`14` §6) |

- `status ∈ {invited, active, disabled, revoked}`; `revoked` is
  terminal (access permanently removed, PII possibly anonymised). The
  administrative transition machine is `invited → revoked`,
  `active ⇄ disabled`, and `active|disabled → revoked`.
  `invited → active|disabled` is invalid: activation belongs to invite
  acceptance, and disabling an unaccepted invitation would be
  irreversible through the status API. The status write is one locked
  tenant transaction with session/pending-invite revocation and the auth
  event, so a stale concurrent reactivation cannot reverse a committed
  revocation. The event's `user_id` is the target principal and
  `created_by` the acting admin.
- Credential columns leave the row (ADR 0008). `email` /
  `normalized_email` become nullable (non-human principals have none;
  anonymised rows drop it) and mean *tenant contact / invite target*.
- **CHECKs:** `api_user`/`system_job` ⇒ `platform_user_id IS NULL`;
  `system_job` ⇒ `NOT is_visible`; `invited` ⇒ `user_type='user' AND
  platform_user_id IS NULL AND email IS NOT NULL`; `active` with
  `user_type IN ('user','support')` ⇒ `platform_user_id IS NOT NULL`.
- **Deliberate partial uniques** (`03` §10 exception): `UNIQUE
  (tenant_id, platform_user_id) WHERE platform_user_id IS NOT NULL`
  (one principal per Account per tenant); `UNIQUE (tenant_id,
  normalized_email) WHERE status <> 'revoked' AND normalized_email IS
  NOT NULL`.
- `UNIQUE (tenant_id, id, user_type)` — the target of type-constrained
  FKs (API keys below).

### Constant system principal

`SYSTEM_PRINCIPAL_ID` (`00000000-0000-0000-0000-000000000001`) is the
`system_job` principal in **every** tenant — the composite PK
`(tenant_id, id)` keeps it unique per tenant. Provisioning seeds it
first (`created_by` = itself); jobs, the outbox, and seed writes stamp
it with no lookup. NULL actor values remain legal in this phase; a NOT
NULL contract follows once every write path stamps a principal.

### Support principals

One `support` principal per operator Account per tenant, created at
break-glass grant time, `disabled` outside the window. The audit row
names the operator — no shared "support" identity. The break-glass flow
itself stays deferred (`14` §6); the principal shape lands now.

### API keys inherit RBAC from an `api_user` principal

`business.api_keys.user_id NOT NULL` names the key's principal; the
"must be an `api_user`" rule is DB-enforced by a generated column
`principal_type text GENERATED ALWAYS AS ('api_user') STORED` and a FK
`(tenant_id, user_id, principal_type) → users (tenant_id, id,
user_type)`. `scopes jsonb` is dropped — permissions come from the
principal's `user_roles`. `created_by` becomes a normal RESTRICT audit
FK (no longer the CASCADE "ownership" exception). API-key
authentication runtime is a later card; the key format must embed the
tenant (`mohr_<tenant>.<keyId>.<secret>`) because lookup cannot cross
RLS.

### Uniform ownership/audit tail on every business table

Every **tenant-scoped** business table carries one canonical tail, in
this physical column order, after its domain columns:

```text
rowversion   bigint      NOT NULL DEFAULT 1   -- already shipped (02 §10.1)
created_by   uuid                              -- composite FK → users
created_at   timestamptz NOT NULL DEFAULT now()
updated_by   uuid                              -- composite FK → users
updated_at   timestamptz NOT NULL DEFAULT now()
deleted_by   uuid                              -- composite FK → users
deleted_at   timestamptz                       -- soft delete (03 §10)
```

- **Uniform, including append-only tables** (`audit_logs`,
  `lifecycle_events`, `compensation_records`, `outbox_events`, …): the
  tail is a structural invariant a test can check on every table (the
  `00` D22 "checked structurally" posture). Where the runtime grant
  forbids UPDATE/DELETE, `updated_by`/`deleted_by`/`deleted_at` simply
  stay NULL and `updated_at` equals `created_at`.
- `deleted_at` keeps its `03` §10 meaning (visibility layer: archive);
  `deleted_by` records who archived. Trailing lifecycle extras
  (`purged_at` and completion/revocation timestamps) follow the tail;
  domain state columns (`status`, `active`) stay in the entity block.
- **Columns and constraints land together** (PR-B, one in-place
  consolidation pass over the CREATE migrations): the tail is never
  shipped as unconstrained value refs first.
- Repository write paths stamp `created_by` on insert, `updated_by` on
  every update (alongside the `rowversion` bump), and `deleted_by` on
  archive; system writes stamp `SYSTEM_PRINCIPAL_ID`.

### Referential actor integrity

- Every tail actor column (`created_by`, `updated_by`, `deleted_by`) and
  every domain actor column carries a **composite FK** `(tenant_id, X)
  REFERENCES business.users (tenant_id, id) ON DELETE RESTRICT`. Domain
  actor columns: `audit_logs.actor_id`, `compensation_records.actor_id`,
  `lifecycle_events.actor_id`, `terminations.actor_id`,
  `import_jobs.actor_id`, `delegations.actor_id`,
  `leave_adjustments.actor_id`, `leave_requests.decided_by`,
  `workflow_tasks.decided_by`, `workflow_instances.requested_by`,
  `report_executions.requested_by`, the six `published_by` columns
  (form/menu/dashboard/theme/report definitions, workflow versions),
  `file_objects.uploaded_by`, `user_tokens.invited_by`,
  `authentication_events.user_id`.
- **`business.users`' own self-references use `NO ACTION`**, not
  RESTRICT: owner-tier tenant teardown deletes every principal of a
  tenant in one statement, and RESTRICT checks row by row (the
  `compensation_records` NO ACTION self-FK precedent).
- **Exempt:** `iso_countries`, `iso_subdivisions` — platform-global,
  RLS-exempt reference rows without `tenant_id` and with no tenant
  actor; the tail's actor columns do not apply (they keep `rowversion`,
  `created_at`, `updated_at`), recorded in `03` §10.
- **No extra indexes** on actor columns: runtime never deletes
  principals; teardown deletes children first and each FK check uses the
  table's `(tenant_id, …)` PK prefix.
- `audit_logs.actor_type` / `platform_audit_logs.actor_type` align with
  `user_type` (pre-release — the canonical hash-input change is
  accepted).

### Principals are never hard-deleted at runtime

`policy-coverage.json` `grantExceptions`: `business.users` →
`SELECT, INSERT, UPDATE` for `app_runtime` — no DELETE, drift-audited.
Owner-tier teardown is unaffected. A grant (not a trigger) is the
primary control: a `BEFORE DELETE` trigger would also fire during owner
teardown unless it special-cases roles. An optional trigger keyed on
`current_user = 'app_runtime'` MAY be added as defence in depth.

### Erasure = anonymisation for principals

- **Per-tenant subject erasure:** scrub `email`/`display_name`, set
  `status='revoked'` and `platform_user_id = NULL`, delete the
  membership-index row; the employee's PII follows the existing
  subject:employee scrub. While the transitional credential columns
  still live on the principal (until PR-C moves them to the catalog
  Account), the same scrub replaces `password_hash` with the
  never-matching provisioning placeholder, clears `totp_secret`, and
  disables `mfa_enabled` — revocation blocks *use*; erasure must also
  end *possession* of the subject's credential material. Every actor FK stays valid — audit history
  keeps pointing at the (anonymised) principal. This **replaces** the
  current delete-the-user-row subject rule; the `api_keys` "dies with
  its creator" cascade goes too (keys belong to their `api_user`
  principal, revoked by disabling it). No SET-NULL release of actor
  pointers is ever needed.
- Legal hold / statutory retention still mediates (`07` §8).
- The Account and the person's other tenants are untouched; Account
  erasure is the catalog path of ADR 0008.

### `user_roles.scope_type`

`scope_type text NOT NULL DEFAULT 'all' CHECK (scope_type IN ('all',
'self', 'scoped'))`:

- `all` — unbounded within the granted keys; every `scope_*` column
  NULL.
- `self` — only the principal's own linked employee (empty set when
  unlinked); every `scope_*` column NULL; team keys resolve to nothing.
- `scoped` — today's intersection model (`scope_department_id ∩
  scope_location_id ∩ scope_manager_id ∩ scope_group_id`); at least one
  `scope_*` column set.

A CHECK enforces the column consistency. The unique becomes `UNIQUE
NULLS NOT DISTINCT (tenant_id, user_id, role_id, scope_type,
scope_department_id, scope_location_id, scope_manager_id,
scope_group_id)`; the transitional six-column unique is dropped
(consolidation). Scope targets get composite RESTRICT FKs →
departments / locations / employees. `team:read` keeps its subtree rule;
the §8.3 implicit self column is unchanged. A seeded `alumni` role
carries explicit `self` grants for keys outside that column (payslip,
leave read).

### Supported lifecycle matrix

| Situation | `business.employees` | `business.users` |
|---|---|---|
| Active employee with login | yes | `user`, `active` |
| Employee without login | yes | none (`employees.user_id IS NULL`) |
| Former employee with ESS access | yes (`separated`) | `active` + `alumni` role, `scope_type='self'` |
| Former employee, no access | yes | `revoked` |
| External auditor | no | `active`, unlinked |
| Supplier representative | optional | `active` |
| Invited (pending acceptance) | optional (pre-created) | `invited`, `platform_user_id IS NULL` |

### Employment-stint-bound leave — decided, build deferred

Employment-scoped leave rows (`leave_entitlements`, `leave_balances`,
`leave_requests`, **and** `leave_adjustments`) bind to
`employment_id` with a composite FK `(tenant_id, employment_id,
employee_id) → employments (tenant_id, id, employee_id)`; the balance
unique becomes `(tenant_id, employment_id, leave_type_id, period)`;
`ON DELETE CASCADE` on `employee_id` becomes RESTRICT. Built in its own
follow-up card (leave ledger, sweeps, `purgeEmployeeData` ordering,
`leave.md`). Concurrent contracts conflict with
`employments_one_active_per_employee_key` and remain a separate,
undecided question.

## Options considered

- **Keep value refs and delete the user row on erasure (status quo),
  or add a SET-NULL release of actor pointers.** Rejected: integrity
  rests on convention; dangling or nulled pointers are
  indistinguishable from system writes.
- **Tail only on lifecycle tables.** Rejected: "who changed this row"
  must be answerable everywhere, and a per-table exception list cannot
  be checked structurally.
- **Separate principal tables per actor kind** (`api_clients`,
  `system_actors`, …) with polymorphic actor columns. Rejected: a
  polymorphic pointer cannot carry a FK; one principal table gives
  every actor column one FK target and one RBAC path.
- **NULL = system actor.** Rejected: indistinguishable from "not
  stamped yet"; a constant system principal is self-describing.
- **`BEFORE DELETE` trigger as the only hard-delete guard.** Rejected as
  primary: fires during owner teardown; a grant is drift-audited.
- **`scope_type ∈ {all, self, department, location, manager}`** (one
  bound per row). Rejected: cannot express the shipped intersection
  grants or `scope_group_id`.

## Consequences

- `03` §3/§10/§11, `07` §2/§7, `14` §6 updated; `00` D23/D25 rows.
- **Schema delta (PR-B):** add `created_by` to the ~30 tenant-scoped
  tables that lack it, `updated_by` + `deleted_by` to all of them,
  `deleted_at` to the ~30 non-lifecycle tables, `updated_at` where
  missing; every tail and domain actor column gains its composite FK;
  Drizzle mirrors the order; the migration test asserts the tail on
  every tenant-scoped table. `policy-coverage.json` needs no change for
  the columns (table-level grants cover them) — only the `users` DELETE
  grant exception.
- Repository write helpers gain actor stamping beside the `rowversion`
  bump; `02` §10.1 conflict messaging reads `updated_by`.
- About 20 DB-gated specs call `deleteUser` through `app_runtime` and
  must move to owner-tier fixture teardown.
- `ScopeResolver` consumes explicit `scopeType` (no more "no bounds ⇒
  all" inference); `findEmployeeByUserId` must return separated
  employees (alumni depend on it).
- Seeded rows stamp `SYSTEM_PRINCIPAL_ID`; the provisioning seed inserts
  the system principal before anything that references it.
- Implementation: PR-B (principals, actor FKs, `scope_type`) per the
  core-identity plan; the leave stint binding is a separate card.
