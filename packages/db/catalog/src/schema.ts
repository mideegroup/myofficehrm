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
  smallint,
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
    isolationTier: text("isolation_tier").notNull().default("shared"),
    dbClusterKey: text("db_cluster_key").notNull().default("default"),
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
    check(
      "tenants_isolation_tier_check",
      sql`${t.isolationTier} IN ('shared', 'dedicated')`,
    ),
    uniqueIndex("tenants_slug_key")
      .on(t.slug)
      .where(sql`${t.deletedAt} IS NULL`),
  ],
);

const createdAt = () =>
  timestamp("created_at", { withTimezone: true }).notNull().defaultNow();
const updatedAt = () =>
  timestamp("updated_at", { withTimezone: true }).notNull().defaultNow();

/**
 * `platform_users` — spec 03 §2 Account (adr/0008): every person's ONE
 * global login. Emails live in `account_emails`; operator authority is a
 * `platform_operator_grants` row, never implied by an Account.
 * `passwordProfile*` is the non-secret shape recorded at set time;
 * `failedLoginAttempts`/`lockedUntil` carry the account-wide SOFT lock
 * only (the per-(account, ip) dimension counts `account_auth_events`).
 * `totpSecret` is the `pdek1.` envelope under the platform DEK.
 */
export const platformUsers = catalog.table(
  "platform_users",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    displayName: text("display_name").notNull(),
    passwordHash: text("password_hash"),
    passwordProfileLength: smallint("password_profile_length"),
    passwordProfileClasses: smallint("password_profile_classes"),
    status: text("status", {
      enum: ["invited", "active", "disabled", "deleted"],
    }).notNull(),
    failedLoginAttempts: integer("failed_login_attempts").notNull().default(0),
    lockedUntil: timestamp("locked_until", { withTimezone: true }),
    lastPasswordChangeAt: timestamp("last_password_change_at", {
      withTimezone: true,
    }),
    credentialsChangedAt: timestamp("credentials_changed_at", {
      withTimezone: true,
    }),
    mfaEnabled: boolean("mfa_enabled").notNull().default(false),
    totpSecret: text("totp_secret"),
    lastLoginAt: timestamp("last_login_at", { withTimezone: true }),
    /** UX selection preference only — never tenant authorization or a
     *  tenant-resolution source; invalid pins are ignored at entry time. */
    defaultTenantId: uuid("default_tenant_id").references(() => tenants.id, {
      onDelete: "set null",
    }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    check(
      "platform_users_password_profile_classes_check",
      sql`${t.passwordProfileClasses} IS NULL OR ${t.passwordProfileClasses} BETWEEN 0 AND 15`,
    ),
    check(
      "platform_users_status_check",
      sql`${t.status} IN ('invited', 'active', 'disabled', 'deleted')`,
    ),
    index("platform_users_default_tenant_id_idx")
      .on(t.defaultTenantId)
      .where(sql`${t.defaultTenantId} IS NOT NULL`),
  ],
);

/** `platform_sessions` — spec 03 §2 PlatformSession: THE refresh
 *  credential; tenant sessions are its children by value ref (psid). */
export const platformSessions = catalog.table(
  "platform_sessions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    platformUserId: uuid("platform_user_id")
      .notNull()
      .references(() => platformUsers.id, { onDelete: "restrict" }),
    refreshTokenHash: text("refresh_token_hash").notNull(),
    previousRefreshTokenHashes: text("previous_refresh_token_hashes")
      .array()
      .notNull()
      .default(sql`'{}'`),
    authMethod: text("auth_method", { enum: ["password", "sso"] })
      .notNull()
      .default("password"),
    mfaVerifiedAt: timestamp("mfa_verified_at", { withTimezone: true }),
    deviceInfo: text("device_info"),
    userAgent: text("user_agent"),
    ip: inet("ip"),
    createdAt: createdAt(),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    revokedReason: text("revoked_reason"),
  },
  (t) => [
    check(
      "platform_sessions_auth_method_check",
      sql`${t.authMethod} IN ('password', 'sso')`,
    ),
    check(
      "platform_sessions_revoked_reason_check",
      sql`${t.revokedReason} IS NULL OR ${t.revokedReason} IN ('user-signout', 'admin-revoke', 'reuse-detected', 'expired', 'credential-change')`,
    ),
    index("platform_sessions_platform_user_id_idx").on(t.platformUserId),
  ],
);

/** `account_emails` — spec 03 §2 AccountEmail: one GLOBAL namespace
 *  across primary + recovery (adr/0008). */
export const accountEmails = catalog.table(
  "account_emails",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    platformUserId: uuid("platform_user_id")
      .notNull()
      .references(() => platformUsers.id, { onDelete: "restrict" }),
    email: text("email").notNull(),
    normalizedEmail: text("normalized_email").notNull(),
    kind: text("kind", { enum: ["primary", "recovery"] }).notNull(),
    verifiedAt: timestamp("verified_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    check(
      "account_emails_kind_check",
      sql`${t.kind} IN ('primary', 'recovery')`,
    ),
    unique("account_emails_normalized_email_key").on(t.normalizedEmail),
    unique("account_emails_platform_user_id_kind_key").on(
      t.platformUserId,
      t.kind,
    ),
  ],
);

/** `account_tokens` — spec 03 §2 AccountToken: reset/verify/change. */
export const accountTokens = catalog.table(
  "account_tokens",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    platformUserId: uuid("platform_user_id")
      .notNull()
      .references(() => platformUsers.id, { onDelete: "restrict" }),
    type: text("type", {
      enum: [
        "passwordReset",
        "emailVerify",
        "emailChange",
        "emailChangeRevoke",
      ],
    }).notNull(),
    targetEmail: text("target_email"),
    tokenHash: text("token_hash").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    usedAt: timestamp("used_at", { withTimezone: true }),
    status: text("status", {
      enum: ["pending", "used", "revoked", "expired"],
    }).notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    check(
      "account_tokens_type_check",
      sql`${t.type} IN ('passwordReset', 'emailVerify', 'emailChange', 'emailChangeRevoke')`,
    ),
    check(
      "account_tokens_status_check",
      sql`${t.status} IN ('pending', 'used', 'revoked', 'expired')`,
    ),
    unique("account_tokens_token_hash_key").on(t.tokenHash),
    index("account_tokens_platform_user_id_type_idx").on(
      t.platformUserId,
      t.type,
    ),
  ],
);

/** `account_password_history` — append-only (SELECT, INSERT runtime). */
export const accountPasswordHistory = catalog.table(
  "account_password_history",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    platformUserId: uuid("platform_user_id")
      .notNull()
      .references(() => platformUsers.id, { onDelete: "restrict" }),
    passwordHash: text("password_hash").notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    index("account_password_history_platform_user_id_idx").on(
      t.platformUserId,
      t.createdAt,
    ),
  ],
);

/** `mfa_recovery_codes` — one-time, hashed; runtime UPDATE is the
 *  `used_at` column grant only. */
export const mfaRecoveryCodes = catalog.table(
  "mfa_recovery_codes",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    platformUserId: uuid("platform_user_id")
      .notNull()
      .references(() => platformUsers.id, { onDelete: "restrict" }),
    codeHash: text("code_hash").notNull(),
    usedAt: timestamp("used_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    index("mfa_recovery_codes_platform_user_id_idx").on(t.platformUserId),
  ],
);

/** `user_identities` — schema only until the SSO pack. */
export const userIdentities = catalog.table(
  "user_identities",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    platformUserId: uuid("platform_user_id")
      .notNull()
      .references(() => platformUsers.id, { onDelete: "restrict" }),
    provider: text("provider", { enum: ["oidc", "saml"] }).notNull(),
    subject: text("subject").notNull(),
    tenantId: uuid("tenant_id").references(() => tenants.id),
    createdAt: createdAt(),
  },
  (t) => [
    check(
      "user_identities_provider_check",
      sql`${t.provider} IN ('oidc', 'saml')`,
    ),
    unique("user_identities_provider_subject_key").on(t.provider, t.subject),
    index("user_identities_platform_user_id_idx").on(t.platformUserId),
  ],
);

/**
 * `tenant_memberships` — spec 03 §2 TenantMembership (replaces
 * IdentityStub): the DERIVED Account → tenant picker index. Never
 * authoritative; `businessUserId` is a VALUE ref (03 §12).
 */
export const tenantMemberships = catalog.table(
  "tenant_memberships",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    platformUserId: uuid("platform_user_id")
      .notNull()
      .references(() => platformUsers.id, { onDelete: "restrict" }),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id),
    businessUserId: uuid("business_user_id").notNull(),
    status: text("status", {
      enum: ["invited", "active", "disabled"],
    }).notNull(),
    lastAccessedAt: timestamp("last_accessed_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    check(
      "tenant_memberships_status_check",
      sql`${t.status} IN ('invited', 'active', 'disabled')`,
    ),
    unique("tenant_memberships_platform_user_id_tenant_id_key").on(
      t.platformUserId,
      t.tenantId,
    ),
    index("tenant_memberships_tenant_id_idx").on(t.tenantId),
  ],
);

/** `platform_operator_grants` — operator authority is a grant. */
export const platformOperatorGrants = catalog.table(
  "platform_operator_grants",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    platformUserId: uuid("platform_user_id")
      .notNull()
      .references(() => platformUsers.id, { onDelete: "restrict" }),
    role: text("role", { enum: ["operator", "support"] }).notNull(),
    grantedAt: timestamp("granted_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    grantedBy: uuid("granted_by"),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    check(
      "platform_operator_grants_role_check",
      sql`${t.role} IN ('operator', 'support')`,
    ),
    uniqueIndex("platform_operator_grants_live_key")
      .on(t.platformUserId, t.role)
      .where(sql`${t.revokedAt} IS NULL`),
  ],
);

/**
 * `platform_deks` — spec 03 §2 PlatformDek: the platform-scope sibling
 * of `tenant_deks` (purpose 'account-mfa', envelope `pdek1.`). Same
 * KMSProvider/KEK; never shredded by tenant or Account erasure.
 */
export const platformDeks = catalog.table(
  "platform_deks",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    purpose: text("purpose").notNull(),
    wrappedDek: text("wrapped_dek").notNull(),
    kekId: text("kek_id").notNull(),
    status: text("status").notNull(),
    createdAt: createdAt(),
    rotatedAt: timestamp("rotated_at", { withTimezone: true }),
  },
  (t) => [
    check(
      "platform_deks_status_check",
      sql`${t.status} IN ('active', 'retired')`,
    ),
    uniqueIndex("platform_deks_active_key")
      .on(t.purpose)
      .where(sql`${t.status} = 'active'`),
  ],
);

/**
 * `account_auth_events` — spec 03 §2 AccountAuthEvent: global login
 * telemetry + the progressive-lockout store (failed `login` rows per
 * (account, ip) within the policy window). Append-only for runtime.
 */
export const accountAuthEvents = catalog.table(
  "account_auth_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    platformUserId: uuid("platform_user_id").references(
      () => platformUsers.id,
      { onDelete: "restrict" },
    ),
    emailAttempted: text("email_attempted"),
    eventType: text("event_type", {
      enum: [
        "login",
        "logout",
        "lockout",
        "mfa-challenge",
        "mfa-verify",
        "mfa-enroll",
        "mfa-confirm",
        "mfa-disable",
        "recovery-code",
        "token-refresh",
        "password-change",
        "password-reset-request",
        "password-reset",
        "email-verify-request",
        "email-verify",
        "email-change-request",
        "email-change",
        "email-change-revoke",
        "recovery-email-add",
        "recovery-email-remove",
        "invite-accept",
        "select-tenant",
      ],
    }).notNull(),
    success: boolean("success").notNull(),
    failureReason: text("failure_reason"),
    ip: inet("ip"),
    userAgent: text("user_agent"),
    createdAt: createdAt(),
  },
  (t) => [
    check(
      "account_auth_events_event_type_check",
      sql`${t.eventType} IN ('login', 'logout', 'lockout', 'mfa-challenge', 'mfa-verify', 'mfa-enroll', 'mfa-confirm', 'mfa-disable', 'recovery-code', 'token-refresh', 'password-change', 'password-reset-request', 'password-reset', 'email-verify-request', 'email-verify', 'email-change-request', 'email-change', 'email-change-revoke', 'recovery-email-add', 'recovery-email-remove', 'invite-accept', 'select-tenant')`,
    ),
    index("account_auth_events_lockout_idx").on(
      t.platformUserId,
      t.ip,
      t.createdAt,
    ),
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
      sql`${t.step} IN ('insertTenant', 'seed', 'entitlement', 'welcome', 'activate')`,
    ),
    check(
      "provisioning_jobs_status_check",
      sql`${t.status} IN ('pending', 'running', 'done', 'failed')`,
    ),
    // One row per (tenant, step) — spec 03 §2's "one step record per
    // tenant" made structural (migration 0015) so the runner's claim
    // UPDATE is a compare-and-set on exactly one row.
    uniqueIndex("provisioning_jobs_tenant_step_key").on(t.tenantId, t.step),
  ],
);

export const platformAuditLogs = catalog.table(
  "platform_audit_logs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    // Per-chain sequence (P1-T7, migration 0016). Nullable: the table
    // shipped with no writer — a pre-chain row is the one case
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
      sql`${t.actorType} IN ('user', 'api_user', 'system_job', 'support', 'operator')`,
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
