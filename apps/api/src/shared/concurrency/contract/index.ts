/**
 * The public record-concurrency contract (`02` §10.1/§14): what a module
 * supplies and what the platform offers back. Framework-independent by
 * rule — this folder imports only `@myofficehrm/contracts` and
 * `@myofficehrm/types` (checked by `boundaries.spec.ts`), so it can move
 * to the sdk with its first external consumer (`00` D21).
 */
export type {
  RecordActor,
  RecordContext,
  RecordRequest,
  RecordTransaction,
} from "./context.js";
export type { GuardedSave, RecordSaver } from "./guarded-save.js";
export type { RecordLockRemover } from "./record-lock.js";
export type {
  RecordRow,
  RecordTypeDefinition,
  RecordTypeRegistrar,
} from "./record-type.js";
export {
  isRecordRejectedError,
  RecordRejectedError,
  type RecordRejection,
} from "./rejection.js";
