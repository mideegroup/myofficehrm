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
  /**
   * Default true — each step runs in its own transaction (PG
   * transactional DDL). A step opts out with a `-- migrate:
   * non-transactional` header directive for statements that cannot run
   * inside a transaction (CREATE INDEX CONCURRENTLY —
   * migration-runner.md §4). Non-transactional steps cannot roll back;
   * they must be authored idempotent (… IF NOT EXISTS).
   *
   * Directive placement: scanned in the file's first HEADER_LINES (15)
   * lines only — a directive written below that is silently ignored and
   * the step runs inside a transaction (CONCURRENTLY then fails with
   * "cannot run inside a transaction block"). Keep it in the header
   * comment block.
   */
  transactional: boolean;
}

const FILE_RE = /^(\d{4})_(catalog|business)_([a-z0-9_]+)\.sql$/;
const NON_TX_RE = /^--\s*migrate:\s*non-transactional\s*$/m;
const HEADER_LINES = 15;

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
export function scanMigrations(dir = MIGRATIONS_DIR): MigrationFile[] {
  const out: MigrationFile[] = [];
  for (const file of readdirSync(dir).sort()) {
    const m = FILE_RE.exec(file);
    if (!m) continue;
    const [, version, target, name] = m;
    if (version === undefined || target === undefined || name === undefined) {
      continue; // unreachable — the regex guarantees all three groups
    }
    const sql = readFileSync(join(dir, file), "utf8");
    const header = sql.split("\n", HEADER_LINES).join("\n");
    out.push({
      version: Number(version),
      target: target as TargetSchema,
      name,
      file,
      sql,
      checksum: createHash("sha256").update(sql).digest("hex"),
      transactional: !NON_TX_RE.test(header),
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
