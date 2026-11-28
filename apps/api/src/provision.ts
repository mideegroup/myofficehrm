import "reflect-metadata";

import { NestFactory } from "@nestjs/core";
import type { LogLevel } from "@nestjs/common";

import { provisionBody } from "./catalog/provisioning/provisioning.dto.js";
import {
  ProvisioningService,
  type ProvisionInput,
} from "./catalog/provisioning/provisioning.service.js";

/**
 * Headless tenant provisioning (P1-T5, spec 14 §1 ops discipline) — the
 * scriptable path beside the `/setup/provision` wizard seam. It boots the
 * real module graph (application context, no HTTP listener) and drives
 * the same `ProvisioningService` the endpoint does — identical gate,
 * identical ledger semantics.
 *
 *   pnpm -F @myofficehrm/api provision \
 *     --slug acme --name "Acme Ltd" \
 *     --email admin@acme.test --display-name "Acme Admin" \
 *     [--region dev] [--plan free] [--setup-token …]
 *
 * On the compose install the api image's own dist carries the same entry
 * — `docker compose exec api node dist/provision.js --slug …`. Output is
 * the ProvisionResult JSON (the ledger trace + the admin invite token —
 * treat it as a credential); exit code 0 on `active`, 2 when still
 * in-progress, 1 on failure.
 */
const LOG_LEVELS: readonly LogLevel[] = ["warn", "error", "fatal"];

function flagValue(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  if (i < 0) return undefined;
  const v = process.argv[i + 1];
  // `--slug --name x` must not swallow "--name" as the slug value — a
  // flag's value never starts with "--" in this grammar.
  if (v === undefined || v.startsWith("--")) return undefined;
  return v;
}

async function main(): Promise<void> {
  // The scriptable path runs the SAME validation as the HTTP seam —
  // raw argv must not reach insertTenant (tenants.slug carries no
  // format CHECK; a malformed slug would persist unresolvable).
  const body = provisionBody.safeParse({
    slug: flagValue("--slug"),
    name: flagValue("--name"),
    adminEmail: flagValue("--email"),
    adminDisplayName: flagValue("--display-name"),
    ...(flagValue("--region") === undefined
      ? {}
      : { region: flagValue("--region") }),
    ...(flagValue("--plan") === undefined
      ? {}
      : { planCode: flagValue("--plan") }),
  });
  if (!body.success) {
    console.error(
      "usage: provision --slug <slug> --name <org name> " +
        "--email <admin email> --display-name <admin name> " +
        "[--region <region>] [--plan <plan>] [--setup-token <token>]",
    );
    for (const issue of body.error.issues) {
      console.error(`  ${issue.path.join(".")}: ${issue.message}`);
    }
    process.exit(1);
  }

  const input: ProvisionInput = {
    ...body.data,
    ...(flagValue("--setup-token") === undefined
      ? {}
      : { setupToken: flagValue("--setup-token") }),
  };

  // Same suppression as invite.ts: a seconds-long operator run must not
  // claim real jobs beside the live runner (an operator-set value wins).
  // ORDERING IS LOAD-BEARING: ConfigModule's forRoot validates env when
  // SharedModule is IMPORTED and writes validated defaults back into
  // process.env — a static AppModule import would backfill
  // JOBS_RUNNER_ENABLED="true" before this line ever ran, making the
  // ??= dead code (R2 finding). The dynamic import keeps the env
  // assignment ahead of the freeze.
  process.env.JOBS_RUNNER_ENABLED ??= "false";
  const { AppModule } = await import("./app.module.js");

  const app = await NestFactory.createApplicationContext(AppModule, {
    logger: [...LOG_LEVELS],
  });
  try {
    const result = await app.get(ProvisioningService).provision(input);
    console.log(JSON.stringify(result, null, 2));
    process.exitCode =
      result.outcome === "active"
        ? 0
        : result.outcome === "in-progress"
          ? 2
          : 1;
  } finally {
    await app.close();
  }
}

main().catch((error: unknown) => {
  console.error(
    "provision failed",
    error instanceof Error ? error.message : error,
  );
  process.exit(1);
});
