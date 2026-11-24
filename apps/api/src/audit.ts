import "reflect-metadata";

import type { LogLevel } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";

import { AppModule } from "./app.module.js";
import { PlatformAuditWriter } from "./catalog/audit/platform-audit-writer.js";
import { AuditWriter } from "./shared/audit/audit-writer.js";
import type { ChainVerifyResult } from "./shared/audit/verify.js";

/**
 * Headless audit-chain ops (P1-T7, spec 03 §8) — the scriptable
 * recompute-and-verify path. Boots the real module graph (application
 * context, no HTTP listener) and drives the same writers the runtime
 * services do.
 *
 *   pnpm -F @myofficehrm/api run audit verify                    all chains
 *   pnpm -F @myofficehrm/api run audit verify --tenant <id>      one tenant
 *   pnpm -F @myofficehrm/api run audit verify --platform         platform only
 *   (`run` is required — `audit` is a pnpm builtin that shadows the
 *   script name otherwise.)
 *
 * Each chain check walks rows in seq order — recomputing the canonical
 * envelope hash, checking prev_hash linkage, asserting contiguous seq —
 * and reports the FIRST divergence with the row id. Output is JSON;
 * exit 0 when every checked chain holds, 1 on any divergence.
 *
 * The honest bound (recorded in docs/architecture/audit.md): the chain
 * is tamper-EVIDENCE — a DB-level attacker who rewrites the whole tail
 * can re-chain it and nothing here disagrees. Detection bounds at the
 * earliest divergence the attacker left behind.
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
    "usage: audit verify [--tenant <id> | --platform]\n" +
      "       audit verify                     — every chain",
  );
  process.exit(1);
}

function report(result: ChainVerifyResult): void {
  console.log(JSON.stringify(result));
}

async function main(): Promise<void> {
  const command = process.argv[2];
  if (command !== "verify") usage();

  const app = await NestFactory.createApplicationContext(AppModule, {
    logger: [...LOG_LEVELS],
  });
  let ok = true;
  try {
    const tenant = flagValue("--tenant");
    const platformOnly = process.argv.includes("--platform");
    if (tenant !== undefined && platformOnly) usage();

    if (tenant !== undefined) {
      const result = await app.get(AuditWriter).verifyFor(tenant);
      report(result);
      ok = result.ok;
    } else if (platformOnly) {
      const result = await app.get(PlatformAuditWriter).verify();
      report(result);
      ok = result.ok;
    } else {
      const all = await app.get(PlatformAuditWriter).verifyAll();
      report(all.platform);
      for (const t of all.tenants) {
        console.log(JSON.stringify({ tenantId: t.tenantId, ...t.result }));
      }
      ok = all.ok;
    }
  } finally {
    await app.close();
  }
  process.exit(ok ? 0 : 1);
}

main().catch((error: unknown) => {
  console.error("audit failed", error instanceof Error ? error.message : error);
  process.exit(1);
});
