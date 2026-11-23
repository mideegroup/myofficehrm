import { bootstrap, reset } from "./bootstrap.js";
import { compat } from "./compat.js";
import { assertCoverage } from "./coverage.js";
import { assertDrift } from "./drift.js";
import { isolation } from "./isolation.js";
import { apply, status } from "./runner.js";

/**
 * Migration-runner CLI (Phase-1 productized runner — packages/db/business).
 *
 *   pnpm -F @myofficehrm/db-business migrate bootstrap   roles + schemas
 *                                                      + ledger (infra/
 *                                                      runbook, superuser)
 *   pnpm -F @myofficehrm/db-business migrate apply       apply pending
 *                 [--upto N] [--kill-at N]               migrations
 *                 [--error-at N]                         (verification
 *                                                       flags — kill/
 *                                                       resume + failure
 *                                                       demos)
 *   pnpm -F @myofficehrm/db-business migrate status      ledger + pending
 *   pnpm -F @myofficehrm/db-business migrate coverage    schema-policy
 *                                                      coverage check
 *                                                      (adr/0007 cond 4)
 *   pnpm -F @myofficehrm/db-business migrate isolation   RLS isolation
 *                                                      assertions
 *                                                      (adr/0007 cond 9)
 *   pnpm -F @myofficehrm/db-business migrate compat      N/N−1 query
 *                                                      replay
 *   pnpm -F @myofficehrm/db-business migrate drift       posture drift
 *                                                      audit vs the
 *                                                      coverage baseline
 *                                                      (adr/0007 cond 5 —
 *                                                      the P1-T11 scheduler
 *                                                      wraps this command)
 *   pnpm -F @myofficehrm/db-business migrate reset       drop schemas +
 *                                                      roles (needs
 *                                                      MIGRATION_RESET_OK=1)
 *
 * Connection strings are env-only (adr/0007 cond 3): MIGRATION_ADMIN_URL,
 * MIGRATION_DATABASE_URL, BUSINESS_DATABASE_URL — see src/migrate/config.ts.
 */
async function main(): Promise<void> {
  const [cmd, ...rest] = process.argv.slice(2);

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
    case "coverage":
      return await assertCoverage();
    case "isolation":
      return await isolation();
    case "compat":
      return await compat();
    case "drift":
      return await assertDrift();
    default:
      console.log(
        "usage: migrate <bootstrap|apply|status|coverage|isolation|compat|drift|reset>\n" +
          "  apply flags: --upto N · --kill-at N · --error-at N",
      );
      process.exit(cmd ? 1 : 0);
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
