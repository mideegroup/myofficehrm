import "reflect-metadata";

import { NestFactory } from "@nestjs/core";
import type { LogLevel } from "@nestjs/common";

import { AppModule } from "./app.module.js";
import { normalizeEmail } from "./shared/auth/password-policy.js";
import { TenantSeedRepository } from "./shared/provisioning/tenant-seed.repository.js";

/**
 * Headless seed maintenance — the upgrade path for seed-canon changes
 * (P1-T6 review): `seed refresh --tenant <id>` re-runs the canonical
 * ensure-pass on an EXISTING tenant. SEED_ROLES + SEED_PERMISSIONS +
 * grants + the PasswordPolicy singleton are idempotent `ensure*`
 * upserts, so a tenant provisioned before a later card added seed rows
 * (e.g. `settings:write` in P1-T6) converges to current canon without
 * a migration or a re-provision. The admin branch is a no-op on an
 * `active` admin — re-running never re-issues an invite.
 *
 *   pnpm -F @myofficehrm/api seed refresh --tenant <uuid>
 *     [--email admin@x --display-name "Admin"]   (only when the tenant
 *                                               has no admin yet)
 *   pnpm -F @myofficehrm/api seed demo --tenant <uuid>
 *     — P2-T5 / spec 08 §9: the OPT-IN fictional demo org (SEED_DEMO_ORG
 *     "Arcadia") — clearly-marked demo data for demo/dev installs; the
 *     neutral tenant seed stays canonical-only. Idempotent ensure pass;
 *     output is { created: {<entity>: <count>} }.
 *
 * `--tenant` defaults to TENANT_FIXED_ID on fixed deployments. When no
 * seeded admin exists the flags are required — binding tenant-admin to
 * a user is an explicit operator decision, never a silent default.
 * On the compose install: `docker compose exec api node dist/seed.js
 * refresh --tenant <id>` (or `demo`). Output is JSON; exit 0/1.
 */
const LOG_LEVELS: readonly LogLevel[] = ["warn", "error", "fatal"];

function flagValue(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  if (i < 0) return undefined;
  const v = process.argv[i + 1];
  if (v === undefined || v.startsWith("--")) return undefined;
  return v;
}

function usage(): never {
  console.error(
    "usage: seed refresh --tenant <uuid> [--email <admin email> --display-name <name>]\n" +
      "       seed demo --tenant <uuid>",
  );
  process.exit(1);
}

async function main(): Promise<void> {
  const command = process.argv[2];
  if (command !== "refresh" && command !== "demo") usage();

  const app = await NestFactory.createApplicationContext(AppModule, {
    logger: [...LOG_LEVELS],
  });
  // Read AFTER the context boot — ConfigModule.forRoot ran validateEnv,
  // which normalizes an injected "" to absent (the empty-string env
  // trap); a pre-boot read would still see the raw "".
  const tenantId = flagValue("--tenant") ?? process.env.TENANT_FIXED_ID;
  if (tenantId === undefined) usage();
  try {
    const seeds = app.get(TenantSeedRepository);
    if (command === "demo") {
      console.log(JSON.stringify(await seeds.seedDemoOrg(tenantId), null, 2));
      return;
    }
    const existing = await seeds.findAdminUser(tenantId);
    const email = flagValue("--email") ?? existing?.email ?? undefined;
    const displayName =
      flagValue("--display-name") ?? existing?.displayName ?? "Tenant Admin";
    if (email === undefined) {
      console.error(
        `tenant ${tenantId} has no seeded admin — ` +
          "pass --email and --display-name to bind one",
      );
      process.exit(1);
    }
    const result = await seeds.seedTenant(tenantId, {
      email,
      normalizedEmail: normalizeEmail(email),
      displayName,
    });
    console.log(JSON.stringify(result, null, 2));
  } finally {
    await app.close();
  }
}

main().catch((error: unknown) => {
  console.error("seed failed", error instanceof Error ? error.message : error);
  process.exit(1);
});
