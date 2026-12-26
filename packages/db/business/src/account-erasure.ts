import type pg from "pg";

import {
  ERASURE_BUSINESS_ENTRIES,
  ERASURE_CATALOG_ENTRIES,
  type ErasureSubjectRule,
} from "./erasure-manifest.js";
import { SYSTEM_PRINCIPAL_ID } from "./seed.js";
import { tx } from "./migrate/db.js";

/**
 * Principal anonymisation + Account erasure (adr/0008/0009, 03 §11) —
 * the owner-tier counterparts of `erasure.ts`'s tenant/subject walks,
 * driven by the same `ERASURE_MANIFEST`. Raw SQL on the owner connection
 * reaches the catalog tables the same way tenant teardown does; there is
 * no db-business → db-catalog import.
 */

export interface PrincipalErasureResult {
  deleted: Record<string, number>;
  retained: Record<string, number>;
  notes: string[];
}

async function pinTenant(client: pg.Client, tenantId: string): Promise<void> {
  await client.query(
    "SELECT set_config('app.current_tenant_id', $1::text, true)",
    [tenantId],
  );
}

/** The catalog `user`-scope rules — the membership index row of an
 *  anonymised principal (anonymised principals have no row). */
export function catalogUserRules(): {
  table: string;
  rule: ErasureSubjectRule;
}[] {
  return ERASURE_CATALOG_ENTRIES.flatMap((e) =>
    (e.subject ?? [])
      .filter((rule) => rule.scope === "user")
      .map((rule) => ({ table: e.table, rule })),
  );
}

/** `membership` predicate — `$1` tenant, `$2` the business principal. */
export function membershipPredicate(rule: ErasureSubjectRule): string {
  if (rule.via.kind !== "membership") {
    throw new Error(
      `erasure manifest: unsupported catalog user-scope shape (${rule.via.kind})`,
    );
  }
  return "tenant_id = $1 AND business_user_id = $2";
}

/**
 * The anonymise UPDATE for one principal — contact/display identity
 * scrubbed, `status='revoked'` (terminal), `platform_user_id` cleared,
 * hidden from directories. The row survives so every actor FK stays
 * valid. Principals carry no credential (adr/0008): nothing
 * credential-shaped exists to scrub — the Account's material is
 * {@link eraseAccountRows}' job.
 */
export async function anonymizePrincipalRow(
  client: pg.Client,
  tenantId: string,
  userId: string,
): Promise<number> {
  const res = await client.query(
    `UPDATE business.users
        SET email = NULL,
            normalized_email = NULL,
            display_name = 'Erased principal',
            status = 'revoked',
            platform_user_id = NULL,
            is_visible = false,
            rowversion = rowversion + 1,
            updated_by = $3,
            updated_at = now()
      WHERE tenant_id = $1 AND id = $2`,
    [tenantId, userId, SYSTEM_PRINCIPAL_ID],
  );
  return res.rowCount ?? 0;
}

/**
 * Principal-only anonymisation in ONE tenant — the "anonymise each
 * tenant first" leg of Account erasure (03 §11), usable for principals
 * with no employee link. Runs the manifest's `user`-scope `column`
 * delete rules (tenant sessions, invite tokens, role bindings,
 * notifications, tenant-entry telemetry, staged imports), anonymises the
 * principal, and removes its membership index row. Employee rows stay
 * (tenant data — `erase subject` is the employee path). Runs inside the
 * CALLER's transaction and pins the tenant itself.
 */
export async function anonymizeTenantPrincipal(
  client: pg.Client,
  tenantId: string,
  userId: string,
): Promise<PrincipalErasureResult> {
  await pinTenant(client, tenantId);
  const deleted: Record<string, number> = {};
  for (const entry of ERASURE_BUSINESS_ENTRIES) {
    for (const rule of entry.subject ?? []) {
      if (rule.scope !== "user" || rule.mode !== "delete") continue;
      if (rule.via.kind !== "column") continue;
      const res = await client.query(
        `DELETE FROM business.${entry.table}
          WHERE tenant_id = $1 AND ${rule.via.column} = $2`,
        [tenantId, userId],
      );
      const key = `business.${entry.table}`;
      deleted[key] = (deleted[key] ?? 0) + (res.rowCount ?? 0);
    }
  }
  const anonymised = await anonymizePrincipalRow(client, tenantId, userId);
  for (const { table, rule } of catalogUserRules()) {
    const res = await client.query(
      `DELETE FROM catalog.${table} WHERE ${membershipPredicate(rule)}`,
      [tenantId, userId],
    );
    const key = `catalog.${table}`;
    deleted[key] = (deleted[key] ?? 0) + (res.rowCount ?? 0);
  }
  return {
    deleted,
    retained: { "business.users": anonymised },
    notes: [
      `users row ${userId} anonymised in tenant ${tenantId} — principal retained for actor-FK integrity (status='revoked')`,
    ],
  };
}

// ── Account erasure (adr/0008, 03 §11 — owner-tier operator path) ───

export interface ErasureAccount {
  id: string;
  status: string;
  /** Normalized addresses — the auth-event scrub keys. */
  emails: string[];
}

/** A non-revoked principal still bound to the Account. */
export interface AccountPrincipalBinding {
  tenantId: string;
  slug: string;
  userId: string;
  status: string;
}

export class AccountErasurePreconditionError extends Error {
  constructor(readonly bindings: AccountPrincipalBinding[]) {
    super(
      `erasure: the Account still holds ${bindings.length} non-revoked ` +
        `tenant principal(s) (${bindings
          .map((b) => `${b.slug}:${b.userId}`)
          .join(", ")}) — anonymise each tenant first ` +
        `(erase subject, or --anonymize-tenants) — 03 §11`,
    );
    this.name = "AccountErasurePreconditionError";
  }
}

export async function findAccountForErasure(
  client: pg.Client,
  accountId: string,
): Promise<ErasureAccount | undefined> {
  const account = await client.query<{ id: string; status: string }>(
    `SELECT id, status FROM catalog.platform_users WHERE id = $1`,
    [accountId],
  );
  const row = account.rows[0];
  if (row === undefined) return undefined;
  const emails = await client.query<{ normalized_email: string }>(
    `SELECT normalized_email FROM catalog.account_emails
      WHERE platform_user_id = $1`,
    [accountId],
  );
  return { ...row, emails: emails.rows.map((e) => e.normalized_email) };
}

/**
 * The AUTHORITATIVE precondition read: every non-revoked principal bound
 * to the Account across every live tenant. The membership index is
 * derived (it may drift), so the walk iterates tenants and re-reads
 * `business.users` under each pinned context — FORCE RLS binds the owner
 * too, so a context-free scan would see nothing.
 */
export async function findAccountPrincipalBindings(
  client: pg.Client,
  accountId: string,
): Promise<AccountPrincipalBinding[]> {
  return tx(client, async () => {
    const tenants = await client.query<{ id: string; slug: string }>(
      `SELECT id, slug FROM catalog.tenants WHERE status <> 'deleting'`,
    );
    const out: AccountPrincipalBinding[] = [];
    for (const tenant of tenants.rows) {
      await pinTenant(client, tenant.id);
      const users = await client.query<{ id: string; status: string }>(
        `SELECT id, status FROM business.users
          WHERE tenant_id = $1 AND platform_user_id = $2
            AND status <> 'revoked'`,
        [tenant.id, accountId],
      );
      for (const u of users.rows) {
        out.push({
          tenantId: tenant.id,
          slug: tenant.slug,
          userId: u.id,
          status: u.status,
        });
      }
    }
    return out;
  });
}

/**
 * Account erasure — a TOMBSTONE, never a row delete (03 §11):
 *   1. precondition: zero non-revoked principals across tenants — or,
 *      with `anonymizeTenants`, each one is anonymised first in this tx;
 *   2. the manifest's account-scope `delete` rules in catalog order
 *      (memberships, identities, sessions, emails, tokens, password
 *      history, recovery codes, operator grants — every RESTRICT child
 *      before the Account row);
 *   3. `account_auth_events.email_attempted` scrubbed (rows bound to the
 *      Account AND misses that recorded one of its addresses);
 *   4. the Account row: status='deleted', password_hash/totp_secret/
 *      password_profile_* NULL, mfa_enabled=false, display_name scrubbed.
 * `platform_audit_logs` and `platform_deks` are never touched. One
 * transaction — the erasure commits as one act.
 */
export async function eraseAccountRows(
  client: pg.Client,
  accountId: string,
  opts: { anonymizeTenants?: boolean } = {},
): Promise<PrincipalErasureResult> {
  const bindings = await findAccountPrincipalBindings(client, accountId);
  if (bindings.length > 0 && opts.anonymizeTenants !== true) {
    throw new AccountErasurePreconditionError(bindings);
  }
  return tx(client, async () => {
    const deleted: Record<string, number> = {};
    const retained: Record<string, number> = {};
    const notes: string[] = [];
    const add = (into: Record<string, number>, key: string, n: number) => {
      into[key] = (into[key] ?? 0) + n;
    };

    const locked = await client.query<{ id: string }>(
      `SELECT id FROM catalog.platform_users WHERE id = $1 FOR UPDATE`,
      [accountId],
    );
    if (locked.rows[0] === undefined) {
      throw new Error(`erasure: account ${accountId} not found`);
    }

    for (const binding of bindings) {
      const res = await anonymizeTenantPrincipal(
        client,
        binding.tenantId,
        binding.userId,
      );
      for (const [k, v] of Object.entries(res.deleted)) add(deleted, k, v);
      for (const [k, v] of Object.entries(res.retained)) add(retained, k, v);
      notes.push(...res.notes);
    }

    // Collected BEFORE account_emails dies — the auth-event scrub keys.
    const emails = (
      await client.query<{ normalized_email: string }>(
        `SELECT normalized_email FROM catalog.account_emails
          WHERE platform_user_id = $1`,
        [accountId],
      )
    ).rows.map((r) => r.normalized_email);

    for (const entry of ERASURE_CATALOG_ENTRIES) {
      for (const rule of entry.subject ?? []) {
        if (rule.scope !== "account") continue;
        const key = `catalog.${entry.table}`;
        if (rule.mode === "delete" && rule.via.kind === "column") {
          const res = await client.query(
            `DELETE FROM catalog.${entry.table} WHERE ${rule.via.column} = $1`,
            [accountId],
          );
          add(deleted, key, res.rowCount ?? 0);
        } else if (
          rule.mode === "anonymize" &&
          rule.via.kind === "account_auth_identity"
        ) {
          const res = await client.query(
            `UPDATE catalog.account_auth_events
                SET email_attempted = NULL
              WHERE email_attempted IS NOT NULL
                AND (platform_user_id = $1 OR email_attempted = ANY($2))`,
            [accountId, emails],
          );
          add(retained, key, res.rowCount ?? 0);
        } else if (
          rule.mode === "anonymize" &&
          rule.via.kind === "self" &&
          entry.table === "platform_users"
        ) {
          const res = await client.query(
            `UPDATE catalog.platform_users
                SET status = 'deleted',
                    display_name = 'Erased account',
                    password_hash = NULL,
                    password_profile_length = NULL,
                    password_profile_classes = NULL,
                    totp_secret = NULL,
                    default_tenant_id = NULL,
                    mfa_enabled = false,
                    failed_login_attempts = 0,
                    locked_until = NULL,
                    updated_at = now()
              WHERE id = $1`,
            [accountId],
          );
          add(retained, key, res.rowCount ?? 0);
          notes.push(
            `platform_users row ${accountId} tombstoned (status='deleted', credentials scrubbed)`,
          );
        } else {
          throw new Error(
            `erasure manifest: unsupported account-scope shape (${entry.table})`,
          );
        }
      }
    }

    // Straggler sweep — an account-owned row committed mid-walk (a login
    // raced the erase) aborts; the retry re-takes it.
    const stragglers: string[] = [];
    for (const entry of ERASURE_CATALOG_ENTRIES) {
      for (const rule of entry.subject ?? []) {
        if (rule.scope !== "account" || rule.mode !== "delete") continue;
        if (rule.via.kind !== "column") continue;
        const res = await client.query<{ n: number }>(
          `SELECT count(*)::int AS n FROM catalog.${entry.table}
            WHERE ${rule.via.column} = $1`,
          [accountId],
        );
        if ((res.rows[0]?.n ?? 0) > 0)
          stragglers.push(`catalog.${entry.table}`);
      }
    }
    if (stragglers.length > 0) {
      throw new Error(
        `erasure: account rows landed mid-walk (${stragglers.join(", ")}) ` +
          `— an in-flight write raced the erase; re-run`,
      );
    }
    notes.push(
      "platform_audit_logs + platform_deks untouched (global chain / platform key material)",
    );
    return { deleted, retained, notes };
  });
}
