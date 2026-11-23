import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { MIGRATIONS_DIR } from "./config.js";

export type TargetSchema = "catalog" | "business";

export interface MigrationFile {
  version: number;
  target: TargetSchema;
  name: string;
  file: string;
  sql: string;
  checksum: string;
}

const FILE_RE = /^(\d{4})_(catalog|business)_([a-z0-9_]+)\.sql$/;

/**
 * Ordered directory scan — the single coordinated sequence.
 *
 * Convention: `NNNN_<catalog|business>_<name>.sql`, contiguous from
 * 0001. One numbered sequence covers BOTH schema sets; `target_schema`
 * is a tag on the step, not a separate counter (spec 14 §3 — one
 * coordinated deployment version, no per-set sequences).
 * checksum = sha256 of file bytes: applied migrations are immutable, so
 * the ledger can reject a post-apply edit.
 */
export function scanMigrations(): MigrationFile[] {
  const out: MigrationFile[] = [];
  for (const file of readdirSync(MIGRATIONS_DIR).sort()) {
    const m = FILE_RE.exec(file);
    if (!m) continue;
    const [, version, target, name] = m;
    if (version === undefined || target === undefined || name === undefined) {
      continue; // unreachable — the regex guarantees all three groups
    }
    const sql = readFileSync(join(MIGRATIONS_DIR, file), "utf8");
    out.push({
      version: Number(version),
      target: target as TargetSchema,
      name,
      file,
      sql,
      checksum: createHash("sha256").update(sql).digest("hex"),
    });
  }
  out.sort((a, b) => a.version - b.version);
  for (const [i, m] of out.entries()) {
    if (m.version !== i + 1) {
      throw new Error(
        `migration sequence must be contiguous from 0001 — ` +
          `${m.file} sits at position ${i + 1} (sequential catch-up, no version skipping — spec 14 §3)`,
      );
    }
  }
  return out;
}
