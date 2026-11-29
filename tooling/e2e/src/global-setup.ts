import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { request } from "@playwright/test";

import { acceptInvite, canLogin } from "./api.js";
import { composeRestart, provisionTenant, psql } from "./compose.js";
import { E2E_SECRETS, MEMBER, MFA_USER, TENANTS } from "./e2e-env.js";
import type { Fixtures } from "./fixtures.js";

/**
 * e2e seed (P1-T10, 08 §2/§9) — runs once before the suite, against the
 * compose install the lane already brought up (`docker compose -p e2e
 * up --build -d`). Steps, all idempotent so re-runs on a live lane are
 * no-ops:
 *
 *  1. wait for the api through the web tier's /api/ proxy,
 *  2. provision BOTH tenants via the real CLI (the token gate is what
 *     allows tenant N+1 — a first-run install could never hold two),
 *  3. accept each admin's invite through the real endpoint,
 *  4. land the role-less fixture users via a `user_tokens` row + the
 *     same invite-accept flow — the only seam for a non-admin user
 *     while `AUTH_MAILER` is Noop (a `POST /auth/invite` token exits
 *     only through the mailer port, so it is unrecoverable; canon
 *     ships no low-privilege role — `tenant-admin` holds every seeded
 *     key, so an admin can never see PERMISSION_DENIED), then reset
 *     their MFA state — a stale lane keeps enrollment, fixtures start
 *     unenrolled,
 *  5. write `.auth/fixtures.json` — the tenant ids the specs resolve.
 */
export default async function globalSetup(): Promise<void> {
  // The credential-route buckets live in the api process by design
  // (single-instance fixed window, no shared store yet). Restarting the
  // lane's api is therefore the only honest reset seam — there is no SQL
  // rate-limit state to clear. This makes an immediate rerun converge
  // without `down -v`; the subsequent wait is the readiness proof.
  await composeRestart("api");

  // One wait covers both origins — same web/api behind the host map.
  await waitForApi(TENANTS.alpha.origin);

  // Provisioning must precede login checks — a converged tenant keeps
  // its admin; a virgin catalog needs the job first.
  const tenants: Record<string, { tenantId: string; slug: string }> = {};
  for (const t of [TENANTS.alpha, TENANTS.beta]) {
    const result = await provisionTenant({
      slug: t.slug,
      name: t.name,
      adminEmail: t.adminEmail,
      adminDisplayName: t.adminDisplayName,
      setupToken: E2E_SECRETS.setupToken,
    });
    if (result.outcome !== "active") {
      throw new Error(
        `provision ${t.slug} → ${result.outcome}: ${JSON.stringify(result)}`,
      );
    }
    tenants[t.slug] = { tenantId: result.tenantId, slug: result.slug };

    if (!(await canLogin(t, t.adminEmail, t.adminPassword))) {
      if (result.inviteToken === undefined) {
        throw new Error(
          `${t.slug}: admin cannot log in and no invite token was ` +
            `returned — the seed cannot converge`,
        );
      }
      await acceptInvite(t, {
        token: result.inviteToken,
        password: t.adminPassword,
        displayName: t.adminDisplayName,
      });
    }
  }

  // The role-less fixtures — a user_tokens invite row (token_hash =
  // sha256(raw), matching AuthTokenService.hashToken) consumed through
  // the real invite-accept endpoint: user creation is the shipped
  // path; only the token's ISSUANCE is a fixture.
  for (const user of [MEMBER, MFA_USER]) {
    if (!(await canLogin(TENANTS.alpha, user.email, user.password))) {
      const raw = `e2e-${user.email}-invite`;
      const hash = createHash("sha256").update(raw, "utf8").digest("hex");
      await psql`INSERT INTO business.user_tokens
        (tenant_id, email, type, token_hash, expires_at, status)
        VALUES (${tenants["e2e-alpha"]!.tenantId}, ${user.email},
        'invite', ${hash}, now() + interval '3 days', 'pending')
        ON CONFLICT (tenant_id, token_hash) DO NOTHING`;
      await acceptInvite(TENANTS.alpha, {
        token: raw,
        password: user.password,
        displayName: user.displayName,
      });
    }
  }

  // Fixture users always start UNENROLLED. A stale lane (re-run without
  // `down -v`) keeps the mfa spec's enrollment — canLogin() still says
  // true (mfaRequired is a 2xx), so the recreate branch above skips and
  // the spec's login() would die on mfaRequired before the enroll leg.
  await psql`UPDATE business.users
    SET mfa_enabled = false, totp_secret = NULL
    WHERE tenant_id = ${tenants["e2e-alpha"]!.tenantId}
    AND normalized_email IN (lower(${MEMBER.email}),
    lower(${MFA_USER.email}))`;

  const fixtures: Fixtures = {
    alpha: { ...tenants["e2e-alpha"]!, origin: TENANTS.alpha.origin },
    beta: { ...tenants["e2e-beta"]!, origin: TENANTS.beta.origin },
  };
  const dir = path.join(
    path.dirname(fileURLToPath(import.meta.url)),
    "..",
    ".auth",
  );
  await mkdir(dir, { recursive: true });
  await writeFile(
    path.join(dir, "fixtures.json"),
    JSON.stringify(fixtures, null, 2),
  );
}

/**
 * The web proxy is the entry point the specs use, so readiness is
 * asserted through it — `/api/health` is the resolution-exempt route
 * (no tenant needed). Bounded: the lane's `up --wait` normally lands
 * this inside ~30 s of `docker compose up` returning.
 */
async function waitForApi(origin: string): Promise<void> {
  const ctx = await request.newContext();
  const deadline = Date.now() + 120_000;
  let last = "no response";
  while (Date.now() < deadline) {
    try {
      const response = await ctx.get(`${origin}/api/health`);
      if (response.ok()) {
        await ctx.dispose();
        return;
      }
      last = `HTTP ${response.status()}`;
    } catch (error) {
      last = error instanceof Error ? error.message : String(error);
    }
    await new Promise((resolve) => setTimeout(resolve, 2_000));
  }
  await ctx.dispose();
  throw new Error(
    `api never became reachable via ${origin} — last: ${last}. ` +
      `Is the e2e compose project up? (docker compose -p e2e up --build -d)`,
  );
}
