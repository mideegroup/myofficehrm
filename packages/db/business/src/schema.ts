import { eq, isNotNull, isNull, sql, type SQL } from "drizzle-orm";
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
  smallint,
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
 * Mirrors `migrations/0018–0027` — the `withTenant()` executor card
 * consumes these. Credentials are not tenant data (adr/0008): the
 * Account, its emails/tokens/recovery codes and platform sessions live in
 * the catalog schema set.
 */
export const business = pgSchema("business");

export const users = business.table(
  "users",
  {
    tenantId: uuid("tenant_id").notNull(),
    // value ref to catalog.tenants —
    // spec 03 §12: no cross-domain FKs
    id: uuid("id").notNull().defaultRandom(),
    userType: text("user_type", {
      enum: ["user", "api_user", "system_job", "support"],
    })
      .notNull()
      .default("user"),
    platformUserId: uuid("platform_user_id"),
    isVisible: boolean("is_visible").notNull().default(true),
    email: text("email"),
    normalizedEmail: text("normalized_email"),
    displayName: text("display_name").notNull(),
    status: text("status", {
      enum: ["invited", "active", "disabled", "revoked"],
    }).notNull(),
    lastAccessAt: timestamp("last_access_at", { withTimezone: true }),
    rowversion: bigint("rowversion", { mode: "number" }).notNull().default(1),
    createdBy: uuid("created_by"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedBy: uuid("updated_by"),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    deletedBy: uuid("deleted_by"),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.id] }),
    unique("users_tenant_id_id_user_type_key").on(t.tenantId, t.id, t.userType),
    uniqueIndex("users_tenant_platform_user_key")
      .on(t.tenantId, t.platformUserId)
      .where(isNotNull(t.platformUserId)),
    uniqueIndex("users_tenant_normalized_email_live_key")
      .on(t.tenantId, t.normalizedEmail)
      .where(
        sql`${t.status} <> 'revoked' AND ${t.normalizedEmail} IS NOT NULL`,
      ),
    check(
      "users_user_type_check",
      sql`${t.userType} IN ('user', 'api_user', 'system_job', 'support')`,
    ),
    check(
      "users_status_check",
      sql`${t.status} IN ('invited', 'active', 'disabled', 'revoked')`,
    ),
    check(
      "users_nonhuman_account_check",
      sql`${t.userType} NOT IN ('api_user', 'system_job') OR ${t.platformUserId} IS NULL`,
    ),
    check(
      "users_system_job_visibility_check",
      sql`${t.userType} <> 'system_job' OR NOT ${t.isVisible}`,
    ),
    check(
      "users_invited_shape_check",
      sql`${t.status} <> 'invited' OR (${t.userType} = 'user' AND ${t.platformUserId} IS NULL AND ${t.email} IS NOT NULL)`,
    ),
    check(
      "users_active_account_check",
      sql`${t.status} <> 'active' OR ${t.userType} NOT IN ('user', 'support') OR ${t.platformUserId} IS NOT NULL`,
    ),
    foreignKey({
      name: "users_created_by_actor_fkey",
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [t.tenantId, t.id],
    }).onDelete("no action"),
    foreignKey({
      name: "users_updated_by_actor_fkey",
      columns: [t.tenantId, t.updatedBy],
      foreignColumns: [t.tenantId, t.id],
    }).onDelete("no action"),
    foreignKey({
      name: "users_deleted_by_actor_fkey",
      columns: [t.tenantId, t.deletedBy],
      foreignColumns: [t.tenantId, t.id],
    }).onDelete("no action"),
  ],
);

/**
 * `user_tokens` — spec 03 §3 UserToken (invite only, adr/0008). Reset /
 * verify / email-change tokens live on the catalog Account
 * (`catalog.account_tokens`). `acceptedPlatformUserId` is a VALUE ref to
 * the Account that accepted (03 §12).
 */
export const userTokens = business.table(
  "user_tokens",
  {
    tenantId: uuid("tenant_id").notNull(),
    id: uuid("id").notNull().defaultRandom(),
    userId: uuid("user_id"),
    // the invited principal
    email: text("email"),
    employeeId: uuid("employee_id"),
    // value ref — Employee lands with org schema
    type: text("type").notNull(),
    tokenHash: text("token_hash").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    invitedBy: uuid("invited_by"),
    status: text("status").notNull(),
    rowversion: bigint("rowversion", { mode: "number" }).notNull().default(1),
    createdBy: uuid("created_by"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedBy: uuid("updated_by"),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    deletedBy: uuid("deleted_by"),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    usedAt: timestamp("used_at", { withTimezone: true }),
    acceptedAt: timestamp("accepted_at", { withTimezone: true }),
    acceptedPlatformUserId: uuid("accepted_platform_user_id"),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.id] }),
    unique("user_tokens_tenant_id_token_hash_key").on(t.tenantId, t.tokenHash),
    foreignKey({
      columns: [t.tenantId, t.userId],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("cascade"),
    check("user_tokens_type_check", sql`${t.type} IN ('invite')`),
    check(
      "user_tokens_status_check",
      sql`${t.status} IN ('pending', 'used', 'revoked', 'expired')`,
    ),
    index("user_tokens_tenant_user_idx").on(t.tenantId, t.userId),
    foreignKey({
      name: "user_tokens_created_by_actor_fkey",
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "user_tokens_updated_by_actor_fkey",
      columns: [t.tenantId, t.updatedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "user_tokens_deleted_by_actor_fkey",
      columns: [t.tenantId, t.deletedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "user_tokens_invited_by_actor_fkey",
      columns: [t.tenantId, t.invitedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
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
    rowversion: bigint("rowversion", { mode: "number" }).notNull().default(1),
    createdBy: uuid("created_by"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedBy: uuid("updated_by"),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    deletedBy: uuid("deleted_by"),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.id] }),
    unique("roles_tenant_id_key_key").on(t.tenantId, t.key),
    foreignKey({
      name: "roles_created_by_actor_fkey",
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "roles_updated_by_actor_fkey",
      columns: [t.tenantId, t.updatedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "roles_deleted_by_actor_fkey",
      columns: [t.tenantId, t.deletedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
  ],
);

export const permissions = business.table(
  "permissions",
  {
    tenantId: uuid("tenant_id").notNull(),
    id: uuid("id").notNull().defaultRandom(),
    key: text("key").notNull(),
    // resource:action — employee:read,
    // compensation:read, field:salary:read
    description: text("description"),
    rowversion: bigint("rowversion", { mode: "number" }).notNull().default(1),
    createdBy: uuid("created_by"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedBy: uuid("updated_by"),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    deletedBy: uuid("deleted_by"),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.id] }),
    unique("permissions_tenant_id_key_key").on(t.tenantId, t.key),
    foreignKey({
      name: "permissions_created_by_actor_fkey",
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "permissions_updated_by_actor_fkey",
      columns: [t.tenantId, t.updatedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "permissions_deleted_by_actor_fkey",
      columns: [t.tenantId, t.deletedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
  ],
);

export const rolePermissions = business.table(
  "role_permissions",
  {
    tenantId: uuid("tenant_id").notNull(),
    id: uuid("id").notNull().defaultRandom(),
    roleId: uuid("role_id").notNull(),
    permissionId: uuid("permission_id").notNull(),
    rowversion: bigint("rowversion", { mode: "number" }).notNull().default(1),
    createdBy: uuid("created_by"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedBy: uuid("updated_by"),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    deletedBy: uuid("deleted_by"),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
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
    foreignKey({
      name: "role_permissions_created_by_actor_fkey",
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "role_permissions_updated_by_actor_fkey",
      columns: [t.tenantId, t.updatedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "role_permissions_deleted_by_actor_fkey",
      columns: [t.tenantId, t.deletedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
  ],
);

export const userRoles = business.table(
  "user_roles",
  {
    tenantId: uuid("tenant_id").notNull(),
    id: uuid("id").notNull().defaultRandom(),
    userId: uuid("user_id").notNull(),
    roleId: uuid("role_id").notNull(),
    scopeType: text("scope_type", { enum: ["all", "self", "scoped"] })
      .notNull()
      .default("all"),
    scopeDepartmentId: uuid("scope_department_id"),
    scopeLocationId: uuid("scope_location_id"),
    scopeManagerId: uuid("scope_manager_id"),
    scopeGroupId: uuid("scope_group_id"),
    rowversion: bigint("rowversion", { mode: "number" }).notNull().default(1),
    createdBy: uuid("created_by"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedBy: uuid("updated_by"),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    deletedBy: uuid("deleted_by"),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.id] }),
    foreignKey({
      columns: [t.tenantId, t.userId],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("cascade"),
    foreignKey({
      columns: [t.tenantId, t.roleId],
      foreignColumns: [roles.tenantId, roles.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "user_roles_tenant_scope_group_fkey",
      columns: [t.tenantId, t.scopeGroupId],
      foreignColumns: [scopeGroups.tenantId, scopeGroups.id],
    }).onDelete("restrict"),
    index("user_roles_tenant_user_idx").on(t.tenantId, t.userId),
    index("user_roles_tenant_scope_group_idx").on(t.tenantId, t.scopeGroupId),
    unique("user_roles_tenant_id_user_id_role_id_scope_key")
      .on(
        t.tenantId,
        t.userId,
        t.roleId,
        t.scopeType,
        t.scopeDepartmentId,
        t.scopeLocationId,
        t.scopeManagerId,
        t.scopeGroupId,
      )
      .nullsNotDistinct(),
    check(
      "user_roles_scope_type_check",
      sql`${t.scopeType} IN ('all', 'self', 'scoped')`,
    ),
    check(
      "user_roles_scope_shape_check",
      sql`(${t.scopeType} IN ('all', 'self') AND ${t.scopeDepartmentId} IS NULL AND ${t.scopeLocationId} IS NULL AND ${t.scopeManagerId} IS NULL AND ${t.scopeGroupId} IS NULL) OR (${t.scopeType} = 'scoped' AND (${t.scopeDepartmentId} IS NOT NULL OR ${t.scopeLocationId} IS NOT NULL OR ${t.scopeManagerId} IS NOT NULL OR ${t.scopeGroupId} IS NOT NULL))`,
    ),
    foreignKey({
      name: "user_roles_scope_department_fkey",
      columns: [t.tenantId, t.scopeDepartmentId],
      foreignColumns: [departments.tenantId, departments.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "user_roles_scope_location_fkey",
      columns: [t.tenantId, t.scopeLocationId],
      foreignColumns: [locations.tenantId, locations.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "user_roles_scope_manager_fkey",
      columns: [t.tenantId, t.scopeManagerId],
      foreignColumns: [employees.tenantId, employees.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "user_roles_created_by_actor_fkey",
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "user_roles_updated_by_actor_fkey",
      columns: [t.tenantId, t.updatedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "user_roles_deleted_by_actor_fkey",
      columns: [t.tenantId, t.deletedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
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
    rowversion: bigint("rowversion", { mode: "number" }).notNull().default(1),
    createdBy: uuid("created_by"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedBy: uuid("updated_by"),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    deletedBy: uuid("deleted_by"),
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
    foreignKey({
      name: "scope_groups_created_by_actor_fkey",
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "scope_groups_updated_by_actor_fkey",
      columns: [t.tenantId, t.updatedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "scope_groups_deleted_by_actor_fkey",
      columns: [t.tenantId, t.deletedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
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
    rowversion: bigint("rowversion", { mode: "number" }).notNull().default(1),
    createdBy: uuid("created_by"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedBy: uuid("updated_by"),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    deletedBy: uuid("deleted_by"),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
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
    foreignKey({
      name: "scope_group_members_created_by_actor_fkey",
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "scope_group_members_updated_by_actor_fkey",
      columns: [t.tenantId, t.updatedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "scope_group_members_deleted_by_actor_fkey",
      columns: [t.tenantId, t.deletedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
  ],
);

/**
 * `sessions` — spec 03 §3 Session (tenant session, adr/0008): a child of
 * a catalog PlatformSession by VALUE ref (`platformSessionId`); no
 * refresh credential. The partial unique is the create-or-reuse anchor.
 */
export const sessions = business.table(
  "sessions",
  {
    tenantId: uuid("tenant_id").notNull(),
    id: uuid("id").notNull().defaultRandom(),
    userId: uuid("user_id").notNull(),
    platformSessionId: uuid("platform_session_id").notNull(),
    mfaSatisfiedAt: timestamp("mfa_satisfied_at", { withTimezone: true }),
    deviceInfo: text("device_info"),
    userAgent: text("user_agent"),
    ip: inet("ip"),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    idleExpiresAt: timestamp("idle_expires_at", {
      withTimezone: true,
    }).notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    rowversion: bigint("rowversion", { mode: "number" }).notNull().default(1),
    createdBy: uuid("created_by"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedBy: uuid("updated_by"),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    deletedBy: uuid("deleted_by"),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    revokedReason: text("revoked_reason"),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.id] }),
    foreignKey({
      columns: [t.tenantId, t.userId],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    check(
      "sessions_revoked_reason_check",
      sql`${t.revokedReason} IS NULL OR ${t.revokedReason} IN ('user-signout', 'admin-revoke', 'expired', 'credential-change', 'principal-revoked')`,
    ),
    index("sessions_tenant_user_idx").on(t.tenantId, t.userId),
    uniqueIndex("sessions_tenant_platform_session_live_key")
      .on(t.tenantId, t.platformSessionId)
      .where(isNull(t.revokedAt)),
    index("sessions_tenant_platform_admin_revoked_idx")
      .on(t.tenantId, t.platformSessionId)
      .where(eq(t.revokedReason, "admin-revoke")),
    foreignKey({
      name: "sessions_created_by_actor_fkey",
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "sessions_updated_by_actor_fkey",
      columns: [t.tenantId, t.updatedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "sessions_deleted_by_actor_fkey",
      columns: [t.tenantId, t.deletedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
  ],
);

export const apiKeys = business.table(
  "api_keys",
  {
    tenantId: uuid("tenant_id").notNull(),
    id: uuid("id").notNull().defaultRandom(),
    userId: uuid("user_id").notNull(),
    principalType: text("principal_type").generatedAlwaysAs(sql`'api_user'`),
    name: text("name").notNull(),
    keyHash: text("key_hash").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    rowversion: bigint("rowversion", { mode: "number" }).notNull().default(1),
    createdBy: uuid("created_by"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedBy: uuid("updated_by"),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    deletedBy: uuid("deleted_by"),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.id] }),
    unique("api_keys_tenant_id_key_hash_key").on(t.tenantId, t.keyHash),
    foreignKey({
      name: "api_keys_user_principal_type_fkey",
      columns: [t.tenantId, t.userId, t.principalType],
      foreignColumns: [users.tenantId, users.id, users.userType],
    }).onDelete("restrict"),
    foreignKey({
      name: "api_keys_created_by_actor_fkey",
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "api_keys_updated_by_actor_fkey",
      columns: [t.tenantId, t.updatedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "api_keys_deleted_by_actor_fkey",
      columns: [t.tenantId, t.deletedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
  ],
);

/**
 * `authentication_events` — spec 03 §3 AuthenticationEvent: tenant-ENTRY
 * auditing (adr/0008). Global login telemetry is the catalog
 * `account_auth_events`.
 */
export const authenticationEvents = business.table(
  "authentication_events",
  {
    tenantId: uuid("tenant_id").notNull(),
    id: uuid("id").notNull().defaultRandom(),
    userId: uuid("user_id"),
    eventType: text("event_type", {
      enum: [
        "tenant-entry",
        "tenant-session-revoke",
        "mfa-step-up",
        "principal-status-change",
        "invite-issue",
        "invite-accept",
      ],
    }).notNull(),
    success: boolean("success").notNull(),
    failureReason: text("failure_reason"),
    ip: inet("ip"),
    userAgent: text("user_agent"),
    rowversion: bigint("rowversion", { mode: "number" }).notNull().default(1),
    createdBy: uuid("created_by"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedBy: uuid("updated_by"),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    deletedBy: uuid("deleted_by"),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.id] }),
    check(
      "authentication_events_event_type_check",
      sql`${t.eventType} IN ('tenant-entry', 'tenant-session-revoke', 'mfa-step-up', 'principal-status-change', 'invite-issue', 'invite-accept')`,
    ),
    index("authentication_events_tenant_created_idx").on(
      t.tenantId,
      t.createdAt,
    ),
    foreignKey({
      name: "authentication_events_created_by_actor_fkey",
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "authentication_events_updated_by_actor_fkey",
      columns: [t.tenantId, t.updatedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "authentication_events_deleted_by_actor_fkey",
      columns: [t.tenantId, t.deletedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "authentication_events_user_id_actor_fkey",
      columns: [t.tenantId, t.userId],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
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
    rowversion: bigint("rowversion", { mode: "number" }).notNull().default(1),
    createdBy: uuid("created_by"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedBy: uuid("updated_by"),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    deletedBy: uuid("deleted_by"),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.key] }),
    foreignKey({
      name: "tenant_settings_created_by_actor_fkey",
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "tenant_settings_updated_by_actor_fkey",
      columns: [t.tenantId, t.updatedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "tenant_settings_deleted_by_actor_fkey",
      columns: [t.tenantId, t.deletedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
  ],
);

/**
 * spec 03 §3 SecurityPolicy (was PasswordPolicy — adr/0008): THE tenant
 * ENTRY policy, a singleton per tenant (UNIQUE (tenant_id)). Evaluated
 * by select-tenant against the Account's MFA state + password profile;
 * the credential itself is the platform credential policy's job.
 */
export const securityPolicies = business.table(
  "security_policies",
  {
    tenantId: uuid("tenant_id").notNull(),
    id: uuid("id").notNull().defaultRandom(),
    requireMfa: boolean("require_mfa").notNull().default(false),
    allowedMfaMethods: text("allowed_mfa_methods")
      .array()
      .notNull()
      .default(sql`'{totp}'`),
    sessionIdleMinutes: integer("session_idle_minutes").notNull().default(60),
    sessionAbsoluteMinutes: integer("session_absolute_minutes")
      .notNull()
      .default(720),
    ssoEnforced: boolean("sso_enforced").notNull().default(false),
    minPasswordLength: smallint("min_password_length").notNull().default(12),
    requiredPasswordClasses: smallint("required_password_classes")
      .notNull()
      .default(0),
    maxPasswordAgeDays: integer("max_password_age_days"),
    rowversion: bigint("rowversion", { mode: "number" }).notNull().default(1),
    createdBy: uuid("created_by"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedBy: uuid("updated_by"),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    deletedBy: uuid("deleted_by"),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.id] }),
    unique("security_policies_tenant_id_key").on(t.tenantId),
    check(
      "security_policies_allowed_mfa_methods_check",
      sql`${t.allowedMfaMethods} <@ ARRAY['totp']::text[]`,
    ),
    check(
      "security_policies_session_idle_minutes_check",
      sql`${t.sessionIdleMinutes} > 0`,
    ),
    check(
      "security_policies_session_absolute_minutes_check",
      sql`${t.sessionAbsoluteMinutes} > 0`,
    ),
    check(
      "security_policies_min_password_length_check",
      sql`${t.minPasswordLength} > 0`,
    ),
    check(
      "security_policies_required_password_classes_check",
      sql`${t.requiredPasswordClasses} BETWEEN 0 AND 15`,
    ),
    check(
      "security_policies_max_password_age_days_check",
      sql`${t.maxPasswordAgeDays} IS NULL OR ${t.maxPasswordAgeDays} > 0`,
    ),
    foreignKey({
      name: "security_policies_created_by_actor_fkey",
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "security_policies_updated_by_actor_fkey",
      columns: [t.tenantId, t.updatedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "security_policies_deleted_by_actor_fkey",
      columns: [t.tenantId, t.deletedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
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
 * the business.audit_logs grant posture gives app_runtime SELECT+INSERT only (UPDATE/DELETE
 * are the tamper vectors — policy-coverage.json grantExceptions).
 */
export const auditLogs = business.table(
  "audit_logs",
  {
    tenantId: uuid("tenant_id").notNull(),
    id: uuid("id").notNull().defaultRandom(),
    seq: bigint("seq", { mode: "number" }).notNull(),
    actorId: uuid("actor_id"),
    actorType: text("actor_type", {
      enum: ["user", "api_user", "system_job", "support"],
    }).notNull(),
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
    rowversion: bigint("rowversion", { mode: "number" }).notNull().default(1),
    createdBy: uuid("created_by"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedBy: uuid("updated_by"),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    deletedBy: uuid("deleted_by"),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.id] }),
    uniqueIndex("audit_logs_tenant_seq_key").on(t.tenantId, t.seq),
    index("audit_logs_tenant_timestamp_idx").on(t.tenantId, t.timestamp),
    check(
      "audit_logs_actor_type_check",
      sql`${t.actorType} IN ('user', 'api_user', 'system_job', 'support')`,
    ),
    foreignKey({
      name: "audit_logs_created_by_actor_fkey",
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "audit_logs_updated_by_actor_fkey",
      columns: [t.tenantId, t.updatedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "audit_logs_deleted_by_actor_fkey",
      columns: [t.tenantId, t.deletedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "audit_logs_actor_id_actor_fkey",
      columns: [t.tenantId, t.actorId],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
  ],
);

// ── Org structure (spec 03 §4, P2-T5 — migrations 0031–0039) ──────────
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
    logoFileObjectId: uuid("logo_file_object_id"),
    // value ref → FileObject
    // (P2-T7) — same forward-ref convention as user_tokens.employee_id
    country: text("country").notNull(),
    currencyCode: text("currency_code").notNull(),
    timezone: text("timezone").notNull(),
    parentEntityId: uuid("parent_entity_id"),
    active: boolean("active").notNull().default(true),
    rowversion: bigint("rowversion", { mode: "number" }).notNull().default(1),
    createdBy: uuid("created_by"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedBy: uuid("updated_by"),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    deletedBy: uuid("deleted_by"),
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
    foreignKey({
      name: "legal_entities_created_by_actor_fkey",
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "legal_entities_updated_by_actor_fkey",
      columns: [t.tenantId, t.updatedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "legal_entities_deleted_by_actor_fkey",
      columns: [t.tenantId, t.deletedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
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
    managerId: uuid("manager_id"),
    // value ref → Employee (lands P2-T6)
    active: boolean("active").notNull().default(true),
    rowversion: bigint("rowversion", { mode: "number" }).notNull().default(1),
    createdBy: uuid("created_by"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedBy: uuid("updated_by"),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    deletedBy: uuid("deleted_by"),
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
    foreignKey({
      name: "departments_created_by_actor_fkey",
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "departments_updated_by_actor_fkey",
      columns: [t.tenantId, t.updatedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "departments_deleted_by_actor_fkey",
      columns: [t.tenantId, t.deletedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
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
    rowversion: bigint("rowversion", { mode: "number" }).notNull().default(1),
    createdBy: uuid("created_by"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedBy: uuid("updated_by"),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    deletedBy: uuid("deleted_by"),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    purgedAt: timestamp("purged_at", { withTimezone: true }),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.id] }),
    foreignKey({
      name: "grades_created_by_actor_fkey",
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "grades_updated_by_actor_fkey",
      columns: [t.tenantId, t.updatedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "grades_deleted_by_actor_fkey",
      columns: [t.tenantId, t.deletedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
  ],
);

export const positions = business.table(
  "positions",
  {
    tenantId: uuid("tenant_id").notNull(),
    id: uuid("id").notNull().defaultRandom(),
    title: text("title").notNull(),
    code: text("code").notNull(),
    // dept-scoped — no unique (§4.3 names
    // the convention for the four lookup-keyed entities only)
    departmentId: uuid("department_id"),
    gradeId: uuid("grade_id"),
    active: boolean("active").notNull().default(true),
    rowversion: bigint("rowversion", { mode: "number" }).notNull().default(1),
    createdBy: uuid("created_by"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedBy: uuid("updated_by"),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    deletedBy: uuid("deleted_by"),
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
    foreignKey({
      name: "positions_created_by_actor_fkey",
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "positions_updated_by_actor_fkey",
      columns: [t.tenantId, t.updatedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "positions_deleted_by_actor_fkey",
      columns: [t.tenantId, t.deletedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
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
    rowversion: bigint("rowversion", { mode: "number" }).notNull().default(1),
    createdBy: uuid("created_by"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedBy: uuid("updated_by"),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    deletedBy: uuid("deleted_by"),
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
    foreignKey({
      name: "cost_centers_created_by_actor_fkey",
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "cost_centers_updated_by_actor_fkey",
      columns: [t.tenantId, t.updatedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "cost_centers_deleted_by_actor_fkey",
      columns: [t.tenantId, t.deletedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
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
    rowversion: bigint("rowversion", { mode: "number" }).notNull().default(1),
    createdBy: uuid("created_by"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedBy: uuid("updated_by"),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    deletedBy: uuid("deleted_by"),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    purgedAt: timestamp("purged_at", { withTimezone: true }),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.id] }),
    unique("locations_tenant_id_code_normalized_key").on(
      t.tenantId,
      t.codeNormalized,
    ),
    foreignKey({
      name: "locations_created_by_actor_fkey",
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "locations_updated_by_actor_fkey",
      columns: [t.tenantId, t.updatedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "locations_deleted_by_actor_fkey",
      columns: [t.tenantId, t.deletedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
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
    rowversion: bigint("rowversion", { mode: "number" }).notNull().default(1),
    createdBy: uuid("created_by"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedBy: uuid("updated_by"),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    deletedBy: uuid("deleted_by"),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    purgedAt: timestamp("purged_at", { withTimezone: true }),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.id] }),
    foreignKey({
      name: "work_schedules_created_by_actor_fkey",
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "work_schedules_updated_by_actor_fkey",
      columns: [t.tenantId, t.updatedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "work_schedules_deleted_by_actor_fkey",
      columns: [t.tenantId, t.deletedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
  ],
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
    rowversion: bigint("rowversion", { mode: "number" }).notNull().default(1),
    createdBy: uuid("created_by"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedBy: uuid("updated_by"),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    deletedBy: uuid("deleted_by"),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    purgedAt: timestamp("purged_at", { withTimezone: true }),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.id] }),
    foreignKey({
      name: "holiday_calendars_created_by_actor_fkey",
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "holiday_calendars_updated_by_actor_fkey",
      columns: [t.tenantId, t.updatedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "holiday_calendars_deleted_by_actor_fkey",
      columns: [t.tenantId, t.deletedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
  ],
);

export const holidays = business.table(
  "holidays",
  {
    tenantId: uuid("tenant_id").notNull(),
    id: uuid("id").notNull().defaultRandom(),
    calendarId: uuid("calendar_id").notNull(),
    date: date("date", { mode: "string" }).notNull(),
    name: text("name").notNull(),
    type: text("type").notNull(),
    // tenant-meaningful label (public/
    // company/regional…) — a date may hold several entries across types
    active: boolean("active").notNull().default(true),
    rowversion: bigint("rowversion", { mode: "number" }).notNull().default(1),
    createdBy: uuid("created_by"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedBy: uuid("updated_by"),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    deletedBy: uuid("deleted_by"),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    purgedAt: timestamp("purged_at", { withTimezone: true }),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.id] }),
    foreignKey({
      columns: [t.tenantId, t.calendarId],
      foreignColumns: [holidayCalendars.tenantId, holidayCalendars.id],
    }).onDelete("restrict"),
    // §10 — holidays are lifecycle entities,
    // not cascade children (feed leave/attendance/payroll calcs)
    index("holidays_tenant_calendar_idx").on(t.tenantId, t.calendarId),
    foreignKey({
      name: "holidays_created_by_actor_fkey",
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "holidays_updated_by_actor_fkey",
      columns: [t.tenantId, t.updatedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "holidays_deleted_by_actor_fkey",
      columns: [t.tenantId, t.deletedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
  ],
);

// ── People (spec 03 §5 + employee-core §§2–3, P2-T6 — migrations 0040–0045) ──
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
    personalEmail: text("personal_email"),
    // identity field group (§9)
    phone: text("phone"),
    dateOfBirth: date("date_of_birth", { mode: "string" }),
    // identity (§9)
    status: text("status").notNull().default("active"),
    departmentId: uuid("department_id"),
    positionId: uuid("position_id"),
    locationId: uuid("location_id"),
    managerId: uuid("manager_id"),
    workScheduleId: uuid("work_schedule_id"),
    holidayCalendarId: uuid("holiday_calendar_id"),
    /** config-engine §4.1/§15 (F-CONFIG-3) — the JSONB-on-host custom
     *  field value store, keyed by custom_field_definitions.key. Values
     *  die with the host row (no erasure-manifest row). */
    customFields: jsonb("custom_fields").notNull().default({}),
    rowversion: bigint("rowversion", { mode: "number" }).notNull().default(1),
    createdBy: uuid("created_by"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedBy: uuid("updated_by"),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    deletedBy: uuid("deleted_by"),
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
    foreignKey({
      name: "employees_created_by_actor_fkey",
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "employees_updated_by_actor_fkey",
      columns: [t.tenantId, t.updatedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "employees_deleted_by_actor_fkey",
      columns: [t.tenantId, t.deletedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "employees_user_id_actor_fkey",
      columns: [t.tenantId, t.userId],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
  ],
);

/**
 * ISO-3166 reference catalogs (P4-T11/D-P3-5) — platform-global lookup
 * rows replicated into the business schema per `03` §1. They carry no
 * `tenant_id` and no RLS by the reviewed `policy-coverage.json`
 * exemption; runtime holds SELECT only. Address columns remain text
 * value refs — validation is application-side, never an FK.
 */
export const isoCountries = business.table(
  "iso_countries",
  {
    alpha2: text("alpha2").primaryKey(),
    alpha3: text("alpha3").notNull(),
    numeric: text("numeric").notNull(),
    name: text("name").notNull(),
    rowversion: bigint("rowversion", { mode: "number" }).notNull().default(1),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    unique("iso_countries_alpha3_key").on(t.alpha3),
    unique("iso_countries_numeric_key").on(t.numeric),
    check("iso_countries_alpha2_check", sql`${t.alpha2} ~ '^[A-Z]{2}$'`),
    check("iso_countries_alpha3_check", sql`${t.alpha3} ~ '^[A-Z]{3}$'`),
    check("iso_countries_numeric_check", sql`${t.numeric} ~ '^[0-9]{3}$'`),
  ],
);

export const isoSubdivisions = business.table(
  "iso_subdivisions",
  {
    code: text("code").primaryKey(),
    countryAlpha2: text("country_alpha2").notNull(),
    name: text("name").notNull(),
    type: text("type"),
    rowversion: bigint("rowversion", { mode: "number" }).notNull().default(1),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    check(
      "iso_subdivisions_code_check",
      sql`${t.code} ~ '^[A-Z]{2}-[A-Z0-9]{1,3}$'`,
    ),
    check(
      "iso_subdivisions_country_alpha2_check",
      sql`${t.countryAlpha2} ~ '^[A-Z]{2}$'`,
    ),
    check(
      "iso_subdivisions_country_prefix_check",
      sql`left(${t.code}, 2) = ${t.countryAlpha2}`,
    ),
    index("iso_subdivisions_country_idx").on(t.countryAlpha2, t.code),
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
    /** P4-T11 expand-contract shape marker: 1 = legacy writer shape
     *  (default for N−1 binaries), 2 = hardened required-fields shape. */
    shapeVersion: integer("shape_version").notNull().default(1),
    rowversion: bigint("rowversion", { mode: "number" }).notNull().default(1),
    createdBy: uuid("created_by"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedBy: uuid("updated_by"),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    deletedBy: uuid("deleted_by"),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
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
    check("addresses_shape_version_check", sql`${t.shapeVersion} IN (1, 2)`),
    check(
      "addresses_required_fields_check",
      sql`${t.shapeVersion} = 1 OR (
            ${t.city} IS NOT NULL AND btrim(${t.city}) <> ''
            AND ${t.state} IS NOT NULL AND btrim(${t.state}) <> ''
            AND ${t.postalCode} IS NOT NULL AND btrim(${t.postalCode}) <> ''
            AND ${t.country} IS NOT NULL AND btrim(${t.country}) <> ''
          )`,
    ),
    foreignKey({
      columns: [t.tenantId, t.employeeId],
      foreignColumns: [employees.tenantId, employees.id],
    }).onDelete("cascade"),
    // dependent child — PII dies with the row (§10)
    index("addresses_tenant_employee_idx").on(t.tenantId, t.employeeId),
    foreignKey({
      name: "addresses_created_by_actor_fkey",
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "addresses_updated_by_actor_fkey",
      columns: [t.tenantId, t.updatedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "addresses_deleted_by_actor_fkey",
      columns: [t.tenantId, t.deletedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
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
    rowversion: bigint("rowversion", { mode: "number" }).notNull().default(1),
    createdBy: uuid("created_by"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedBy: uuid("updated_by"),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    deletedBy: uuid("deleted_by"),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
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
    foreignKey({
      name: "employments_created_by_actor_fkey",
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "employments_updated_by_actor_fkey",
      columns: [t.tenantId, t.updatedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "employments_deleted_by_actor_fkey",
      columns: [t.tenantId, t.deletedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
  ],
);

/** `lifecycle_events` — append-only (§3.1): SELECT+INSERT for
 *  app_runtime (business.lifecycle_events + grantExceptions). `appliedAt` NULL =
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
    actorId: uuid("actor_id"),
    rowversion: bigint("rowversion", { mode: "number" }).notNull().default(1),
    createdBy: uuid("created_by"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedBy: uuid("updated_by"),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    deletedBy: uuid("deleted_by"),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    // value ref → users
    appliedAt: timestamp("applied_at", { withTimezone: true }),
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
    foreignKey({
      name: "lifecycle_events_created_by_actor_fkey",
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "lifecycle_events_updated_by_actor_fkey",
      columns: [t.tenantId, t.updatedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "lifecycle_events_deleted_by_actor_fkey",
      columns: [t.tenantId, t.deletedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "lifecycle_events_actor_id_actor_fkey",
      columns: [t.tenantId, t.actorId],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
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
    actorId: uuid("actor_id"),
    // value ref → users
    workflowInstanceId: uuid("workflow_instance_id"),
    rowversion: bigint("rowversion", { mode: "number" }).notNull().default(1),
    createdBy: uuid("created_by"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedBy: uuid("updated_by"),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    deletedBy: uuid("deleted_by"),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.id] }),
    // Per-EMPLOYMENT (§5) — a rehire's new employment terminates separately.
    unique("terminations_tenant_employment_key").on(t.tenantId, t.employmentId),
    foreignKey({
      columns: [t.tenantId, t.employmentId],
      foreignColumns: [employments.tenantId, employments.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "terminations_created_by_actor_fkey",
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "terminations_updated_by_actor_fkey",
      columns: [t.tenantId, t.updatedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "terminations_deleted_by_actor_fkey",
      columns: [t.tenantId, t.deletedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "terminations_actor_id_actor_fkey",
      columns: [t.tenantId, t.actorId],
      foreignColumns: [users.tenantId, users.id],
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
    attempts: integer("attempts").notNull().default(0),
    lastError: text("last_error"),
    rowversion: bigint("rowversion", { mode: "number" }).notNull().default(1),
    createdBy: uuid("created_by"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedBy: uuid("updated_by"),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    deletedBy: uuid("deleted_by"),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    dispatchedAt: timestamp("dispatched_at", { withTimezone: true }),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.id] }),
    index("outbox_events_tenant_pending_idx")
      .on(t.tenantId, t.occurredAt)
      .where(isNull(t.dispatchedAt)),
    foreignKey({
      name: "outbox_events_created_by_actor_fkey",
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "outbox_events_updated_by_actor_fkey",
      columns: [t.tenantId, t.updatedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "outbox_events_deleted_by_actor_fkey",
      columns: [t.tenantId, t.deletedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
  ],
);

// ── Documents (spec 03 §8 FileObject + §5 EmployeeDocument, P2-T7 —
//    migrations 0046–0047) ──────────────────────────────────────────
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
    // The verdict's own timestamp (P2-T9, the file_objects quarantine timestamp) — the 30-day
    // quarantine-purge sweep ages by THIS, not `created_at`.
    quarantinedAt: timestamp("quarantined_at", { withTimezone: true }),
    uploadedBy: uuid("uploaded_by"),
    rowversion: bigint("rowversion", { mode: "number" }).notNull().default(1),
    createdBy: uuid("created_by"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedBy: uuid("updated_by"),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    deletedBy: uuid("deleted_by"),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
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
    foreignKey({
      name: "file_objects_created_by_actor_fkey",
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "file_objects_updated_by_actor_fkey",
      columns: [t.tenantId, t.updatedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "file_objects_deleted_by_actor_fkey",
      columns: [t.tenantId, t.deletedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "file_objects_uploaded_by_actor_fkey",
      columns: [t.tenantId, t.uploadedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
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
    rowversion: bigint("rowversion", { mode: "number" }).notNull().default(1),
    createdBy: uuid("created_by"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedBy: uuid("updated_by"),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    deletedBy: uuid("deleted_by"),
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
    }).onDelete("restrict"),
    // §10 — lifecycle entity, not a cascade child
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
    foreignKey({
      name: "employee_documents_created_by_actor_fkey",
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "employee_documents_updated_by_actor_fkey",
      columns: [t.tenantId, t.updatedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "employee_documents_deleted_by_actor_fkey",
      columns: [t.tenantId, t.deletedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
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
    rowversion: bigint("rowversion", { mode: "number" }).notNull().default(1),
    createdBy: uuid("created_by"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedBy: uuid("updated_by"),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    deletedBy: uuid("deleted_by"),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.id] }),
    index("employee_notes_tenant_employee_idx").on(t.tenantId, t.employeeId),
    foreignKey({
      columns: [t.tenantId, t.employeeId],
      foreignColumns: [employees.tenantId, employees.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "employee_notes_created_by_actor_fkey",
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "employee_notes_updated_by_actor_fkey",
      columns: [t.tenantId, t.updatedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "employee_notes_deleted_by_actor_fkey",
      columns: [t.tenantId, t.deletedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "employee_notes_author_id_actor_fkey",
      columns: [t.tenantId, t.authorId],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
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
     *  partial unique per (tenant, employee). */
    idempotencyKey: text("idempotency_key"),
    rowversion: bigint("rowversion", { mode: "number" }).notNull().default(1),
    createdBy: uuid("created_by"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedBy: uuid("updated_by"),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    deletedBy: uuid("deleted_by"),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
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
    foreignKey({
      name: "emergency_contacts_created_by_actor_fkey",
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "emergency_contacts_updated_by_actor_fkey",
      columns: [t.tenantId, t.updatedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "emergency_contacts_deleted_by_actor_fkey",
      columns: [t.tenantId, t.deletedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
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
     *  partial unique per (tenant, employee). */
    idempotencyKey: text("idempotency_key"),
    rowversion: bigint("rowversion", { mode: "number" }).notNull().default(1),
    createdBy: uuid("created_by"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedBy: uuid("updated_by"),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    deletedBy: uuid("deleted_by"),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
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
    foreignKey({
      name: "employee_dependants_created_by_actor_fkey",
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "employee_dependants_updated_by_actor_fkey",
      columns: [t.tenantId, t.updatedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "employee_dependants_deleted_by_actor_fkey",
      columns: [t.tenantId, t.deletedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
  ],
);

// ── §6 catalogs (the tenant-catalog pattern — migrations 0051/0052) ──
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
    rowversion: bigint("rowversion", { mode: "number" }).notNull().default(1),
    createdBy: uuid("created_by"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedBy: uuid("updated_by"),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    deletedBy: uuid("deleted_by"),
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
    foreignKey({
      name: "skills_created_by_actor_fkey",
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "skills_updated_by_actor_fkey",
      columns: [t.tenantId, t.updatedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "skills_deleted_by_actor_fkey",
      columns: [t.tenantId, t.deletedBy],
      foreignColumns: [users.tenantId, users.id],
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
    rowversion: bigint("rowversion", { mode: "number" }).notNull().default(1),
    createdBy: uuid("created_by"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedBy: uuid("updated_by"),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    deletedBy: uuid("deleted_by"),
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
    foreignKey({
      name: "qualification_types_created_by_actor_fkey",
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "qualification_types_updated_by_actor_fkey",
      columns: [t.tenantId, t.updatedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "qualification_types_deleted_by_actor_fkey",
      columns: [t.tenantId, t.deletedBy],
      foreignColumns: [users.tenantId, users.id],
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
    rowversion: bigint("rowversion", { mode: "number" }).notNull().default(1),
    createdBy: uuid("created_by"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedBy: uuid("updated_by"),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    deletedBy: uuid("deleted_by"),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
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
    foreignKey({
      name: "employee_skills_created_by_actor_fkey",
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "employee_skills_updated_by_actor_fkey",
      columns: [t.tenantId, t.updatedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "employee_skills_deleted_by_actor_fkey",
      columns: [t.tenantId, t.deletedBy],
      foreignColumns: [users.tenantId, users.id],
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
    expiryDate: date("expiry_date"),
    attachmentFileObjectId: uuid("attachment_file_object_id"),
    rowversion: bigint("rowversion", { mode: "number" }).notNull().default(1),
    createdBy: uuid("created_by"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedBy: uuid("updated_by"),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    deletedBy: uuid("deleted_by"),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    completedAt: date("completed_at"),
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
    foreignKey({
      name: "employee_qualifications_created_by_actor_fkey",
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "employee_qualifications_updated_by_actor_fkey",
      columns: [t.tenantId, t.updatedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "employee_qualifications_deleted_by_actor_fkey",
      columns: [t.tenantId, t.deletedBy],
      foreignColumns: [users.tenantId, users.id],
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
    rowversion: bigint("rowversion", { mode: "number" }).notNull().default(1),
    createdBy: uuid("created_by"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedBy: uuid("updated_by"),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    deletedBy: uuid("deleted_by"),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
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
    foreignKey({
      name: "delegations_created_by_actor_fkey",
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "delegations_updated_by_actor_fkey",
      columns: [t.tenantId, t.updatedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "delegations_deleted_by_actor_fkey",
      columns: [t.tenantId, t.deletedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "delegations_actor_id_actor_fkey",
      columns: [t.tenantId, t.actorId],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
  ],
);

// ── Jobs & imports (spec 03 §8 ScheduledJob + ImportJob, P2-T9 —
//    migrations 0055–0056) ───────────────────────────────────────────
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
    rowversion: bigint("rowversion", { mode: "number" }).notNull().default(1),
    createdBy: uuid("created_by"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedBy: uuid("updated_by"),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    deletedBy: uuid("deleted_by"),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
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
    foreignKey({
      name: "scheduled_jobs_created_by_actor_fkey",
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "scheduled_jobs_updated_by_actor_fkey",
      columns: [t.tenantId, t.updatedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "scheduled_jobs_deleted_by_actor_fkey",
      columns: [t.tenantId, t.deletedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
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
    actorId: uuid("actor_id").notNull(),
    rowversion: bigint("rowversion", { mode: "number" }).notNull().default(1),
    createdBy: uuid("created_by"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedBy: uuid("updated_by"),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    deletedBy: uuid("deleted_by"),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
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
    foreignKey({
      name: "import_jobs_created_by_actor_fkey",
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "import_jobs_updated_by_actor_fkey",
      columns: [t.tenantId, t.updatedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "import_jobs_deleted_by_actor_fkey",
      columns: [t.tenantId, t.deletedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "import_jobs_actor_id_actor_fkey",
      columns: [t.tenantId, t.actorId],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
  ],
);

/** §2.3 CompensationRecord (`compensation` group — restricted) — the
 *  append-only effective-dated comp log. Windows are [from, to)
 *  half-open; `effective_to` NULL = open-ended = the current row.
 *  Corrections supersede (`supersedes_id`), never edit — the only
 *  writable column post-insert is `effective_to` (the recorded
 *  window-close seam). `actor_id` is a value ref → users. */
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
    rowversion: bigint("rowversion", { mode: "number" }).notNull().default(1),
    createdBy: uuid("created_by"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedBy: uuid("updated_by"),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    deletedBy: uuid("deleted_by"),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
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
    foreignKey({
      name: "compensation_records_created_by_actor_fkey",
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "compensation_records_updated_by_actor_fkey",
      columns: [t.tenantId, t.updatedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "compensation_records_deleted_by_actor_fkey",
      columns: [t.tenantId, t.deletedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "compensation_records_actor_id_actor_fkey",
      columns: [t.tenantId, t.actorId],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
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
    rowversion: bigint("rowversion", { mode: "number" }).notNull().default(1),
    createdBy: uuid("created_by"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedBy: uuid("updated_by"),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    deletedBy: uuid("deleted_by"),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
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
    foreignKey({
      name: "bank_accounts_created_by_actor_fkey",
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "bank_accounts_updated_by_actor_fkey",
      columns: [t.tenantId, t.updatedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "bank_accounts_deleted_by_actor_fkey",
      columns: [t.tenantId, t.deletedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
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
    rowversion: bigint("rowversion", { mode: "number" }).notNull().default(1),
    createdBy: uuid("created_by"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedBy: uuid("updated_by"),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    deletedBy: uuid("deleted_by"),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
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
    foreignKey({
      name: "tax_identifiers_created_by_actor_fkey",
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "tax_identifiers_updated_by_actor_fkey",
      columns: [t.tenantId, t.updatedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "tax_identifiers_deleted_by_actor_fkey",
      columns: [t.tenantId, t.deletedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
  ],
);

// ── Leave module (spec modules/leave.md — P3-T1) ────────────────────

/** leave.md §2 LeaveType — the tenant's leave catalog: a system-seeded
 *  starter set (§2.1) + tenant-authored rows, each carrying behavior
 *  config, not a curatable string domain. `code_normalized` reserves
 *  the code FOREVER across the visibility lifecycle — the unique is
 *  deliberately NOT partial (§2.1/§10: an archived type still holds
 *  its code). `unit` is the F-LEAVE-1 denomination point — a type's
 *  balances are exactly one unit (`day|hour`). The module's SOLE
 *  reference-entity `active` flag lives here (§14 — policy/request/
 *  balance domain state is windows/status/derived). `color` is
 *  `#rrggbb` display metadata, never an authorization input; `paid`
 *  is the `05` §4 Leave→Payroll plug (the flag is the seam — no
 *  deduction writes this phase). */
export const leaveTypes = business.table(
  "leave_types",
  {
    tenantId: uuid("tenant_id").notNull(),
    id: uuid("id").notNull().defaultRandom(),
    code: text("code").notNull(),
    codeNormalized: text("code_normalized").generatedAlwaysAs(
      (): SQL => sql`upper(btrim(${leaveTypes.code}))`,
    ),
    name: text("name").notNull(),
    paid: boolean("paid").notNull().default(true),
    color: text("color"),
    requiresAttachment: boolean("requires_attachment").notNull().default(false),
    allowHalfDay: boolean("allow_half_day").notNull().default(false),
    allowNegativeBalance: boolean("allow_negative_balance")
      .notNull()
      .default(false),
    unit: text("unit").notNull().default("day"),
    active: boolean("active").notNull().default(true),
    rowversion: bigint("rowversion", { mode: "number" }).notNull().default(1),
    createdBy: uuid("created_by"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedBy: uuid("updated_by"),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    deletedBy: uuid("deleted_by"),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    purgedAt: timestamp("purged_at", { withTimezone: true }),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.id] }),
    unique("leave_types_tenant_id_code_normalized_key").on(
      t.tenantId,
      t.codeNormalized,
    ),
    check("leave_types_unit_check", sql`${t.unit} IN ('day', 'hour')`),
    check(
      "leave_types_color_check",
      sql`${t.color} IS NULL OR ${t.color} ~ '^#[0-9a-fA-F]{6}$'`,
    ),
    foreignKey({
      name: "leave_types_created_by_actor_fkey",
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "leave_types_updated_by_actor_fkey",
      columns: [t.tenantId, t.updatedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "leave_types_deleted_by_actor_fkey",
      columns: [t.tenantId, t.deletedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
  ],
);

/** leave.md §3 LeavePolicy — accrual + eligibility rules, effective-
 *  dated per §3.1 (the compensation_records versioning precedent):
 *  `[effective_from, effective_to)` windows for one type MUST NOT
 *  overlap — app-enforced under a per-type advisory lock (§14: no
 *  exclusion constraint this card); NULL `effective_to` = open-ended
 *  = the current policy. Grant posture: SELECT, INSERT +
 *  UPDATE(effective_to, rowversion) — criteria/rate fields on a LIVE window are
 *  immutable (a change is a new version); the narrow column grant is
 *  the succession write's window-close seam (§14). `accrualRate`
 *  stays NULL-able — a `none` policy legitimately has no per-tick
 *  amount; the CHECK binds it for the accruing frequencies.
 *  `carryoverCap` NULL = ZERO carryover (§3.4's explicit default,
 *  not "unlimited"); NULL `carryoverExpiryMonths` = the carry doesn't
 *  expire inside the period. `eligibility` is the §3.3 JSONB grammar —
 *  absent/empty object = everyone eligible. A history entity: the
 *  effective window IS its domain state — no `active`. */
export const leavePolicies = business.table(
  "leave_policies",
  {
    tenantId: uuid("tenant_id").notNull(),
    id: uuid("id").notNull().defaultRandom(),
    leaveTypeId: uuid("leave_type_id").notNull(),
    name: text("name").notNull(),
    accrualRate: numeric("accrual_rate", { precision: 10, scale: 2 }),
    accrualFrequency: text("accrual_frequency").notNull().default("none"),
    prorationRule: text("proration_rule").notNull().default("none"),
    carryoverCap: numeric("carryover_cap", { precision: 10, scale: 2 }),
    carryoverExpiryMonths: integer("carryover_expiry_months"),
    eligibility: jsonb("eligibility"),
    effectiveFrom: date("effective_from", { mode: "string" }).notNull(),
    effectiveTo: date("effective_to", { mode: "string" }),
    rowversion: bigint("rowversion", { mode: "number" }).notNull().default(1),
    createdBy: uuid("created_by"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedBy: uuid("updated_by"),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    deletedBy: uuid("deleted_by"),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    purgedAt: timestamp("purged_at", { withTimezone: true }),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.id] }),
    index("leave_policies_tenant_type_idx").on(t.tenantId, t.leaveTypeId),
    check(
      "leave_policies_accrual_frequency_check",
      sql`${t.accrualFrequency} IN ('none', 'monthly', 'yearly',
                                      'perPeriod')`,
    ),
    check(
      "leave_policies_proration_rule_check",
      sql`${t.prorationRule} IN ('none', 'daily', 'completed-months')`,
    ),
    check(
      "leave_policies_rate_check",
      sql`(${t.accrualFrequency} = 'none') = (${t.accrualRate} IS NULL)`,
    ),
    check(
      "leave_policies_carryover_expiry_check",
      sql`${t.carryoverExpiryMonths} IS NULL OR ${t.carryoverExpiryMonths} > 0`,
    ),
    check(
      "leave_policies_window_check",
      sql`${t.effectiveTo} IS NULL OR ${t.effectiveTo} > ${t.effectiveFrom}`,
    ),
    foreignKey({
      columns: [t.tenantId, t.leaveTypeId],
      foreignColumns: [leaveTypes.tenantId, leaveTypes.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "leave_policies_created_by_actor_fkey",
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "leave_policies_updated_by_actor_fkey",
      columns: [t.tenantId, t.updatedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "leave_policies_deleted_by_actor_fkey",
      columns: [t.tenantId, t.deletedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
  ],
);

// ── Workflow definition schema (workflow-reporting §2 — P5-T1) ──────
/** workflow-reporting §2.1 — the logical workflow. One definition per
 *  workflow `type` is structural; `keyNormalized` is forever-reserved
 *  across visibility states. `type`/`subjectType` are the exact
 *  code-owned subject-registry pair (`leaveRequest`/`leave.request` in
 *  the Phase-3 core), never tenant-invented text. Immutability of
 *  `key`/`type`/`subjectType` is lifecycle-service enforced; this card
 *  lands schema + typing only. The logical row carries no grammar
 *  payload, so `schemaVersion` lives on the version/content rows. */
export const workflowDefinitions = business.table(
  "workflow_definitions",
  {
    tenantId: uuid("tenant_id").notNull(),
    id: uuid("id").notNull().defaultRandom(),
    key: text("key").notNull(),
    keyNormalized: text("key_normalized").generatedAlwaysAs(
      (): SQL => sql`lower(btrim(${workflowDefinitions.key}))`,
    ),
    name: text("name").notNull(),
    description: text("description"),
    type: text("type").notNull(),
    subjectType: text("subject_type").notNull(),
    rowversion: bigint("rowversion", { mode: "number" }).notNull().default(1),
    createdBy: uuid("created_by"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedBy: uuid("updated_by"),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    deletedBy: uuid("deleted_by"),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    purgedAt: timestamp("purged_at", { withTimezone: true }),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.id] }),
    unique("workflow_definitions_tenant_key_normalized_key").on(
      t.tenantId,
      t.keyNormalized,
    ),
    unique("workflow_definitions_tenant_type_key").on(t.tenantId, t.type),
    check("workflow_definitions_key_check", sql`btrim(${t.key}) <> ''`),
    check(
      "workflow_definitions_type_subject_shape_check",
      sql`${t.type} ~ '^[a-z][a-z0-9-]*(\.[a-z][a-z0-9-]*)+$' AND ${t.subjectType} ~ '^[a-z][A-Za-z0-9]{0,63}$'`,
    ),
    foreignKey({
      name: "workflow_definitions_created_by_actor_fkey",
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "workflow_definitions_updated_by_actor_fkey",
      columns: [t.tenantId, t.updatedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "workflow_definitions_deleted_by_actor_fkey",
      columns: [t.tenantId, t.deletedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
  ],
);

/** workflow-reporting §2.2 — one immutable graph-version chain per
 *  logical definition. The partial uniques are the lifecycle machine's
 *  race resolution: at most one draft and at most one published version
 *  per definition (and therefore per key/type). */
export const workflowVersions = business.table(
  "workflow_versions",
  {
    tenantId: uuid("tenant_id").notNull(),
    id: uuid("id").notNull().defaultRandom(),
    workflowDefinitionId: uuid("workflow_definition_id").notNull(),
    version: integer("version").notNull(),
    schemaVersion: integer("schema_version").notNull(),
    status: text("status").notNull().default("draft"),
    publishedAt: timestamp("published_at", { withTimezone: true }),
    publishedBy: uuid("published_by"),
    idempotencyKey: text("idempotency_key"),
    idempotencyFingerprint: text("idempotency_fingerprint"),
    rowversion: bigint("rowversion", { mode: "number" }).notNull().default(1),
    createdBy: uuid("created_by"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedBy: uuid("updated_by"),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    deletedBy: uuid("deleted_by"),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    purgedAt: timestamp("purged_at", { withTimezone: true }),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.id] }),
    unique("workflow_versions_tenant_definition_version_key").on(
      t.tenantId,
      t.workflowDefinitionId,
      t.version,
    ),
    index("workflow_versions_tenant_definition_idx").on(
      t.tenantId,
      t.workflowDefinitionId,
    ),
    uniqueIndex("workflow_versions_one_draft_per_definition")
      .on(t.tenantId, t.workflowDefinitionId)
      .where(sql`${t.status} = 'draft'`),
    uniqueIndex("workflow_versions_one_published_per_definition")
      .on(t.tenantId, t.workflowDefinitionId)
      .where(sql`${t.status} = 'published'`),
    uniqueIndex("workflow_versions_tenant_idempotency_key")
      .on(t.tenantId, t.idempotencyKey)
      .where(isNotNull(t.idempotencyKey)),
    check("workflow_versions_version_check", sql`${t.version} > 0`),
    check(
      "workflow_versions_schema_version_check",
      sql`${t.schemaVersion} > 0`,
    ),
    check(
      "workflow_versions_status_check",
      sql`${t.status} IN ('draft', 'published', 'superseded')`,
    ),
    foreignKey({
      columns: [t.tenantId, t.workflowDefinitionId],
      foreignColumns: [workflowDefinitions.tenantId, workflowDefinitions.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "workflow_versions_created_by_actor_fkey",
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "workflow_versions_updated_by_actor_fkey",
      columns: [t.tenantId, t.updatedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "workflow_versions_deleted_by_actor_fkey",
      columns: [t.tenantId, t.deletedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "workflow_versions_published_by_actor_fkey",
      columns: [t.tenantId, t.publishedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
  ],
);

/** workflow-reporting §2.3/§4.1 — one node content row of exactly one
 *  workflow version. `key` is unique inside the version; `type` is the
 *  closed node vocabulary; `config` is declarative JSON only. The
 *  secondary `(tenant, version, id)` unique is transitions' same-version
 *  composite-FK target. */
export const workflowNodes = business.table(
  "workflow_nodes",
  {
    tenantId: uuid("tenant_id").notNull(),
    id: uuid("id").notNull().defaultRandom(),
    workflowVersionId: uuid("workflow_version_id").notNull(),
    key: text("key").notNull(),
    type: text("type").notNull(),
    config: jsonb("config").notNull().default({}),
    schemaVersion: integer("schema_version").notNull(),
    rowversion: bigint("rowversion", { mode: "number" }).notNull().default(1),
    createdBy: uuid("created_by"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedBy: uuid("updated_by"),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    deletedBy: uuid("deleted_by"),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    purgedAt: timestamp("purged_at", { withTimezone: true }),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.id] }),
    unique("workflow_nodes_tenant_version_key_key").on(
      t.tenantId,
      t.workflowVersionId,
      t.key,
    ),
    unique("workflow_nodes_tenant_version_id_key").on(
      t.tenantId,
      t.workflowVersionId,
      t.id,
    ),
    index("workflow_nodes_tenant_version_idx").on(
      t.tenantId,
      t.workflowVersionId,
    ),
    check("workflow_nodes_key_check", sql`btrim(${t.key}) <> ''`),
    check(
      "workflow_nodes_type_check",
      sql`${t.type} IN ('trigger', 'condition', 'approval', 'notification',
                            'update-field', 'create-task', 'reject', 'complete',
                            'timeout', 'escalate')`,
    ),
    check("workflow_nodes_schema_version_check", sql`${t.schemaVersion} > 0`),
    foreignKey({
      columns: [t.tenantId, t.workflowVersionId],
      foreignColumns: [workflowVersions.tenantId, workflowVersions.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "workflow_nodes_created_by_actor_fkey",
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "workflow_nodes_updated_by_actor_fkey",
      columns: [t.tenantId, t.updatedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "workflow_nodes_deleted_by_actor_fkey",
      columns: [t.tenantId, t.deletedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
  ],
);

/** workflow-reporting §2.3/§4.2 — one outcome edge inside exactly one
 *  workflow version. The `(fromNodeId,outcome)` unique blocks duplicate
 *  outcome fan-out; composite endpoint FKs make cross-version edges
 *  impossible. Endpoint FKs RESTRICT because transitions are owned by the
 *  version, not by either node. */
export const workflowTransitions = business.table(
  "workflow_transitions",
  {
    tenantId: uuid("tenant_id").notNull(),
    id: uuid("id").notNull().defaultRandom(),
    workflowVersionId: uuid("workflow_version_id").notNull(),
    fromNodeId: uuid("from_node_id").notNull(),
    toNodeId: uuid("to_node_id").notNull(),
    outcome: text("outcome").notNull(),
    schemaVersion: integer("schema_version").notNull(),
    rowversion: bigint("rowversion", { mode: "number" }).notNull().default(1),
    createdBy: uuid("created_by"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedBy: uuid("updated_by"),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    deletedBy: uuid("deleted_by"),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    purgedAt: timestamp("purged_at", { withTimezone: true }),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.id] }),
    unique("workflow_transitions_tenant_version_from_outcome_key").on(
      t.tenantId,
      t.workflowVersionId,
      t.fromNodeId,
      t.outcome,
    ),
    index("workflow_transitions_tenant_version_idx").on(
      t.tenantId,
      t.workflowVersionId,
    ),
    index("workflow_transitions_tenant_from_node_idx").on(
      t.tenantId,
      t.workflowVersionId,
      t.fromNodeId,
    ),
    index("workflow_transitions_tenant_to_node_idx").on(
      t.tenantId,
      t.workflowVersionId,
      t.toNodeId,
    ),
    check(
      "workflow_transitions_outcome_check",
      sql`${t.outcome} IN ('always', 'true', 'false', 'approved', 'rejected',
                               'timeout')`,
    ),
    check(
      "workflow_transitions_schema_version_check",
      sql`${t.schemaVersion} > 0`,
    ),
    foreignKey({
      columns: [t.tenantId, t.workflowVersionId],
      foreignColumns: [workflowVersions.tenantId, workflowVersions.id],
    }).onDelete("cascade"),
    foreignKey({
      columns: [t.tenantId, t.workflowVersionId, t.fromNodeId],
      foreignColumns: [
        workflowNodes.tenantId,
        workflowNodes.workflowVersionId,
        workflowNodes.id,
      ],
    }).onDelete("restrict"),
    foreignKey({
      columns: [t.tenantId, t.workflowVersionId, t.toNodeId],
      foreignColumns: [
        workflowNodes.tenantId,
        workflowNodes.workflowVersionId,
        workflowNodes.id,
      ],
    }).onDelete("restrict"),
    foreignKey({
      name: "workflow_transitions_created_by_actor_fkey",
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "workflow_transitions_updated_by_actor_fkey",
      columns: [t.tenantId, t.updatedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "workflow_transitions_deleted_by_actor_fkey",
      columns: [t.tenantId, t.deletedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
  ],
);

/** workflow-reporting §11.1 — the versioned report definition row. Canon
 *  names no logical parent entity, so `(tenant,keyNormalized,version)` is the
 *  revision chain directly. `dataSource` is an indexed column outside the
 *  declarative JSONB payload so registry-drift scans stay queryable; payload
 *  membership in the code-owned registry is application validation. */
export const reportDefinitions = business.table(
  "report_definitions",
  {
    tenantId: uuid("tenant_id").notNull(),
    id: uuid("id").notNull().defaultRandom(),
    key: text("key").notNull(),
    keyNormalized: text("key_normalized").generatedAlwaysAs(
      (): SQL => sql`lower(btrim(${reportDefinitions.key}))`,
    ),
    version: integer("version").notNull(),
    schemaVersion: integer("schema_version").notNull(),
    status: text("status").notNull().default("draft"),
    name: text("name").notNull(),
    description: text("description"),
    dataSource: text("data_source").notNull(),
    definition: jsonb("definition").notNull(),
    publishedAt: timestamp("published_at", { withTimezone: true }),
    publishedBy: uuid("published_by"),
    idempotencyKey: text("idempotency_key"),
    idempotencyFingerprint: text("idempotency_fingerprint"),
    rowversion: bigint("rowversion", { mode: "number" }).notNull().default(1),
    createdBy: uuid("created_by"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedBy: uuid("updated_by"),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    deletedBy: uuid("deleted_by"),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    purgedAt: timestamp("purged_at", { withTimezone: true }),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.id] }),
    unique("report_definitions_tenant_key_normalized_version_key").on(
      t.tenantId,
      t.keyNormalized,
      t.version,
    ),
    index("report_definitions_tenant_data_source_idx").on(
      t.tenantId,
      t.dataSource,
    ),
    uniqueIndex("report_definitions_tenant_idempotency_key")
      .on(t.tenantId, t.idempotencyKey)
      .where(isNotNull(t.idempotencyKey)),
    uniqueIndex("report_definitions_one_draft_per_key")
      .on(t.tenantId, t.key)
      .where(sql`${t.status} = 'draft'`),
    uniqueIndex("report_definitions_one_published_per_key")
      .on(t.tenantId, t.key)
      .where(sql`${t.status} = 'published'`),
    check(
      "report_definitions_key_check",
      sql`${t.key} ~ '^[a-z][a-z0-9-]{0,63}$'`,
    ),
    check("report_definitions_version_check", sql`${t.version} > 0`),
    check(
      "report_definitions_schema_version_check",
      sql`${t.schemaVersion} > 0`,
    ),
    check(
      "report_definitions_status_check",
      sql`${t.status} IN ('draft', 'published', 'superseded')`,
    ),
    check(
      "report_definitions_data_source_check",
      sql`${t.dataSource} ~ '^[a-z][a-z0-9-]{0,63}$'`,
    ),
    check("report_definitions_name_check", sql`btrim(${t.name}) <> ''`),
    foreignKey({
      name: "report_definitions_created_by_actor_fkey",
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "report_definitions_updated_by_actor_fkey",
      columns: [t.tenantId, t.updatedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "report_definitions_deleted_by_actor_fkey",
      columns: [t.tenantId, t.deletedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "report_definitions_published_by_actor_fkey",
      columns: [t.tenantId, t.publishedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
  ],
);

/** workflow-reporting §14.1 — the durable async CSV execution row.
 *  Interactive table queries mint no row; CSV needs inspection,
 *  idempotency, cancellation, and artifact linkage. The partial uniques are
 *  structural governor backstops: first-mint replay and one running export
 *  per tenant. `fileObjectId` RESTRICTs because artifact retirement clears
 *  this linkage before deleting the FileObject row/bytes; execution metadata
 *  itself is retained. */
export const reportExecutions = business.table(
  "report_executions",
  {
    tenantId: uuid("tenant_id").notNull(),
    id: uuid("id").notNull().defaultRandom(),
    reportDefinitionId: uuid("report_definition_id").notNull(),
    reportVersion: integer("report_version").notNull(),
    requestedBy: uuid("requested_by"),
    format: text("format").notNull().default("csv"),
    status: text("status").notNull().default("queued"),
    rowCount: bigint("row_count", { mode: "number" }),
    byteSize: bigint("byte_size", { mode: "number" }),
    fileObjectId: uuid("file_object_id"),
    errorCode: text("error_code"),
    errorMessage: text("error_message"),
    idempotencyKey: text("idempotency_key"),
    startedAt: timestamp("started_at", { withTimezone: true }),
    rowversion: bigint("rowversion", { mode: "number" }).notNull().default(1),
    createdBy: uuid("created_by"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedBy: uuid("updated_by"),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    deletedBy: uuid("deleted_by"),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    purgedAt: timestamp("purged_at", { withTimezone: true }),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.id] }),
    foreignKey({
      columns: [t.tenantId, t.reportDefinitionId],
      foreignColumns: [reportDefinitions.tenantId, reportDefinitions.id],
    }).onDelete("restrict"),
    foreignKey({
      columns: [t.tenantId, t.fileObjectId],
      foreignColumns: [fileObjects.tenantId, fileObjects.id],
    }).onDelete("restrict"),
    uniqueIndex("report_executions_tenant_idempotency_key")
      .on(t.tenantId, t.idempotencyKey)
      .where(isNotNull(t.idempotencyKey)),
    uniqueIndex("report_executions_one_running_per_tenant")
      .on(t.tenantId)
      .where(sql`${t.status} = 'running'`),
    index("report_executions_tenant_status_fifo_idx").on(
      t.tenantId,
      t.status,
      t.createdAt,
      t.id,
    ),
    index("report_executions_tenant_file_object_idx").on(
      t.tenantId,
      t.fileObjectId,
    ),
    index("report_executions_artifact_expiry_idx")
      .on(t.tenantId, t.completedAt)
      .where(isNotNull(t.fileObjectId)),
    check(
      "report_executions_report_version_check",
      sql`${t.reportVersion} > 0`,
    ),
    check("report_executions_format_check", sql`${t.format} IN ('csv')`),
    check(
      "report_executions_status_check",
      sql`${t.status} IN ('queued', 'running', 'completed', 'failed', 'cancelled')`,
    ),
    check(
      "report_executions_row_count_check",
      sql`${t.rowCount} IS NULL OR ${t.rowCount} >= 0`,
    ),
    check(
      "report_executions_byte_size_check",
      sql`${t.byteSize} IS NULL OR ${t.byteSize} >= 0`,
    ),
    foreignKey({
      name: "report_executions_created_by_actor_fkey",
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "report_executions_updated_by_actor_fkey",
      columns: [t.tenantId, t.updatedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "report_executions_deleted_by_actor_fkey",
      columns: [t.tenantId, t.deletedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "report_executions_requested_by_actor_fkey",
      columns: [t.tenantId, t.requestedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
  ],
);

/** leave.md §7.1 WorkflowInstance — the minimal approval core: one
 *  live approval process per subject (the partial unique `WHERE
 *  status='pending'` — §7.1's one-live-process rule). `type` is an
 *  OPEN registry vocabulary ('leave.request' now;
 *  'attendance.correction'/'employee.profile-patch' land later — no
 *  CHECK: a new type is a code change, not a contract migration).
 *  `subjectType`/`subjectId` bind BY VALUE — polymorphic, no FK
 *  (§14; the IdentityStub.userId precedent — `03` §12's exception
 *  class is for independently-owned history only). Same row shape
 *  later binds AttendanceCorrection/Termination/expenses.
 *  workflow-reporting §6.2 expands the row additively: pinned
 *  definition/version/node value refs (FK tightening waits for the
 *  convergence window) plus bounded execution context. `requestedBy`
 *  is a value ref → users (NULL = system). Status derives from the
 *  task set; `completed` is additive terminal vocabulary. */
export const workflowInstances = business.table(
  "workflow_instances",
  {
    tenantId: uuid("tenant_id").notNull(),
    id: uuid("id").notNull().defaultRandom(),
    type: text("type").notNull(),
    workflowDefinitionId: uuid("workflow_definition_id"),
    // value ref — FK tightening waits for convergence
    workflowVersionId: uuid("workflow_version_id"),
    // additive value ref — pinned at mint
    subjectType: text("subject_type").notNull(),
    subjectId: uuid("subject_id").notNull(),
    // polymorphic value ref — NO FK
    requestedBy: uuid("requested_by"),
    // value ref → users; NULL = system
    status: text("status").notNull().default("pending"),
    currentNodeId: uuid("current_node_id"),
    // additive value ref; NULL after terminal
    context: jsonb("context").notNull().default({}),
    rowversion: bigint("rowversion", { mode: "number" }).notNull().default(1),
    createdBy: uuid("created_by"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedBy: uuid("updated_by"),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    deletedBy: uuid("deleted_by"),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    purgedAt: timestamp("purged_at", { withTimezone: true }),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.id] }),
    index("workflow_instances_tenant_subject_idx").on(
      t.tenantId,
      t.subjectType,
      t.subjectId,
    ),
    index("workflow_instances_tenant_version_idx").on(
      t.tenantId,
      t.workflowVersionId,
    ),
    uniqueIndex("workflow_instances_one_pending_per_subject_key")
      .on(t.tenantId, t.subjectType, t.subjectId)
      .where(sql`${t.status} = 'pending'`),
    check(
      "workflow_instances_status_check",
      sql`${t.status} IN ('pending', 'approved', 'rejected', 'completed',
                              'cancelled')`,
    ),
    check(
      "workflow_instances_completed_check",
      sql`(${t.status} = 'pending') = (${t.completedAt} IS NULL)`,
    ),
    check(
      "workflow_instances_context_size_check",
      sql`octet_length(${t.context}::text) <= 32768`,
    ),
    foreignKey({
      name: "workflow_instances_created_by_actor_fkey",
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "workflow_instances_updated_by_actor_fkey",
      columns: [t.tenantId, t.updatedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "workflow_instances_deleted_by_actor_fkey",
      columns: [t.tenantId, t.deletedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "workflow_instances_requested_by_actor_fkey",
      columns: [t.tenantId, t.requestedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
  ],
);

/** leave.md §7.1 WorkflowTask — the minted approval step. Phase 3
 *  mints exactly one per instance (`sequence=1, kind='approval'` —
 *  §7.2); the shape carries the ordering for the Phase-5 chains.
 *  `kind` is an open vocabulary (Phase-5 adds update-field/create-
 *  task/notification node kinds — no CHECK). `assigneeEmployeeId` is a
 *  VALUE ref → employees, deliberately NOT an FK: §14's posture table
 *  doesn't enumerate it, and a dangling assignee resolves to no live
 *  employee — the §7.3 parked state that NULL already models. Erasure
 *  releases it via `subjectRelease` (a manager's erasure parks their
 *  pending work rather than deleting the requester's approval
 *  history). `decidedBy` records the REAL deciding user (delegate
 *  decisions keep the actual actor — §7.3). `comment` is REQUIRED on
 *  reject (§7.3 — the CHECK binds the decided-state invariant).
 *  `decision_idempotency_key` is the F-LEAVE-3 replay seam (the
 *  employee_documents idempotency precedent — a replayed decision returns
 *  the recorded outcome). */
export const workflowTasks = business.table(
  "workflow_tasks",
  {
    tenantId: uuid("tenant_id").notNull(),
    id: uuid("id").notNull().defaultRandom(),
    workflowInstanceId: uuid("workflow_instance_id").notNull(),
    workflowNodeId: uuid("workflow_node_id"),
    // additive value ref — pinned graph node
    sequence: integer("sequence").notNull(),
    kind: text("kind").notNull(),
    title: text("title"),
    // create-task human work
    instructions: text("instructions"),
    assigneeEmployeeId: uuid("assignee_employee_id"),
    // value ref → employees; NULL = parked (§7.3)
    status: text("status").notNull().default("pending"),
    dueAt: timestamp("due_at", { withTimezone: true }),
    reminderDueAt: timestamp("reminder_due_at", { withTimezone: true }),
    timeoutDueAt: timestamp("timeout_due_at", { withTimezone: true }),
    remindedAt: timestamp("reminded_at", { withTimezone: true }),
    timedOutAt: timestamp("timed_out_at", { withTimezone: true }),
    escalatedAt: timestamp("escalated_at", { withTimezone: true }),
    escalationTarget: text("escalation_target"),
    escalatedToEmployeeId: uuid("escalated_to_employee_id"),
    // value ref → employees
    decidedBy: uuid("decided_by"),
    // value ref → users — the real actor
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    comment: text("comment"),
    completedBy: uuid("completed_by"),
    decisionIdempotencyKey: text("decision_idempotency_key"),
    rowversion: bigint("rowversion", { mode: "number" }).notNull().default(1),
    createdBy: uuid("created_by"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedBy: uuid("updated_by"),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    deletedBy: uuid("deleted_by"),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    // value ref → users; NULL = system
    completedAt: timestamp("completed_at", { withTimezone: true }),
    purgedAt: timestamp("purged_at", { withTimezone: true }),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.id] }),
    index("workflow_tasks_tenant_instance_idx").on(
      t.tenantId,
      t.workflowInstanceId,
    ),
    index("workflow_tasks_tenant_assignee_idx").on(
      t.tenantId,
      t.assigneeEmployeeId,
    ),
    index("workflow_tasks_tenant_node_idx").on(t.tenantId, t.workflowNodeId),
    index("workflow_tasks_tenant_reminder_due_idx")
      .on(t.tenantId, t.reminderDueAt)
      .where(sql`${t.status} = 'pending' AND ${t.reminderDueAt} IS NOT NULL`),
    index("workflow_tasks_tenant_timeout_due_idx")
      .on(t.tenantId, t.timeoutDueAt)
      .where(sql`${t.status} = 'pending' AND ${t.timeoutDueAt} IS NOT NULL`),
    unique("workflow_tasks_tenant_instance_sequence_key").on(
      t.tenantId,
      t.workflowInstanceId,
      t.sequence,
    ),
    uniqueIndex("workflow_tasks_tenant_decision_idempotency_key")
      .on(t.tenantId, t.decisionIdempotencyKey)
      .where(isNotNull(t.decisionIdempotencyKey)),
    check(
      "workflow_tasks_status_check",
      sql`${t.status} IN ('pending', 'approved', 'rejected', 'completed',
                              'skipped', 'cancelled')`,
    ),
    check("workflow_tasks_sequence_check", sql`${t.sequence} > 0`),
    check(
      "workflow_tasks_decided_check",
      sql`${t.status} NOT IN ('approved', 'rejected') OR ${t.decidedAt} IS NOT NULL`,
    ),
    check(
      "workflow_tasks_reject_comment_check",
      sql`${t.status} <> 'rejected' OR ${t.comment} IS NOT NULL`,
    ),
    check(
      "workflow_tasks_completed_check",
      sql`(${t.status} = 'completed') = (${t.completedAt} IS NOT NULL)`,
    ),
    check(
      "workflow_tasks_escalation_target_check",
      sql`${t.escalationTarget} IS NULL OR ${t.escalationTarget} IN ('next-approver', 'delegation')`,
    ),
    foreignKey({
      columns: [t.tenantId, t.workflowInstanceId],
      foreignColumns: [workflowInstances.tenantId, workflowInstances.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "workflow_tasks_created_by_actor_fkey",
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "workflow_tasks_updated_by_actor_fkey",
      columns: [t.tenantId, t.updatedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "workflow_tasks_deleted_by_actor_fkey",
      columns: [t.tenantId, t.deletedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "workflow_tasks_decided_by_actor_fkey",
      columns: [t.tenantId, t.decidedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "workflow_tasks_completed_by_actor_fkey",
      columns: [t.tenantId, t.completedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
  ],
);

/** leave.md §6.1 LeaveEntitlement — the posted grant ledger: accrual
 *  slices, front-loads, carry-ins, manual admin grants. APPEND-ONLY
 *  (`SELECT, INSERT` — §14; the comp/LifecycleEvent precedent): a
 *  wrong posting is corrected by a LeaveAdjustment, never edited —
 *  so no `updated_at` (the row never moves under a runtime grant;
 *  the §10 visibility markers are owner-tier writes). `period` is the
 *  leave-year's start business-date (§4.1 — `leave.yearStart` MM-DD,
 *  default '01-01'). `sourcePolicyId` names the authoring policy
 *  (NULL = manual post; RESTRICT — a policy is never hard-deleted
 *  under posted rows). `carriedOver` marks the carry-in component of
 *  `amount` (NULL = not carry — the §4.5 expiry sweep's Σ source). */
export const leaveEntitlements = business.table(
  "leave_entitlements",
  {
    tenantId: uuid("tenant_id").notNull(),
    id: uuid("id").notNull().defaultRandom(),
    employeeId: uuid("employee_id").notNull(),
    leaveTypeId: uuid("leave_type_id").notNull(),
    period: date("period", { mode: "string" }).notNull(),
    amount: numeric("amount", { precision: 10, scale: 2 }).notNull(),
    carriedOver: numeric("carried_over", { precision: 10, scale: 2 }),
    sourcePolicyId: uuid("source_policy_id"),
    idempotencyKey: text("idempotency_key"),
    rowversion: bigint("rowversion", { mode: "number" }).notNull().default(1),
    createdBy: uuid("created_by"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedBy: uuid("updated_by"),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    deletedBy: uuid("deleted_by"),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    purgedAt: timestamp("purged_at", { withTimezone: true }),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.id] }),
    index("leave_entitlements_tenant_employee_idx").on(
      t.tenantId,
      t.employeeId,
    ),
    index("leave_entitlements_tenant_type_period_idx").on(
      t.tenantId,
      t.leaveTypeId,
      t.period,
    ),
    uniqueIndex("leave_entitlements_tenant_idempotency_key")
      .on(t.tenantId, t.idempotencyKey)
      .where(sql`${t.idempotencyKey} is not null`),
    check("leave_entitlements_amount_check", sql`${t.amount} > 0`),
    check(
      "leave_entitlements_carried_over_check",
      sql`${t.carriedOver} IS NULL OR (${t.carriedOver} >= 0 AND
               ${t.carriedOver} <= ${t.amount})`,
    ),
    foreignKey({
      columns: [t.tenantId, t.employeeId],
      foreignColumns: [employees.tenantId, employees.id],
    }).onDelete("cascade"),
    foreignKey({
      columns: [t.tenantId, t.leaveTypeId],
      foreignColumns: [leaveTypes.tenantId, leaveTypes.id],
    }).onDelete("restrict"),
    foreignKey({
      columns: [t.tenantId, t.sourcePolicyId],
      foreignColumns: [leavePolicies.tenantId, leavePolicies.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "leave_entitlements_created_by_actor_fkey",
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "leave_entitlements_updated_by_actor_fkey",
      columns: [t.tenantId, t.updatedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "leave_entitlements_deleted_by_actor_fkey",
      columns: [t.tenantId, t.deletedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
  ],
);

/** leave.md §6.1/§6.2 LeaveBalance — the materialized read model: one
 *  row per `(tenant_id, employeeId, leaveTypeId, period)` (the unique),
 *  created lazily by the first touching write (entitlement,
 *  adjustment, or request submit). Columns move ONLY through the
 *  §6.3 write discipline — `SELECT … FOR UPDATE` inside the write tx,
 *  every mutation re-asserting its column's Σ-source; the row is a
 *  projection, never an input (`available` is derived per §6.2 —
 *  never stored). */
export const leaveBalances = business.table(
  "leave_balances",
  {
    tenantId: uuid("tenant_id").notNull(),
    id: uuid("id").notNull().defaultRandom(),
    employeeId: uuid("employee_id").notNull(),
    leaveTypeId: uuid("leave_type_id").notNull(),
    period: date("period", { mode: "string" }).notNull(),
    entitled: numeric("entitled", { precision: 10, scale: 2 })
      .notNull()
      .default("0"),
    taken: numeric("taken", { precision: 10, scale: 2 }).notNull().default("0"),
    pending: numeric("pending", { precision: 10, scale: 2 })
      .notNull()
      .default("0"),
    adjusted: numeric("adjusted", { precision: 10, scale: 2 })
      .notNull()
      .default("0"),
    rowversion: bigint("rowversion", { mode: "number" }).notNull().default(1),
    createdBy: uuid("created_by"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedBy: uuid("updated_by"),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    deletedBy: uuid("deleted_by"),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    purgedAt: timestamp("purged_at", { withTimezone: true }),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.id] }),
    unique("leave_balances_tenant_employee_type_period_key").on(
      t.tenantId,
      t.employeeId,
      t.leaveTypeId,
      t.period,
    ),
    check("leave_balances_entitled_check", sql`${t.entitled} >= 0`),
    check("leave_balances_taken_check", sql`${t.taken} >= 0`),
    check("leave_balances_pending_check", sql`${t.pending} >= 0`),
    foreignKey({
      columns: [t.tenantId, t.employeeId],
      foreignColumns: [employees.tenantId, employees.id],
    }).onDelete("cascade"),
    foreignKey({
      columns: [t.tenantId, t.leaveTypeId],
      foreignColumns: [leaveTypes.tenantId, leaveTypes.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "leave_balances_created_by_actor_fkey",
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "leave_balances_updated_by_actor_fkey",
      columns: [t.tenantId, t.updatedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "leave_balances_deleted_by_actor_fkey",
      columns: [t.tenantId, t.deletedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
  ],
);

/** leave.md §6.1/§8.1 LeaveRequest — the domain entity (`status` IS
 *  the domain state — `active` deliberately absent per §14). `unit`
 *  is the type's denormalized mirror (§2.2 — MUST equal the type's
 *  unit at write). `amount` is the F-LEAVE-2 materialized charge:
 *  computed while `draft`, frozen at `submitted` — the charge basis
 *  never re-derives under a schedule/calendar edit (the frozen amount
 *  IS what `pending`/`taken` move). Shape CHECKs encode §5.1: a day
 *  request may halve the edge days and carries NULL `hours`; an hour
 *  request is single-date with `hours` set and halves NULL.
 *  `workflowInstanceId` binds the approval — NULL while `draft`,
 *  composite RESTRICT (the `03` §12 exception class — same-schema,
 *  independently-owned history). `attachmentFileObjectId` RESTRICT
 *  (the existence-check precedent — §11). `decidedBy`/`decidedAt`
 *  are the decision stamp (value ref → users). `idempotency_key` is
 *  the F-LEAVE-3 replay seam — partial unique, same-key replay
 *  returns the first mint (the employee_documents idempotency precedent). */
export const leaveRequests = business.table(
  "leave_requests",
  {
    tenantId: uuid("tenant_id").notNull(),
    id: uuid("id").notNull().defaultRandom(),
    employeeId: uuid("employee_id").notNull(),
    leaveTypeId: uuid("leave_type_id").notNull(),
    startDate: date("start_date", { mode: "string" }).notNull(),
    endDate: date("end_date", { mode: "string" }).notNull(),
    startHalf: boolean("start_half"),
    endHalf: boolean("end_half"),
    unit: text("unit").notNull().default("day"),
    hours: numeric("hours", { precision: 10, scale: 2 }),
    amount: numeric("amount", { precision: 10, scale: 2 }),
    reason: text("reason"),
    // required non-empty AT SUBMIT — app gate; NULL legal on drafts
    attachmentFileObjectId: uuid("attachment_file_object_id"),
    status: text("status").notNull().default("draft"),
    workflowInstanceId: uuid("workflow_instance_id"),
    decidedBy: uuid("decided_by"),
    // value ref → users
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    idempotencyKey: text("idempotency_key"),
    rowversion: bigint("rowversion", { mode: "number" }).notNull().default(1),
    createdBy: uuid("created_by"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedBy: uuid("updated_by"),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    deletedBy: uuid("deleted_by"),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    purgedAt: timestamp("purged_at", { withTimezone: true }),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.id] }),
    index("leave_requests_tenant_employee_idx").on(t.tenantId, t.employeeId),
    index("leave_requests_tenant_type_idx").on(t.tenantId, t.leaveTypeId),
    index("leave_requests_tenant_workflow_instance_idx").on(
      t.tenantId,
      t.workflowInstanceId,
    ),
    uniqueIndex("leave_requests_tenant_idempotency_key")
      .on(t.tenantId, t.idempotencyKey)
      .where(isNotNull(t.idempotencyKey)),
    check(
      "leave_requests_status_check",
      sql`${t.status} IN ('draft', 'submitted', 'approved', 'rejected',
                              'cancelled')`,
    ),
    check("leave_requests_unit_check", sql`${t.unit} IN ('day', 'hour')`),
    check("leave_requests_window_check", sql`${t.endDate} >= ${t.startDate}`),
    check(
      "leave_requests_shape_check",
      sql`(${t.unit} = 'day' AND ${t.hours} IS NULL)
              OR (${t.unit} = 'hour' AND ${t.hours} IS NOT NULL
                  AND ${t.hours} > 0 AND ${t.startDate} = ${t.endDate}
                  AND ${t.startHalf} IS NULL AND ${t.endHalf} IS NULL)`,
    ),
    check(
      "leave_requests_amount_check",
      sql`${t.amount} IS NULL OR ${t.amount} >= 0`,
    ),
    foreignKey({
      columns: [t.tenantId, t.employeeId],
      foreignColumns: [employees.tenantId, employees.id],
    }).onDelete("cascade"),
    foreignKey({
      columns: [t.tenantId, t.leaveTypeId],
      foreignColumns: [leaveTypes.tenantId, leaveTypes.id],
    }).onDelete("restrict"),
    foreignKey({
      columns: [t.tenantId, t.attachmentFileObjectId],
      foreignColumns: [fileObjects.tenantId, fileObjects.id],
    }).onDelete("restrict"),
    foreignKey({
      columns: [t.tenantId, t.workflowInstanceId],
      foreignColumns: [workflowInstances.tenantId, workflowInstances.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "leave_requests_created_by_actor_fkey",
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "leave_requests_updated_by_actor_fkey",
      columns: [t.tenantId, t.updatedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "leave_requests_deleted_by_actor_fkey",
      columns: [t.tenantId, t.deletedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "leave_requests_decided_by_actor_fkey",
      columns: [t.tenantId, t.decidedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
  ],
);

/** leave.md §6.1 LeaveAdjustment — the correction ledger: manual
 *  adjustments + the carryover-expiry sweep's `−expired` rows.
 *  APPEND-ONLY (`SELECT, INSERT` — §14). `amount` is signed non-zero
 *  (the CHECK); `reason` is required free text (vocabulary convention
 *  `manual | correction | carryover-expiry` — recorded, not a DB
 *  enum); `actorId` = the posting user, NULL for system sweeps. */
export const leaveAdjustments = business.table(
  "leave_adjustments",
  {
    tenantId: uuid("tenant_id").notNull(),
    id: uuid("id").notNull().defaultRandom(),
    employeeId: uuid("employee_id").notNull(),
    leaveTypeId: uuid("leave_type_id").notNull(),
    period: date("period", { mode: "string" }).notNull(),
    amount: numeric("amount", { precision: 10, scale: 2 }).notNull(),
    reason: text("reason").notNull(),
    actorId: uuid("actor_id"),
    // value ref → users; NULL = system sweep
    idempotencyKey: text("idempotency_key"),
    rowversion: bigint("rowversion", { mode: "number" }).notNull().default(1),
    createdBy: uuid("created_by"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedBy: uuid("updated_by"),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    deletedBy: uuid("deleted_by"),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    purgedAt: timestamp("purged_at", { withTimezone: true }),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.id] }),
    index("leave_adjustments_tenant_employee_idx").on(t.tenantId, t.employeeId),
    index("leave_adjustments_tenant_type_period_idx").on(
      t.tenantId,
      t.leaveTypeId,
      t.period,
    ),
    uniqueIndex("leave_adjustments_tenant_idempotency_key")
      .on(t.tenantId, t.idempotencyKey)
      .where(sql`${t.idempotencyKey} is not null`),
    check("leave_adjustments_amount_check", sql`${t.amount} <> 0`),
    check("leave_adjustments_reason_check", sql`btrim(${t.reason}) <> ''`),
    foreignKey({
      columns: [t.tenantId, t.employeeId],
      foreignColumns: [employees.tenantId, employees.id],
    }).onDelete("cascade"),
    foreignKey({
      columns: [t.tenantId, t.leaveTypeId],
      foreignColumns: [leaveTypes.tenantId, leaveTypes.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "leave_adjustments_created_by_actor_fkey",
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "leave_adjustments_updated_by_actor_fkey",
      columns: [t.tenantId, t.updatedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "leave_adjustments_deleted_by_actor_fkey",
      columns: [t.tenantId, t.deletedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "leave_adjustments_actor_id_actor_fkey",
      columns: [t.tenantId, t.actorId],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
  ],
);

// ── Notifications (`03` §8 — leave.md §12.2's in-app channel) ───────

/** `03` §8 Notification — one row per recipient per event; `type` is
 *  the outbox event type (open vocabulary — `leave.requested`,
 *  `document.expiring`, … — no CHECK), `channel` the canon trio
 *  (`inapp` lands Phase 3; `email`/`push` ride `06` §5's provider seam
 *  when they land — the column already models them). `payload`
 *  carries the render inputs (event refs by value). `readAt` is the
 *  read-state; `deliveryStatus` the provider-class state — NULL legal
 *  (in-app rows have no delivery pipeline). `userId` CASCADE — a
 *  notification is valueless without its recipient (the sessions
 *  precedent). */
export const notifications = business.table(
  "notifications",
  {
    tenantId: uuid("tenant_id").notNull(),
    id: uuid("id").notNull().defaultRandom(),
    userId: uuid("user_id").notNull(),
    type: text("type").notNull(),
    channel: text("channel").notNull(),
    payload: jsonb("payload").notNull(),
    readAt: timestamp("read_at", { withTimezone: true }),
    deliveryStatus: text("delivery_status"),
    rowversion: bigint("rowversion", { mode: "number" }).notNull().default(1),
    createdBy: uuid("created_by"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedBy: uuid("updated_by"),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    deletedBy: uuid("deleted_by"),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    purgedAt: timestamp("purged_at", { withTimezone: true }),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.id] }),
    index("notifications_tenant_user_idx").on(t.tenantId, t.userId),
    index("notifications_tenant_user_unread_idx")
      .on(t.tenantId, t.userId)
      .where(isNull(t.readAt)),
    check(
      "notifications_channel_check",
      sql`${t.channel} IN ('inapp', 'email', 'push')`,
    ),
    foreignKey({
      columns: [t.tenantId, t.userId],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "notifications_created_by_actor_fkey",
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "notifications_updated_by_actor_fkey",
      columns: [t.tenantId, t.updatedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "notifications_deleted_by_actor_fkey",
      columns: [t.tenantId, t.deletedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
  ],
);

/** `03` §8 NotificationPreference — the per-user category×channel
 *  suppression matrix. `category` is an open vocabulary
 *  (`approval | leave | security | announcement | documents | …` —
 *  §12.2's list is deliberately extensible; `security` stays
 *  unsuppressible, app-enforced). The (user, category, channel)
 *  unique keeps the matrix a single row per cell. */
export const notificationPreferences = business.table(
  "notification_preferences",
  {
    tenantId: uuid("tenant_id").notNull(),
    id: uuid("id").notNull().defaultRandom(),
    userId: uuid("user_id").notNull(),
    category: text("category").notNull(),
    channel: text("channel").notNull(),
    enabled: boolean("enabled").notNull().default(true),
    rowversion: bigint("rowversion", { mode: "number" }).notNull().default(1),
    createdBy: uuid("created_by"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedBy: uuid("updated_by"),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    deletedBy: uuid("deleted_by"),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    purgedAt: timestamp("purged_at", { withTimezone: true }),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.id] }),
    index("notification_preferences_tenant_user_idx").on(t.tenantId, t.userId),
    unique("notification_preferences_tenant_user_category_channel_key").on(
      t.tenantId,
      t.userId,
      t.category,
      t.channel,
    ),
    check(
      "notification_preferences_channel_check",
      sql`${t.channel} IN ('inapp', 'email', 'push')`,
    ),
    foreignKey({
      columns: [t.tenantId, t.userId],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "notification_preferences_created_by_actor_fkey",
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "notification_preferences_updated_by_actor_fkey",
      columns: [t.tenantId, t.updatedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "notification_preferences_deleted_by_actor_fkey",
      columns: [t.tenantId, t.deletedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
  ],
);

/** `03` §8 NotificationTemplate — tenant-editable notification copy
 *  per channel + locale (`locale` mandatory — `02` §8's i18n
 *  foundation). `key` = the outbox event type name (§12.2 —
 *  `leave.approved`, `invite.sent`, …); `subject` is email-channel
 *  only. UNIQUE `(tenant_id, key, channel, locale)` (canon). Runtime
 *  table, not studio config — templates are tenant-edited data with
 *  per-channel rendering. No `active` column: §14's posture reserves
 *  the flag for `leave_types` (the module's sole reference entity) —
 *  the `03` §8 canon `active` is superseded by that ruling, the
 *  disable path is §10's archive (`deleted_at`). */
export const notificationTemplates = business.table(
  "notification_templates",
  {
    tenantId: uuid("tenant_id").notNull(),
    id: uuid("id").notNull().defaultRandom(),
    key: text("key").notNull(),
    channel: text("channel").notNull(),
    locale: text("locale").notNull(),
    subject: text("subject"),
    body: text("body").notNull(),
    rowversion: bigint("rowversion", { mode: "number" }).notNull().default(1),
    createdBy: uuid("created_by"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedBy: uuid("updated_by"),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    deletedBy: uuid("deleted_by"),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    purgedAt: timestamp("purged_at", { withTimezone: true }),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.id] }),
    unique("notification_templates_tenant_key_channel_locale_key").on(
      t.tenantId,
      t.key,
      t.channel,
      t.locale,
    ),
    check(
      "notification_templates_channel_check",
      sql`${t.channel} IN ('inapp', 'email', 'push')`,
    ),
    foreignKey({
      name: "notification_templates_created_by_actor_fkey",
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "notification_templates_updated_by_actor_fkey",
      columns: [t.tenantId, t.updatedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "notification_templates_deleted_by_actor_fkey",
      columns: [t.tenantId, t.deletedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
  ],
);

// ── Consistency findings (leave.md §6.4 + employee-core §11 P3-T6; config-engine §14 P4-T10) ─

/** §6.4/§11 ConsistencyFinding — the `consistency.check` consumer's
 *  queryable findings surface (P3-T6's recorded S3 shape). Each failed
 *  assertion lands here keyed by `fingerprint` — a deterministic
 *  kind+subjects digest — so re-runs REFRESH the same row (detail +
 *  `lastSeenAt` update, `resolvedAt` clears) instead of duplicating;
 *  the end-of-scan sweep resolves every open finding the fresh run no
 *  longer reproduces ("fixed" is derived, never asserted — the
 *  sweeps-fix/checker-reports split: this table is the checker's
 *  journal). `severity` partitions §11's warning-grade
 *  (`hoursPerWeek ≈ Σ weeklyPattern`) from drift-grade and config-engine
 *  §14's error-grade integrity classes (S1/S3/S7) — warnings surface here
 *  without throwing the job; drift/error rows fail the consumer. No
 *  `deleted_at`: an open
 *  `resolved_at IS NULL` IS the live set; resolved rows stay for the
 *  audit trail. `fingerprint` carries the dedupe contract — writers
 *  MUST keep it deterministic across runs. */
export const consistencyFindings = business.table(
  "consistency_findings",
  {
    tenantId: uuid("tenant_id").notNull(),
    id: uuid("id").notNull().defaultRandom(),
    kind: text("kind").notNull(),
    severity: text("severity").notNull(),
    fingerprint: text("fingerprint").notNull(),
    detail: jsonb("detail").notNull(),
    /** The employee the finding is about — a VALUE ref like the
     *  workflow `subjectId` precedent (no FK): the erasure manifest's
     *  `column`-kind subject rule deletes the row through it. NULL
     *  on org-level findings. */
    subjectEmployeeId: uuid("subject_employee_id"),
    firstSeenAt: timestamp("first_seen_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    rowversion: bigint("rowversion", { mode: "number" }).notNull().default(1),
    createdBy: uuid("created_by"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedBy: uuid("updated_by"),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    deletedBy: uuid("deleted_by"),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.id] }),
    unique("consistency_findings_tenant_fingerprint_key").on(
      t.tenantId,
      t.fingerprint,
    ),
    index("consistency_findings_tenant_status_idx").on(
      t.tenantId,
      t.resolvedAt,
    ),
    index("consistency_findings_tenant_subject_idx").on(
      t.tenantId,
      t.subjectEmployeeId,
    ),
    check(
      "consistency_findings_severity_check",
      sql`${t.severity} IN ('drift', 'warning', 'error')`,
    ),
    foreignKey({
      name: "consistency_findings_created_by_actor_fkey",
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "consistency_findings_updated_by_actor_fkey",
      columns: [t.tenantId, t.updatedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "consistency_findings_deleted_by_actor_fkey",
      columns: [t.tenantId, t.deletedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
  ],
);

// ── Studio config definitions (config-engine §2/§15 — P4-T1) ─────────
/** config-engine §2.2 — the config ATOM: one row per tenant-authored
 *  custom field. `active` + the §10 visibility layer, NO composite
 *  draft/publish machine. `key` is the value store's JSONB key and a
 *  frozen axis with `target`; `type`/`fieldGroup` freeze once referenced
 *  (service-enforced per §3.2). `keyNormalized` reserves the key forever
 *  across visibility states — the unique is deliberately NOT partial.
 *  `config` carries the §3.1 type grammar + the §9.2 access axes as
 *  write-validated data, never executable content. */
export const customFieldDefinitions = business.table(
  "custom_field_definitions",
  {
    tenantId: uuid("tenant_id").notNull(),
    id: uuid("id").notNull().defaultRandom(),
    key: text("key").notNull(),
    keyNormalized: text("key_normalized").generatedAlwaysAs(
      (): SQL => sql`lower(btrim(${customFieldDefinitions.key}))`,
    ),
    target: text("target").notNull(),
    type: text("type").notNull(),
    label: text("label").notNull(),
    helpText: text("help_text"),
    fieldGroup: text("field_group"),
    config: jsonb("config").notNull().default({}),
    idempotencyKey: text("idempotency_key"),
    idempotencyFingerprint: text("idempotency_fingerprint"),
    active: boolean("active").notNull().default(true),
    schemaVersion: integer("schema_version").notNull(),
    rowversion: bigint("rowversion", { mode: "number" }).notNull().default(1),
    createdBy: uuid("created_by"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedBy: uuid("updated_by"),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    deletedBy: uuid("deleted_by"),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    purgedAt: timestamp("purged_at", { withTimezone: true }),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.id] }),
    unique("custom_field_definitions_tenant_target_key_normalized_key").on(
      t.tenantId,
      t.target,
      t.keyNormalized,
    ),
    uniqueIndex("custom_field_definitions_tenant_idempotency_key")
      .on(t.tenantId, t.idempotencyKey)
      .where(isNotNull(t.idempotencyKey)),
    check(
      "custom_field_definitions_key_check",
      sql`${t.key} ~ '^[a-z][a-z0-9_]{0,63}$'`,
    ),
    check(
      "custom_field_definitions_type_check",
      sql`${t.type} IN ('text', 'textarea', 'number', 'currency', 'date', 'date-time', 'boolean', 'email', 'phone', 'url', 'select', 'multi-select', 'radio', 'file', 'image', 'employee-ref', 'department-ref', 'location-ref')`,
    ),
    check(
      "custom_field_definitions_field_group_check",
      sql`${t.fieldGroup} IS NULL OR ${t.fieldGroup} IN ('compensation', 'financial', 'identity', 'documents', 'notes')`,
    ),
    check(
      "custom_field_definitions_schema_version_check",
      sql`${t.schemaVersion} > 0`,
    ),
    foreignKey({
      name: "custom_field_definitions_created_by_actor_fkey",
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "custom_field_definitions_updated_by_actor_fkey",
      columns: [t.tenantId, t.updatedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "custom_field_definitions_deleted_by_actor_fkey",
      columns: [t.tenantId, t.deletedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
  ],
);

/** config-engine §2.3/§7 — a versioned form definition. `key` IS the
 *  FORM_TARGETS member ('employee' in Phase 4); target-bound publish is
 *  apply, so the draft + published partial uniques resolve the machine's
 *  races (§7.1). `publishedBy`/`createdBy` are value refs, never FKs. */
export const formDefinitions = business.table(
  "form_definitions",
  {
    tenantId: uuid("tenant_id").notNull(),
    id: uuid("id").notNull().defaultRandom(),
    key: text("key").notNull(),
    version: integer("version").notNull(),
    status: text("status").notNull().default("draft"),
    schemaVersion: integer("schema_version").notNull(),
    idempotencyKey: text("idempotency_key"),
    idempotencyFingerprint: text("idempotency_fingerprint"),
    publishedAt: timestamp("published_at", { withTimezone: true }),
    publishedBy: uuid("published_by"),
    rowversion: bigint("rowversion", { mode: "number" }).notNull().default(1),
    createdBy: uuid("created_by"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedBy: uuid("updated_by"),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    deletedBy: uuid("deleted_by"),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    purgedAt: timestamp("purged_at", { withTimezone: true }),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.id] }),
    unique("form_definitions_tenant_key_version_key").on(
      t.tenantId,
      t.key,
      t.version,
    ),
    uniqueIndex("form_definitions_one_draft_per_key")
      .on(t.tenantId, t.key)
      .where(
        sql`${t.status} = 'draft' AND ${t.deletedAt} IS NULL AND ${t.purgedAt} IS NULL`,
      ),
    uniqueIndex("form_definitions_one_published_per_key")
      .on(t.tenantId, t.key)
      .where(sql`${t.status} = 'published'`),
    uniqueIndex("form_definitions_tenant_idempotency_key")
      .on(t.tenantId, t.idempotencyKey)
      .where(isNotNull(t.idempotencyKey)),
    check(
      "form_definitions_key_check",
      sql`${t.key} ~ '^[a-z][a-z0-9-]{0,63}$'`,
    ),
    check("form_definitions_version_check", sql`${t.version} > 0`),
    check(
      "form_definitions_status_check",
      sql`${t.status} IN ('draft', 'published', 'superseded')`,
    ),
    check("form_definitions_schema_version_check", sql`${t.schemaVersion} > 0`),
    foreignKey({
      name: "form_definitions_created_by_actor_fkey",
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "form_definitions_updated_by_actor_fkey",
      columns: [t.tenantId, t.updatedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "form_definitions_deleted_by_actor_fkey",
      columns: [t.tenantId, t.deletedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "form_definitions_published_by_actor_fkey",
      columns: [t.tenantId, t.publishedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
  ],
);
/** config-engine §2.3 — one section content row of exactly one form
 *  version (CASCADE; no standalone business value). `visibility` is the
 *  §5 condition algebra as data (NULL = always). Children carry
 *  `schemaVersion` uniformly — they decode under their version row's
 *  grammar (§15). */
export const formSections = business.table(
  "form_sections",
  {
    tenantId: uuid("tenant_id").notNull(),
    id: uuid("id").notNull().defaultRandom(),
    formDefinitionId: uuid("form_definition_id").notNull(),
    key: text("key").notNull(),
    title: text("title").notNull(),
    position: integer("position").notNull(),
    collapsible: boolean("collapsible").notNull().default(false),
    visibility: jsonb("visibility"),
    schemaVersion: integer("schema_version").notNull(),
    rowversion: bigint("rowversion", { mode: "number" }).notNull().default(1),
    createdBy: uuid("created_by"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedBy: uuid("updated_by"),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    deletedBy: uuid("deleted_by"),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    purgedAt: timestamp("purged_at", { withTimezone: true }),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.id] }),
    unique("form_sections_tenant_form_definition_key_key").on(
      t.tenantId,
      t.formDefinitionId,
      t.key,
    ),
    index("form_sections_tenant_form_definition_idx").on(
      t.tenantId,
      t.formDefinitionId,
    ),
    check("form_sections_key_check", sql`${t.key} ~ '^[a-z][a-z0-9-]{0,63}$'`),
    check("form_sections_schema_version_check", sql`${t.schemaVersion} > 0`),
    foreignKey({
      columns: [t.tenantId, t.formDefinitionId],
      foreignColumns: [formDefinitions.tenantId, formDefinitions.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "form_sections_created_by_actor_fkey",
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "form_sections_updated_by_actor_fkey",
      columns: [t.tenantId, t.updatedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "form_sections_deleted_by_actor_fkey",
      columns: [t.tenantId, t.deletedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
  ],
);

/** config-engine §2.3/§15 — one field cell inside one section.
 *  `bindingRef` is the portable registry reference (builtin:
 *  FIELD_BINDINGS[target] id; custom: custom_field_definitions.key,
 *  resolved at read); `customFieldDefinitionId` is the composite
 *  RESTRICT mirror exactly on custom bindings — config is never
 *  disposable, so hard delete gates on references. `overrides` is the
 *  tighten-only JSONB bag; refs inside blobs carry no FK. */
export const formFields = business.table(
  "form_fields",
  {
    tenantId: uuid("tenant_id").notNull(),
    id: uuid("id").notNull().defaultRandom(),
    formSectionId: uuid("form_section_id").notNull(),
    key: text("key").notNull(),
    position: integer("position").notNull(),
    bindingKind: text("binding_kind").notNull(),
    bindingRef: text("binding_ref").notNull(),
    customFieldDefinitionId: uuid("custom_field_definition_id"),
    overrides: jsonb("overrides").notNull().default({}),
    schemaVersion: integer("schema_version").notNull(),
    rowversion: bigint("rowversion", { mode: "number" }).notNull().default(1),
    createdBy: uuid("created_by"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedBy: uuid("updated_by"),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    deletedBy: uuid("deleted_by"),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    purgedAt: timestamp("purged_at", { withTimezone: true }),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.id] }),
    unique("form_fields_tenant_form_section_key_key").on(
      t.tenantId,
      t.formSectionId,
      t.key,
    ),
    index("form_fields_tenant_form_section_idx").on(
      t.tenantId,
      t.formSectionId,
    ),
    index("form_fields_tenant_custom_field_definition_idx").on(
      t.tenantId,
      t.customFieldDefinitionId,
    ),
    check("form_fields_key_check", sql`${t.key} ~ '^[a-z][a-z0-9-]{0,63}$'`),
    check(
      "form_fields_binding_kind_check",
      sql`${t.bindingKind} IN ('builtin', 'custom')`,
    ),
    check(
      "form_fields_custom_binding_reference_check",
      sql`(${t.bindingKind} = 'custom') = (${t.customFieldDefinitionId} IS NOT NULL)`,
    ),
    check("form_fields_schema_version_check", sql`${t.schemaVersion} > 0`),
    foreignKey({
      columns: [t.tenantId, t.formSectionId],
      foreignColumns: [formSections.tenantId, formSections.id],
    }).onDelete("cascade"),
    foreignKey({
      columns: [t.tenantId, t.customFieldDefinitionId],
      foreignColumns: [
        customFieldDefinitions.tenantId,
        customFieldDefinitions.id,
      ],
    }).onDelete("restrict"),
    foreignKey({
      name: "form_fields_created_by_actor_fkey",
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "form_fields_updated_by_actor_fkey",
      columns: [t.tenantId, t.updatedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "form_fields_deleted_by_actor_fkey",
      columns: [t.tenantId, t.deletedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
  ],
);
/** config-engine §2.4/§7 — ONE canonical menu artifact per key plus at
 *  most one ephemeral workspace row. `key` is the server-minted artifact
 *  slug (internal only); `name` is the tenant-visible label on canonical
 *  rows only. Publish IS apply across artifacts, hence the per-tenant
 *  singleton-publish partial unique. */
export const menuDefinitions = business.table(
  "menu_definitions",
  {
    tenantId: uuid("tenant_id").notNull(),
    id: uuid("id").notNull().defaultRandom(),
    key: text("key").notNull(),
    name: text("name"),
    version: integer("version").notNull(),
    status: text("status").notNull().default("draft"),
    isWorkspace: boolean("is_workspace").notNull().default(false),
    baseVersion: integer("base_version"),
    schemaVersion: integer("schema_version").notNull(),
    idempotencyKey: text("idempotency_key"),
    idempotencyFingerprint: text("idempotency_fingerprint"),
    publishedAt: timestamp("published_at", { withTimezone: true }),
    publishedBy: uuid("published_by"),
    rowversion: bigint("rowversion", { mode: "number" }).notNull().default(1),
    createdBy: uuid("created_by"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedBy: uuid("updated_by"),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    deletedBy: uuid("deleted_by"),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    purgedAt: timestamp("purged_at", { withTimezone: true }),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.id] }),
    uniqueIndex("menu_definitions_one_canonical_per_key")
      .on(t.tenantId, t.key)
      .where(sql`NOT ${t.isWorkspace}`),
    uniqueIndex("menu_definitions_one_workspace_per_key")
      .on(t.tenantId, t.key)
      .where(sql`${t.isWorkspace}`),
    uniqueIndex("menu_definitions_one_published_per_tenant")
      .on(t.tenantId)
      .where(sql`${t.status} = 'published'`),
    uniqueIndex("menu_definitions_folded_name_per_tenant")
      .on(sql`${t.tenantId}`, sql`lower(btrim(${t.name}))`)
      .where(sql`NOT ${t.isWorkspace}`),
    uniqueIndex("menu_definitions_tenant_idempotency_key")
      .on(t.tenantId, t.idempotencyKey)
      .where(isNotNull(t.idempotencyKey)),
    check(
      "menu_definitions_key_check",
      sql`${t.key} ~ '^[a-z][a-z0-9-]{0,63}$'`,
    ),
    check(
      "menu_definitions_name_check",
      sql`(${t.isWorkspace} AND ${t.name} IS NULL) OR (NOT ${t.isWorkspace} AND ${t.name} IS NOT NULL AND length(btrim(${t.name})) BETWEEN 1 AND 200)`,
    ),
    check(
      "menu_definitions_workspace_base_version_check",
      sql`(${t.isWorkspace} AND ${t.baseVersion} IS NOT NULL AND ${t.baseVersion} > 0) OR (NOT ${t.isWorkspace} AND ${t.baseVersion} IS NULL)`,
    ),
    check(
      "menu_definitions_workspace_status_check",
      sql`NOT ${t.isWorkspace} OR ${t.status} = 'draft'`,
    ),
    check("menu_definitions_version_check", sql`${t.version} > 0`),
    check(
      "menu_definitions_status_check",
      sql`${t.status} IN ('draft', 'published', 'suspended')`,
    ),
    check("menu_definitions_schema_version_check", sql`${t.schemaVersion} > 0`),
    foreignKey({
      name: "menu_definitions_created_by_actor_fkey",
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "menu_definitions_updated_by_actor_fkey",
      columns: [t.tenantId, t.updatedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "menu_definitions_deleted_by_actor_fkey",
      columns: [t.tenantId, t.deletedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "menu_definitions_published_by_actor_fkey",
      columns: [t.tenantId, t.publishedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
  ],
);

/** config-engine §2.4 — one item in exactly one menu version (CASCADE).
 *  `parentItemId` is the bounded self-FK (depth ≤ 2 is grammar/app
 *  enforced); `routeId`/`requiredPermission`/`requiredModule`/`badge`/
 *  `icon` are registry references or data — write-validated, never FKs
 *  into code registries, never free paths. */
export const menuItems = business.table(
  "menu_items",
  {
    tenantId: uuid("tenant_id").notNull(),
    id: uuid("id").notNull().defaultRandom(),
    menuDefinitionId: uuid("menu_definition_id").notNull(),
    key: text("key").notNull(),
    label: text("label").notNull(),
    icon: text("icon"),
    position: integer("position").notNull(),
    parentItemId: uuid("parent_item_id"),
    routeId: text("route_id"),
    badge: jsonb("badge"),
    requiredPermission: text("required_permission"),
    requiredModule: text("required_module"),
    schemaVersion: integer("schema_version").notNull(),
    rowversion: bigint("rowversion", { mode: "number" }).notNull().default(1),
    createdBy: uuid("created_by"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedBy: uuid("updated_by"),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    deletedBy: uuid("deleted_by"),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    purgedAt: timestamp("purged_at", { withTimezone: true }),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.id] }),
    unique("menu_items_tenant_menu_definition_key_key").on(
      t.tenantId,
      t.menuDefinitionId,
      t.key,
    ),
    unique("menu_items_tenant_menu_definition_id_key").on(
      t.tenantId,
      t.menuDefinitionId,
      t.id,
    ),
    index("menu_items_tenant_menu_definition_idx").on(
      t.tenantId,
      t.menuDefinitionId,
    ),
    index("menu_items_tenant_parent_item_idx").on(t.tenantId, t.parentItemId),
    check("menu_items_key_check", sql`${t.key} ~ '^[a-z][a-z0-9-]{0,63}$'`),
    check("menu_items_schema_version_check", sql`${t.schemaVersion} > 0`),
    foreignKey({
      columns: [t.tenantId, t.menuDefinitionId],
      foreignColumns: [menuDefinitions.tenantId, menuDefinitions.id],
    }).onDelete("cascade"),
    foreignKey({
      columns: [t.tenantId, t.menuDefinitionId, t.parentItemId],
      foreignColumns: [t.tenantId, t.menuDefinitionId, t.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "menu_items_created_by_actor_fkey",
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "menu_items_updated_by_actor_fkey",
      columns: [t.tenantId, t.updatedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "menu_items_deleted_by_actor_fkey",
      columns: [t.tenantId, t.deletedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
  ],
);
/** config-engine §2.5/§7 — the versioned dashboard def. `key` is the
 *  DASHBOARD_TARGETS member ('home' in Phase 4); publish IS apply,
 *  hence the singleton-publish partial unique. */
export const dashboardDefinitions = business.table(
  "dashboard_definitions",
  {
    tenantId: uuid("tenant_id").notNull(),
    id: uuid("id").notNull().defaultRandom(),
    key: text("key").notNull(),
    version: integer("version").notNull(),
    status: text("status").notNull().default("draft"),
    schemaVersion: integer("schema_version").notNull(),
    idempotencyKey: text("idempotency_key"),
    idempotencyFingerprint: text("idempotency_fingerprint"),
    publishedAt: timestamp("published_at", { withTimezone: true }),
    publishedBy: uuid("published_by"),
    rowversion: bigint("rowversion", { mode: "number" }).notNull().default(1),
    createdBy: uuid("created_by"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedBy: uuid("updated_by"),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    deletedBy: uuid("deleted_by"),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    purgedAt: timestamp("purged_at", { withTimezone: true }),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.id] }),
    unique("dashboard_definitions_tenant_key_version_key").on(
      t.tenantId,
      t.key,
      t.version,
    ),
    uniqueIndex("dashboard_definitions_one_draft_per_key")
      .on(t.tenantId, t.key)
      .where(
        sql`${t.status} = 'draft' AND ${t.deletedAt} IS NULL AND ${t.purgedAt} IS NULL`,
      ),
    uniqueIndex("dashboard_definitions_one_published_per_key")
      .on(t.tenantId, t.key)
      .where(sql`${t.status} = 'published'`),
    uniqueIndex("dashboard_definitions_tenant_idempotency_key")
      .on(t.tenantId, t.idempotencyKey)
      .where(isNotNull(t.idempotencyKey)),
    check(
      "dashboard_definitions_key_check",
      sql`${t.key} ~ '^[a-z][a-z0-9-]{0,63}$'`,
    ),
    check("dashboard_definitions_version_check", sql`${t.version} > 0`),
    check(
      "dashboard_definitions_status_check",
      sql`${t.status} IN ('draft', 'published', 'superseded')`,
    ),
    check(
      "dashboard_definitions_schema_version_check",
      sql`${t.schemaVersion} > 0`,
    ),
    foreignKey({
      name: "dashboard_definitions_created_by_actor_fkey",
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "dashboard_definitions_updated_by_actor_fkey",
      columns: [t.tenantId, t.updatedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "dashboard_definitions_deleted_by_actor_fkey",
      columns: [t.tenantId, t.deletedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "dashboard_definitions_published_by_actor_fkey",
      columns: [t.tenantId, t.publishedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
  ],
);

/** config-engine §2.5 — one widget cell in exactly one dashboard
 *  version (CASCADE). `componentId` is a WIDGET_REGISTRY member;
 *  `position` the bounded grid object {x,y,w,h}; `dataConfig` validates
 *  against the component's registered propSchema at write — data, never
 *  query/SQL or executable content. */
export const dashboardWidgets = business.table(
  "dashboard_widgets",
  {
    tenantId: uuid("tenant_id").notNull(),
    id: uuid("id").notNull().defaultRandom(),
    dashboardDefinitionId: uuid("dashboard_definition_id").notNull(),
    key: text("key").notNull(),
    componentId: text("component_id").notNull(),
    position: jsonb("position").notNull(),
    title: text("title"),
    dataConfig: jsonb("data_config"),
    requiredPermission: text("required_permission"),
    requiredModule: text("required_module"),
    schemaVersion: integer("schema_version").notNull(),
    rowversion: bigint("rowversion", { mode: "number" }).notNull().default(1),
    createdBy: uuid("created_by"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedBy: uuid("updated_by"),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    deletedBy: uuid("deleted_by"),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    purgedAt: timestamp("purged_at", { withTimezone: true }),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.id] }),
    unique("dashboard_widgets_tenant_dashboard_definition_key_key").on(
      t.tenantId,
      t.dashboardDefinitionId,
      t.key,
    ),
    index("dashboard_widgets_tenant_dashboard_definition_idx").on(
      t.tenantId,
      t.dashboardDefinitionId,
    ),
    check(
      "dashboard_widgets_key_check",
      sql`${t.key} ~ '^[a-z][a-z0-9-]{0,63}$'`,
    ),
    check(
      "dashboard_widgets_schema_version_check",
      sql`${t.schemaVersion} > 0`,
    ),
    foreignKey({
      columns: [t.tenantId, t.dashboardDefinitionId],
      foreignColumns: [dashboardDefinitions.tenantId, dashboardDefinitions.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "dashboard_widgets_created_by_actor_fkey",
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "dashboard_widgets_updated_by_actor_fkey",
      columns: [t.tenantId, t.updatedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "dashboard_widgets_deleted_by_actor_fkey",
      columns: [t.tenantId, t.deletedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
  ],
);
/** config-engine §2.6/§7 — a NAMED theme def, NOT a target-bound
 *  singleton: a tenant may hold a library of published themes and
 *  `studio.activeTheme` selects one — hence NO (tenant_id,key)
 *  published partial unique (§15). `scheme` is a SCHEME_NAMES member;
 *  `modeDefault` the closed light|dark|system selection. */
export const themeDefinitions = business.table(
  "theme_definitions",
  {
    tenantId: uuid("tenant_id").notNull(),
    id: uuid("id").notNull().defaultRandom(),
    key: text("key").notNull(),
    version: integer("version").notNull(),
    status: text("status").notNull().default("draft"),
    schemaVersion: integer("schema_version").notNull(),
    idempotencyKey: text("idempotency_key"),
    idempotencyFingerprint: text("idempotency_fingerprint"),
    scheme: text("scheme").notNull(),
    modeDefault: text("mode_default").notNull(),
    publishedAt: timestamp("published_at", { withTimezone: true }),
    publishedBy: uuid("published_by"),
    rowversion: bigint("rowversion", { mode: "number" }).notNull().default(1),
    createdBy: uuid("created_by"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedBy: uuid("updated_by"),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    deletedBy: uuid("deleted_by"),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    purgedAt: timestamp("purged_at", { withTimezone: true }),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.id] }),
    unique("theme_definitions_tenant_key_version_key").on(
      t.tenantId,
      t.key,
      t.version,
    ),
    uniqueIndex("theme_definitions_one_draft_per_key")
      .on(t.tenantId, t.key)
      .where(
        sql`${t.status} = 'draft' AND ${t.deletedAt} IS NULL AND ${t.purgedAt} IS NULL`,
      ),
    uniqueIndex("theme_definitions_tenant_idempotency_key")
      .on(t.tenantId, t.idempotencyKey)
      .where(isNotNull(t.idempotencyKey)),
    check(
      "theme_definitions_key_check",
      sql`${t.key} ~ '^[a-z][a-z0-9-]{0,63}$'`,
    ),
    check("theme_definitions_version_check", sql`${t.version} > 0`),
    check(
      "theme_definitions_status_check",
      sql`${t.status} IN ('draft', 'published', 'superseded')`,
    ),
    check(
      "theme_definitions_schema_version_check",
      sql`${t.schemaVersion} > 0`,
    ),
    check(
      "theme_definitions_mode_default_check",
      sql`${t.modeDefault} IN ('light', 'dark', 'system')`,
    ),
    foreignKey({
      name: "theme_definitions_created_by_actor_fkey",
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "theme_definitions_updated_by_actor_fkey",
      columns: [t.tenantId, t.updatedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "theme_definitions_deleted_by_actor_fkey",
      columns: [t.tenantId, t.deletedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "theme_definitions_published_by_actor_fkey",
      columns: [t.tenantId, t.publishedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
  ],
);

/** config-engine §2.6 (D-th-4 resolved) — the token/value override pair
 *  for exactly one theme version (CASCADE). `token` is one of the
 *  permitted non-colour override names (registry-validated at write);
 *  `value` is text — the taxonomy spans px bounds, font names, and
 *  FileObject ids (value-carried refs never FK, §15). */
export const themeTokens = business.table(
  "theme_tokens",
  {
    tenantId: uuid("tenant_id").notNull(),
    id: uuid("id").notNull().defaultRandom(),
    themeDefinitionId: uuid("theme_definition_id").notNull(),
    token: text("token").notNull(),
    value: text("value").notNull(),
    schemaVersion: integer("schema_version").notNull(),
    rowversion: bigint("rowversion", { mode: "number" }).notNull().default(1),
    createdBy: uuid("created_by"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedBy: uuid("updated_by"),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    deletedBy: uuid("deleted_by"),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    purgedAt: timestamp("purged_at", { withTimezone: true }),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.id] }),
    unique("theme_tokens_tenant_theme_definition_token_key").on(
      t.tenantId,
      t.themeDefinitionId,
      t.token,
    ),
    index("theme_tokens_tenant_theme_definition_idx").on(
      t.tenantId,
      t.themeDefinitionId,
    ),
    check("theme_tokens_schema_version_check", sql`${t.schemaVersion} > 0`),
    foreignKey({
      columns: [t.tenantId, t.themeDefinitionId],
      foreignColumns: [themeDefinitions.tenantId, themeDefinitions.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "theme_tokens_created_by_actor_fkey",
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "theme_tokens_updated_by_actor_fkey",
      columns: [t.tenantId, t.updatedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "theme_tokens_deleted_by_actor_fkey",
      columns: [t.tenantId, t.deletedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
  ],
);

/** config-engine §8.3 — the import apply's idempotency receipt. One row per
 *  tenant-scoped `Idempotency-Key`; `result` is the exact per-def transcript
 *  the first apply returned so a replay is byte-stable instead of re-running
 *  a bundle against since-mutated drafts. Append-only by grant posture (the
 *  receipt is the replay contract); rows die with their tenant. */
export const studioImportOperations = business.table(
  "studio_import_operations",
  {
    tenantId: uuid("tenant_id").notNull(),
    id: uuid("id").notNull().defaultRandom(),
    idempotencyKey: text("idempotency_key").notNull(),
    idempotencyFingerprint: text("idempotency_fingerprint").notNull(),
    result: jsonb("result").notNull(),
    rowversion: bigint("rowversion", { mode: "number" }).notNull().default(1),
    createdBy: uuid("created_by"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedBy: uuid("updated_by"),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    deletedBy: uuid("deleted_by"),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.id] }),
    uniqueIndex("studio_import_operations_tenant_idempotency_key").on(
      t.tenantId,
      t.idempotencyKey,
    ),
    foreignKey({
      name: "studio_import_operations_created_by_actor_fkey",
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "studio_import_operations_updated_by_actor_fkey",
      columns: [t.tenantId, t.updatedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "studio_import_operations_deleted_by_actor_fkey",
      columns: [t.tenantId, t.deletedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
  ],
);

/** workflow-reporting §16.1 — tenant webhook endpoint configuration. `secret`
 *  is the tenant-DEK envelope written by the application crypto seam; the
 *  plaintext is write-once and appears only in create/rotate responses.
 *  `events` is the exact registry-member type set (validated by application
 *  code); SQL preserves its array shape. */
export const webhookSubscriptions = business.table(
  "webhook_subscriptions",
  {
    tenantId: uuid("tenant_id").notNull(),
    id: uuid("id").notNull().defaultRandom(),
    url: text("url").notNull(),
    secret: text("secret").notNull(),
    events: jsonb("events").notNull(),
    active: boolean("active").notNull().default(true),
    idempotencyKey: text("idempotency_key"),
    idempotencyFingerprint: text("idempotency_fingerprint"),
    rowversion: bigint("rowversion", { mode: "number" }).notNull().default(1),
    createdBy: uuid("created_by"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedBy: uuid("updated_by"),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    deletedBy: uuid("deleted_by"),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    purgedAt: timestamp("purged_at", { withTimezone: true }),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.id] }),
    uniqueIndex("webhook_subscriptions_tenant_idempotency_key")
      .on(t.tenantId, t.idempotencyKey)
      .where(isNotNull(t.idempotencyKey)),
    index("webhook_subscriptions_tenant_active_idx")
      .on(t.tenantId, t.active)
      .where(isNull(t.deletedAt)),
    check("webhook_subscriptions_url_check", sql`btrim(${t.url}) <> ''`),
    check(
      "webhook_subscriptions_url_length_check",
      sql`length(${t.url}) <= 2048`,
    ),
    check("webhook_subscriptions_secret_check", sql`btrim(${t.secret}) <> ''`),
    check(
      "webhook_subscriptions_events_check",
      sql`jsonb_typeof(${t.events}) = 'array'`,
    ),
    foreignKey({
      name: "webhook_subscriptions_created_by_actor_fkey",
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "webhook_subscriptions_updated_by_actor_fkey",
      columns: [t.tenantId, t.updatedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "webhook_subscriptions_deleted_by_actor_fkey",
      columns: [t.tenantId, t.deletedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
  ],
);

/** workflow-reporting §16.1 — one delivery per (subscription, outbox event).
 *  The composite unique is the fan-out idempotency backstop across dispatch
 *  retries. `outboxEventId` is value linkage (erasure can remove transport
 *  history while operator delivery history remains inspectable); the
 *  subscription reference RESTRICTs hard delete until references are zero. */
export const webhookDeliveries = business.table(
  "webhook_deliveries",
  {
    tenantId: uuid("tenant_id").notNull(),
    id: uuid("id").notNull().defaultRandom(),
    webhookSubscriptionId: uuid("webhook_subscription_id").notNull(),
    outboxEventId: uuid("outbox_event_id").notNull(),
    status: text("status").notNull().default("pending"),
    attempts: integer("attempts").notNull().default(0),
    nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }),
    responseStatus: integer("response_status"),
    lastError: text("last_error"),
    rowversion: bigint("rowversion", { mode: "number" }).notNull().default(1),
    createdBy: uuid("created_by"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedBy: uuid("updated_by"),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    deletedBy: uuid("deleted_by"),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    deliveredAt: timestamp("delivered_at", { withTimezone: true }),
    purgedAt: timestamp("purged_at", { withTimezone: true }),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.id] }),
    unique("webhook_deliveries_tenant_subscription_outbox_event_key").on(
      t.tenantId,
      t.webhookSubscriptionId,
      t.outboxEventId,
    ),
    index("webhook_deliveries_tenant_due_idx")
      .on(t.tenantId, t.status, t.nextAttemptAt, t.createdAt, t.id)
      .where(eq(t.status, "pending")),
    index("webhook_deliveries_tenant_subscription_idx").on(
      t.tenantId,
      t.webhookSubscriptionId,
      t.createdAt,
      t.id,
    ),
    index("webhook_deliveries_tenant_outbox_event_idx").on(
      t.tenantId,
      t.outboxEventId,
    ),
    check(
      "webhook_deliveries_status_check",
      sql`${t.status} IN ('pending', 'delivered', 'failed', 'cancelled')`,
    ),
    check(
      "webhook_deliveries_attempts_check",
      sql`${t.attempts} >= 0 AND ${t.attempts} <= 10`,
    ),
    check(
      "webhook_deliveries_response_status_check",
      sql`${t.responseStatus} IS NULL OR (${t.responseStatus} >= 100 AND ${t.responseStatus} <= 599)`,
    ),
    foreignKey({
      columns: [t.tenantId, t.webhookSubscriptionId],
      foreignColumns: [webhookSubscriptions.tenantId, webhookSubscriptions.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "webhook_deliveries_created_by_actor_fkey",
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "webhook_deliveries_updated_by_actor_fkey",
      columns: [t.tenantId, t.updatedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "webhook_deliveries_deleted_by_actor_fkey",
      columns: [t.tenantId, t.deletedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
  ],
);

/** D27 Lookup Data (03 §8) — simple tenant-owned selection lists. `code`
 *  is immutable at the service layer; the normalized generated column is
 *  forever-unique across every lifecycle state (unlike the live-only
 *  search namespaces of the skills/scope-group catalogs). `childCode` is
 *  deliberately a plain code value — service validation owns existence,
 *  tenant ownership, and non-self-reference. */
export const lookupDataLists = business.table(
  "lookup_data_lists",
  {
    tenantId: uuid("tenant_id").notNull(),
    id: uuid("id").notNull().defaultRandom(),
    code: text("code").notNull(),
    codeNormalized: text("code_normalized").generatedAlwaysAs(
      (): SQL =>
        sql`lower(btrim(regexp_replace(regexp_replace(${lookupDataLists.code}, '[!-/:-@\\[-\`{-~]+', ' ', 'g'), U&'[\\0009\\000A\\000B\\000C\\000D\\0020\\00A0\\1680\\2000-\\200A\\2028\\2029\\202F\\205F\\3000\\FEFF]+', ' ', 'g')))`,
    ),
    name: text("name").notNull(),
    description: text("description"),
    module: text("module"),
    childCode: text("child_code"),
    isBuiltin: boolean("is_builtin").notNull().default(false),
    idempotencyKey: text("idempotency_key"),
    idempotencyFingerprint: text("idempotency_fingerprint"),
    active: boolean("active").notNull().default(true),
    rowversion: bigint("rowversion", { mode: "number" }).notNull().default(1),
    createdBy: uuid("created_by"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedBy: uuid("updated_by"),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    deletedBy: uuid("deleted_by"),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    purgedAt: timestamp("purged_at", { withTimezone: true }),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.id] }),
    unique("lookup_data_lists_tenant_id_code_normalized_key").on(
      t.tenantId,
      t.codeNormalized,
    ),
    uniqueIndex("lookup_data_lists_tenant_idempotency_key")
      .on(t.tenantId, t.idempotencyKey)
      .where(isNotNull(t.idempotencyKey)),
    index("lookup_data_lists_tenant_module_idx").on(t.tenantId, t.module),
    check(
      "lookup_data_lists_code_check",
      sql`${t.code} ~ '^[A-Z][A-Z0-9]*(_[A-Z0-9]+)*$' AND char_length(${t.code}) <= 100`,
    ),
    check(
      "lookup_data_lists_name_check",
      sql`${t.name} = btrim(${t.name}) AND char_length(${t.name}) BETWEEN 1 AND 100`,
    ),
    foreignKey({
      name: "lookup_data_lists_created_by_actor_fkey",
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "lookup_data_lists_updated_by_actor_fkey",
      columns: [t.tenantId, t.updatedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "lookup_data_lists_deleted_by_actor_fkey",
      columns: [t.tenantId, t.deletedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
  ],
);

/** D27 Lookup Data values — the UUID is the only public stable identity;
 *  there is no user-facing value code. The normalized label is unique per
 *  list across active, inactive, and archived rows forever. */
export const lookupDataValues = business.table(
  "lookup_data_values",
  {
    tenantId: uuid("tenant_id").notNull(),
    id: uuid("id").notNull().defaultRandom(),
    listId: uuid("list_id").notNull(),
    label: text("label").notNull(),
    labelNormalized: text("label_normalized").generatedAlwaysAs(
      (): SQL =>
        sql`lower(btrim(regexp_replace(regexp_replace(${lookupDataValues.label}, '[!-/:-@\\[-\`{-~]+', ' ', 'g'), U&'[\\0009\\000A\\000B\\000C\\000D\\0020\\00A0\\1680\\2000-\\200A\\2028\\2029\\202F\\205F\\3000\\FEFF]+', ' ', 'g')))`,
    ),
    position: integer("position"),
    isSeeded: boolean("is_seeded").notNull().default(false),
    idempotencyKey: text("idempotency_key"),
    idempotencyFingerprint: text("idempotency_fingerprint"),
    active: boolean("active").notNull().default(true),
    rowversion: bigint("rowversion", { mode: "number" }).notNull().default(1),
    createdBy: uuid("created_by"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedBy: uuid("updated_by"),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    deletedBy: uuid("deleted_by"),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    purgedAt: timestamp("purged_at", { withTimezone: true }),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.id] }),
    unique("lookup_data_values_tenant_id_list_id_label_normalized_key").on(
      t.tenantId,
      t.listId,
      t.labelNormalized,
    ),
    uniqueIndex("lookup_data_values_tenant_idempotency_key")
      .on(t.tenantId, t.idempotencyKey)
      .where(isNotNull(t.idempotencyKey)),
    index("lookup_data_values_tenant_list_position_idx").on(
      t.tenantId,
      t.listId,
      t.position,
      t.label,
      t.id,
    ),
    check(
      "lookup_data_values_label_check",
      sql`${t.label} = btrim(${t.label}) AND char_length(${t.label}) BETWEEN 1 AND 100`,
    ),
    check(
      "lookup_data_values_position_positive_check",
      sql`${t.position} IS NULL OR ${t.position} > 0`,
    ),
    foreignKey({
      columns: [t.tenantId, t.listId],
      foreignColumns: [lookupDataLists.tenantId, lookupDataLists.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "lookup_data_values_created_by_actor_fkey",
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "lookup_data_values_updated_by_actor_fkey",
      columns: [t.tenantId, t.updatedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "lookup_data_values_deleted_by_actor_fkey",
      columns: [t.tenantId, t.deletedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
  ],
);

/** spec 03 §8 RecordLock — config-engine §7.5's optional edit lock. The
 *  row's existence IS the lock: taking inserts, releasing deletes, nothing
 *  updates (`app_runtime` holds no UPDATE). `recordType`/`recordId` are
 *  value references to a table only the owning module knows. */
export const recordLocks = business.table(
  "record_locks",
  {
    tenantId: uuid("tenant_id").notNull(),
    id: uuid("id").notNull().defaultRandom(),
    recordType: text("record_type").notNull(),
    recordId: uuid("record_id").notNull(),
    holderId: uuid("holder_id").notNull(),
    lockedAt: timestamp("locked_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    rowversion: bigint("rowversion", { mode: "number" }).notNull().default(1),
    createdBy: uuid("created_by"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedBy: uuid("updated_by"),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    deletedBy: uuid("deleted_by"),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.id] }),
    unique("record_locks_tenant_record_key").on(
      t.tenantId,
      t.recordType,
      t.recordId,
    ),
    index("record_locks_tenant_locked_at_idx").on(t.tenantId, t.lockedAt, t.id),
    check("record_locks_record_type_check", sql`btrim(${t.recordType}) <> ''`),
    foreignKey({
      name: "record_locks_holder_fkey",
      columns: [t.tenantId, t.holderId],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "record_locks_created_by_actor_fkey",
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "record_locks_updated_by_actor_fkey",
      columns: [t.tenantId, t.updatedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "record_locks_deleted_by_actor_fkey",
      columns: [t.tenantId, t.deletedBy],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete("restrict"),
  ],
);
