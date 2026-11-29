import { HttpException, HttpStatus } from "@nestjs/common";

/**
 * Notification-surface error helpers (P3-T8 — `03` §8, spec `13` §1) —
 * canon-envelope `HttpException`s, same convention as
 * `leave.errors.ts`. The surface is own-bound by construction, so the
 * only domain error is the 404: a foreign or unknown id reads the
 * same (`NOT_FOUND` — existence disclosure stays closed).
 */
export const NOTIFICATION_ERROR_CODES = {
  NOT_FOUND: "NOT_FOUND",
} as const;

export function notificationNotFound(): HttpException {
  return new HttpException(
    {
      code: NOTIFICATION_ERROR_CODES.NOT_FOUND,
      message: "notification not found",
    },
    HttpStatus.NOT_FOUND,
  );
}
