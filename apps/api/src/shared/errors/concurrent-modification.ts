import {
  concurrentModificationCode,
  type ConcurrentModificationCode,
} from "@myofficehrm/contracts";
import type { PreconditionedUpdateResult } from "@myofficehrm/db-business";
import { HttpException, HttpStatus } from "@nestjs/common";

/** Re-exported for domain buckets, which never import db-business
 *  directly — a preconditioned repo result passes through them typed. */
export type { PreconditionedUpdateResult };

/**
 * `02` §10.1's api half — the one way a service emits
 * `409 <DOMAIN>_CONCURRENT_MODIFICATION`.
 *
 * The 409 body is the canon envelope plus `current`: the row
 * re-serialized through the endpoint's NORMAL read projection (the same
 * DTO the client loaded), so the client's three-way merge needs no
 * re-fetch. `current` embeds EXACTLY when the caller passed the read
 * authorization the endpoint's detail read demands — read and write
 * are independent keys, so a write-only caller receives the bare
 * conflict and the payload never becomes a read oracle (the conflict
 * itself is the write path's own semantics: their save IS stale).
 * `CanonExceptionFilter` lifts {@link
 * ConcurrentModificationException.current} to the body's top level.
 *
 * 404 vs 409: the service resolves the row first (inside the row-locked
 * transaction) — missing → the domain's 404; present with a stale token
 * → 409. {@link resolvePreconditionedUpdate} applies the same split to a
 * preconditioned repo result.
 */

const DEFAULT_MESSAGE =
  "The record was modified by another user since it was loaded";

export class ConcurrentModificationException<
  T = unknown,
> extends HttpException {
  readonly code: ConcurrentModificationCode;

  constructor(
    domain: string,
    /** The endpoint's read DTO for the row as it stands now — `undefined`
     *  when the caller lacks the endpoint's read authorization. */
    readonly current: T | undefined,
    message: string = DEFAULT_MESSAGE,
  ) {
    const code = concurrentModificationCode(domain);
    super({ code, message }, HttpStatus.CONFLICT);
    this.code = code;
  }
}

/** The read projection that produced the client's DTO — reused for
 *  `current` so the conflict payload is exactly that shape. */
export type ReadSerializer<Row, View> = (row: Row) => View | Promise<View>;

export interface ConcurrencyContext<Row, View> {
  /** The surface's error-code family (`"STUDIO_MENU"`, `"EMPLOYEE"`…). */
  domain: string;
  serialize: ReadSerializer<Row, View>;
  /** Whether the caller passed the read authorization the endpoint's
   *  detail read demands. Required so every surface decides explicitly:
   *  `true` embeds the read projection as `current`; `false` skips the
   *  serialization read entirely and the conflict carries no projection. */
  embedCurrent: boolean;
  message?: string | undefined;
}

/** Throws the 409 for `row` re-serialized through the read projection —
 *  or the bare conflict when the caller is not read-authorized. */
export async function concurrentModification<Row, View>(
  row: Row,
  context: ConcurrencyContext<Row, View>,
): Promise<never> {
  throw new ConcurrentModificationException(
    context.domain,
    context.embedCurrent ? await context.serialize(row) : undefined,
    context.message,
  );
}

/**
 * Early check after the service's FOR UPDATE resolve — rejects a stale
 * token before any dependent writes run. An absent `expectedRowversion`
 * passes (per-surface rollout); the conditional UPDATE stays the
 * authority either way.
 */
export async function assertExpectedRowversion<
  Row extends { rowversion: number },
  View,
>(
  row: Row,
  expectedRowversion: number | undefined,
  context: ConcurrencyContext<Row, View>,
): Promise<void> {
  if (expectedRowversion !== undefined && row.rowversion !== expectedRowversion)
    await concurrentModification(row, context);
}

/**
 * Settles a preconditioned repo result: `updated` → the row;
 * `notFound` → the domain's 404; `conflict` → the 409 carrying
 * `current` through the read projection.
 */
export async function resolvePreconditionedUpdate<Row, View>(
  result: PreconditionedUpdateResult<Row>,
  context: ConcurrencyContext<Row, View> & {
    notFound: () => HttpException;
  },
): Promise<Row> {
  switch (result.outcome) {
    case "updated":
      return result.row;
    case "notFound":
      throw context.notFound();
    case "conflict":
      return concurrentModification(result.current, context);
  }
}
