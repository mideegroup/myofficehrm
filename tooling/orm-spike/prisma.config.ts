import { defineConfig } from "prisma/config";

// SPIKE_DEPLOY_URL is set per-tenant-DB by the benchmark when it shells
// out to `prisma migrate deploy` (migrate.ts). Generate does not need it.
export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: { path: "prisma/migrations" },
  datasource: { url: process.env.SPIKE_DEPLOY_URL ?? "" },
});
