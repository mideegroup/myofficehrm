import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { MIGRATIONS_DIR } from "./config.js";
import { scanMigrations } from "./migrations.js";

/**
 * adr/0008's structural migration gate (no database needed): the global
 * Account lives in catalog, credentials never touch business tables, the
 * tenant session is a credential-free child of the platform session, and
 * the consolidated sequence stays contiguous. Live-DB behaviour
 * (grants, CHECKs, RESTRICT FKs) is covered by the DB-gated suites.
 */

const files = readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith(".sql"));
const read = (name: string) =>
  readFileSync(join(MIGRATIONS_DIR, name), "utf8").replace(/\s+/g, " ");
const byTable = (schema: string, table: string) => {
  const file = files.find((f) =>
    readFileSync(join(MIGRATIONS_DIR, f), "utf8").includes(
      `CREATE TABLE ${schema}.${table} (`,
    ),
  );
  if (file === undefined) throw new Error(`${schema}.${table}: no CREATE`);
  return { file, sql: read(file) };
};

const ACCOUNT_CHILDREN = [
  "platform_sessions",
  "account_emails",
  "account_tokens",
  "account_password_history",
  "mfa_recovery_codes",
  "user_identities",
  "tenant_memberships",
  "platform_operator_grants",
  "account_auth_events",
] as const;

describe("migration structural gates", () => {
  it("keeps one contiguous 0001–0093 sequence across both targets", () => {
    const scanned = scanMigrations(MIGRATIONS_DIR);
    expect(scanned.map((m) => m.version)).toEqual(
      Array.from({ length: 93 }, (_, i) => i + 1),
    );
    expect(scanned[0]?.file).toBe("0001_catalog_tenants.sql");
    expect(scanned.at(-1)?.file).toBe("0093_catalog_tenant_placement.sql");
  });

  it("adds adr/0010 tenant placement as an expand-only follow-up migration", () => {
    const placement = read("0093_catalog_tenant_placement.sql");
    expect(placement).toContain("target: catalog");
    expect(placement).toContain(
      "ADD COLUMN isolation_tier text NOT NULL DEFAULT 'shared'",
    );
    expect(placement).toContain(
      "ADD COLUMN db_cluster_key text NOT NULL DEFAULT 'default'",
    );
    expect(placement).toContain(
      "ADD CONSTRAINT tenants_isolation_tier_check CHECK (isolation_tier IN ('shared', 'dedicated'))",
    );
    // Expand-only: no rewrite/backfill beyond the constant defaults, and no
    // contraction hiding inside the placement step.
    expect(placement).not.toMatch(/\bUPDATE\b|\bDELETE\b|\bDROP\b/);
    // Migration immutability: the placement columns are follow-up ALTERs,
    // never an edit of the already-applied base tenants migration.
    expect(read("0001_catalog_tenants.sql")).not.toMatch(
      /isolation_tier|db_cluster_key/,
    );
  });

  it("carries the email-change/recovery vocabulary in the base CREATE scripts", () => {
    // Pre-release consolidation: the schema is authored as-designed — the
    // final vocabulary lives in the original CREATE TABLE scripts, never
    // in follow-on ALTER migrations (no production databases exist; every
    // deployment migrates fresh). emailChangeRevoke / email-change-revoke
    // are RESERVED dormant members — the reversal design was removed
    // before release (adr/0008) and no writer exists.
    const tokens = read("0005_catalog_account_tokens.sql");
    expect(tokens).toContain("'emailChangeRevoke'");
    const events = read("0012_catalog_account_auth_events.sql");
    for (const type of [
      "email-change-request",
      "email-change",
      "email-change-revoke",
      "recovery-email-add",
      "recovery-email-remove",
    ]) {
      expect(events).toContain(type);
    }
    expect(
      files.filter((f) => /alter|vocabulary|credentials_changed/.test(f)),
    ).toEqual([]);
  });

  it("retires the per-tenant credential tables and the identity stub", () => {
    for (const gone of [
      /_catalog_identity_stubs\.sql$/,
      /_business_password_history\.sql$/,
      /_business_mfa_recovery_codes\.sql$/,
      /_business_password_policies\.sql$/,
    ]) {
      expect(files.filter((f) => gone.test(f))).toEqual([]);
    }
  });

  it("every account-owned catalog FK to platform_users is ON DELETE RESTRICT", () => {
    for (const table of ACCOUNT_CHILDREN) {
      const { sql } = byTable("catalog", table);
      expect(sql, `${table}`).toMatch(
        /REFERENCES catalog\.platform_users \(id\) ON DELETE RESTRICT/,
      );
      expect(sql, `${table}`).not.toMatch(/ON DELETE CASCADE/);
    }
  });

  it("catalog tables carry no RLS and no policies (platform-global)", () => {
    for (const f of files.filter((n) => /_catalog_/.test(n))) {
      const sql = read(f);
      expect(sql, f).not.toMatch(/ROW LEVEL SECURITY/);
      expect(sql, f).not.toMatch(/CREATE POLICY/);
    }
  });

  it("the Account row holds the credential; emails are a global namespace", () => {
    const { sql } = byTable("catalog", "platform_users");
    expect(sql).toContain("password_hash text,");
    expect(sql).toContain(
      "status IN ('invited', 'active', 'disabled', 'deleted')",
    );
    expect(sql).toContain("credentials_changed_at timestamptz");
    expect(sql).not.toMatch(/\bnormalized_email\b/);
    const emails = byTable("catalog", "account_emails").sql;
    expect(emails).toContain(
      "CONSTRAINT account_emails_normalized_email_key UNIQUE (normalized_email)",
    );
    expect(emails).toContain(
      "CONSTRAINT account_emails_platform_user_id_kind_key UNIQUE (platform_user_id, kind)",
    );
    const sessions = byTable("catalog", "platform_sessions").sql;
    expect(sessions).toContain(
      "previous_refresh_token_hashes text[] NOT NULL DEFAULT '{}'",
    );
  });

  it("append-only catalog tables revoke UPDATE/DELETE from app_runtime", () => {
    for (const table of ["account_password_history", "account_auth_events"]) {
      const { sql } = byTable("catalog", table);
      expect(sql).toContain(
        `GRANT SELECT, INSERT ON catalog.${table} TO app_runtime`,
      );
      expect(sql).toContain(
        `REVOKE UPDATE, DELETE ON catalog.${table} FROM app_runtime`,
      );
    }
    const codes = byTable("catalog", "mfa_recovery_codes").sql;
    expect(codes).toContain(
      "GRANT UPDATE (used_at) ON catalog.mfa_recovery_codes TO app_runtime",
    );
  });

  it("the tenant session is a credential-free child of the platform session", () => {
    const { sql } = byTable("business", "sessions");
    expect(sql).not.toMatch(/refresh_token_hash/);
    expect(sql).toContain("platform_session_id uuid NOT NULL");
    expect(sql).toContain("idle_expires_at timestamptz NOT NULL");
    expect(sql).toContain(
      "CREATE UNIQUE INDEX sessions_tenant_platform_session_live_key ON business.sessions (tenant_id, platform_session_id) WHERE revoked_at IS NULL",
    );
    expect(sql).toContain(
      "CREATE INDEX sessions_tenant_platform_admin_revoked_idx ON business.sessions (tenant_id, platform_session_id) WHERE revoked_reason = 'admin-revoke'",
    );
  });

  it("user_tokens is invite-only and records the accepting Account by value", () => {
    const { sql } = byTable("business", "user_tokens");
    expect(sql).toContain("CHECK (type IN ('invite'))");
    expect(sql).toContain("accepted_platform_user_id uuid");
  });

  it("security_policies replaces password_policies with typed entry columns", () => {
    const { file, sql } = byTable("business", "security_policies");
    expect(file).toBe("0027_business_security_policies.sql");
    for (const col of [
      "require_mfa boolean NOT NULL DEFAULT false",
      "allowed_mfa_methods text[] NOT NULL DEFAULT '{totp}'",
      "sso_enforced boolean NOT NULL DEFAULT false",
      "max_password_age_days integer",
    ]) {
      expect(sql).toContain(col);
    }
    expect(sql).not.toMatch(/lockout_|history_count/);
  });
});
