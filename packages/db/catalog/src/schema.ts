import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  index,
  integer,
  jsonb,
  numeric,
  pgSchema,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { inet } from "drizzle-orm/pg-core";

/**
 * Catalog schema set — platform-global entities (spec 03 §2). No RLS:
 * a `tenant_id` column where present is a plain reference to `tenants`,
 * never an isolation key (adr/0007). Mirrors the applied SQL in
 * packages/db/business/migrations/ — the executor card
 * consumes these; the migration ledger `schema_migrations` is
 * deliberately absent (platform-internal, owner-only, never queried by
 * app code).
 */
export const catalog = pgSchema("catalog");

export const tenants = catalog.table(
  "tenants",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    slug: text("slug").notNull(),
    name: text("name").notNull(),
    status: text("status").notNull(),
    region: text("region").notNull(),
    planCode: text("plan_code").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
  },
  (t) => [
    check(
      "tenants_status_check",
      sql`${t.status} IN ('provisioning', 'active', 'suspended', 'deleting')`,
    ),
    uniqueIndex("tenants_slug_key")
      .on(t.slug)
      .where(sql`${t.deletedAt} IS NULL`),
  ],
);

export const identityStubs = catalog.table(
  "identity_stubs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    normalizedEmail: text("normalized_email").notNull(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id),
    userId: uuid("user_id"), // value ref to business.users — no cross-domain FK
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [unique().on(t.normalizedEmail, t.tenantId)],
);

export const platformUsers = catalog.table(
  "platform_users",
  {
    id: uuid("id").primaryKey().defaultRandom(),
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
  },
  (t) => [
    check(
      "platform_users_status_check",
      sql`${t.status} IN ('invited', 'active', 'disabled')`,
    ),
    unique().on(t.normalizedEmail),
  ],
);

export const platformSessions = catalog.table(
  "platform_sessions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    platformUserId: uuid("platform_user_id")
      .notNull()
      .references(() => platformUsers.id, { onDelete: "cascade" }),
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
    check(
      "platform_sessions_revoked_reason_check",
      sql`${t.revokedReason} IS NULL OR ${t.revokedReason} IN ('user-signout', 'admin-revoke', 'reuse-detected', 'expired')`,
    ),
    index("platform_sessions_platform_user_id_idx").on(t.platformUserId),
  ],
);

export const entitlements = catalog.table("entitlements", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id")
    .notNull()
    .references(() => tenants.id),
  planCode: text("plan_code").notNull(),
  features: jsonb("features").notNull().default({}),
  licenseTokenId: text("license_token_id"),
  validUntil: timestamp("valid_until", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

export const usageRecords = catalog.table(
  "usage_records",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id),
    period: text("period").notNull(),
    metric: text("metric").notNull(),
    value: numeric("value").notNull(),
    recordedAt: timestamp("recorded_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [index("usage_records_tenant_period_idx").on(t.tenantId, t.period)],
);

export const provisioningJobs = catalog.table(
  "provisioning_jobs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id),
    step: text("step").notNull(),
    status: text("status").notNull(),
    error: text("error"),
    attempts: integer("attempts").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    check(
      "provisioning_jobs_step_check",
      sql`${t.step} IN ('insertTenant', 'seed', 'registerStub', 'entitlement', 'welcome', 'activate')`,
    ),
    check(
      "provisioning_jobs_status_check",
      sql`${t.status} IN ('pending', 'running', 'done', 'failed')`,
    ),
    // One row per (tenant, step) — spec 03 §2's "one step record per
    // tenant" made structural (migration 0023) so the runner's claim
    // UPDATE is a compare-and-set on exactly one row.
    uniqueIndex("provisioning_jobs_tenant_step_key").on(t.tenantId, t.step),
  ],
);

export const platformAuditLogs = catalog.table(
  "platform_audit_logs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    // Per-chain sequence (P1-T7, migration 0026). Nullable: the table
    // shipped at 0008 with no writer — a pre-chain row is the one case
    // expand-contract must not break. The writer always supplies it;
    // NULLs are unique-exempt and verifiers flag them as divergence.
    seq: bigint("seq", { mode: "number" }),
    actorId: uuid("actor_id"),
    actorType: text("actor_type").notNull(),
    action: text("action").notNull(),
    entityType: text("entity_type"),
    entityId: uuid("entity_id"),
    timestamp: timestamp("timestamp", { withTimezone: true })
      .notNull()
      .defaultNow(),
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
    check(
      "platform_audit_logs_actor_type_check",
      sql`${t.actorType} IN ('user', 'apikey', 'system')`,
    ),
    uniqueIndex("platform_audit_logs_seq_key").on(t.seq),
    index("platform_audit_logs_timestamp_idx").on(t.timestamp),
  ],
);

export const platformSettings = catalog.table("platform_settings", {
  id: uuid("id").primaryKey().defaultRandom(),
  key: text("key").notNull().unique(),
  value: jsonb("value").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

/**
 * `tenant_deks` — spec 03 §2 TenantDek (adr/0007 cond 10): wrapped
 * per-tenant DEKs. Catalog-global by placement rule: platform-operated
 * key material, not tenant-owned data. `wrappedDek` is the only DEK
 * form that may persist — the KEK lives in env-sealed config, never a
 * row (07 §4). `tenantId` cascades on tenant delete = crypto-shred.
 */
export const tenantDeks = catalog.table(
  "tenant_deks",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    purpose: text("purpose").notNull(),
    wrappedDek: text("wrapped_dek").notNull(),
    kekId: text("kek_id").notNull(),
    status: text("status").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    rotatedAt: timestamp("rotated_at", { withTimezone: true }),
  },
  (t) => [
    check(
      "tenant_deks_status_check",
      sql`${t.status} IN ('active', 'retired')`,
    ),
    uniqueIndex("tenant_deks_active_key")
      .on(t.tenantId, t.purpose)
      .where(sql`${t.status} = 'active'`),
  ],
);
