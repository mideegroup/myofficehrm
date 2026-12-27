import type { AuthPrincipal } from "../auth/principal.js";
import type { BusinessTx } from "../db/tenant-executor.js";
import type { RecordActor, RecordTransaction } from "./contract/index.js";

/**
 * The bridge between the public contract's opaque types and what modules
 * inside this repository work with. In-repo modules only: no contract
 * type or signature depends on it, and an external module has no
 * equivalent.
 */

const transactions = new WeakMap<RecordTransaction, BusinessTx>();
const principals = new WeakMap<RecordActor, AuthPrincipal>();

/** Runs `fn` with an opaque handle for `tx`; the handle stops resolving
 *  as soon as `fn` settles. */
export async function withRecordTransaction<T>(
  tx: BusinessTx,
  fn: (transaction: RecordTransaction) => Promise<T>,
): Promise<T> {
  const handle = Object.freeze({}) as RecordTransaction;
  transactions.set(handle, tx);
  try {
    return await fn(handle);
  } finally {
    transactions.delete(handle);
  }
}

export function businessTxOf(transaction: RecordTransaction): BusinessTx {
  const tx = transactions.get(transaction);
  if (tx === undefined) {
    throw new Error("the record transaction is not open");
  }
  return tx;
}

export function toRecordActor(principal: AuthPrincipal): RecordActor {
  const actor: RecordActor = Object.freeze({
    userId: principal.userId,
    hasPermission: (permission: string) =>
      principal.permissions.has(permission),
  });
  principals.set(actor, principal);
  return actor;
}

export function principalOf(actor: RecordActor): AuthPrincipal {
  const principal = principals.get(actor);
  if (principal === undefined) {
    throw new Error("the record actor was not created from an AuthPrincipal");
  }
  return principal;
}
