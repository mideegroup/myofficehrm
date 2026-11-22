import { randomUUID } from "node:crypto";

import { REQUEST_ID_HEADER, type RequestId } from "@myofficehrm/contracts";
import type {
  CallHandler,
  ExecutionContext,
  NestInterceptor,
} from "@nestjs/common";
import { Injectable } from "@nestjs/common";
import type { Request, Response } from "express";
import type { Observable } from "rxjs";

/** Express request carrying the resolved request id. */
export type RequestWithId = Request & { requestId?: RequestId };

const REQUEST_ID_MAX_LENGTH = 128;
// Single safe token — also rejects comma-joined repeated headers and
// anything that could smuggle control chars into logs/audit entries.
const REQUEST_ID_PATTERN = /^[A-Za-z0-9_-]+$/;

/**
 * Echo the inbound `X-Request-Id` or mint a new one (spec 13 §5 — request
 * IDs echoed everywhere for support/debugging). Inbound values are echoed
 * only when they are a bounded, safe token — anything else gets a fresh id
 * rather than flowing verbatim into the response header and log pipeline.
 */
export function resolveRequestId(request: Request): RequestId {
  const inbound = request.get(REQUEST_ID_HEADER);
  return inbound !== undefined &&
    REQUEST_ID_PATTERN.test(inbound) &&
    inbound.length <= REQUEST_ID_MAX_LENGTH
    ? inbound
    : randomUUID();
}

/**
 * Sets `request.requestId` and echoes the value on the response header for
 * every request. Runs before handlers, so the exception filter reads the
 * same value when producing the canon error envelope.
 */
@Injectable()
export class RequestIdInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const http = context.switchToHttp();
    const request = http.getRequest<RequestWithId>();
    const response = http.getResponse<Response>();

    request.requestId ??= resolveRequestId(request);
    response.setHeader(REQUEST_ID_HEADER, request.requestId);

    return next.handle();
  }
}
