import type { UserId } from "@myofficehrm/types";

declare const recordTransaction: unique symbol;

/**
 * The platform's open transaction, as an opaque handle. It is valid only
 * while the callback that received it runs; it exposes no query surface
 * of its own.
 */
export interface RecordTransaction {
  readonly [recordTransaction]: true;
}

/** The caller, reduced to what every module may rely on. */
export interface RecordActor {
  readonly userId: UserId;
  hasPermission(permission: string): boolean;
}

/** Request facts a module's audit rows carry. */
export interface RecordRequest {
  readonly ip?: string;
  readonly userAgent?: string;
  readonly requestId?: string;
}

/** What every module callback receives. One context spans one save, so a
 *  module may use it as the key of a per-save cache. */
export interface RecordContext {
  readonly transaction: RecordTransaction;
  readonly actor: RecordActor;
  readonly request: RecordRequest;
}
