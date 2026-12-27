import { HttpException } from "@nestjs/common";

import { isRecordRejectedError } from "./contract/index.js";

/** Rethrows what a module callback threw — its framework-independent
 *  rejection as the canon error, anything else untouched. */
export function rethrowCanon(error: unknown): never {
  if (!isRecordRejectedError(error)) throw error;
  const { status, ...body } = error.rejection;
  throw new HttpException(body, status);
}
