import {
  REQUEST_ID_HEADER,
  type ApiError,
  type ConcurrentModificationError,
  type ErrorEnvelope,
  type RequestId,
} from "@myofficehrm/contracts";
import type { ArgumentsHost, ExceptionFilter } from "@nestjs/common";
import { Catch, HttpException, HttpStatus, Logger } from "@nestjs/common";
import type { Response } from "express";

import { ConcurrentModificationException } from "./concurrent-modification.js";
import {
  resolveRequestId,
  type RequestWithId,
} from "../request-id/request-id.interceptor.js";

const FALLBACK_CODE = "INTERNAL_ERROR";
const FALLBACK_MESSAGE = "Internal server error";

/**
 * Maps a thrown HttpException to the canon error fields. `code` may be
 * provided explicitly in the exception response body; otherwise it derives
 * from the HTTP status name (e.g. 404 → "NOT_FOUND").
 */
function toApiError(
  exception: HttpException,
  status: number,
  requestId: RequestId,
): ApiError {
  const response = exception.getResponse();
  const body =
    typeof response === "object" && response !== null
      ? (response as Record<string, unknown>)
      : {};

  const rawMessage = body["message"] ?? exception.message;
  const message = Array.isArray(rawMessage)
    ? "Request validation failed"
    : String(rawMessage);

  const statusName: string | undefined = HttpStatus[status];
  const code =
    typeof body["code"] === "string"
      ? body["code"]
      : (statusName ?? FALLBACK_CODE);

  const details =
    body["details"] ?? (Array.isArray(rawMessage) ? rawMessage : undefined);

  const error: ApiError = { code, message, requestId };
  if (details !== undefined) {
    error.details = details;
  }
  return error;
}

/**
 * Canon error envelope (spec 13 §5): every thrown error exits as
 * `{ "error": { code, message, details?, requestId } }`. The requestId is
 * the value the RequestIdInterceptor stashed on the request — minted here
 * as a fallback for errors thrown before the interceptor ran.
 */
@Catch()
export class CanonExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(CanonExceptionFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const request = http.getRequest<RequestWithId>();
    const response = http.getResponse<Response>();

    const requestId = (request.requestId ??= resolveRequestId(request));
    response.setHeader(REQUEST_ID_HEADER, requestId);

    let status: number;
    let error: ApiError;
    if (exception instanceof HttpException) {
      status = exception.getStatus();
      error = toApiError(exception, status, requestId);
    } else {
      status = HttpStatus.INTERNAL_SERVER_ERROR;
      this.logger.error(exception);
      error = { code: FALLBACK_CODE, message: FALLBACK_MESSAGE, requestId };
    }

    // `02` §10.1 — the conflict body carries the fresh read DTO beside
    // the canon error so the client merges without a re-fetch — but only
    // when the service embedded it: a write-only caller's bare conflict
    // must not grow a `current` key here (undefined is not a projection).
    const envelope: ErrorEnvelope | ConcurrentModificationError =
      exception instanceof ConcurrentModificationException &&
      exception.current !== undefined
        ? {
            error: error as ConcurrentModificationError["error"],
            current: exception.current,
          }
        : { error };
    response.status(status).json(envelope);
  }
}
