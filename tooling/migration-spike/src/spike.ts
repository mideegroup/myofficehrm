import { mkdirSync } from "node:fs";

import { bootstrap, reset } from "./bootstrap.js";
import { compat } from "./compat.js";
import { SCRATCH_DIR } from "./config.js";
import { coverage, coverageRogue } from "./coverage.js";
import { provision } from "./provision.js";
import { rlsProof } from "./rls-proof.js";
import { apply, status } from "./runner.js";

/**
 * Migration-spike CLI (P0-T7 / roadmap §6).
 *
 *   pnpm spike bootstrap                      roles + schemas + ledger
 *                                             (infra/runbook, superuser)
 *   pnpm spike apply [--upto N]               apply pending migrations
 *                    [--kill-at N]             — process dies mid-tx
 *                    [--error-at N]            — bad SQL mid-tx → failed row
 *   pnpm spike status                         ledger + pending
 *   pnpm spike provision <slug> <name>        INSERT tenants + seed (app_runtime)
 *   pnpm spike coverage                       schema-policy coverage check
 *   pnpm spike coverage:rogue                 rogue table → FAIL → cleanup
 *   pnpm spike rls                            RLS isolation proof per role
 *   pnpm spike compat                         N/N−1 query replay
 *   pnpm spike reset                          drop schemas + roles (scratch)
 */
async function main(): Promise<void> {
  const [cmd, ...rest] = process.argv.slice(2);
  mkdirSync(SCRATCH_DIR, { recursive: true });

  const flag = (name: string): number | undefined => {
    const i = rest.indexOf(name);
    if (i < 0) return undefined;
    const v = Number(rest[i + 1]);
    if (!Number.isInteger(v)) throw new Error(`${name} needs an integer`);
    return v;
  };

  switch (cmd) {
    case "bootstrap":
      return await bootstrap();
    case "reset":
      return await reset();
    case "apply":
      return await apply({
        upto: flag("--upto"),
        killAt: flag("--kill-at"),
        errorAt: flag("--error-at"),
      });
    case "status":
      return await status();
    case "provision": {
      const [slug, ...nameParts] = rest;
      if (slug === undefined || nameParts.length === 0) {
        throw new Error("usage: pnpm spike provision <slug> <name>");
      }
      return await provision(slug, nameParts.join(" "));
    }
    case "coverage":
      process.exitCode = (await coverage()) ? 0 : 1;
      return;
    case "coverage:rogue":
      return await coverageRogue();
    case "rls":
      return await rlsProof();
    case "compat":
      return await compat();
    default:
      console.log(
        "usage: pnpm spike <bootstrap|apply|status|provision|coverage|coverage:rogue|rls|compat|reset>\n" +
          "  apply flags: --upto N · --kill-at N · --error-at N",
      );
      process.exit(cmd ? 1 : 0);
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
