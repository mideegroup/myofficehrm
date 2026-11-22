import { mkdirSync } from "node:fs";

import {
  adminPool,
  buildTemplates,
  databaseExists,
  dropDatabase,
  initCatalog,
  listSpikeDatabases,
  provisionTenants,
} from "./admin.js";
import { config, SCRATCH_DIR, tenantDbName } from "./config.js";
import { runFanOut } from "./migrate.js";
import {
  benchExhaustion,
  benchFootprint,
  benchLatency,
  benchMigrate,
  benchResume,
  benchResumeDeploy,
  benchResumeRunners,
  hostInfo,
  writeReport,
  type MetricReport,
} from "./metrics.js";
import type { Candidate } from "./registry.js";

/**
 * ORM spike CLI (P0-T6 / roadmap §4).
 *
 *   pnpm spike provision [n]   build templates + catalog + N tenant clones
 *   pnpm spike footprint|latency|migrate|resume|exhaustion
 *   pnpm spike all             all five suites, one results JSON
 *   pnpm spike teardown        drop every spike_* database
 *
 * Internal: `worker:migrate <candidate> <killAt> <dbs…>` is spawned by
 * the resume suite as the killable mid-fan-out child.
 */

async function main(): Promise<void> {
  const [cmd, ...rest] = process.argv.slice(2);
  mkdirSync(SCRATCH_DIR, { recursive: true });

  switch (cmd) {
    case "worker:migrate": {
      const [candidate, killAt, ...dbs] = rest;
      const r = await runFanOut(candidate as Candidate, dbs, {
        killAtTenant: Number(killAt),
      });
      console.log(
        `worker done: ${r.perDb.length} migrated, ${r.failures.length} failed`,
      );
      return;
    }

    case "provision": {
      const n = Number(rest[0] ?? config.tenantCount);
      const admin = adminPool();
      try {
        console.log("building templates + catalog…");
        await initCatalog(admin);
        await buildTemplates(admin);
        console.log(`cloning ${n} tenant DBs from ${config.tenantTemplate}…`);
        await provisionTenants(admin, n);
        console.log("done");
      } finally {
        await admin.end();
      }
      return;
    }

    case "teardown": {
      const admin = adminPool();
      try {
        const dbs = await listSpikeDatabases(admin);
        for (const db of dbs) {
          if (db === config.emptyTemplate || db === config.tenantTemplate) {
            await admin.query(`ALTER DATABASE "${db}" WITH is_template false`);
          }
          await dropDatabase(admin, db);
          console.log(`dropped ${db}`);
        }
      } finally {
        await admin.end();
      }
      return;
    }

    case "footprint":
    case "latency":
    case "migrate":
    case "migrate-deploy":
    case "migrate-runners":
    case "resume":
    case "resume-deploy":
    case "resume-runners":
    case "exhaustion":
    case "all": {
      const admin = adminPool();
      try {
        const tenantDbs = Array.from({ length: config.tenantCount }, (_, i) =>
          tenantDbName(i + 1),
        );
        if (!(await databaseExists(admin, tenantDbs[0] as string))) {
          console.error(
            "tenant DBs not provisioned — run: pnpm spike provision",
          );
          process.exit(1);
        }
        const report: MetricReport = {
          host: hostInfo(),
          suites: {},
        };
        const wanted =
          cmd === "all"
            ? ([
                "footprint",
                "latency",
                "migrate",
                "resume",
                "exhaustion",
              ] as const)
            : [cmd];
        for (const suite of wanted) {
          console.log(`\n=== ${suite} ===`);
          const t0 = Date.now();
          let result: unknown;
          if (suite === "footprint") {
            result = await benchFootprint(tenantDbs);
          } else if (suite === "latency") {
            result = await benchLatency(tenantDbs);
          } else if (suite === "migrate") {
            result = await benchMigrate();
          } else if (suite === "migrate-deploy") {
            result = await benchMigrate(["deploy"]);
          } else if (suite === "migrate-runners") {
            result = await benchMigrate(["drizzle", "prisma"]);
          } else if (suite === "resume") {
            result = await benchResume();
          } else if (suite === "resume-deploy") {
            result = await benchResumeDeploy();
          } else if (suite === "resume-runners") {
            result = await benchResumeRunners();
          } else {
            result = await benchExhaustion(tenantDbs);
          }
          report.suites[suite] = result;
          console.log(JSON.stringify(result, null, 2).slice(0, 4000));
          console.log(
            `--- ${suite} done in ${((Date.now() - t0) / 1000).toFixed(1)}s`,
          );
        }
        const file = writeReport(report);
        console.log(`\nresults → ${file}`);
      } finally {
        await admin.end();
      }
      return;
    }

    default:
      console.log(
        "usage: pnpm spike <provision [n]|footprint|latency|migrate|resume|exhaustion|all|teardown>\n" +
          "sub-suites: migrate-deploy · migrate-runners · resume-deploy · resume-runners",
      );
      process.exit(cmd ? 1 : 0);
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
