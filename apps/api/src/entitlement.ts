import "reflect-metadata";

import { readFile } from "node:fs/promises";

import { NestFactory } from "@nestjs/core";
import { ConfigService } from "@nestjs/config";
import type { LogLevel } from "@nestjs/common";

import { AppModule } from "./app.module.js";
import {
  canonicalTenantId,
  EntitlementService,
} from "./catalog/entitlement/entitlement.service.js";
import type { Env } from "./shared/config/env.schema.js";

/**
 * Headless entitlement ops (P1-T6, adr/0005) — the scriptable path
 * beside the `/entitlement/*` admin routes. Boots the real module graph
 * (application context, no HTTP listener) and drives the same
 * `EntitlementService` the endpoints do.
 *
 *   pnpm -F @myofficehrm/api entitlement upload --file <license.jwt>
 *   pnpm -F @myofficehrm/api entitlement refresh [--tenant <id>|--slug <slug>]
 *
 * `upload` is the documented self-hosted flow (spec 12 §4): it requires
 * TENANT_FIXED_ID (the license binds that tenant) — verify → store →
 * snapshot, offline, no phone-home. `refresh` re-resolves the topology's
 * source and rewrites the snapshot: fixed deployments re-verify the
 * stored token; SaaS needs `--tenant`/`--slug` (or TENANT_FIXED_ID).
 *
 * On the compose install: `docker compose exec api node
 * dist/entitlement.js upload --file /path/license.jwt`. Output is the
 * resulting snapshot JSON; exit 0 on success, 1 on failure.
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
    "usage: entitlement upload --file <license.jwt>\n" +
      "       entitlement refresh [--tenant <id> | --slug <slug>]",
  );
  process.exit(1);
}

async function main(): Promise<void> {
  const command = process.argv[2];
  const app = await NestFactory.createApplicationContext(AppModule, {
    logger: [...LOG_LEVELS],
  });
  try {
    const entitlement = app.get(EntitlementService);
    const fixedId = app
      .get(ConfigService<Env, true>)
      .get("TENANT_FIXED_ID", { infer: true });

    if (command === "upload") {
      const file = flagValue("--file");
      if (file === undefined || fixedId === undefined) usage();
      const token = (await readFile(file, "utf8")).trim();
      const snapshot = await entitlement.uploadLicense(fixedId, token);
      console.log(JSON.stringify(snapshot, null, 2));
      return;
    }

    if (command === "refresh") {
      const tenantArg = flagValue("--tenant");
      const tenant =
        tenantArg === undefined ? fixedId : canonicalTenantId(tenantArg);
      const slug = flagValue("--slug");
      const snapshot =
        tenant !== undefined
          ? await entitlement.refreshSnapshot(tenant)
          : slug !== undefined
            ? await entitlement.refreshBySlug(slug)
            : usage();
      console.log(JSON.stringify(snapshot, null, 2));
      return;
    }

    usage();
  } finally {
    await app.close();
  }
}

main().catch((error: unknown) => {
  console.error(
    "entitlement failed",
    error instanceof Error ? error.message : error,
  );
  process.exit(1);
});
