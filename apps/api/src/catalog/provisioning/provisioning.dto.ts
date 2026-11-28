import { z } from "zod";

import { validationFailed } from "../../shared/auth/errors.js";

/**
 * Setup-wizard request DTO (P1-T5) — the first-run provisioning contract
 * (spec 14 §1–2). `slug` follows the tenant-resolution slug alphabet the
 * resolver already enforces (lowercase dns-safe — shared/tenancy's
 * SLUG_PATTERN); `region`/`planCode` default via insertTenant.
 *
 * The `chk-` reservation keeps the migrate-check fixture namespace
 * (db-business's seedTenantFixture/dropTenantFixtures) disjoint from
 * real tenants — a real `chk-*` slug would be adopted by the next
 * fixture seed and wiped by its teardown. The literal is duplicated
 * (not imported): catalog code cannot reach db-business (AGENTS.md
 * matrix) — both sides carry the same string.
 */
export const provisionBody = z.object({
  slug: z
    .string()
    .regex(/^[a-z0-9][a-z0-9-]{0,62}$/, "slug must be lowercase dns-safe")
    .refine(
      (s) => !s.startsWith("chk-"),
      "slug prefix 'chk-' is reserved for migrate-check fixtures",
    ),
  name: z.string().min(1).max(200),
  adminEmail: z.string().min(3).max(320),
  adminDisplayName: z.string().min(1).max(200),
  region: z.string().min(1).max(64).optional(),
  planCode: z.string().min(1).max(64).optional(),
});

export type ProvisionBody = z.output<typeof provisionBody>;

/**
 * Same envelope mapping as platform/auth's `parseBody` — kept local
 * because `catalog/` cannot reach `platform/` (AGENTS.md matrix); the
 * shared `validationFailed` it delegates to stays the single error shape.
 */
export function parseSetupBody<S extends z.ZodType>(
  schema: S,
  body: unknown,
): z.output<S> {
  const result = schema.safeParse(body);
  if (!result.success) {
    throw validationFailed(
      result.error.issues.map((issue) => ({
        path: issue.path.join("."),
        message: issue.message,
      })),
    );
  }
  return result.data;
}
