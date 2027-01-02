/**
 * Canonical tenant seed specification (spec 03 §2/§3, 07 §2) — the
 * business-domain content the P1-T5 provisioner's `seed` step writes
 * through `withTenant()`.
 *
 * It lives here — not in `apps/api` — because it is schema-domain canon,
 * not application behaviour: the same constants that define a correctly
 * seeded tenant define the fallback shapes api code asserts against
 * (`shared/auth`'s DEFAULT_SECURITY_POLICY derives from
 * SEED_SECURITY_POLICY, so "seeded" and "absent-but-closed" agree on one
 * source). Everything is fictional/demo-safe (00 §3, 08 §9).
 */

/**
 * The one system-job principal every tenant carries (adr/0009). The
 * composite `(tenant_id, id)` primary key keeps the constant unique per
 * tenant; provisioning inserts it first with `created_by` pointing at
 * itself, and system-authored writes stamp it thereafter.
 */
export const SYSTEM_PRINCIPAL_ID = "00000000-0000-0000-0000-000000000001";

/** The seeded administrator role — the seed binds the initial admin to it. */
export const SEED_ADMIN_ROLE_KEY = "tenant-admin";

/**
 * The system-administrator role (03 §10) — the lifecycle-privileged
 * role: it is the ONLY actor for `unpurge` and the Purged view, and it
 * satisfies the hard-delete privilege prong. Role-gated (not a
 * permission key) because §10 binds these paths to the ROLE itself —
 * a user may hold it alongside other roles. The seed binds the initial
 * admin to it: without that bootstrap binding nobody could ever reach
 * the purged surface.
 */
export const SEED_SYSADMIN_ROLE_KEY = "system-administrator";

/**
 * The manager role (employee-core §8.3) — the reporting-line grant:
 * `team:read` resolves the holder's direct-report subtree (§4.4) and
 * `org:read` opens the org structure. It holds NO field-group keys —
 * group fields on subtree rows still require the group's own key
 * (§8.2's intersection rule: `team:read` widens WHICH rows, never
 * WHICH fields). The seed binds nobody to it — admins bind users via
 * `user_roles`, optionally carrying `scope_*` bounds.
 */
export const SEED_MANAGER_ROLE_KEY = "manager";

/**
 * The alumni role (adr/0009) — separated employees who keep sign-in
 * access receive it with explicit `scopeType='self'` grants. It carries
 * only the read keys that sit OUTSIDE employee-core §8.3's implicit
 * self column; own-profile reads remain implicit and are not RBAC
 * grants. A payslip module has not landed yet, so there is no payslip
 * key to seed in PR-B.
 */
export const SEED_ALUMNI_ROLE_KEY = "alumni";

export interface SeedRole {
  key: string;
  name: string;
  isSystem: boolean;
}

/**
 * Canonical role set — the administrator roles plus the domain roles
 * whose permission surface has landed (`manager` lands with P2-T8 —
 * the employee-core §8.3 matrix makes its grant executable truth).
 * Remaining domain roles (employee, payroll…) land with the modules
 * that define their permission surface; a speculative empty role
 * would be canon nobody enforces. `isSystem` marks rows the seed owns
 * (the admin surface must not let tenants delete the role their
 * access depends on; `manager` is likewise seed-owned — the §8.3
 * matrix is its floor and tenants extend via NEW roles).
 */
export const SEED_ROLES: readonly SeedRole[] = [
  { key: SEED_ADMIN_ROLE_KEY, name: "Tenant Administrator", isSystem: true },
  {
    key: SEED_SYSADMIN_ROLE_KEY,
    name: "System Administrator",
    isSystem: true,
  },
  { key: SEED_MANAGER_ROLE_KEY, name: "Manager", isSystem: true },
  { key: SEED_ALUMNI_ROLE_KEY, name: "Alumni", isSystem: true },
];

/**
 * Canonical `resource:action` permission keys (07 §2) — the keys canon
 * already names: `user:invite` is enforced by the T4 invite endpoint
 * today; `employee:read` / `compensation:read` / `field:salary:read` are
 * the §3 schema-comment exemplars; `team:read` is the manager-scope key
 * (07 §2). The set grows as domain surfaces land — each module spec
 * names its own keys.
 */
export const SEED_PERMISSIONS: readonly string[] = [
  "user:invite",
  // adr/0008 — tenant-side principal administration: another principal's
  // tenant sessions (list/revoke, this tenant only) and principal status
  // (active ⇄ disabled, terminal revoked). Existing tenants converge
  // through `seed refresh`.
  "user:manage",
  "team:read",
  "employee:read",
  "compensation:read",
  "field:salary:read",
  // P1-T6 — the entitlement/license admin surface (POST /entitlement/*);
  // the tenant admin manages org settings incl. the uploaded license.
  "settings:write",
  // P2-T5 — the org-structure surface (org/*, spec employee-core §8.1).
  // Existing tenants converge through `seed refresh` — the ensure*
  // upsert path, same mechanism `settings:write` rode in P1-T6.
  "org:read",
  "org:write",
  // P2-T5 lifecycle keys (03 §10's four-state model) — archive/restore/
  // purge gate the transition endpoints; hard-delete is one prong of
  // the delete gate (record creator + sysadmin are the others).
  "org:archive",
  "org:restore",
  "org:purge",
  "org:hard-delete",
  // P2-T6 — the employee surface (employee-core §8.1). The lifecycle
  // keys ride §10's per-domain `*:archive|restore|purge|hard-delete`
  // convention; the field-group keys (`identity`, plus the remaining
  // §8.1 groups) are seeded now so tenant-admin holds the canon set —
  // enforcement wires as each group's entity lands.
  "employee:write",
  "employee:create",
  "employee:import",
  "employee:delete",
  "employee:archive",
  "employee:restore",
  "employee:purge",
  "employee:hard-delete",
  "identity:read",
  "identity:write",
  "compensation:write",
  "financial:read",
  "financial:write",
  "notes:read",
  "notes:write",
  "documents:read",
  "documents:write",
  "documents:download",
  // P2-T7 — EmployeeDocument rides §10's visibility lifecycle (the
  // per-domain `*:archive|restore|purge|hard-delete` convention); the
  // upload gate itself is `documents:write` (§8.1 names no separate
  // upload key). Existing tenants converge via `seed refresh`.
  "documents:archive",
  "documents:restore",
  "documents:purge",
  "documents:hard-delete",
  // P2-T8 retrofit — the §6 tenant catalogs (skills, qualification_types)
  // ride §10's per-domain `*:archive|restore|purge|hard-delete`
  // convention plus read/write for the admin surface. Dedicated keys:
  // cross-domain consumers (recruitment/candidates in V2) ride these,
  // NOT employee:*. Employee-facing add-skill/add-qualification stays
  // on `employee:write` (the §8.3 base surface) — only catalog admin
  // actions need these keys. Existing tenants converge via `seed
  // refresh`.
  "skills:read",
  "skills:write",
  "skills:archive",
  "skills:restore",
  "skills:purge",
  "skills:hard-delete",
  "qualification-types:read",
  "qualification-types:write",
  "qualification-types:archive",
  "qualification-types:restore",
  "qualification-types:purge",
  "qualification-types:hard-delete",
  // Named scope collections (`03` §3 scope_group_id, employee-core
  // §8) — dedicated keys, same six-verb §10 set; grant assignment
  // rides the existing user-role write surface.
  "scope-groups:read",
  "scope-groups:write",
  "scope-groups:archive",
  "scope-groups:restore",
  "scope-groups:purge",
  "scope-groups:hard-delete",
  // P3-T1 — the leave surface (leave.md §9.1): read/write gate the
  // catalog + request surfaces; `approve` is the OVERRIDE-decide key —
  // decides a task not assigned to the holder + scopes the parked
  // NULL-assignee pool (§7.3); being a task's assignee needs no key
  // (the assignment IS the decide grant). The lifecycle four ride
  // §10's per-domain convention. `manager` stays {team:read, org:read}
  // — team views ride `team:read`, not a leave key. Existing tenants
  // converge via `seed refresh`.
  "leave:read",
  "leave:write",
  "leave:approve",
  "leave:archive",
  "leave:restore",
  "leave:purge",
  "leave:hard-delete",
  // P3-T6 — the consistency-findings read surface (leave.md §6.4 +
  // employee-core §11's S3 item): findings are admin-visible by
  // requirement, and their own key (not `leave:read`) because the
  // surface isn't leave-scoped — §11's employee assertions land here
  // too. Read-only by design — the checker's journal has no write
  // path (resolution is derived, never an operator verb). Existing
  // tenants converge via `seed refresh`.
  "consistency:read",
  // P4-T1 — the studio surface (config-engine §9.1): one namespace for
  // the whole configuration layer — read gates the studio surfaces +
  // resolved descriptors + the registry read; write gates def/field
  // create/patch + the `studio.layout`/`studio.activeTheme` settings +
  // import; publish is the live-flip act's own key (the
  // `leave:approve` precedent — drafting and shipping are different
  // authorities); the lifecycle four ride §10's convention on def/
  // field rows. `manager` holds none — studio is admin surface.
  // Existing tenants converge via `seed refresh`.
  "studio:read",
  "studio:write",
  "studio:publish",
  "studio:archive",
  "studio:restore",
  "studio:purge",
  "studio:hard-delete",
  // P5-T1 — workflow definition administration (workflow-reporting
  // §9.1): the studio lifecycle convention applied to workflow graphs.
  // Both administrator roles hold every key; `manager` holds none —
  // assignment, not a permission key, is approver authority. Existing
  // tenants converge through `seed refresh`; no workflow definition rows
  // are seeded by this card (the built-in mint is P5-T3).
  "workflow:read",
  "workflow:write",
  "workflow:publish",
  "workflow:archive",
  "workflow:restore",
  "workflow:purge",
  "workflow:hard-delete",
  // P5-T6 — report definition administration/execution authority
  // (workflow-reporting §13.1): both administrator roles hold the whole
  // key set; `manager` receives neither execute nor export by default.
  // Existing tenants converge through `seed refresh`; no report definition
  // rows are seeded by this card.
  "report:read",
  "report:write",
  "report:publish",
  "report:execute",
  "report:export",
  "report:archive",
  "report:restore",
  "report:purge",
  "report:hard-delete",
  // P5-T9 — webhook subscription administration/delivery inspection
  // (workflow-reporting §16.4): both administrator roles hold the verbatim
  // six-key set; manager holds none. Existing tenants converge through
  // `seed refresh`; no subscription rows are seeded.
  "webhook:read",
  "webhook:write",
  "webhook:archive",
  "webhook:restore",
  "webhook:purge",
  "webhook:hard-delete",
  // Locked Records administration (config-engine §7.5): both administrator
  // roles hold the pair; manager holds none. Taking and releasing one's own
  // lock needs no key here — it follows the record's edit permission.
  "record-locks:read",
  "record-locks:unlock",
  // RD-T1 / D27 — central Lookup Data administration. Exactly four keys:
  // no purge or hard-delete key exists. The runtime picker APIs are
  // authenticated tenant endpoints and intentionally require none of these;
  // every seeded role receives read so existing stored labels can remain
  // administratively inspectable.
  "lookup-data:read",
  "lookup-data:write",
  "lookup-data:archive",
  "lookup-data:restore",
];

/**
 * Role → granted permission keys. Both administrator roles hold every
 * seeded key — the sysadmin's EXTRA power is §10's role gates (purged
 * view, unpurge, the hard-delete prong), which no permission key
 * covers. `manager` holds the §8.3 manager row exactly: `team:read`
 * subtree scoping + `org:read` — no field-group keys (a manager sees
 * only the groups they are separately granted).
 */
export const SEED_MANAGER_ROLE_PERMISSIONS: readonly string[] = [
  "team:read",
  "org:read",
  "lookup-data:read",
];

/**
 * Alumni's explicit self-scoped read surface. `leave:read` is not part
 * of employee-core §8.3's implicit own-profile matrix, so adr/0009's
 * alumni posture requires it as an RBAC grant even though resolution
 * still narrows the rows to the linked employee.
 */
export const SEED_ALUMNI_ROLE_PERMISSIONS: readonly string[] = [
  "leave:read",
  "lookup-data:read",
];

export const SEED_ROLE_PERMISSIONS: Readonly<
  Record<string, readonly string[]>
> = {
  [SEED_ADMIN_ROLE_KEY]: SEED_PERMISSIONS,
  [SEED_SYSADMIN_ROLE_KEY]: SEED_PERMISSIONS,
  [SEED_MANAGER_ROLE_KEY]: SEED_MANAGER_ROLE_PERMISSIONS,
  [SEED_ALUMNI_ROLE_KEY]: SEED_ALUMNI_ROLE_PERMISSIONS,
};

/**
 * Password character-class bitmask (spec 03 §2 `passwordProfileClasses`
 * / §3 `requiredPasswordClasses`): lower=1 | upper=2 | digit=4 |
 * special=8. One vocabulary for the Account profile recorded at set time
 * and the tenant entry policy it is evaluated against.
 */
export const PASSWORD_CLASS = {
  lower: 1,
  upper: 2,
  digit: 4,
  special: 8,
} as const;

/**
 * The tenant SecurityPolicy singleton written at seed time (spec 03 §3,
 * adr/0008) — the same values `shared/auth`'s entry-policy evaluator
 * falls back to when the row is absent (07 §1 sane-defaults contract).
 * One source of truth. No credential material: the Account's credential
 * policy (complexity floor, history, lockout) is the platform's
 * `account.password_policy`; tenant lockout/history knobs are retired.
 */
export const SEED_SECURITY_POLICY = {
  requireMfa: false,
  allowedMfaMethods: ["totp"],
  sessionIdleMinutes: 60,
  sessionAbsoluteMinutes: 720,
  ssoEnforced: false,
  minPasswordLength: 12,
  requiredPasswordClasses:
    PASSWORD_CLASS.lower | PASSWORD_CLASS.upper | PASSWORD_CLASS.digit,
  maxPasswordAgeDays: 365,
} as const satisfies {
  requireMfa: boolean;
  allowedMfaMethods: readonly string[];
  sessionIdleMinutes: number;
  sessionAbsoluteMinutes: number;
  ssoEnforced: boolean;
  minPasswordLength: number;
  requiredPasswordClasses: number;
  maxPasswordAgeDays: number | null;
};

/**
 * The qualification-type catalog's starter vocabulary (employee-core §6,
 * catalog pattern) — written at tenant provisioning by the `seed` step.
 * All rows are `is_default=true` (picker-suggested) and stamp
 * `SYSTEM_PRINCIPAL_ID` (adr/0009's system-write actor). `skills`
 * deliberately starts EMPTY: first-entered skill rows
 * are non-default until an admin promotes them — there is no canon
 * skill vocabulary.
 */
export const SEED_QUALIFICATION_TYPES: readonly string[] = [
  "BSc",
  "MSc",
  "PhD",
  "MBA",
  "Professional Qualification",
  "Higher Diploma",
  "Diploma",
  "Certificate",
];

// ── Lookup Data (RD-T1, D27 — `03` §8) ───────────────────────────────

export interface SeedLookupDataValue {
  /** Fixed committed UUID — the seed's deterministic public identity. */
  id: string;
  label: string;
  /** One-based deterministic ordering. */
  position: number;
}

export interface SeedLookupDataList {
  /** Fixed committed UUID — deterministic tests and portable seeds. */
  id: string;
  code: string;
  name: string;
  /** Administration classification only (never ownership/validation). */
  module: "hr";
  values: readonly SeedLookupDataValue[];
}

/**
 * D27's initial tenant vocabulary. Every row is provenance-marked at
 * insert (`is_builtin` / `is_seeded`) and stamped by the system principal;
 * provenance never changes administration or lifecycle behavior. Seed
 * refresh is insert-if-absent by these fixed ids only — a renamed,
 * deactivated, or archived administrator-managed row is never resurrected
 * or overwritten.
 */
export const SEED_LOOKUP_DATA_LISTS: readonly SeedLookupDataList[] = [
  {
    id: "7e1cf0fb-0749-4675-88a4-fc9203553ea5",
    code: "SYS_PERSON_TITLE",
    name: "Person Title",
    module: "hr",
    values: [
      { id: "07f78db5-787f-43d4-a744-eb7d561cf9e0", label: "Mr", position: 1 },
      { id: "c636a8af-aa62-4698-9cfb-d0c8ae09c09a", label: "Mrs", position: 2 },
      { id: "eb19a4cb-f2ab-4d71-aa48-f53edc713d08", label: "Ms", position: 3 },
      {
        id: "5192d802-c8e5-4630-a324-58fb2d576b72",
        label: "Miss",
        position: 4,
      },
      { id: "97a4493c-99af-485a-b6b7-3f260fe59b5b", label: "Dr", position: 5 },
      {
        id: "81a54d6a-6e46-4079-a371-b2d0e9ca9e99",
        label: "Prof",
        position: 6,
      },
    ],
  },
  {
    id: "941ad9d1-b52a-46e4-842e-f034c4fd3ef1",
    code: "SYS_GENDER",
    name: "Gender",
    module: "hr",
    values: [
      {
        id: "a50fb80e-8418-4298-8ad4-43dd9aba03f8",
        label: "Male",
        position: 1,
      },
      {
        id: "787782ce-6378-40a2-8ea8-f6c03e46ee9d",
        label: "Female",
        position: 2,
      },
    ],
  },
  {
    id: "9ac45813-a5fd-4049-a487-dc40eaec5a5e",
    code: "SYS_MARITAL_STATUS",
    name: "Marital Status",
    module: "hr",
    values: [
      {
        id: "65acf4d6-000e-4d1f-be7a-414b65d00617",
        label: "Single",
        position: 1,
      },
      {
        id: "7ea236a1-69a9-487b-913f-877915c9a55b",
        label: "Married",
        position: 2,
      },
      {
        id: "cd0dce68-0d30-4280-8e07-6432e1f8db0b",
        label: "Divorced",
        position: 3,
      },
      {
        id: "1b70b663-6898-483e-b808-ff57f6051a29",
        label: "Widowed",
        position: 4,
      },
      {
        id: "35fffb11-37d4-4cde-afa6-26a48f9ae443",
        label: "Separated",
        position: 5,
      },
    ],
  },
  {
    id: "4d04f772-4489-47e4-9775-35ae5089990c",
    code: "SYS_EMERGENCY_CONTACT_RELATIONSHIP",
    name: "Emergency Contact Relationship",
    module: "hr",
    values: [
      {
        id: "9930b3a5-180e-4818-bcc8-dc4c6628a685",
        label: "Spouse",
        position: 1,
      },
      {
        id: "ca625cce-e4a7-441b-8a86-e01db6c79138",
        label: "Parent",
        position: 2,
      },
      {
        id: "d6645d0c-9f9b-4924-8deb-703af56af574",
        label: "Child",
        position: 3,
      },
      {
        id: "b27753da-c264-4652-8a75-429e11f070bc",
        label: "Sibling",
        position: 4,
      },
      {
        id: "71af0140-a9f1-40b7-8d1a-6550a8fe03b9",
        label: "Relative",
        position: 5,
      },
      {
        id: "dec30540-2ab0-4e46-876c-fd6722d9727a",
        label: "Friend",
        position: 6,
      },
      {
        id: "3aa13f47-0d72-438f-9168-f2ab4113ee44",
        label: "Guardian",
        position: 7,
      },
      {
        id: "affc22f0-9b35-492e-a730-8d48f3910ade",
        label: "Other",
        position: 8,
      },
    ],
  },
  {
    id: "8a0c0855-2ca4-4d44-9796-af2b00eca2c4",
    code: "SYS_DEPENDANT_RELATIONSHIP",
    name: "Dependant Relationship",
    module: "hr",
    values: [
      {
        id: "a30e5f93-2943-4261-805b-9d6b04d89772",
        label: "Spouse",
        position: 1,
      },
      {
        id: "28c3cf64-9fda-43bb-a5ba-99e6c701febb",
        label: "Child",
        position: 2,
      },
      {
        id: "9d30c54f-982c-45a3-b93f-df7f406b08a5",
        label: "Parent",
        position: 3,
      },
      {
        id: "ed880855-0968-433e-b86c-8570acdc9577",
        label: "Sibling",
        position: 4,
      },
      {
        id: "2ada4e63-2940-46b7-9cd0-2d6d4da31310",
        label: "Other",
        position: 5,
      },
    ],
  },
  {
    id: "051a3c5a-fc8d-4356-a40e-14652e6c4c85",
    code: "SYS_EMPLOYMENT_TYPE",
    name: "Employment Type",
    module: "hr",
    values: [
      {
        id: "34130d21-80e2-497e-b3b7-23996162ca67",
        label: "Permanent",
        position: 1,
      },
      {
        id: "c07ba496-77a8-4c50-a099-1838e923ef13",
        label: "Contract",
        position: 2,
      },
      {
        id: "63134886-0740-4a09-8b8a-4af91b1945e0",
        label: "Temporary",
        position: 3,
      },
      {
        id: "e3336f0b-7ba6-4450-96c3-16ce1bae1c36",
        label: "Intern",
        position: 4,
      },
    ],
  },
  {
    id: "206cc765-0ef8-4399-9485-e2b191be858e",
    code: "SYS_EMPLOYMENT_BASIS",
    name: "Employment Basis",
    module: "hr",
    values: [
      {
        id: "89b65c6b-5278-41c1-ac0c-b25c003c7678",
        label: "Full-time",
        position: 1,
      },
      {
        id: "01ac42dc-6b63-48b0-9967-aa919f53a334",
        label: "Part-time",
        position: 2,
      },
      {
        id: "2649d205-f21e-456b-b4a9-7e3a66839aab",
        label: "Casual",
        position: 3,
      },
    ],
  },
];

// ── Leave module (P3-T1, leave.md §2.1 + §4.1) ────────────────────────

export interface SeedLeaveType {
  code: string;
  name: string;
  paid: boolean;
  requiresAttachment?: boolean;
  allowHalfDay?: boolean;
  allowNegativeBalance?: boolean;
}

/**
 * The leave catalog's §2.1 starter set — written at tenant provisioning
 * by the `seed` step, stamped with `SYSTEM_PRINCIPAL_ID` (the
 * SEED_QUALIFICATION_TYPES precedent): ANNUAL + SICK paid with
 * half-day support; UNPAID carries `allow_negative_balance` (§2.1's
 * explicit exception — an unpaid request may draw a balance below
 * zero where a paid one never can). The ensure pass converges on the
 * forever-code unique — a tenant that archived a starter type keeps it
 * archived.
 */
export const SEED_LEAVE_TYPES: readonly SeedLeaveType[] = [
  { code: "ANNUAL", name: "Annual Leave", paid: true, allowHalfDay: true },
  { code: "SICK", name: "Sick Leave", paid: true, allowHalfDay: true },
  {
    code: "UNPAID",
    name: "Unpaid Leave",
    paid: false,
    allowHalfDay: true,
    allowNegativeBalance: true,
  },
];

/**
 * §4.1 — the tenant's leave-year start (`MM-DD`), a TenantSetting the
 * seed writes as an ensure-default: the tenant owns the row the
 * instant it exists (a `seed refresh` never rewrites a value the
 * tenant set). Entitlement windows + the §4.5 carryover sweep key off
 * it; `'01-01'` is the canon default.
 */
export const SEED_LEAVE_YEAR_START_KEY = "leave.yearStart";
export const SEED_LEAVE_YEAR_START = "01-01";

// ── Notifications (P3-T8, `03` §8 + leave.md §12.2) ──────────────────

export interface SeedNotificationTemplate {
  /** `03` §8 — the outbox event type name IS the template key. */
  key: string;
  channel: "inapp";
  locale: string;
  /** `03` §8 reserves `subject` for the `email` channel — `inapp`
   *  seeds hold NULL; the notification's `payload.title` falls back
   *  to the consumer's per-type default headline (recorded ruling),
   *  `payload.body` renders `body`. */
  subject: string | null;
  body: string;
}

/**
 * §12.2's derivation copy — one `inapp`/`en` template per consumed
 * outbox type, written at tenant provisioning and stamped with
 * `SYSTEM_PRINCIPAL_ID`. Placeholders are `{{key}}`
 * tokens the consumer's tiny renderer substitutes from the event
 * payload (no template engine). The ensure pass is all-states like
 * the leave-type seeds — a tenant-edited or deleted template is
 * never rewritten/resurrected by a refresh; these constants are
 * also the consumer's fallback copy when a tenant lacks the row.
 */
export const SEED_NOTIFICATION_TEMPLATES: readonly SeedNotificationTemplate[] =
  [
    {
      key: "leave.requested",
      channel: "inapp",
      locale: "en",
      subject: null,
      body: "{{requesterName}} requested {{leaveTypeName}} — {{startDate}} to {{endDate}} ({{amount}} {{unit}}).",
    },
    {
      key: "leave.approved",
      channel: "inapp",
      locale: "en",
      subject: null,
      body: "Your {{leaveTypeName}} request for {{startDate}} to {{endDate}} ({{amount}} {{unit}}) was approved.",
    },
    {
      key: "leave.rejected",
      channel: "inapp",
      locale: "en",
      subject: null,
      body: "Your {{leaveTypeName}} request for {{startDate}} to {{endDate}} ({{amount}} {{unit}}) was rejected.",
    },
    {
      key: "leave.cancelled",
      channel: "inapp",
      locale: "en",
      subject: null,
      body: "The {{leaveTypeName}} request for {{startDate}} to {{endDate}} ({{amount}} {{unit}}) was cancelled.",
    },
    {
      key: "document.expiring",
      channel: "inapp",
      locale: "en",
      subject: null,
      body: "{{documentLabel}} expires on {{expiryDate}}.",
    },
    {
      key: "workflow.task.reminded",
      channel: "inapp",
      locale: "en",
      subject: null,
      body: "Approval for {{requesterName}}'s {{leaveTypeName}} request ({{startDate}} to {{endDate}}) is awaiting action.",
    },
    {
      key: "workflow.task.timed-out",
      channel: "inapp",
      locale: "en",
      subject: null,
      body: "Approval for {{requesterName}}'s {{leaveTypeName}} request ({{startDate}} to {{endDate}}) passed its response deadline.",
    },
    {
      key: "workflow.task.escalated",
      channel: "inapp",
      locale: "en",
      subject: null,
      body: "Approval for {{requesterName}}'s {{leaveTypeName}} request ({{startDate}} to {{endDate}}) was escalated to you.",
    },
  ];

// ── Demo org data (P2-T5, spec 08 §9) ────────────────────────────────
//
// FICTIONAL org content for demo/dev installs — clearly marked, opt-in
// via `pnpm api seed demo --tenant <id>` (never part of the canonical
// tenant seed: "the business schema ships neutral tenant seed; demo
// seed is optional and clearly marked"). Every name below is invented
// — nothing real-world-identifying (00 §3). Natural keys (code/name)
// make the ensure pass idempotent.
export interface DemoLegalEntity {
  code: string;
  name: string;
  country: string;
  currencyCode: string;
  timezone: string;
  /** Code of the parent entity, when nested (§4.1 forest). */
  parentCode?: string;
}
export interface DemoDepartment {
  code: string;
  name: string;
  entityCode?: string;
  parentCode?: string;
}

export const SEED_DEMO_ORG = {
  legalEntities: [
    {
      code: "ARC-HQ",
      name: "Arcadia Holdings",
      country: "LK",
      currencyCode: "LKR",
      timezone: "Asia/Colombo",
    },
    {
      code: "ARC-LOG",
      name: "Arcadia Logistics",
      country: "LK",
      currencyCode: "LKR",
      timezone: "Asia/Colombo",
      parentCode: "ARC-HQ",
    },
  ] satisfies DemoLegalEntity[],
  departments: [
    { code: "EXEC", name: "Executive Office", entityCode: "ARC-HQ" },
    {
      code: "ENG",
      name: "Engineering",
      entityCode: "ARC-HQ",
      parentCode: "EXEC",
    },
    {
      code: "PLAT",
      name: "Platform",
      entityCode: "ARC-HQ",
      parentCode: "ENG",
    },
    {
      code: "PROD",
      name: "Product",
      entityCode: "ARC-HQ",
      parentCode: "ENG",
    },
    {
      code: "OPS",
      name: "Operations",
      entityCode: "ARC-LOG",
    },
    {
      code: "WHSE",
      name: "Warehouse",
      entityCode: "ARC-LOG",
      parentCode: "OPS",
    },
  ] satisfies DemoDepartment[],
  grades: [
    { name: "Grade 1", rank: 1 },
    { name: "Grade 3", rank: 3 },
    { name: "Grade 5", rank: 5 },
  ],
  positions: [
    {
      code: "CE-01",
      title: "Chief Engineer",
      departmentCode: "ENG",
      gradeName: "Grade 5",
    },
    {
      code: "PE-01",
      title: "Platform Engineer",
      departmentCode: "PLAT",
      gradeName: "Grade 3",
    },
    {
      code: "WL-01",
      title: "Warehouse Lead",
      departmentCode: "WHSE",
      gradeName: "Grade 1",
    },
  ],
  costCenters: [
    { code: "CC-ENG", name: "Engineering Costs", entityCode: "ARC-HQ" },
    { code: "CC-OPS", name: "Operations Costs", entityCode: "ARC-LOG" },
  ],
  locations: [
    {
      code: "HQ",
      name: "Arcadia HQ",
      country: "LK",
      timezone: "Asia/Colombo",
      address: "12 Meridian Lane, Colombo 03",
    },
    {
      code: "DEP",
      name: "Arcadia Depot",
      country: "LK",
      timezone: "Asia/Colombo",
      address: "4 Harbour Road, Galle",
    },
  ],
  workSchedules: [
    {
      name: "Standard Week",
      timezone: "Asia/Colombo",
      weeklyPattern: { "1": 8, "2": 8, "3": 8, "4": 8, "5": 8 },
      hoursPerWeek: "40.00",
    },
  ],
  holidayCalendars: [
    { name: "Arcadia Calendar", country: "LK", region: undefined },
  ],
  holidays: [
    { date: "2026-01-01", name: "New Year", type: "public" },
    { date: "2026-04-14", name: "Arcadia Founders Day", type: "company" },
    { date: "2026-12-25", name: "Christmas Day", type: "public" },
  ],
} as const;

// ── Demo people (P2-T6, spec 08 §9) ─────────────────────────────────
//
// FICTIONAL employees + employments + a couple of lifecycle events for
// the "Arcadia" demo tenant — every person below is invented (00 §3:
// demo data is fictional only). Org references resolve by the natural
// keys SEED_DEMO_ORG writes (codes / names); `managerNumber` names a
// demo employee's employeeNumber. The write pass in
// `tenant-seed.repository.ts` is an ensure pass like the org section —
// re-runs converge without duplicating.
export interface DemoEmployee {
  employeeNumber: string;
  firstName: string;
  lastName: string;
  preferredName?: string;
  workEmail: string;
  phone?: string;
  legalEntityCode: string;
  jobTitle: string;
  employmentType?: string;
  startDate: string;
  departmentCode?: string;
  positionCode?: string;
  locationCode?: string;
  managerNumber?: string;
}
export interface DemoLifecycleEvent {
  employeeNumber: string;
  type: "promotion" | "transfer" | "probation" | "confirmation";
  effectiveDate: string;
  /** positionCode for promotion — the event's `to` reference. */
  positionCode?: string;
  departmentCode?: string;
  locationCode?: string;
  probationEndDate?: string;
  confirmationDate?: string;
  reason?: string;
}

export const SEED_DEMO_EMPLOYEES: readonly DemoEmployee[] = [
  {
    employeeNumber: "ARC-001",
    firstName: "Nadeesha",
    lastName: "Perera",
    preferredName: "Nadee",
    workEmail: "nadeesha.perera@arcadia.example",
    legalEntityCode: "ARC-HQ",
    jobTitle: "Chief Executive Officer",
    employmentType: "permanent",
    startDate: "2024-01-15",
    departmentCode: "EXEC",
    locationCode: "HQ",
  },
  {
    employeeNumber: "ARC-002",
    firstName: "Ruwan",
    lastName: "Fernando",
    workEmail: "ruwan.fernando@arcadia.example",
    legalEntityCode: "ARC-HQ",
    jobTitle: "Engineering Manager",
    employmentType: "permanent",
    startDate: "2024-02-01",
    departmentCode: "ENG",
    locationCode: "HQ",
    managerNumber: "ARC-001",
  },
  {
    employeeNumber: "ARC-003",
    firstName: "Ishara",
    lastName: "Silva",
    workEmail: "ishara.silva@arcadia.example",
    legalEntityCode: "ARC-HQ",
    jobTitle: "Platform Engineer",
    employmentType: "permanent",
    startDate: "2024-03-04",
    departmentCode: "PLAT",
    positionCode: "PE-01",
    locationCode: "HQ",
    managerNumber: "ARC-002",
  },
  {
    employeeNumber: "ARC-004",
    firstName: "Malshan",
    lastName: "De Zoysa",
    workEmail: "malshan.dezoysa@arcadia.example",
    legalEntityCode: "ARC-LOG",
    jobTitle: "Warehouse Lead",
    employmentType: "permanent",
    startDate: "2024-06-10",
    departmentCode: "WHSE",
    positionCode: "WL-01",
    locationCode: "DEP",
    managerNumber: "ARC-001",
  },
] as const;

export const SEED_DEMO_LIFECYCLE_EVENTS: readonly DemoLifecycleEvent[] = [
  {
    employeeNumber: "ARC-003",
    type: "probation",
    effectiveDate: "2024-03-04",
    probationEndDate: "2024-09-04",
    reason: "Standard six-month probation",
  },
  {
    employeeNumber: "ARC-003",
    type: "confirmation",
    effectiveDate: "2024-09-05",
    confirmationDate: "2024-09-05",
    reason: "Confirmed after probation",
  },
  {
    employeeNumber: "ARC-002",
    type: "promotion",
    effectiveDate: "2025-01-02",
    positionCode: "CE-01",
    reason: "Promoted to Chief Engineer",
  },
] as const;

// ── Workflow built-ins (P5-T3, workflow-reporting §7 step 2) ─────────

/** The built-in leave approval graph — the Phase-3 behavior expressed
 *  as declarative pinned nodes. Node keys are stable seed/migration
 *  identity inside v1; runtime rows pin database ids, never these keys. */
export const SEED_LEAVE_REQUEST_WORKFLOW = {
  definition: {
    key: "leave-request",
    name: "Leave request approval",
    description:
      "Built-in Phase-3 leave approval flow converted to a pinned workflow graph.",
    type: "leave.request",
    subjectType: "leaveRequest",
  },
  version: 1,
  nodes: [
    {
      key: "leave-requested",
      type: "trigger",
      config: { eventType: "leave.requested", delivery: "transactional" },
    },
    {
      key: "manager-approval",
      type: "approval",
      config: { assignee: { type: "subject-manager" } },
    },
    {
      key: "apply-approval",
      type: "update-field",
      config: { target: "leave.request.apply-approval", value: null },
    },
    {
      key: "notify-approved",
      type: "notification",
      config: {
        templateKey: "leave.approved",
        recipients: [{ type: "requester" }],
      },
    },
    { key: "approved", type: "complete", config: { outcome: "approved" } },
    {
      key: "notify-rejected",
      type: "notification",
      config: {
        templateKey: "leave.rejected",
        recipients: [{ type: "requester" }],
      },
    },
    {
      key: "rejected",
      type: "reject",
      config: { reason: "Leave request rejected" },
    },
  ],
  transitions: [
    {
      fromKey: "leave-requested",
      toKey: "manager-approval",
      outcome: "always",
    },
    {
      fromKey: "manager-approval",
      toKey: "apply-approval",
      outcome: "approved",
    },
    { fromKey: "apply-approval", toKey: "notify-approved", outcome: "always" },
    { fromKey: "notify-approved", toKey: "approved", outcome: "always" },
    {
      fromKey: "manager-approval",
      toKey: "notify-rejected",
      outcome: "rejected",
    },
    { fromKey: "notify-rejected", toKey: "rejected", outcome: "always" },
  ],
} as const;
