import { writeSync } from "node:fs";
import { performance } from "node:perf_hooks";
import type pg from "pg";

import { config } from "./config.js";
import { connect } from "./db.js";
import { scanMigrations } from "./migrations.js";

/**
 * The apply engine (roadmap §6, spec 03 §11, migration-runner.md §4–6):
 *
 *   scan → advisory lock → per-migration transaction → ledger write →
 *   resume on re-run.
 *
 * Concurrency: a session-scoped `pg_advisory_lock` on the migration
 * connection is held for the whole run — a second runner blocks until
 * the first finishes, then re-reads the ledger and converges. Session
 * end (normal or killed) releases it — no orphaned locks.
 *
 * Failure: each transactional migration runs in one transaction (PG
 * transactional DDL). An error rolls back that migration ONLY, writes a
 * `failed` ledger row in a fresh transaction, and aborts the run — no
 * version skipping. A mid-migration kill leaves no trace at all: the
 * open transaction aborts on disconnect and re-apply starts clean.
 * Non-transactional steps (`-- migrate:non-transactional`, §4 of the
 * doc) cannot roll back and must be authored idempotent.
 */

const LOCK_TAG = "myofficehrm-migrations";
const LOCK_SQL = `SELECT pg_advisory_lock(hashtextextended('${LOCK_TAG}', 0))`;
const UNLOCK_SQL = `SELECT pg_advisory_unlock(hashtextextended('${LOCK_TAG}', 0))`;
const KEY_SQL = `SELECT hashtextextended('${LOCK_TAG}', 0)::text AS key`;

export interface ApplyOptions {
  /** Apply only versions <= N (verification/catch-up staging). */
  upto?: number | undefined;
  /** Kill simulation — process.exit(3) mid-transaction at this version. */
  killAt?: number | undefined;
  /** Graceful failure — inject bad SQL mid-transaction at this version. */
  errorAt?: number | undefined;
}

interface LedgerRow {
  version: number;
  attempt: number;
  name: string;
  target_schema: string;
  checksum: string;
  status: "applied" | "failed";
  error: string | null;
  duration_ms: string | null;
  applied_at: string;
}

async function ledgerRows(client: pg.Client): Promise<LedgerRow[]> {
  const r = await client.query<LedgerRow>(
    `SELECT version, attempt, name, target_schema, checksum, status,
            error, duration_ms::text, applied_at::text
       FROM catalog.schema_migrations
      ORDER BY version, attempt`,
  );
  return r.rows;
}

async function recordAttempt(
  client: pg.Client,
  m: { version: number; name: string; target: string; checksum: string },
  status: "applied" | "failed",
  error: string | null,
  durationMs: number,
): Promise<void> {
  await client.query(
    `INSERT INTO catalog.schema_migrations
       (version, attempt, name, target_schema, checksum, status, error, duration_ms)
     VALUES ($1,
       (SELECT coalesce(max(attempt), 0) + 1
          FROM catalog.schema_migrations WHERE version = $1),
       $2, $3, $4, $5, $6, $7)`,
    [m.version, m.name, m.target, m.checksum, status, error, durationMs],
  );
}

export async function apply(opts: ApplyOptions = {}): Promise<void> {
  const files = scanMigrations();
  const client = await connect(config.migrationUrl);
  try {
    const key = await client.query<{ key: string }>(KEY_SQL);
    await client.query(LOCK_SQL);
    console.log(
      `advisory lock ${key.rows[0]?.key} held ` +
        `(pg_advisory_lock('${LOCK_TAG}') — concurrent runners block)`,
    );

    const applied = new Map<number, LedgerRow>();
    for (const r of await ledgerRows(client)) {
      if (r.status === "applied") applied.set(r.version, r);
    }

    // Immutability gate — an applied migration's file must not change.
    for (const f of files) {
      const row = applied.get(f.version);
      if (row && row.checksum !== f.checksum) {
        throw new Error(
          `${f.file} changed after apply ` +
            `(ledger ${row.checksum.slice(0, 12)}… ≠ file ${f.checksum.slice(0, 12)}…) — ` +
            `applied migrations are immutable; ship the change as a new number`,
        );
      }
    }

    const pending = files.filter(
      (f) =>
        !applied.has(f.version) &&
        (opts.upto === undefined || f.version <= opts.upto),
    );
    if (pending.length === 0) {
      console.log("nothing pending — schema converged");
      return;
    }

    for (const m of pending) {
      const t0 = performance.now();
      console.log(
        `applying ${m.file} (target=${m.target}` +
          `${m.transactional ? "" : ", NON-transactional — no rollback"})…`,
      );
      if (m.transactional) await client.query("BEGIN");
      try {
        await client.query(m.sql);
        if (opts.killAt === m.version) {
          writeSync(
            2,
            `  !! runner killed mid-migration at ${m.file} — process dies; ` +
              `Postgres aborts any open tx\n`,
          );
          process.exit(3);
        }
        if (opts.errorAt === m.version) {
          await client.query("SELECT migrate__deliberate_error()");
        }
        const durationMs = performance.now() - t0;
        await recordAttempt(client, m, "applied", null, durationMs);
        if (m.transactional) await client.query("COMMIT");
        console.log(`  applied in ${durationMs.toFixed(0)}ms`);
      } catch (e) {
        if (m.transactional) await client.query("ROLLBACK");
        const msg = e instanceof Error ? e.message : String(e);
        await recordAttempt(
          client,
          m,
          "failed",
          msg.split("\n")[0] ?? msg,
          performance.now() - t0,
        );
        console.error(`  FAILED: ${msg.split("\n")[0]}`);
        throw new Error(
          `migration ${m.file} failed — ` +
            (m.transactional
              ? `rolled back`
              : `non-transactional step: effects may be partial — fix forward`) +
            ` (failure recorded in ledger). Run aborts here: no version ` +
            `skipping, fix and re-run.`,
        );
      }
    }
    console.log("converged: all pending migrations applied");
  } finally {
    try {
      await client.query(UNLOCK_SQL);
    } catch {
      // session end releases the lock anyway — unlock is a courtesy
    }
    await client.end();
  }
}

export async function status(): Promise<void> {
  const files = scanMigrations();
  const client = await connect(config.migrationUrl);
  try {
    const rows = await ledgerRows(client);
    const applied = new Set(
      rows.filter((r) => r.status === "applied").map((r) => r.version),
    );
    console.log("ledger — catalog.schema_migrations:");
    if (rows.length === 0) console.log("  (empty — nothing applied yet)");
    for (const r of rows) {
      console.log(
        `  ${String(r.version).padStart(4, "0")} attempt ${r.attempt} ` +
          `${r.status.padEnd(7)} ${r.target_schema.padEnd(8)} ${r.name}` +
          (r.error ? ` — ${r.error}` : ""),
      );
    }
    const pending = files
      .filter((f) => !applied.has(f.version))
      .map((f) => f.file);
    console.log(
      `pending: ${pending.length > 0 ? pending.join(", ") : "none — converged"}`,
    );
  } finally {
    await client.end();
  }
}
