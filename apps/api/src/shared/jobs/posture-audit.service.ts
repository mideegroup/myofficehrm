import { Inject, Injectable } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";

import {
  diffPosture,
  inspectPosture,
  loadCoverageConfig,
  type DriftReport,
} from "@myofficehrm/db-business";

import { getRuntimePool } from "../db/runtime-pool.js";

/**
 * §11 consistency-check — the drift/posture audit as an api-side
 * consumer (P2-T9): inspects LIVE schema posture under `app_runtime`
 * (the catalogs the inspector reads — pg_class/pg_policies/pg_roles/
 * aclexplode — are world-readable, so the runtime role sees the same
 * posture the migration-role CLI does; the earlier owner-only premise
 * guarded connection-string secrecy, not query privilege) and diffs it
 * against the reviewed `policy-coverage.json` baseline through the same
 * `diffPosture` the `migrate drift` CLI runs.
 *
 * Findings surface through the job contract — the handler stores the
 * report (`last_error` + summary), never silently.
 */
@Injectable()
export class PostureAuditService {
  constructor(@Inject(ConfigService) private readonly config: ConfigService) {}

  async audit(): Promise<DriftReport> {
    const url = this.config.get<string>("BUSINESS_DATABASE_URL");
    if (url === undefined || url === "") {
      // The spec's "assert at minimum schema-policy drift" — posture
      // inspection is impossible without a business DB; surface it as a
      // finding, not a skipped check.
      return {
        ok: false,
        checkedAt: new Date().toISOString(),
        drifts: [
          {
            kind: "role-missing",
            object: "env:BUSINESS_DATABASE_URL",
            detail: "no business runtime URL — posture cannot be inspected",
          },
        ],
      };
    }
    const posture = await inspectPosture(getRuntimePool(url));
    const drifts = diffPosture(posture, loadCoverageConfig());
    return {
      ok: drifts.length === 0,
      checkedAt: new Date().toISOString(),
      drifts,
    };
  }
}
