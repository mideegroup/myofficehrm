import { z } from "zod";

/**
 * Env schema for the API process — fail-fast validation at boot via
 * ConfigModule.forRoot({ validate }). Keep in sync with .env.example.
 * Database URLs are Phase-1 (P0-T4 non-goal) — declared optional so the
 * committed .env.example stays authoritative.
 */
const envSchema = z.object({
  NODE_ENV: z
    .enum(["development", "test", "production"])
    .default("development"),
  API_PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  LOG_LEVEL: z
    .enum(["fatal", "error", "warn", "log", "debug", "verbose"])
    .default("log"),
  CATALOG_DATABASE_URL: z.url().optional(),
  BUSINESS_DATABASE_URL: z.url().optional(),
});

export type Env = z.infer<typeof envSchema>;

export function validateEnv(config: Record<string, unknown>): Env {
  return envSchema.parse(config);
}
