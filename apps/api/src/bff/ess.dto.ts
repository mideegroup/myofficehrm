import type { Request } from "express";
import { z } from "zod";

import { validationFailed } from "../shared/auth/errors.js";
import {
  resolveRequestId,
  type RequestWithId,
} from "../shared/request-id/request-id.interceptor.js";
import {
  DOCUMENT_TYPE_KEYS,
  type DocumentType,
} from "../shared/documents/document.repository.js";

/**
 * ESS `/bff/v1/` request DTOs (P2-T11 — spec `13` §1/§5, employee-core
 * §10) — zod at the controller edge, same conventions as the domain
 * DTO files. The BFF owns ONLY wire-shape work: parsing, the upload
 * field set, and §5's per-field validation envelope — every read/
 * write delegates to the domain services.
 *
 * What's deliberately NOT in any body: `sensitive` (a self upload can
 * never write a row the §8.3 self column withholds), `view`/`status`
 * filters (the ESS list surfaces ship the live view only), and any
 * grouped profile field (Phase-3's approval-gated PATCH).
 */
const uuid = z
  .string()
  .uuid()
  .transform((value) => value.toLowerCase());
export const uuidParam = uuid;

const dateField = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "expected ISO-8601 YYYY-MM-DD")
  .refine((v) => {
    const d = new Date(`${v}T00:00:00Z`);
    return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
  }, "not a valid calendar date");
const nullableDate = dateField.nullable().optional();

const documentTypeField = z.enum(
  DOCUMENT_TYPE_KEYS as [DocumentType, ...DocumentType[]],
);

/** Multipart upload fields — the self half of `uploadFields`: no
 *  `sensitive` (always non-sensitive) — §5.2's `employeeSubmittable`
 *  gate runs at the service. */
export const essUploadFields = z.object({
  documentType: documentTypeField,
  issuingCountry: z.string().trim().max(120).optional(),
  expiryDate: nullableDate,
});
export type EssUploadFields = z.infer<typeof essUploadFields>;

/** `GET /bff/v1/documents` — cursor pagination only; the list is the
 *  caller's own LIVE non-sensitive set (no `view`/`status` knobs —
 *  §10's visibility views aren't an ESS surface). */
export const essDocumentQuery = z.object({
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(500).optional(),
  documentType: documentTypeField.optional(),
});
export type EssDocumentQuery = z.infer<typeof essDocumentQuery>;

/** `GET /bff/v1/directory` + `GET /bff/v1/team` — §5's cursor page. */
export const pageQuery = z.object({
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(500).optional(),
});
export type PageQuery = z.infer<typeof pageQuery>;

export function parseBody<S extends z.ZodType>(
  schema: S,
  body: unknown,
): z.output<S> {
  const result = schema.safeParse(body);
  if (!result.success) {
    throw validationFailed(
      result.error.issues.map((issue) => ({
        path: issue.path.join("."),
        message: issue.message,
      })),
    );
  }
  return result.data;
}

/** The request-metadata half of §5 — ip/user-agent/requestId resolved
 *  identically on every route; hoisted here so the two controllers
 *  share one definition. */
export function requestMeta(request: Request & RequestWithId) {
  const ua = request.headers["user-agent"];
  const ip = request.ip;
  return {
    ...(ip === undefined || ip === "" ? {} : { ip }),
    ...(ua === undefined ? {} : { userAgent: ua }),
    requestId: resolveRequestId(request),
  };
}
