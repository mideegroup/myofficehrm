import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";

/**
 * The seed record `global-setup` writes and every spec reads — tenant
 * ids are discovered at provision time (never hardcoded, beyond the
 * pinned fictional slugs/credentials in `e2e-env.ts`).
 */
export interface Fixtures {
  alpha: { tenantId: string; slug: string; origin: string };
  beta: { tenantId: string; slug: string; origin: string };
}

const FIXTURES_PATH = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  ".auth",
  "fixtures.json",
);

export async function loadFixtures(): Promise<Fixtures> {
  const raw = await readFile(FIXTURES_PATH, "utf8");
  return JSON.parse(raw) as Fixtures;
}
