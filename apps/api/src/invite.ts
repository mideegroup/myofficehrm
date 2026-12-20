import "reflect-metadata";

import { NestFactory } from "@nestjs/core";
import { ConfigService } from "@nestjs/config";
import type { LogLevel } from "@nestjs/common";

import type { TenantId } from "@myofficehrm/types";

import { AccountTokenService } from "./catalog/accounts/account-token.service.js";
import { CatalogTenantDirectory } from "./catalog/tenant-directory.js";
import { AuthRepository } from "./shared/auth/auth.repository.js";
import { AuthTokenService } from "./shared/auth/auth.tokens.js";
import { normalizeEmail } from "./shared/auth/password-policy.js";
import { SYSTEM_PRINCIPAL_ID } from "@myofficehrm/db-business";

import type { Env } from "./shared/config/env.schema.js";
import { TenantContext } from "./shared/tenancy/tenant-context.js";
import type { TenantRecord } from "./shared/tenancy/tenant-directory.js";

/**
 * Headless token issuance (P2-T13 / review S5, reshaped by adr/0008) —
 * the `provision.js` sibling that unblocks multi-user installs while
 * `AUTH_MAILER` stays `NoopAuthMailer`. Boots the real module graph
 * (application context, no HTTP listener) and prints the raw token +
 * consume path. The raw value is a CREDENTIAL: response-only, never
 * logged.
 *
 *   pnpm -F @myofficehrm/api invite invite \
 *     --tenant <slug> --email <addr> [--display-name <name>]
 *   pnpm -F @myofficehrm/api invite reset --email <addr> [--base <web origin>]
 *
 * invite (TENANT-side — `business.user_tokens`, invite-only): creates
 * the `invited` principal (no Account) if absent and mints ONE live
 * invite token (`<tenantId>.<secret>`; older pending invites die). An
 * already active/disabled principal is a usage error, never a silent
 * rebind. Acceptance (`POST /api/auth/invite/accept`) links a signed-in
 * Account or creates one. `--tenant` falls back to `TENANT_FIXED_ID`.
 *
 * reset (CATALOG Account — `catalog.account_tokens`): a password-reset
 * token for the Account behind a VERIFIED address (primary or recovery).
 * Accounts are global, so no tenant is involved. Consuming it revokes
 * every platform session and never disables MFA.
 *
 * Boot warnings + the result share stdout — scripted consumers parse
 * from the first `^{` line.
 */
const LOG_LEVELS: readonly LogLevel[] = ["warn", "error", "fatal"];
/** Same 72h window as the tenant invite flow. */
const INVITE_TTL_HOURS = 72;

function flagValue(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  if (i < 0) return undefined;
  const v = process.argv[i + 1];
  // `--email --display-name x` must not swallow "--display-name" — a
  // flag's value never starts with "--" in this grammar.
  if (v === undefined || v.startsWith("--")) return undefined;
  return v;
}

function usage(): never {
  console.error(
    "usage: invite invite --email <addr> [--tenant <slug>] " +
      "[--display-name <name>]\n" +
      "       invite reset  --email <addr> [--base <web origin>]\n" +
      "       (--tenant defaults to TENANT_FIXED_ID)",
  );
  process.exit(1);
}

async function resolveTenant(
  directory: CatalogTenantDirectory,
  slug: string | undefined,
  fixedId: string | undefined,
): Promise<TenantRecord> {
  if (slug !== undefined) {
    const tenant = await directory.findTenantBySlug(slug);
    if (tenant === undefined) {
      throw new Error(`invite: no tenant for slug '${slug}'`);
    }
    return tenant;
  }
  if (fixedId !== undefined && fixedId !== "") {
    const tenant = await directory.findTenantById(fixedId as TenantId);
    if (tenant === undefined) {
      throw new Error(
        `invite: TENANT_FIXED_ID '${fixedId}' resolves no tenant`,
      );
    }
    return tenant;
  }
  usage();
}

async function write(result: unknown): Promise<void> {
  // `process.stdout` is a socket under `docker exec` — the write
  // callback is the deterministic flush (the result is the deliverable).
  await new Promise<void>((resolve) => {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`, () =>
      resolve(),
    );
  });
}

async function main(): Promise<void> {
  const command = process.argv[2];
  if (command !== "invite" && command !== "reset") usage();
  const email = flagValue("--email");
  if (email === undefined) usage();
  const base = flagValue("--base");

  // The script boots the full graph — including JobRunnerService's
  // interval driver; ORDERING IS LOAD-BEARING (validateEnv freezes env
  // when SharedModule is imported), so the env pin precedes the dynamic
  // import.
  process.env.JOBS_RUNNER_ENABLED ??= "false";
  const { AppModule } = await import("./app.module.js");

  const app = await NestFactory.createApplicationContext(AppModule, {
    logger: [...LOG_LEVELS],
  });
  try {
    const normalized = normalizeEmail(email);

    if (command === "reset") {
      const minted = await app
        .get(AccountTokenService)
        .mintPasswordResetForOperator(normalized);
      if (minted === undefined) {
        throw new Error(
          `invite: no active Account owns the verified address ${normalized} — ` +
            `reset links go only to verified addresses (adr/0008)`,
        );
      }
      const webPath = `/reset-password?token=${encodeURIComponent(minted.token)}`;
      await write({
        ok: true as const,
        type: "passwordReset" as const,
        accountId: minted.accountId,
        email: normalized,
        token: minted.token,
        expiresAt: minted.expiresAt,
        accept: {
          ...(base === undefined
            ? { webPath }
            : { link: `${base.replace(/\/+$/, "")}${webPath}` }),
          endpoint: "POST /api/auth/password-reset/confirm",
          body: { token: minted.token, newPassword: "<chosen by the user>" },
        },
      });
      process.exitCode = 0;
      return;
    }

    // The provider binds under the TENANT_DIRECTORY string token through
    // CatalogModule's global ports module; `useClass` means the resolved
    // instance IS the concrete directory.
    const directory = app.get<CatalogTenantDirectory>("TENANT_DIRECTORY");
    const context = app.get(TenantContext);
    const repo = app.get(AuthRepository);
    const tokens = app.get(AuthTokenService);
    const config = app.get(ConfigService<Env, true>);

    const tenant = await resolveTenant(
      directory,
      flagValue("--tenant"),
      config.get("TENANT_FIXED_ID", { infer: true }),
    );
    const raw = tokens.mintInviteToken(tenant.id);
    const expiresAt = new Date(Date.now() + INVITE_TTL_HOURS * 3_600_000);
    const displayName = flagValue("--display-name") ?? normalized;

    const result = await context.run(
      {
        tenantId: tenant.id,
        isolationTier: tenant.isolationTier,
        dbClusterKey: tenant.dbClusterKey,
        source: "job",
      },
      async () => {
        const user = await repo.findUserByNormalizedEmail(normalized);
        if (user !== undefined && user.status !== "invited") {
          throw new Error(
            `invite: a principal already exists for ${normalized} ` +
              `(status ${user.status}) — invite is for new or still-invited ` +
              `principals; a lost credential is an Account reset`,
          );
        }
        const issued = await repo.inviteNewPrincipal({
          email: email.trim(),
          normalizedEmail: normalized,
          displayName,
          tokenHash: tokens.hashToken(raw),
          expiresAt,
          invitedBy: SYSTEM_PRINCIPAL_ID,
          audit: {
            action: "user.invite.issue",
            actorType: "system_job",
            entityType: "userToken",
            changedFields: ["status"],
            newValues: {
              email: normalized,
              type: "invite",
              status: "pending",
              via: "invite.js",
            },
            userAgent: "invite.js",
          },
        });
        return {
          ok: true as const,
          tenant: { id: tenant.id, slug: tenant.slug },
          type: "invite" as const,
          userId: issued.user.id,
          email: normalized,
          token: raw,
          expiresAt,
          accept: {
            endpoint: "POST /api/auth/invite/accept",
            body: {
              token: raw,
              password: "<chosen by the invited person — new Account only>",
              displayName,
            },
          },
        };
      },
    );
    await write(result);
    process.exitCode = 0;
  } finally {
    await app.close();
  }
}

main().catch((error: unknown) => {
  console.error(
    "invite failed",
    error instanceof Error ? error.message : error,
  );
  process.exit(1);
});
