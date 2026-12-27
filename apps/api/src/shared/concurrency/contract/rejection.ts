/** A refusal in the canon error vocabulary (`13` §5). */
export interface RecordRejection {
  readonly status: 403 | 404 | 409 | 422;
  readonly code: string;
  readonly message: string;
  readonly details?: unknown;
}

const NAME = "RecordRejectedError";

/**
 * The framework-independent way for a module callback to refuse a save —
 * its 404, 403, state conflict or validation failure. The platform turns
 * it into the canon error response.
 */
export class RecordRejectedError extends Error {
  override readonly name = NAME;

  constructor(readonly rejection: RecordRejection) {
    super(rejection.message);
  }
}

/** Matches by name rather than `instanceof`: a separately packaged module
 *  may carry its own copy of the class. */
export function isRecordRejectedError(
  error: unknown,
): error is RecordRejectedError {
  return error instanceof Error && error.name === NAME && "rejection" in error;
}
