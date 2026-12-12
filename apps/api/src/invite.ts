import "reflect-metadata";

import { NestFactory } from "@nestjs/core";
import { ConfigService } from "@nestjs/config";
import type { LogLevel } from "@nestjs/common";

import type { TenantId } from "@myofficehrm/types";

import { CatalogTenantDirectory } from "./catalog/tenant-directory.js";
import { AuthRepository } from "./shared/auth/auth.repository.js";
import { AuthTokenService } from "./shared/auth/auth.tokens.js";
import { normalizeEmail } from "./shared/auth/password-policy.js";
import type { Env } from "./shared/config/env.schema.js";
import { TenantContext } from "./shared/tenancy/tenant-context.js";
import type { TenantRecord } from "./shared/tenancy/tenant-directory.js";

/**
 * Headless user-token issuance (P2-T13 / review S5) — the `provision.js`
 * sibling that unblocks multi-user installs while `AUTH_MAILER` stays
 * `NoopAuthMailer` (the real mailer is deferred — P3-T8 excludes email;
 * the recorded trigger reinstates it). Boots the real module graph
 * (application context, no HTTP listener) and mints the same
 * `user_tokens` rows `/auth/invite` and `/auth/password-reset/request`
 * write — revoke-pending + insert + audit in one commit — then prints
 * the raw token + consume path. The raw value is a CREDENTIAL:
 * response-only, never logged.
 *
 *   pnpm -F @myofficehrm/api invite invite \
 *     --tenant <slug> --email <addr> [--display-name <name>]
 *   pnpm -F @myofficehrm/api invite reset \
 *     --tenant <slug> --email <addr> [--base <web origin>]
 *
 * `--tenant` falls back to `TENANT_FIXED_ID` (the canonical single-
 * tenant install needs no flag). On the compose install:
 * `docker compose exec api node dist/invite.js invite --email …`.
 *
 * Boot warnings + the result share stdout (the Nest logger writes
 * there) — scripted consumers parse from the first `^{` line, the
 * convention `provisionTenant` already uses in the e2e harness.
 *
 * invite: email-addressed token for a new user; a still-`invited`
 * existing user gets a user-bound re-issue (the seeded-admin shape) —
 * an `active`/`disabled` row is a usage error, never a silent rebind.
 * reset: bound to an EXISTING `active` user — `resetPassword` rejects
 * non-active accounts, so minting for `invited`/`disabled`
 * would print a dead link. The operator path needs no no-enumeration
 * shape (it answers the operator, not a stranger).
 *
 * Supersession: a minted link dies when a NEWER pending token of the
 * same type lands for the user — the public `password-reset/request`
 * route shares that semantic, so a stranger who knows the address can
 * invalidate an operator reset link (same exposure the mailed path
 * carries; re-run `reset` to recover). And the printed link is a live
 * credential in a URL — the web proxy keeps `/reset-password` page
 * loads out of its access log, but don't drop the link into ticket
 * systems/chat where it lingers past the 30-minute TTL.
 */
const LOG_LEVELS: readonly LogLevel[] = ["warn", "error", "fatal"];
/** Same 72h window as the T4 invite flow (platform/auth keeps its own). */
const INVITE_TTL_HOURS = 72;
/** Same 30-minute window as the reset flow. */
const RESET_TTL_MINUTES = 30;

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
      "       invite reset  --email <addr> [--tenant <slug>] " +
      "[--base <web origin>]\n" +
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

async function main(): Promise<void> {
  const command = process.argv[2];
  if (command !== "invite" && command !== "reset") usage();
  const email = flagValue("--email");
  if (email === undefined) usage();
  const base = flagValue("--base");

  // The script boots the full graph — including JobRunnerService's
  // interval driver. A seconds-long operator run must not claim real
  // jobs beside the live runner (SKIP LOCKED makes it safe but loud):
  // the spec-driven shape the runner's own suite uses. An operator-set
  // value still wins (`??=`). ORDERING IS LOAD-BEARING: ConfigModule's
  // forRoot validates env when SharedModule is IMPORTED and writes
  // validated defaults back into process.env — a static AppModule
  // import would backfill JOBS_RUNNER_ENABLED="true" before this line
  // ever ran, making the ??= dead code (R2 finding). The dynamic
  // import keeps the env assignment ahead of the freeze.
  process.env.JOBS_RUNNER_ENABLED ??= "false";
  const { AppModule } = await import("./app.module.js");

  const app = await NestFactory.createApplicationContext(AppModule, {
    logger: [...LOG_LEVELS],
  });
  try {
    // The provider binds under the TENANT_DIRECTORY string token in
    // CatalogModule (the seam is catalog/-provided); `useClass` means the
    // resolved instance IS the concrete directory. The token name itself
    // is a resolution internal — the literal never leaves this file.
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
    const normalized = normalizeEmail(email);
    const now = new Date();
    const raw = tokens.mintOpaqueToken();

    const result = await context.run(
      { tenantId: tenant.id, source: "job" },
      async () => {
        const user = await repo.findUserByNormalizedEmail(normalized);
        if (command === "invite") {
          if (user !== undefined && user.status !== "invited") {
            throw new Error(
              `invite: a user row already exists for ${normalized} ` +
                `(status ${user.status}) — invite is for new or ` +
                `still-invited users; use reset for a lost credential`,
            );
          }
          const expiresAt = new Date(
            now.getTime() + INVITE_TTL_HOURS * 3_600_000,
          );
          if (user === undefined) {
            // Email-addressed invite — the accept path creates the
            // `active` user (the /auth/invite shape).
            await repo.issueUserToken(
              {
                email: normalized,
                type: "invite",
                tokenHash: tokens.hashToken(raw),
                expiresAt,
              },
              {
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
            );
          } else {
            // Still-invited user (e.g. the seeded admin): user-bound
            // re-issue — revoke pending, mint one live token (the same
            // rule issueAdminInvite applies on provision finalize).
            // `email` carries the NORMALIZED address — `acceptInvite`
            // runs it through `findUserByNormalizedEmail` verbatim, so
            // the display-case original would miss the invited row and
            // mint a duplicate account instead of activating this one.
            await repo.issueUserToken(
              {
                userId: user.id,
                email: normalized,
                type: "invite",
                tokenHash: tokens.hashToken(raw),
                expiresAt,
              },
              {
                action: "user.invite.issue",
                actorType: "system_job",
                entityType: "userToken",
                changedFields: ["status"],
                newValues: {
                  userId: user.id,
                  email: normalized,
                  type: "invite",
                  status: "pending",
                  via: "invite.js",
                },
                userAgent: "invite.js",
              },
              { userId: user.id, type: "invite", at: now },
            );
          }
          await repo.recordAuthEvent({
            eventType: "invite",
            success: true,
            meta: { userAgent: "invite.js" },
            ...(user === undefined ? {} : { userId: user.id }),
          });
          return {
            ok: true as const,
            tenant: { id: tenant.id, slug: tenant.slug },
            type: "invite" as const,
            email: normalized,
            token: raw,
            expiresAt,
            accept: {
              endpoint: "POST /api/auth/invite/accept",
              body: {
                token: raw,
                password: "<chosen by the invited user>",
                displayName:
                  flagValue("--display-name") ?? "<the user's display name>",
              },
            },
          };
        }

        // reset — bound to an existing ACTIVE user only.
        if (user === undefined) {
          throw new Error(
            `invite: no user for ${normalized} — reset is bound to an ` +
              `existing user`,
          );
        }
        // resetPassword rejects every non-active account — minting here
        // would report success on a link the accept path then refuses.
        if (user.status !== "active") {
          throw new Error(
            `invite: ${normalized} is status '${user.status}' — reset ` +
              `links only complete for active accounts` +
              (user.status === "invited"
                ? ` (use 'invite' — the account still carries its invite)`
                : ""),
          );
        }
        const expiresAt = new Date(now.getTime() + RESET_TTL_MINUTES * 60_000);
        await repo.issueUserToken(
          {
            userId: user.id,
            type: "passwordReset",
            tokenHash: tokens.hashToken(raw),
            expiresAt,
          },
          {
            action: "user.password-reset.requested",
            actorType: "system_job",
            entityType: "userToken",
            changedFields: ["status"],
            newValues: {
              userId: user.id,
              type: "passwordReset",
              status: "pending",
              via: "invite.js",
            },
            userAgent: "invite.js",
          },
          { userId: user.id, type: "passwordReset", at: now },
        );
        await repo.recordAuthEvent({
          eventType: "password-reset-request",
          success: true,
          meta: { userAgent: "invite.js" },
          userId: user.id,
        });
        const webPath = `/reset-password?token=${encodeURIComponent(raw)}`;
        return {
          ok: true as const,
          tenant: { id: tenant.id, slug: tenant.slug },
          type: "passwordReset" as const,
          email: user.email,
          token: raw,
          expiresAt,
          accept: {
            ...(base === undefined
              ? { webPath }
              : { link: `${base.replace(/\/+$/, "")}${webPath}` }),
            endpoint: "POST /api/auth/password-reset/confirm",
            body: { token: raw, newPassword: "<chosen by the user>" },
          },
        };
      },
    );
    // `process.stdout` is a socket under `docker exec` — a bare
    // console.log + loop-drain exit can drop a still-queued write
    // (observed: minted row, zero output). The write callback is the
    // deterministic flush — the result is the deliverable.
    await new Promise<void>((resolve) => {
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`, () =>
        resolve(),
      );
    });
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
