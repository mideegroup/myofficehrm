import { z } from "zod";

/**
 * Env schema for the API process — fail-fast validation at boot via
 * ConfigModule.forRoot({ validate }). Keep in sync with .env.example.
 *
 * Database URLs are required (P1-T2): both executors connect through
 * them — as `app_runtime` (NOSUPERUSER NOBYPASSRLS, adr/0007). The
 * TENANT_* keys are the resolution sources in precedence order
 * (adr/0004): fixed id → host map → base-domain subdomain. Tenant
 * identity is NEVER browser-supplied (`00` §3).
 */
const envSchema = z.object({
  NODE_ENV: z
    .enum(["development", "test", "production"])
    .default("development"),
  API_PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  LOG_LEVEL: z
    .enum(["fatal", "error", "warn", "log", "debug", "verbose"])
    .default("log"),
  CATALOG_DATABASE_URL: z.url(),
  BUSINESS_DATABASE_URL: z.url(),
  // Self-hosted single-tenant deployment: every request resolves to this
  // catalog `tenants.id` (isolation tier per adr/0007).
  TENANT_FIXED_ID: z.preprocess(
    (v) => (v === "" ? undefined : v),
    z.uuid().optional(),
  ),
  // Configured host → tenant-slug mapping, JSON object
  // ({"hrm.example.com":"acme"} — parsed + validated by TenantResolver).
  TENANT_HOST_MAP: z.preprocess(
    (v) => (v === "" ? undefined : v),
    z.string().optional(),
  ),
  // SaaS addressing (F13): <slug>.<base> resolves the tenant slug.
  TENANT_BASE_DOMAIN: z.preprocess(
    (v) => (v === "" ? undefined : v),
    z.string().optional(),
  ),
});

export type Env = z.infer<typeof envSchema>;

export function validateEnv(config: Record<string, unknown>): Env {
  return envSchema.parse(config);
}
