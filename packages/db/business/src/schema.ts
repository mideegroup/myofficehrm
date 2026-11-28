import { isNotNull, isNull, sql, type SQL } from "drizzle-orm";
import {
  bigint,
  boolean,
  char,
  check,
  date,
  foreignKey,
  index,
  integer,
  inet,
  jsonb,
  numeric,
  pgSchema,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

/**
 * Business schema set — Identity & Access (spec 03 §3). Every table is
 * tenant-scoped: `tenant_id NOT NULL`, `PRIMARY KEY (tenant_id, id)`,
 * composite `(tenant_id, …)` FKs `ON DELETE CASCADE`, tenant-scoped
 * uniques — and every table carries `ENABLE` + `FORCE ROW LEVEL
 * SECURITY` with a `FOR ALL TO PUBLIC` tenant-context policy in the
 * applied SQL (RLS posture isn't expressible in Drizzle — the migration
 * set in `migrations/` is its source of truth; the coverage check
 * asserts it structurally).
 *
 * Mirrors `migrations/0010–0021` — the `withTenant()` executor card
 * consumes these.
 */
export const business = pgSchema("business");

export const users = business.table(
  "users",
  {
    tenantId: uuid("tenant_id").notNull(), // value ref to catalog.tenants —
    // spec 03 §12: no cross-domain FKs
    id: uuid("id").notNull().defaultRandom(),
    email: text("email").notNull(),
    normalizedEmail: text("normalized_email").notNull(),
    emailVerifiedAt: timestamp("email_verified_at", { withTimezone: true }),
    passwordHash: text("password_hash").notNull(),
    displayName: text("display_name").notNull(),
    status: text("status").notNull(),
    failedLoginAttempts: integer("failed_login_attempts").notNull().default(0),
    lockedUntil: timestamp("locked_until", { withTimezone: true }),
    lastPasswordChangeAt: timestamp("last_password_change_at", {
      withTimezone: true,
    }),
    mfaEnabled: boolean("mfa_enabled").notNull().default(false),
    totpSecret: text("totp_secret"),
    lastLoginAt: timestamp("last_login_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.id] }),
    unique("users_tenant_id_normalized_email_key").on(
      t.tenantId,
      t.normalizedEmail,
    ),
    check(
      "users_status_check",
      sql`${t.status} IN ('invited', 'active', 'disabled')`,
    ),
  ],
);

export const passwordHistory = business.table(
  "password_history",
  {
    tenantId: uuid("tenant_id").notNull(),
    id: uuid("id").notNull().defaultRandom(),
    userId: uuid("user_id").notNull(),
    passwordHash: text("password_hash").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.id] }),
    foreignKey({
      columns: [t.tenantId, t.userId],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("cascade"),
    index("password_history_tenant_user_idx").on(t.tenantId, t.userId),
  ],
);

export const userTokens = business.table(
  "user_tokens",
  {
    tenantId: uuid("tenant_id").notNull(),
    id: uuid("id").notNull().defaultRandom(),
    userId: uuid("user_id"), // nullable — an invite may precede the User row
    email: text("email"),
    employeeId: uuid("employee_id"), // value ref — Employee lands with org schema
    type: text("type").notNull(),
    tokenHash: text("token_hash").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    usedAt: timestamp("used_at", { withTimezone: true }),
    invitedBy: uuid("invited_by"), // value ref to a User id
    acceptedAt: timestamp("accepted_at", { withTimezone: true }),
    status: text("status").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.id] }),
    unique("user_tokens_tenant_id_token_hash_key").on(t.tenantId, t.tokenHash),
    foreignKey({
      columns: [t.tenantId, t.userId],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("cascade"),
    check(
      "user_tokens_type_check",
      sql`${t.type} IN ('invite', 'passwordReset', 'emailVerify')`,
    ),
    check(
      "user_tokens_status_check",
      sql`${t.status} IN ('pending', 'used', 'revoked', 'expired')`,
    ),
    index("user_tokens_tenant_user_idx").on(t.tenantId, t.userId),
  ],
);

export const roles = business.table(
  "roles",
  {
    tenantId: uuid("tenant_id").notNull(),
    id: uuid("id").notNull().defaultRandom(),
    key: text("key").notNull(),
    name: text("name").notNull(),
    description: text("description"),
    isSystem: boolean("is_system").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.id] }),
    unique("roles_tenant_id_key_key").on(t.tenantId, t.key),
  ],
);

export const permissions = business.table(
  "permissions",
  {
    tenantId: uuid("tenant_id").notNull(),
    id: uuid("id").notNull().defaultRandom(),
    key: text("key").notNull(), // resource:action — employee:read,
    // compensation:read, field:salary:read
    description: text("description"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.id] }),
    unique("permissions_tenant_id_key_key").on(t.tenantId, t.key),
  ],
);

export const rolePermissions = business.table(
  "role_permissions",
  {
    tenantId: uuid("tenant_id").notNull(),
    id: uuid("id").notNull().defaultRandom(),
    roleId: uuid("role_id").notNull(),
    permissionId: uuid("permission_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.id] }),
    unique("role_permissions_tenant_id_role_id_permission_id_key").on(
      t.tenantId,
      t.roleId,
      t.permissionId,
    ),
    foreignKey({
      columns: [t.tenantId, t.roleId],
      foreignColumns: [roles.tenantId, roles.id],
    }).onDelete("cascade"),
    foreignKey({
      columns: [t.tenantId, t.permissionId],
      foreignColumns: [permissions.tenantId, permissions.id],
    }).onDelete("cascade"),
  ],
);

export const userRoles = business.table(
  "user_roles",
  {
    tenantId: uuid("tenant_id").notNull(),
    id: uuid("id").notNull().defaultRandom(),
    userId: uuid("user_id").notNull(),
    roleId: uuid("role_id").notNull(),
    scopeDepartmentId: uuid("scope_department_id"),
    scopeLocationId: uuid("scope_location_id"),
    scopeManagerId: uuid("scope_manager_id"),
    scopeGroupId: uuid("scope_group_id"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.id] }),
    unique("user_roles_tenant_id_user_id_role_id_scope_key")
      .on(
        t.tenantId,
        t.userId,
        t.roleId,
        t.scopeDepartmentId,
        t.scopeLocationId,
        t.scopeManagerId,
        t.scopeGroupId,
      )
      .nullsNotDistinct(),
    foreignKey({
      columns: [t.tenantId, t.userId],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("cascade"),
    foreignKey({
      columns: [t.tenantId, t.roleId],
      foreignColumns: [roles.tenantId, roles.id],
    }).onDelete("cascade"),
    foreignKey({
      columns: [t.tenantId, t.scopeGroupId],
      foreignColumns: [scopeGroups.tenantId, scopeGroups.id],
    }).onDelete("restrict"),
    index("user_roles_tenant_user_idx").on(t.tenantId, t.userId),
    index("user_roles_tenant_scope_group_idx").on(t.tenantId, t.scopeGroupId),
  ],
);

// ── Scope groups (employee-core §8 — the named, reusable scope
//    collection): a `user_roles` binding may carry `scope_group_id`
//    instead of repeating single-valued `scope_department_id`/
//    `scope_location_id` bounds — 20 offices via ONE grant row.
//    Membership resolves LIVE at scope-resolution (the
//    `ScopeResolver` expands group → member bounds → employee sets);
//    adding a member widens every bound grant with zero user_roles
//    writes. Catalog-pattern shape: `name` + GENERATED
//    `name_normalized` (live-only partial unique — a search key, not
//    a §10 code) + the §10 reference profile.

/** The named scope collection — `scope_group_id` bindings expand to
 *  the union of its member bounds' employee sets. */
export const scopeGroups = business.table(
  "scope_groups",
  {
    tenantId: uuid("tenant_id").notNull(),
    id: uuid("id").notNull().defaultRandom(),
    name: text("name").notNull(),
    nameNormalized: text("name_normalized").generatedAlwaysAs(
      (): SQL =>
        sql`lower(btrim(regexp_replace(regexp_replace(${scopeGroups.name}, '[[:punct:]]+', ' ', 'g'), '\s+', ' ', 'g')))`,
    ),
    description: text("description"),
    active: boolean("active").notNull().default(true),
    createdBy: uuid("created_by"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    purgedAt: timestamp("purged_at", { withTimezone: true }),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.id] }),
    uniqueIndex("scope_groups_tenant_id_name_normalized_live_key")
      .on(t.tenantId, t.nameNormalized)
      .where(isNull(t.deletedAt)),
    check(
      "scope_groups_name_check",
      sql`${t.name} = btrim(${t.name}) and char_length(${t.name}) between 1 and 100`,
    ),
  ],
);

/** One bound per member row — `department_id` XOR `location_id`
 *  (CHECK-enforced), every bound a plain composite RESTRICT FK: a
 *  referenced org node can't leave a group bound dangling (the
 *  member row must be removed first), and the group can't delete
 *  under members. Member = NODE-ONLY (a dept member bounds the
 *  dept's direct membership — subtree groups are a recorded
 *  deferral, not a flag today). */
export const scopeGroupMembers = business.table(
  "scope_group_members",
  {
    tenantId: uuid("tenant_id").notNull(),
    id: uuid("id").notNull().defaultRandom(),
    scopeGroupId: uuid("scope_group_id").notNull(),
    departmentId: uuid("department_id"),
    locationId: uuid("location_id"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.id] }),
    uniqueIndex("scope_group_members_group_department_key")
      .on(t.tenantId, t.scopeGroupId, t.departmentId)
      .where(isNotNull(t.departmentId)),
    uniqueIndex("scope_group_members_group_location_key")
      .on(t.tenantId, t.scopeGroupId, t.locationId)
      .where(isNotNull(t.locationId)),
    index("scope_group_members_tenant_group_idx").on(
      t.tenantId,
      t.scopeGroupId,
    ),
    index("scope_group_members_tenant_department_idx").on(
      t.tenantId,
      t.departmentId,
    ),
    index("scope_group_members_tenant_location_idx").on(
      t.tenantId,
      t.locationId,
    ),
    check(
      "scope_group_members_one_bound_check",
      sql`(${t.departmentId} is null) <> (${t.locationId} is null)`,
    ),
    foreignKey({
      columns: [t.tenantId, t.scopeGroupId],
      foreignColumns: [scopeGroups.tenantId, scopeGroups.id],
    }).onDelete("restrict"),
    foreignKey({
      columns: [t.tenantId, t.departmentId],
      foreignColumns: [departments.tenantId, departments.id],
    }).onDelete("restrict"),
    foreignKey({
      columns: [t.tenantId, t.locationId],
      foreignColumns: [locations.tenantId, locations.id],
    }).onDelete("restrict"),
  ],
);

export const sessions = business.table(
  "sessions",
  {
    tenantId: uuid("tenant_id").notNull(),
    id: uuid("id").notNull().defaultRandom(),
    userId: uuid("user_id").notNull(),
    refreshTokenHash: text("refresh_token_hash").notNull(),
    deviceInfo: text("device_info"),
    userAgent: text("user_agent"),
    ip: inet("ip"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    revokedReason: text("revoked_reason"),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.id] }),
    foreignKey({
      columns: [t.tenantId, t.userId],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("cascade"),
    check(
      "sessions_revoked_reason_check",
      sql`${t.revokedReason} IS NULL OR ${t.revokedReason} IN ('user-signout', 'admin-revoke', 'reuse-detected', 'expired', 'credential-change')`,
    ),
    index("sessions_tenant_user_idx").on(t.tenantId, t.userId),
  ],
);

export const mfaRecoveryCodes = business.table(
  "mfa_recovery_codes",
  {
    tenantId: uuid("tenant_id").notNull(),
    id: uuid("id").notNull().defaultRandom(),
    userId: uuid("user_id").notNull(),
    codeHash: text("code_hash").notNull(),
    usedAt: timestamp("used_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.id] }),
    foreignKey({
      columns: [t.tenantId, t.userId],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("cascade"),
    index("mfa_recovery_codes_tenant_user_idx").on(t.tenantId, t.userId),
  ],
);

export const apiKeys = business.table(
  "api_keys",
  {
    tenantId: uuid("tenant_id").notNull(),
    id: uuid("id").notNull().defaultRandom(),
    name: text("name").notNull(),
    keyHash: text("key_hash").notNull(),
    scopes: jsonb("scopes").notNull().default([]),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    createdBy: uuid("created_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.id] }),
    unique("api_keys_tenant_id_key_hash_key").on(t.tenantId, t.keyHash),
    foreignKey({
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [users.tenantId, users.id],
      // policy choice (migration 0019): a key dies with its creator —
      // CASCADE, not SET NULL/RESTRICT. Revisit if "who created this"
      // must outlive the creator's deletion.
    }).onDelete("cascade"),
    index("api_keys_tenant_created_by_idx").on(t.tenantId, t.createdBy),
  ],
);

export const authenticationEvents = business.table(
  "authentication_events",
  {
    tenantId: uuid("tenant_id").notNull(),
    id: uuid("id").notNull().defaultRandom(),
    userId: uuid("user_id"), // value ref — telemetry survives user delete
    eventType: text("event_type").notNull(),
    success: boolean("success").notNull(),
    failureReason: text("failure_reason"),
    ip: inet("ip"),
    userAgent: text("user_agent"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.id] }),
    index("authentication_events_tenant_user_idx").on(t.tenantId, t.userId),
    index("authentication_events_tenant_created_idx").on(
      t.tenantId,
      t.createdAt,
    ),
  ],
);

/**
 * spec 03 §8 TenantSetting — tenant-scoped key/value org settings; also
 * holds the deployment's cached entitlement token + feature-flag
 * snapshot (D4) — request-time entitlement checks read this, never
 * catalog. `PRIMARY KEY (tenant_id, key)` — one row per setting key;
 * unlike the (tenant_id, id) tables the natural key IS the setting
 * name, so no surrogate id column exists.
 */
export const tenantSettings = business.table(
  "tenant_settings",
  {
    tenantId: uuid("tenant_id").notNull(),
    key: text("key").notNull(),
    value: jsonb("value").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.tenantId, t.key] })],
);

// spec 03 §3 models this as THE tenant-level policy — a singleton per
// tenant (UNIQUE (tenant_id)); a second row would be ambiguous config.
export const passwordPolicies = business.table(
  "password_policies",
  {
    tenantId: uuid("tenant_id").notNull(),
    id: uuid("id").notNull().defaultRandom(),
    minLength: integer("min_length").notNull(),
    requireUppercase: boolean("require_uppercase").notNull(),
    requireLowercase: boolean("require_lowercase").notNull(),
    requireDigit: boolean("require_digit").notNull(),
    requireSpecial: boolean("require_special").notNull(),
    expiryDays: integer("expiry_days").notNull(),
    historyCount: integer("history_count").notNull(),
    lockoutAttempts: integer("lockout_attempts").notNull(),
    lockoutDurationMinutes: integer("lockout_duration_minutes").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.id] }),
    unique("password_policies_tenant_id_key").on(t.tenantId),
  ],
);

/**
 * `audit_logs` — spec 03 §8 AuditLog (org domain, P1-T7): the tenant-
 * scoped, hash-chained audit table. `prevHash`/`hash` link each row to
 * its predecessor inside the PER-TENANT chain; `seq` is the chain
 * order — writer-supplied under the append advisory lock, structurally
 * unique per tenant so a lock-skipping writer collides rather than
 * forking. `timestamp` is writer-supplied too (no DEFAULT — a hashed
 * value must be reproducible by the verifier). Append-only posture:
 * migration 0025 grants app_runtime SELECT+INSERT only (UPDATE/DELETE
 * are the tamper vectors — policy-coverage.json grantExceptions).
 */
export const auditLogs = business.table(
  "audit_logs",
  {
    tenantId: uuid("tenant_id").notNull(),
    id: uuid("id").notNull().defaultRandom(),
    seq: bigint("seq", { mode: "number" }).notNull(),
    actorId: uuid("actor_id"),
    actorType: text("actor_type").notNull(),
    action: text("action").notNull(),
    entityType: text("entity_type"),
    entityId: uuid("entity_id"),
    timestamp: timestamp("timestamp", { withTimezone: true }).notNull(),
    changedFields: jsonb("changed_fields"),
    previousValues: jsonb("previous_values"),
    newValues: jsonb("new_values"),
    requestId: text("request_id"),
    ip: inet("ip"),
    userAgent: text("user_agent"),
    prevHash: text("prev_hash"),
    hash: text("hash").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.id] }),
    uniqueIndex("audit_logs_tenant_seq_key").on(t.tenantId, t.seq),
    check(
      "audit_logs_actor_type_check",
      sql`${t.actorType} IN ('user', 'apikey', 'system')`,
    ),
    index("audit_logs_tenant_timestamp_idx").on(t.tenantId, t.timestamp),
  ],
);

// ── Org structure (spec 03 §4, P2-T5 — migrations 0028–0036) ──────────
//
// The org scaffold every later module hangs off. Three conventions the
// spec decisions carry that plain Drizzle can't fully express (the SQL
// set is authoritative):
//   • `code` uniqueness binds the NORMALIZED form (upper + trim —
//     §§4.1–4.3) via a `code_normalized` generated column + UNIQUE —
//     enforced in the DB, not app-only.
//   • Org-internal FKs are `ON DELETE RESTRICT` — §10's four-state
//     lifecycle (active/deleted_at/purged_at on every org table) means
//     product paths archive rows instead of deleting them; a raw delete
//     of a referenced row fails loudly.
//   • The `code` uniques are GLOBAL across lifecycle states — no state
//     predicate — so archived/purged rows keep reserving their codes
//     (§10 code-reservation).
export const legalEntities = business.table(
  "legal_entities",
  {
    tenantId: uuid("tenant_id").notNull(),
    id: uuid("id").notNull().defaultRandom(),
    name: text("name").notNull(),
    code: text("code").notNull(),
    codeNormalized: text("code_normalized").generatedAlwaysAs(
      (): SQL => sql`upper(btrim(${legalEntities.code}))`,
    ),
    businessRegistrationNumber: text("business_registration_number"),
    taxNumber: text("tax_number"),
    logoFileObjectId: uuid("logo_file_object_id"), // value ref → FileObject
    // (P2-T7) — same forward-ref convention as user_tokens.employee_id
    country: text("country").notNull(),
    currencyCode: text("currency_code").notNull(),
    timezone: text("timezone").notNull(),
    parentEntityId: uuid("parent_entity_id"),
    active: boolean("active").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    createdBy: uuid("created_by"), // value ref → users (audit value;
    // nullable for seed/system writes)
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    purgedAt: timestamp("purged_at", { withTimezone: true }),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.id] }),
    unique("legal_entities_tenant_id_code_normalized_key").on(
      t.tenantId,
      t.codeNormalized,
    ),
    foreignKey({
      columns: [t.tenantId, t.parentEntityId],
      foreignColumns: [t.tenantId, t.id],
    }).onDelete("restrict"),
    index("legal_entities_tenant_parent_idx").on(t.tenantId, t.parentEntityId),
  ],
);

export const departments = business.table(
  "departments",
  {
    tenantId: uuid("tenant_id").notNull(),
    id: uuid("id").notNull().defaultRandom(),
    legalEntityId: uuid("legal_entity_id"),
    name: text("name").notNull(),
    code: text("code").notNull(),
    codeNormalized: text("code_normalized").generatedAlwaysAs(
      (): SQL => sql`upper(btrim(${departments.code}))`,
    ),
    parentDepartmentId: uuid("parent_department_id"),
    managerId: uuid("manager_id"), // value ref → Employee (lands P2-T6)
    active: boolean("active").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    createdBy: uuid("created_by"),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    purgedAt: timestamp("purged_at", { withTimezone: true }),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.id] }),
    unique("departments_tenant_id_code_normalized_key").on(
      t.tenantId,
      t.codeNormalized,
    ),
    foreignKey({
      columns: [t.tenantId, t.legalEntityId],
      foreignColumns: [legalEntities.tenantId, legalEntities.id],
    }).onDelete("restrict"),
    foreignKey({
      columns: [t.tenantId, t.parentDepartmentId],
      foreignColumns: [t.tenantId, t.id],
    }).onDelete("restrict"),
    index("departments_tenant_parent_idx").on(t.tenantId, t.parentDepartmentId),
    index("departments_tenant_legal_entity_idx").on(
      t.tenantId,
      t.legalEntityId,
    ),
  ],
);

export const grades = business.table(
  "grades",
  {
    tenantId: uuid("tenant_id").notNull(),
    id: uuid("id").notNull().defaultRandom(),
    name: text("name").notNull(),
    rank: integer("rank").notNull(),
    active: boolean("active").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    createdBy: uuid("created_by"),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    purgedAt: timestamp("purged_at", { withTimezone: true }),
  },
  (t) => [primaryKey({ columns: [t.tenantId, t.id] })],
);

export const positions = business.table(
  "positions",
  {
    tenantId: uuid("tenant_id").notNull(),
    id: uuid("id").notNull().defaultRandom(),
    title: text("title").notNull(),
    code: text("code").notNull(), // dept-scoped — no unique (§4.3 names
    // the convention for the four lookup-keyed entities only)
    departmentId: uuid("department_id"),
    gradeId: uuid("grade_id"),
    active: boolean("active").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    createdBy: uuid("created_by"),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    purgedAt: timestamp("purged_at", { withTimezone: true }),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.id] }),
    foreignKey({
      columns: [t.tenantId, t.departmentId],
      foreignColumns: [departments.tenantId, departments.id],
    }).onDelete("restrict"),
    foreignKey({
      columns: [t.tenantId, t.gradeId],
      foreignColumns: [grades.tenantId, grades.id],
    }).onDelete("restrict"),
    index("positions_tenant_department_idx").on(t.tenantId, t.departmentId),
    index("positions_tenant_grade_idx").on(t.tenantId, t.gradeId),
  ],
);

export const costCenters = business.table(
  "cost_centers",
  {
    tenantId: uuid("tenant_id").notNull(),
    id: uuid("id").notNull().defaultRandom(),
    code: text("code").notNull(),
    codeNormalized: text("code_normalized").generatedAlwaysAs(
      (): SQL => sql`upper(btrim(${costCenters.code}))`,
    ),
    name: text("name").notNull(),
    legalEntityId: uuid("legal_entity_id"),
    active: boolean("active").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    createdBy: uuid("created_by"),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    purgedAt: timestamp("purged_at", { withTimezone: true }),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.id] }),
    unique("cost_centers_tenant_id_code_normalized_key").on(
      t.tenantId,
      t.codeNormalized,
    ),
    foreignKey({
      columns: [t.tenantId, t.legalEntityId],
      foreignColumns: [legalEntities.tenantId, legalEntities.id],
    }).onDelete("restrict"),
    index("cost_centers_tenant_legal_entity_idx").on(
      t.tenantId,
      t.legalEntityId,
    ),
  ],
);

export const locations = business.table(
  "locations",
  {
    tenantId: uuid("tenant_id").notNull(),
    id: uuid("id").notNull().defaultRandom(),
    name: text("name").notNull(),
    code: text("code").notNull(),
    codeNormalized: text("code_normalized").generatedAlwaysAs(
      (): SQL => sql`upper(btrim(${locations.code}))`,
    ),
    country: text("country").notNull(),
    timezone: text("timezone").notNull(),
    address: text("address"),
    active: boolean("active").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    createdBy: uuid("created_by"),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    purgedAt: timestamp("purged_at", { withTimezone: true }),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.id] }),
    unique("locations_tenant_id_code_normalized_key").on(
      t.tenantId,
      t.codeNormalized,
    ),
  ],
);

export const workSchedules = business.table(
  "work_schedules",
  {
    tenantId: uuid("tenant_id").notNull(),
    id: uuid("id").notNull().defaultRandom(),
    name: text("name").notNull(),
    weeklyPattern: jsonb("weekly_pattern").notNull(),
    hoursPerWeek: numeric("hours_per_week", {
      precision: 5,
      scale: 2,
    }).notNull(),
    timezone: text("timezone").notNull(),
    active: boolean("active").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    createdBy: uuid("created_by"),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    purgedAt: timestamp("purged_at", { withTimezone: true }),
  },
  (t) => [primaryKey({ columns: [t.tenantId, t.id] })],
);

export const holidayCalendars = business.table(
  "holiday_calendars",
  {
    tenantId: uuid("tenant_id").notNull(),
    id: uuid("id").notNull().defaultRandom(),
    name: text("name").notNull(),
    country: text("country").notNull(),
    region: text("region"),
    active: boolean("active").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    createdBy: uuid("created_by"),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    purgedAt: timestamp("purged_at", { withTimezone: true }),
  },
  (t) => [primaryKey({ columns: [t.tenantId, t.id] })],
);

export const holidays = business.table(
  "holidays",
  {
    tenantId: uuid("tenant_id").notNull(),
    id: uuid("id").notNull().defaultRandom(),
    calendarId: uuid("calendar_id").notNull(),
    date: date("date", { mode: "string" }).notNull(),
    name: text("name").notNull(),
    type: text("type").notNull(), // tenant-meaningful label (public/
    // company/regional…) — a date may hold several entries across types
    active: boolean("active").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    createdBy: uuid("created_by"),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    purgedAt: timestamp("purged_at", { withTimezone: true }),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.id] }),
    foreignKey({
      columns: [t.tenantId, t.calendarId],
      foreignColumns: [holidayCalendars.tenantId, holidayCalendars.id],
    }).onDelete("restrict"), // §10 — holidays are lifecycle entities,
    // not cascade children (feed leave/attendance/payroll calcs)
    index("holidays_tenant_calendar_idx").on(t.tenantId, t.calendarId),
  ],
);

// ── People (spec 03 §5 + employee-core §§2–3, P2-T6 — migrations 0037–0042) ──
//
// The first DOMAIN entities — §10's two-layer record model: the domain
// lifecycle (`status`, moved only by §3.2 lifecycle events) is
// orthogonal to the visibility lifecycle (`deleted_at`/`purged_at`,
// administrative truth). No `active` column on employees — a domain
// entity's "active" notion is its status. Denormalized org/number
// pointers on `employees` are mirrors of the active Employment row —
// the lifecycle write path moves them in the same transaction; drift
// is a defect (employee-core §2.1).
export const employees = business.table(
  "employees",
  {
    tenantId: uuid("tenant_id").notNull(),
    id: uuid("id").notNull().defaultRandom(),
    employeeNumber: text("employee_number"),
    employeeNumberNormalized: text(
      "employee_number_normalized",
    ).generatedAlwaysAs(
      (): SQL => sql`upper(btrim(${employees.employeeNumber}))`,
    ),
    userId: uuid("user_id"),
    legalEntityId: uuid("legal_entity_id"),
    firstName: text("first_name").notNull(),
    middleName: text("middle_name"),
    lastName: text("last_name").notNull(),
    preferredName: text("preferred_name"),
    workEmail: text("work_email"),
    personalEmail: text("personal_email"), // identity field group (§9)
    phone: text("phone"),
    dateOfBirth: date("date_of_birth", { mode: "string" }), // identity (§9)
    status: text("status").notNull().default("active"),
    departmentId: uuid("department_id"),
    positionId: uuid("position_id"),
    locationId: uuid("location_id"),
    managerId: uuid("manager_id"),
    workScheduleId: uuid("work_schedule_id"),
    holidayCalendarId: uuid("holiday_calendar_id"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    createdBy: uuid("created_by"),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    purgedAt: timestamp("purged_at", { withTimezone: true }),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.id] }),
    // §9: the partial link unique — one User ↔ at most one Employee;
    // the WHERE predicate binds only linked rows.
    uniqueIndex("employees_tenant_user_id_key")
      .on(t.tenantId, t.userId)
      .where(isNotNull(t.userId)),
    check(
      "employees_status_check",
      sql`${t.status} IN ('active', 'onLeave', 'suspended', 'separated')`,
    ),
    foreignKey({
      columns: [t.tenantId, t.userId],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      columns: [t.tenantId, t.legalEntityId],
      foreignColumns: [legalEntities.tenantId, legalEntities.id],
    }).onDelete("restrict"),
    foreignKey({
      columns: [t.tenantId, t.departmentId],
      foreignColumns: [departments.tenantId, departments.id],
    }).onDelete("restrict"),
    foreignKey({
      columns: [t.tenantId, t.positionId],
      foreignColumns: [positions.tenantId, positions.id],
    }).onDelete("restrict"),
    foreignKey({
      columns: [t.tenantId, t.locationId],
      foreignColumns: [locations.tenantId, locations.id],
    }).onDelete("restrict"),
    foreignKey({
      columns: [t.tenantId, t.managerId],
      foreignColumns: [t.tenantId, t.id],
    }).onDelete("restrict"),
    foreignKey({
      columns: [t.tenantId, t.workScheduleId],
      foreignColumns: [workSchedules.tenantId, workSchedules.id],
    }).onDelete("restrict"),
    foreignKey({
      columns: [t.tenantId, t.holidayCalendarId],
      foreignColumns: [holidayCalendars.tenantId, holidayCalendars.id],
    }).onDelete("restrict"),
    index("employees_tenant_manager_idx").on(t.tenantId, t.managerId),
    index("employees_tenant_department_idx").on(t.tenantId, t.departmentId),
    index("employees_tenant_employee_number_idx").on(
      t.tenantId,
      t.employeeNumberNormalized,
    ),
  ],
);

export const addresses = business.table(
  "addresses",
  {
    tenantId: uuid("tenant_id").notNull(),
    id: uuid("id").notNull().defaultRandom(),
    employeeId: uuid("employee_id").notNull(),
    type: text("type").notNull(),
    line1: text("line1").notNull(),
    line2: text("line2"),
    city: text("city"),
    state: text("state"),
    postalCode: text("postal_code"),
    country: text("country"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.id] }),
    // §2.2: one row per (employee, type) — a second row of the same
    // type replaces via update, never appends.
    unique("addresses_tenant_employee_type_key").on(
      t.tenantId,
      t.employeeId,
      t.type,
    ),
    check(
      "addresses_type_check",
      sql`${t.type} IN ('home', 'mailing', 'work')`,
    ),
    foreignKey({
      columns: [t.tenantId, t.employeeId],
      foreignColumns: [employees.tenantId, employees.id],
    }).onDelete("cascade"), // dependent child — PII dies with the row (§10)
    index("addresses_tenant_employee_idx").on(t.tenantId, t.employeeId),
  ],
);

export const employments = business.table(
  "employments",
  {
    tenantId: uuid("tenant_id").notNull(),
    id: uuid("id").notNull().defaultRandom(),
    employeeId: uuid("employee_id").notNull(),
    legalEntityId: uuid("legal_entity_id").notNull(),
    employeeNumber: text("employee_number").notNull(),
    employeeNumberNormalized: text(
      "employee_number_normalized",
    ).generatedAlwaysAs(
      (): SQL => sql`upper(btrim(${employments.employeeNumber}))`,
    ),
    employmentType: text("employment_type"),
    employmentBasis: text("employment_basis"),
    startDate: date("start_date", { mode: "string" }).notNull(),
    endDate: date("end_date", { mode: "string" }),
    probationEndDate: date("probation_end_date", { mode: "string" }),
    confirmationDate: date("confirmation_date", { mode: "string" }),
    status: text("status").notNull().default("active"),
    jobTitle: text("job_title"),
    departmentId: uuid("department_id"),
    positionId: uuid("position_id"),
    gradeId: uuid("grade_id"),
    costCenterId: uuid("cost_center_id"),
    locationId: uuid("location_id"),
    managerId: uuid("manager_id"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.id] }),
    unique("employments_tenant_employee_number_key").on(
      t.tenantId,
      t.employeeNumberNormalized,
    ),
    // §2.1 — exactly one ACTIVE employment per employee (a `future`
    // row legally coexists; the write path pre-checks under the lock).
    uniqueIndex("employments_one_active_per_employee_key")
      .on(t.tenantId, t.employeeId)
      .where(sql`${t.status} = 'active'`),
    check(
      "employments_status_check",
      sql`${t.status} IN ('active', 'future', 'ended')`,
    ),
    foreignKey({
      columns: [t.tenantId, t.employeeId],
      foreignColumns: [employees.tenantId, employees.id],
    }).onDelete("restrict"),
    foreignKey({
      columns: [t.tenantId, t.legalEntityId],
      foreignColumns: [legalEntities.tenantId, legalEntities.id],
    }).onDelete("restrict"),
    foreignKey({
      columns: [t.tenantId, t.departmentId],
      foreignColumns: [departments.tenantId, departments.id],
    }).onDelete("restrict"),
    foreignKey({
      columns: [t.tenantId, t.positionId],
      foreignColumns: [positions.tenantId, positions.id],
    }).onDelete("restrict"),
    foreignKey({
      columns: [t.tenantId, t.gradeId],
      foreignColumns: [grades.tenantId, grades.id],
    }).onDelete("restrict"),
    foreignKey({
      columns: [t.tenantId, t.costCenterId],
      foreignColumns: [costCenters.tenantId, costCenters.id],
    }).onDelete("restrict"),
    foreignKey({
      columns: [t.tenantId, t.locationId],
      foreignColumns: [locations.tenantId, locations.id],
    }).onDelete("restrict"),
    foreignKey({
      columns: [t.tenantId, t.managerId],
      foreignColumns: [employees.tenantId, employees.id],
    }).onDelete("restrict"),
    index("employments_tenant_employee_idx").on(t.tenantId, t.employeeId),
    index("employments_tenant_department_idx").on(t.tenantId, t.departmentId),
    index("employments_tenant_position_idx").on(t.tenantId, t.positionId),
    index("employments_tenant_grade_idx").on(t.tenantId, t.gradeId),
    index("employments_tenant_cost_center_idx").on(t.tenantId, t.costCenterId),
    index("employments_tenant_location_idx").on(t.tenantId, t.locationId),
    index("employments_tenant_manager_idx").on(t.tenantId, t.managerId),
    index("employments_tenant_legal_entity_idx").on(
      t.tenantId,
      t.legalEntityId,
    ),
  ],
);

/** `lifecycle_events` — append-only (§3.1): SELECT+INSERT for
 *  app_runtime (migration 0040 + grantExceptions). `appliedAt` NULL =
 *  recorded-pending (§3.3 future-dated); the P2-T9 sweep consumes it. */
export const lifecycleEvents = business.table(
  "lifecycle_events",
  {
    tenantId: uuid("tenant_id").notNull(),
    id: uuid("id").notNull().defaultRandom(),
    employeeId: uuid("employee_id").notNull(),
    type: text("type").notNull(),
    effectiveDate: date("effective_date", { mode: "string" }).notNull(),
    payload: jsonb("payload"),
    reason: text("reason"),
    actorId: uuid("actor_id"), // value ref → users
    appliedAt: timestamp("applied_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.id] }),
    check(
      "lifecycle_events_type_check",
      sql`${t.type} IN ('hire', 'probation', 'confirmation', 'promotion',
                        'transfer', 'suspension', 'reinstatement',
                        'resignation', 'termination', 'rehire')`,
    ),
    foreignKey({
      columns: [t.tenantId, t.employeeId],
      foreignColumns: [employees.tenantId, employees.id],
    }).onDelete("restrict"),
    index("lifecycle_events_tenant_employee_idx").on(t.tenantId, t.employeeId),
    index("lifecycle_events_tenant_pending_idx")
      .on(t.tenantId, t.appliedAt)
      .where(isNull(t.appliedAt)),
  ],
);

export const terminations = business.table(
  "terminations",
  {
    tenantId: uuid("tenant_id").notNull(),
    id: uuid("id").notNull().defaultRandom(),
    employmentId: uuid("employment_id").notNull(),
    terminationDate: date("termination_date", { mode: "string" }).notNull(),
    lastWorkingDate: date("last_working_date", { mode: "string" }).notNull(),
    reasonCode: text("reason_code").notNull(),
    reason: text("reason"),
    noticePeriodDays: integer("notice_period_days"),
    actorId: uuid("actor_id"), // value ref → users
    workflowInstanceId: uuid("workflow_instance_id"), // Phase-3 seam
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.id] }),
    // Per-EMPLOYMENT (§5) — a rehire's new employment terminates separately.
    unique("terminations_tenant_employment_key").on(t.tenantId, t.employmentId),
    foreignKey({
      columns: [t.tenantId, t.employmentId],
      foreignColumns: [employments.tenantId, employments.id],
    }).onDelete("restrict"),
  ],
);

/** `outbox_events` — D14's transactional outbox: same-tx as the state
 *  change; the in-process dispatcher drains `dispatchedAt IS NULL`. */
export const outboxEvents = business.table(
  "outbox_events",
  {
    tenantId: uuid("tenant_id").notNull(),
    id: uuid("id").notNull().defaultRandom(),
    type: text("type").notNull(),
    payload: jsonb("payload").notNull(),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull(),
    dispatchedAt: timestamp("dispatched_at", { withTimezone: true }),
    attempts: integer("attempts").notNull().default(0),
    lastError: text("last_error"),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.id] }),
    index("outbox_events_tenant_pending_idx")
      .on(t.tenantId, t.occurredAt)
      .where(isNull(t.dispatchedAt)),
  ],
);

// ── Documents (spec 03 §8 FileObject + §5 EmployeeDocument, P2-T7 —
//    migrations 0043–0044) ──────────────────────────────────────────
//
// `file_objects` is the byte-side record: `storageKey` is generated
// (never derived from `originalName` — display-only untrusted text);
// `mimeDetected` governs over the client's `mimeDeclared` claim;
// `status` is the upload→scan→serve machine and bytes serve ONLY from
// `clean` (`scanning` is the fail-queued posture — never served).
// `employee_documents` binds §10's two-layer model: the visibility
// columns (`deletedAt`/`purgedAt`/`createdBy`) land here while the
// pipeline state stays on the FileObject — archive/purge/restore never
// fabricate document state.
export const fileObjects = business.table(
  "file_objects",
  {
    tenantId: uuid("tenant_id").notNull(),
    id: uuid("id").notNull().defaultRandom(),
    storageKey: uuid("storage_key").notNull().defaultRandom(),
    bucket: text("bucket").notNull(),
    originalName: text("original_name").notNull(),
    mimeDeclared: text("mime_declared"),
    mimeDetected: text("mime_detected"),
    sizeBytes: bigint("size_bytes", { mode: "number" }).notNull(),
    status: text("status").notNull().default("uploaded"),
    uploadedBy: uuid("uploaded_by"), // value ref → users
    // The verdict's own timestamp (P2-T9, migration 0054) — the 30-day
    // quarantine-purge sweep ages by THIS, not `created_at`.
    quarantinedAt: timestamp("quarantined_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.id] }),
    unique("file_objects_tenant_storage_key_key").on(t.tenantId, t.storageKey),
    check(
      "file_objects_status_check",
      sql`${t.status} IN ('uploaded', 'scanning', 'clean', 'quarantined')`,
    ),
    check("file_objects_size_bytes_check", sql`${t.sizeBytes} >= 0`),
    index("file_objects_tenant_status_idx").on(t.tenantId, t.status),
    index("file_objects_tenant_quarantined_idx")
      .on(t.tenantId, t.quarantinedAt)
      .where(sql`${t.status} = 'quarantined'`),
  ],
);

export const employeeDocuments = business.table(
  "employee_documents",
  {
    tenantId: uuid("tenant_id").notNull(),
    id: uuid("id").notNull().defaultRandom(),
    employeeId: uuid("employee_id").notNull(),
    fileObjectId: uuid("file_object_id").notNull(),
    documentType: text("document_type").notNull(),
    issuingCountry: text("issuing_country"),
    expiryDate: date("expiry_date", { mode: "string" }),
    sensitive: boolean("sensitive").notNull().default(false),
    // `13` §5's Idempotency-Key on document creates (P2-T11) — a
    // replayed upload resolves to the first mint, never a sibling.
    // NULL = the request carried no key; the partial unique below
    // makes only key-bearing rows compete.
    idempotencyKey: text("idempotency_key"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    createdBy: uuid("created_by"),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    purgedAt: timestamp("purged_at", { withTimezone: true }),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.id] }),
    // One document owns its FileObject — hard delete retires
    // doc → file → bytes in a clean order; no shared-file ambiguity.
    unique("employee_documents_tenant_file_object_key").on(
      t.tenantId,
      t.fileObjectId,
    ),
    check(
      "employee_documents_document_type_check",
      sql`${t.documentType} IN ('contract', 'idCopy', 'visa',
                               'certification', 'policy', 'other')`,
    ),
    foreignKey({
      columns: [t.tenantId, t.employeeId],
      foreignColumns: [employees.tenantId, employees.id],
    }).onDelete("restrict"), // §10 — lifecycle entity, not a cascade child
    foreignKey({
      columns: [t.tenantId, t.fileObjectId],
      foreignColumns: [fileObjects.tenantId, fileObjects.id],
    }).onDelete("restrict"),
    index("employee_documents_tenant_employee_idx").on(
      t.tenantId,
      t.employeeId,
    ),
    uniqueIndex("employee_documents_tenant_idempotency_key")
      .on(t.tenantId, t.idempotencyKey)
      .where(sql`${t.idempotencyKey} is not null`),
  ],
);

// ── employee-core §6 — the employee-owned row set (P2-T8) ────────────
//
// Employee-parented children that are valueless without their parent:
// CASCADE on employee delete, NO separate §10 visibility columns (they
// die with the parent — the `addresses` precedent). None of these sit
// inside a `03` §9 field group except `employee_notes` (`notes` — the
// body IS the restricted field); the rest ride base
// `employee:read`/`employee:write`.

/** §6 EmployeeNote — `notes` field-group restricted by default; the
 *  content is the restricted field. `author_id` is a value ref → users
 *  (the actor that recorded the note — like `actorId` elsewhere, no
 *  composite FK: a user's lifecycle never blocks note retention). */
export const employeeNotes = business.table(
  "employee_notes",
  {
    tenantId: uuid("tenant_id").notNull(),
    id: uuid("id").notNull().defaultRandom(),
    employeeId: uuid("employee_id").notNull(),
    authorId: uuid("author_id").notNull(),
    body: text("body").notNull(),
    pinned: boolean("pinned").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.id] }),
    index("employee_notes_tenant_employee_idx").on(t.tenantId, t.employeeId),
    foreignKey({
      columns: [t.tenantId, t.employeeId],
      foreignColumns: [employees.tenantId, employees.id],
    }).onDelete("cascade"),
  ],
);

/** §6 EmergencyContact — at most one primary contact per employee,
 *  enforced by a partial unique index (§6 prefers the index over a
 *  tx-enforced swap). */
export const emergencyContacts = business.table(
  "emergency_contacts",
  {
    tenantId: uuid("tenant_id").notNull(),
    id: uuid("id").notNull().defaultRandom(),
    employeeId: uuid("employee_id").notNull(),
    name: text("name").notNull(),
    relationship: text("relationship").notNull(),
    phone: text("phone").notNull(),
    altPhone: text("alt_phone"),
    email: text("email"),
    isPrimary: boolean("is_primary").notNull().default(false),
    /** §13 §5's dedupe column — the ESS create's `Idempotency-Key`;
     *  partial unique per (tenant, employee) (0060). */
    idempotencyKey: text("idempotency_key"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.id] }),
    index("emergency_contacts_tenant_employee_idx").on(
      t.tenantId,
      t.employeeId,
    ),
    uniqueIndex("emergency_contacts_one_primary_key")
      .on(t.tenantId, t.employeeId)
      .where(sql`${t.isPrimary}`),
    uniqueIndex("emergency_contacts_tenant_employee_idempotency_key")
      .on(t.tenantId, t.employeeId, t.idempotencyKey)
      .where(sql`${t.idempotencyKey} is not null`),
    foreignKey({
      columns: [t.tenantId, t.employeeId],
      foreignColumns: [employees.tenantId, employees.id],
    }).onDelete("cascade"),
  ],
);

/** §6 EmployeeDependent — validity window (`coversFrom`/`coversTo`);
 *  `dateOfBirth` is identity-class PII but the ROW rides base
 *  `employee:read` (§6's ruling — dependants were considered for
 *  `identity` and left ungrouped). */
export const employeeDependants = business.table(
  "employee_dependants",
  {
    tenantId: uuid("tenant_id").notNull(),
    id: uuid("id").notNull().defaultRandom(),
    employeeId: uuid("employee_id").notNull(),
    name: text("name").notNull(),
    relationship: text("relationship").notNull(),
    dateOfBirth: date("date_of_birth").notNull(),
    coversFrom: date("covers_from"),
    coversTo: date("covers_to"),
    /** §13 §5's dedupe column — the ESS create's `Idempotency-Key`;
     *  partial unique per (tenant, employee) (0060). */
    idempotencyKey: text("idempotency_key"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.id] }),
    index("employee_dependants_tenant_employee_idx").on(
      t.tenantId,
      t.employeeId,
    ),
    uniqueIndex("employee_dependants_tenant_employee_idempotency_key")
      .on(t.tenantId, t.employeeId, t.idempotencyKey)
      .where(sql`${t.idempotencyKey} is not null`),
    check(
      "employee_dependants_covers_window",
      sql`${t.coversTo} is null or ${t.coversFrom} is null or ${t.coversTo} >= ${t.coversFrom}`,
    ),
    foreignKey({
      columns: [t.tenantId, t.employeeId],
      foreignColumns: [employees.tenantId, employees.id],
    }).onDelete("cascade"),
  ],
);

// ── §6 catalogs (the tenant-catalog pattern — migrations 0048/0049) ──
//
// A curatable catalog per domain — TWO concrete tables, never one
// polymorphic catalog. Shared shape:
//   • `name` — display, user-supplied, ≤100 chars trimmed (CHECK).
//   • `name_normalized` — GENERATED: punctuation → space, whitespace
//     collapse, trim, lower. A SEARCH KEY, not a §10 business code:
//     the partial unique binds LIVE rows only (`WHERE deleted_at IS
//     NULL`), so archiving releases the namespace — no forever-
//     reservation.
//   • `is_default` — picker-suggestion visibility ONLY. There is no
//     approval workflow: every live row is usable the instant it
//     exists; profile display never filters on it.
//   • `merged_*_id` — self-FK redirect tombstone. Merge sets it on the
//     archived source; reuse-on-write follows it ONE hop (merge-into-
//     archived is forbidden — no chain chasing).
//   • the §10 reference profile (`active`, `deleted_at`, `purged_at`,
//     `created_by`) — catalogs archive under the reference gate
//     (inbound `employee_*` references force merge-first).

/** §6 Skill catalog — the curatable vocabulary employee_skills rows
 *  point at. `category` is advisory free text (nullable, no vocab
 *  table — the curation need lives on `name`). */
export const skills = business.table(
  "skills",
  {
    tenantId: uuid("tenant_id").notNull(),
    id: uuid("id").notNull().defaultRandom(),
    name: text("name").notNull(),
    nameNormalized: text("name_normalized").generatedAlwaysAs(
      (): SQL =>
        sql`lower(btrim(regexp_replace(regexp_replace(${skills.name}, '[[:punct:]]+', ' ', 'g'), '\s+', ' ', 'g')))`,
    ),
    category: text("category"),
    isDefault: boolean("is_default").notNull().default(false),
    mergedSkillId: uuid("merged_skill_id"),
    active: boolean("active").notNull().default(true),
    createdBy: uuid("created_by"), // value ref → users; null = system/seed
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    purgedAt: timestamp("purged_at", { withTimezone: true }),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.id] }),
    uniqueIndex("skills_tenant_id_name_normalized_live_key")
      .on(t.tenantId, t.nameNormalized)
      .where(isNull(t.deletedAt)),
    check(
      "skills_name_check",
      sql`${t.name} = btrim(${t.name}) and char_length(${t.name}) between 1 and 100`,
    ),
    foreignKey({
      columns: [t.tenantId, t.mergedSkillId],
      foreignColumns: [t.tenantId, t.id],
    }).onDelete("restrict"),
  ],
);

/** §6 Qualification-type catalog — same catalog shape as `skills`,
 *  minus `category`. Provisioned with the canon starter vocabulary
 *  (SEED_QUALIFICATION_TYPES — all is_default, created_by=system). */
export const qualificationTypes = business.table(
  "qualification_types",
  {
    tenantId: uuid("tenant_id").notNull(),
    id: uuid("id").notNull().defaultRandom(),
    name: text("name").notNull(),
    nameNormalized: text("name_normalized").generatedAlwaysAs(
      (): SQL =>
        sql`lower(btrim(regexp_replace(regexp_replace(${qualificationTypes.name}, '[[:punct:]]+', ' ', 'g'), '\s+', ' ', 'g')))`,
    ),
    isDefault: boolean("is_default").notNull().default(false),
    mergedTypeId: uuid("merged_type_id"),
    active: boolean("active").notNull().default(true),
    createdBy: uuid("created_by"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    purgedAt: timestamp("purged_at", { withTimezone: true }),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.id] }),
    uniqueIndex("qualification_types_tenant_id_name_normalized_live_key")
      .on(t.tenantId, t.nameNormalized)
      .where(isNull(t.deletedAt)),
    check(
      "qualification_types_name_check",
      sql`${t.name} = btrim(${t.name}) and char_length(${t.name}) between 1 and 100`,
    ),
    foreignKey({
      columns: [t.tenantId, t.mergedTypeId],
      foreignColumns: [t.tenantId, t.id],
    }).onDelete("restrict"),
  ],
);

/** §6 Skill — skill_id (RESTRICT FK → the catalog: a referenced catalog
 *  row archives only after merge repoints it) + level + years of
 *  experience. UNIQUE (tenant, employee, skill): one row per employee
 *  per skill — merge dedupe is well-defined. Reads join `skills` for
 *  the display name. */
export const employeeSkills = business.table(
  "employee_skills",
  {
    tenantId: uuid("tenant_id").notNull(),
    id: uuid("id").notNull().defaultRandom(),
    employeeId: uuid("employee_id").notNull(),
    skillId: uuid("skill_id").notNull(),
    level: text("level").notNull(),
    yearsOfExperience: numeric("years_of_experience"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.id] }),
    unique("employee_skills_tenant_employee_skill_key").on(
      t.tenantId,
      t.employeeId,
      t.skillId,
    ),
    index("employee_skills_tenant_employee_idx").on(t.tenantId, t.employeeId),
    index("employee_skills_tenant_skill_idx").on(t.tenantId, t.skillId),
    check(
      "employee_skills_level",
      sql`${t.level} in ('beginner', 'intermediate', 'advanced', 'expert')`,
    ),
    foreignKey({
      columns: [t.tenantId, t.employeeId],
      foreignColumns: [employees.tenantId, employees.id],
    }).onDelete("cascade"),
    foreignKey({
      columns: [t.tenantId, t.skillId],
      foreignColumns: [skills.tenantId, skills.id],
    }).onDelete("restrict"),
  ],
);

/** §6 Qualification — qualification_type_id (the CLASS: "BSc",
 *  RESTRICT FK → qualification_types) + title (the SPECIFIC
 *  attainment: "Computer Science" — free text; the type/title split is
 *  deliberate) + institution (+ field, completed/expiry dates,
 *  optional §5 FileObject attachment). NO dedupe unique — an employee
 *  legitimately holds two BScs, so merge repointing here is
 *  collision-free by design. The attachment FK is RESTRICT — the file
 *  anchors its qualification row. */
export const employeeQualifications = business.table(
  "employee_qualifications",
  {
    tenantId: uuid("tenant_id").notNull(),
    id: uuid("id").notNull().defaultRandom(),
    employeeId: uuid("employee_id").notNull(),
    qualificationTypeId: uuid("qualification_type_id").notNull(),
    title: text("title").notNull(),
    institution: text("institution"),
    field: text("field"),
    completedAt: date("completed_at"),
    expiryDate: date("expiry_date"),
    attachmentFileObjectId: uuid("attachment_file_object_id"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.id] }),
    index("employee_qualifications_tenant_employee_idx").on(
      t.tenantId,
      t.employeeId,
    ),
    index("employee_qualifications_tenant_type_idx").on(
      t.tenantId,
      t.qualificationTypeId,
    ),
    foreignKey({
      columns: [t.tenantId, t.employeeId],
      foreignColumns: [employees.tenantId, employees.id],
    }).onDelete("cascade"),
    foreignKey({
      columns: [t.tenantId, t.qualificationTypeId],
      foreignColumns: [qualificationTypes.tenantId, qualificationTypes.id],
    }).onDelete("restrict"),
    foreignKey({
      columns: [t.tenantId, t.attachmentFileObjectId],
      foreignColumns: [fileObjects.tenantId, fileObjects.id],
    }).onDelete("restrict"),
  ],
);

/** §6 Delegation — acting-approver COVERAGE, never a grant: the
 *  delegate acts-as the delegator within `scope` + `[fromDate, toDate]`
 *  (both dates inclusive). `actor_id` records who filed the row
 *  (delegator self-service or an admin) — the delegate's own actor
 *  identity is still recorded on every audited action they take;
 *  nothing here ever touches `user_roles`/`role_permissions`.
 *  `revoked_at` marks explicit revocation; coverage resolution reads
 *  `revoked_at IS NULL AND today ∈ [from_date, to_date]`. Overlap is
 *  app-enforced under a per-(delegator,scope) advisory lock (`03` §9 —
 *  no clean exclusion constraint without an extension). */
export const delegations = business.table(
  "delegations",
  {
    tenantId: uuid("tenant_id").notNull(),
    id: uuid("id").notNull().defaultRandom(),
    delegatorId: uuid("delegator_id").notNull(),
    delegateId: uuid("delegate_id").notNull(),
    scope: text("scope").notNull(),
    fromDate: date("from_date").notNull(),
    toDate: date("to_date").notNull(),
    actorId: uuid("actor_id").notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.id] }),
    index("delegations_tenant_delegator_idx").on(t.tenantId, t.delegatorId),
    index("delegations_tenant_delegate_idx").on(t.tenantId, t.delegateId),
    check(
      "delegations_scope",
      sql`${t.scope} in ('leaveApprovals', 'attendanceApprovals', 'all')`,
    ),
    check("delegations_window", sql`${t.toDate} >= ${t.fromDate}`),
    foreignKey({
      columns: [t.tenantId, t.delegatorId],
      foreignColumns: [employees.tenantId, employees.id],
    }).onDelete("cascade"),
    foreignKey({
      columns: [t.tenantId, t.delegateId],
      foreignColumns: [employees.tenantId, employees.id],
    }).onDelete("cascade"),
  ],
);

// ── Jobs & imports (spec 03 §8 ScheduledJob + ImportJob, P2-T9 —
//    migrations 0052–0053) ───────────────────────────────────────────
//
// `scheduled_jobs` is the tenant-scoped job queue — adr/0007 cond 11's
// first background surface. `payload` carries the job's only tenant
// pointer; the runner re-establishes `withTenant(payload.tenant_id)`
// before any data access. `run_at` schedules one-shot work; `cron_expr`
// records the recurring intent — Phase-2 recurrence is interval-driven
// (`payload.intervalSeconds` recomputes `run_at` each run). The
// attempts/locked_at/last_error bookkeeping mirrors the outbox claim
// discipline (claim → running+locked; stale lock → reclaim; throw →
// attempts+1/backoff → failed at the cap).
export const scheduledJobs = business.table(
  "scheduled_jobs",
  {
    tenantId: uuid("tenant_id").notNull(),
    id: uuid("id").notNull().defaultRandom(),
    type: text("type").notNull(),
    runAt: timestamp("run_at", { withTimezone: true }),
    cronExpr: text("cron_expr"),
    payload: jsonb("payload").notNull(),
    status: text("status").notNull().default("pending"),
    attempts: integer("attempts").notNull().default(0),
    lockedAt: timestamp("locked_at", { withTimezone: true }),
    lastRunAt: timestamp("last_run_at", { withTimezone: true }),
    lastError: text("last_error"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.id] }),
    check(
      "scheduled_jobs_status_check",
      sql`${t.status} IN ('pending', 'running', 'done', 'failed', 'cancelled')`,
    ),
    index("scheduled_jobs_tenant_pending_idx")
      .on(t.tenantId, t.runAt)
      .where(sql`${t.status} = 'pending'`),
  ],
);

// `import_jobs` — employee-core §7's CSV staging. `mapping` is the
// confirmed column→field binding; `summary` carries the per-row truth
// (`rowsTotal/Inserted/Updated/Skipped/rowErrors` + the validating
// phase's `preview` report). The partial unique on active statuses is
// §7.4's single-active backstop — the service 409s a second stage and
// the index is the race-proof floor.
export const importJobs = business.table(
  "import_jobs",
  {
    tenantId: uuid("tenant_id").notNull(),
    id: uuid("id").notNull().defaultRandom(),
    type: text("type").notNull().default("employees"),
    fileObjectId: uuid("file_object_id").notNull(),
    mapping: jsonb("mapping").notNull(),
    status: text("status").notNull().default("staged"),
    summary: jsonb("summary"),
    actorId: uuid("actor_id").notNull(), // value ref → users
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.id] }),
    check("import_jobs_type_check", sql`${t.type} IN ('employees')`),
    check(
      "import_jobs_status_check",
      sql`${t.status} IN ('staged', 'validating', 'importing', 'done', 'failed')`,
    ),
    foreignKey({
      columns: [t.tenantId, t.fileObjectId],
      foreignColumns: [fileObjects.tenantId, fileObjects.id],
    }).onDelete("restrict"),
    uniqueIndex("import_jobs_tenant_active_key")
      .on(t.tenantId)
      .where(sql`${t.status} IN ('staged', 'validating', 'importing')`),
  ],
);

/** §2.3 CompensationRecord (`compensation` group — restricted) — the
 *  append-only effective-dated comp log. Windows are [from, to)
 *  half-open; `effective_to` NULL = open-ended = the current row.
 *  Corrections supersede (`supersedes_id`), never edit — the only
 *  writable column post-insert is `effective_to` (the recorded
 *  window-close seam, 0056). `actor_id` is a value ref → users. */
export const compensationRecords = business.table(
  "compensation_records",
  {
    tenantId: uuid("tenant_id").notNull(),
    id: uuid("id").notNull().defaultRandom(),
    employeeId: uuid("employee_id").notNull(),
    effectiveFrom: date("effective_from", { mode: "string" }).notNull(),
    effectiveTo: date("effective_to", { mode: "string" }),
    amountMinor: bigint("amount_minor", { mode: "bigint" }).notNull(),
    currencyCode: char("currency_code", { length: 3 }).notNull(),
    payFrequency: text("pay_frequency").notNull(),
    reason: text("reason").notNull(),
    supersedesId: uuid("supersedes_id"),
    actorId: uuid("actor_id"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.id] }),
    index("compensation_records_tenant_employee_idx").on(
      t.tenantId,
      t.employeeId,
    ),
    index("compensation_records_open_idx")
      .on(t.tenantId, t.employeeId)
      .where(sql`${t.effectiveTo} IS NULL`),
    check(
      "compensation_records_pay_frequency_check",
      sql`${t.payFrequency} IN ('hourly', 'monthly', 'annual')`,
    ),
    check(
      "compensation_records_reason_check",
      sql`${t.reason} IN ('hire', 'review', 'promotion', 'correction')`,
    ),
    check(
      "compensation_records_window_check",
      sql`${t.effectiveTo} IS NULL OR ${t.effectiveTo} > ${t.effectiveFrom}`,
    ),
    check(
      "compensation_records_correction_check",
      sql`(${t.reason} = 'correction') = (${t.supersedesId} IS NOT NULL)`,
    ),
    foreignKey({
      columns: [t.tenantId, t.employeeId],
      foreignColumns: [employees.tenantId, employees.id],
    }).onDelete("cascade"),
    foreignKey({
      columns: [t.tenantId, t.supersedesId],
      foreignColumns: [t.tenantId, t.id],
    }).onDelete("no action"),
  ],
);

/** §2.3 BankAccount (`financial` group — restricted + encrypted).
 *  `account_number`/`routing_code` hold `dek1.` envelopes; plaintext
 *  never leaves the service boundary. `account_number_last4` is the
 *  recorded masked-read projection (P2-T10 — display-class, not a
 *  credential). One primary per employee — the partial unique. */
export const bankAccounts = business.table(
  "bank_accounts",
  {
    tenantId: uuid("tenant_id").notNull(),
    id: uuid("id").notNull().defaultRandom(),
    employeeId: uuid("employee_id").notNull(),
    accountHolder: text("account_holder").notNull(),
    accountNumber: text("account_number").notNull(),
    accountNumberLast4: text("account_number_last4").notNull(),
    routingCode: text("routing_code"),
    bankName: text("bank_name"),
    currencyCode: char("currency_code", { length: 3 }),
    isPrimary: boolean("is_primary").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.id] }),
    index("bank_accounts_tenant_employee_idx").on(t.tenantId, t.employeeId),
    uniqueIndex("bank_accounts_one_primary_key")
      .on(t.tenantId, t.employeeId)
      .where(sql`${t.isPrimary}`),
    check(
      "bank_accounts_last4_check",
      sql`char_length(${t.accountNumberLast4}) BETWEEN 1 AND 4`,
    ),
    foreignKey({
      columns: [t.tenantId, t.employeeId],
      foreignColumns: [employees.tenantId, employees.id],
    }).onDelete("cascade"),
  ],
);

/** §2.3 TaxIdentifier (`identity` group — restricted + `value`
 *  encrypted). `country`/`type` stay plaintext — the (employee,
 *  country, type) unique + reporting need them. Mutable row:
 *  renewals/edits update in place (audit carries the change). */
export const taxIdentifiers = business.table(
  "tax_identifiers",
  {
    tenantId: uuid("tenant_id").notNull(),
    id: uuid("id").notNull().defaultRandom(),
    employeeId: uuid("employee_id").notNull(),
    country: text("country").notNull(),
    type: text("type").notNull(),
    value: text("value").notNull(),
    expiryDate: date("expiry_date", { mode: "string" }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.id] }),
    index("tax_identifiers_tenant_employee_idx").on(t.tenantId, t.employeeId),
    unique("tax_identifiers_employee_country_type_key").on(
      t.tenantId,
      t.employeeId,
      t.country,
      t.type,
    ),
    check(
      "tax_identifiers_type_check",
      sql`${t.type} IN ('nationalId', 'taxId', 'passport', 'workPermit')`,
    ),
    foreignKey({
      columns: [t.tenantId, t.employeeId],
      foreignColumns: [employees.tenantId, employees.id],
    }).onDelete("cascade"),
  ],
);
