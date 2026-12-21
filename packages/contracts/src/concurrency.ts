import type { ApiError, ErrorEnvelope } from "./index.js";

/**
 * Optimistic-concurrency wire contract — spec `02` §10.1.
 *
 * Every mutable domain row carries a `rowversion` concurrency token the
 * repo layer bumps on every write. The wire half of the contract is
 * three shapes:
 *
 * - READ DTOs project the token ({@link RowversionedView}) — plus the
 *   last writer where the row stores one, for conflict messaging.
 * - MUTATING request bodies carry it back ({@link ExpectedRowversion})
 *   — the write is a conditional UPDATE on `rowversion = expected`.
 * - A stale token rejects the whole save with
 *   `409 <DOMAIN>_CONCURRENT_MODIFICATION` and the
 *   {@link ConcurrentModificationError} body: the canon `error` plus
 *   `current` — the row re-serialized through the endpoint's NORMAL
 *   read projection, so the client's three-way merge needs no re-fetch.
 *   `current` is embedded EXACTLY when the caller passes the read
 *   authorization the endpoint's detail read demands — read and write
 *   are independent keys, so a write-only caller receives the bare
 *   conflict and the projection never becomes a read oracle.
 *
 * Rollout is per-surface: an endpoint that has not adopted the
 * precondition keeps accepting bodies without `expectedRowversion`
 * until its aggregate lands; once it has, a precondition-less
 * interactive write is a review defect. A lane that intentionally
 * bypasses the precondition (a system write ruled always-wins) declares
 * that posture per-endpoint, never silently.
 */

/** The `error.code` suffix every domain's conflict code ends with. */
export const CONCURRENT_MODIFICATION_SUFFIX = "_CONCURRENT_MODIFICATION";

/** `<DOMAIN>_CONCURRENT_MODIFICATION` — the domain prefix is the
 *  surface's existing error-code family (`EMPLOYEE`, `STUDIO_MENU`…). */
export type ConcurrentModificationCode<Domain extends string = string> =
  `${Domain}${typeof CONCURRENT_MODIFICATION_SUFFIX}`;

/** Builds the conflict code for a domain prefix (`"EMPLOYEE"` →
 *  `"EMPLOYEE_CONCURRENT_MODIFICATION"`). */
export function concurrentModificationCode<Domain extends string>(
  domain: Domain,
): ConcurrentModificationCode<Domain> {
  return `${domain}${CONCURRENT_MODIFICATION_SUFFIX}`;
}

/** True for any domain's conflict code. */
export function isConcurrentModificationCode(
  code: string,
): code is ConcurrentModificationCode {
  return (
    code.length > CONCURRENT_MODIFICATION_SUFFIX.length &&
    code.endsWith(CONCURRENT_MODIFICATION_SUFFIX)
  );
}

/** The last writer as conflict messaging names them — resolved to a
 *  display name server-side so clients never follow-up-fetch it (the
 *  same `{id, name}` ref convention as the directory DTOs). */
export interface RowversionActor {
  id: string;
  name: string;
}

/**
 * Read-DTO mixin — every read projection of a mutable domain row
 * extends this. `rowversion` is opaque to clients: echo it back as
 * {@link ExpectedRowversion.expectedRowversion}, never compute with it.
 * `updatedBy` is present only where the row stores its last writer;
 * absent/`null` renders as "another user".
 */
export interface RowversionedView {
  rowversion: number;
  updatedBy?: RowversionActor | null | undefined;
}

/**
 * Mutating request-body mixin — the precondition. PATCH/PUT/state-
 * transition DTOs for a precondition-adopting endpoint extend this:
 *
 * ```ts
 * interface UpdateMenuBody extends ExpectedRowversion { name?: string }
 * ```
 *
 * The value is the `rowversion` from the read DTO the edit started
 * from (or from the 409 `current` on a conflict retry).
 */
export interface ExpectedRowversion {
  expectedRowversion: number;
}

/** The canon error fields of a conflict — `code` is always a
 *  `<DOMAIN>_CONCURRENT_MODIFICATION` value. */
export interface ConcurrentModificationApiError extends ApiError {
  code: ConcurrentModificationCode;
}

/**
 * The 409 body: the canon envelope plus `current` — `T` is the
 * endpoint's normal read DTO, exactly the shape the client loaded.
 * `current` is present EXACTLY when the caller passed the endpoint's
 * read authorization: interactive editors always hold it (the edit
 * started from a read), so the merge never re-fetches; a write-only
 * caller still receives the conflict — never the projection.
 */
export interface ConcurrentModificationError<
  T = unknown,
> extends ErrorEnvelope {
  error: ConcurrentModificationApiError;
  current?: T;
}

/** Structural guard for a decoded response body. The conflict code is
 *  the discriminator — `current` is absent for write-only callers. */
export function isConcurrentModificationError(
  body: unknown,
): body is ConcurrentModificationError {
  if (typeof body !== "object" || body === null) return false;
  const { error } = body as { error?: unknown };
  return (
    typeof error === "object" &&
    error !== null &&
    typeof (error as { code?: unknown }).code === "string" &&
    isConcurrentModificationCode((error as { code: string }).code)
  );
}
