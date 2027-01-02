/**
 * REST/BFF contract canon — spec 13 §5 shapes.
 *
 * These types are the single source for wire shapes shared between api and
 * clients; implementations import them, never redefine them (AGENTS.md —
 * packages/contracts = REST/BFF API types).
 */

/** Request-correlation header echoed on every response (spec 13 §5). */
export const REQUEST_ID_HEADER = "X-Request-Id";

/** Opaque request correlation id carried in {@link REQUEST_ID_HEADER}. */
export type RequestId = string;

/** Canon error payload — machine `code` stable within a contract version. */
export interface ApiError {
  code: string;
  message: string;
  details?: unknown;
  requestId: RequestId;
}

/** Every thrown error exits in this shape (spec 13 §5). */
export interface ErrorEnvelope {
  error: ApiError;
}

/** Success envelope — `data` payload + request correlation. */
export interface DataEnvelope<T> {
  data: T;
  requestId: RequestId;
}

/** GET /health payload — liveness only; real probes land in Phase 1. */
export interface HealthData {
  service: string;
  status: "ok";
}

export * from "./auth.js";
export * from "./concurrency.js";
export * from "./ess.js";
export * from "./lookup-data.js";
export * from "./money.js";
export * from "./record-locks.js";
