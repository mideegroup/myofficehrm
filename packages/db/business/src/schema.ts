import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  foreignKey,
  index,
  integer,
  inet,
  jsonb,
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
    index("user_roles_tenant_user_idx").on(t.tenantId, t.userId),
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
