import { ConfigService } from "@nestjs/config";

import {
  createPlatformExecutor,
  type PlatformExecutor,
} from "@myofficehrm/db-catalog";

import type { Env } from "../shared/config/env.schema.js";
import { getRuntimePool } from "../shared/db/runtime-pool.js";

/**
 * The platform executor — constructed HERE, in `catalog/`, never in
 * `shared/` and never re-exported through it (AGENTS.md structural
 * asymmetry, spec 03 §11). It sets no tenant context; business code has
 * no import path to it or to this token — the element matrix denies
 * bucket → catalog imports and the `no-restricted-imports` symbol bans
 * in `api-boundaries.mjs` deny `PLATFORM_EXECUTOR`/`platformExecutor`
 * wherever a path might exist.
 *
 * It shares the deployment's `app_runtime` pool via the URL-keyed
 * `getRuntimePool` seam — the canonical one-database deployment gives
 * it the same `pg.Pool` the tenant executor uses (adr/0004).
 */
export const PLATFORM_EXECUTOR = "PLATFORM_EXECUTOR" as const;

export const platformExecutorProvider = {
  provide: PLATFORM_EXECUTOR,
  inject: [ConfigService],
  useFactory: (config: ConfigService<Env, true>): PlatformExecutor =>
    createPlatformExecutor(
      getRuntimePool(config.get("CATALOG_DATABASE_URL", { infer: true })),
    ),
};
