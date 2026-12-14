import type { Request } from "express";

import {
  resolveRequestId,
  type RequestWithId,
} from "../request-id/request-id.interceptor.js";

/**
 * Request context the auth surfaces stamp on telemetry + audit rows —
 * shared by the catalog Account surface and the tenant-side surface.
 */
export interface RequestMeta {
  ip?: string;
  userAgent?: string;
  deviceInfo?: string;
  /** The request-id interceptor's value — lands on the audit row. */
  requestId?: string;
}

/** RequestMeta → the audit row's request context. */
export function auditMeta(meta: RequestMeta): {
  requestId?: string;
  ip?: string;
  userAgent?: string;
} {
  return {
    ...(meta.requestId === undefined ? {} : { requestId: meta.requestId }),
    ...(meta.ip === undefined ? {} : { ip: meta.ip }),
    ...(meta.userAgent === undefined ? {} : { userAgent: meta.userAgent }),
  };
}

export function requestIdOf(request: RequestWithId): string {
  return request.requestId ?? resolveRequestId(request);
}

/**
 * `request.ip` honors XFF only under a configured `trust proxy` —
 * telemetry records the socket address rather than attacker-chosen
 * header bytes on direct-connect installs.
 */
export function requestMeta(
  request: Request & RequestWithId,
  deviceInfo?: string,
): RequestMeta {
  const ua = request.headers["user-agent"];
  const ip = request.ip;
  return {
    ...(ip === undefined || ip === "" ? {} : { ip }),
    ...(ua === undefined ? {} : { userAgent: ua }),
    ...(deviceInfo === undefined ? {} : { deviceInfo }),
    requestId: requestIdOf(request),
  };
}
