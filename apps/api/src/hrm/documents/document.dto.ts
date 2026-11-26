import { z } from "zod";

import {
  DOCUMENT_TYPE_KEYS,
  type DocumentType,
} from "../../shared/documents/document.repository.js";
import { validationFailed } from "../../shared/auth/errors.js";

/**
 * Document request DTOs (P2-T7, spec 03 §5/§8/§10 + employee-core §5)
 * — zod at the controller edge, same convention as `employee.dto.ts`.
 *
 * The multipart upload body arrives as text fields beside the `file`
 * part (FormData — the `FileUpload` component's emit shape maps
 * straight onto it); field metadata is validated here, bytes are
 * gated at the service (§5.1 type/size/detected-MIME pipeline).
 *
 * What's deliberately NOT in any body: `storageKey`, `mimeDetected`,
 * `status`, `sizeBytes` — the pipeline owns them; and the §10
 * visibility columns, which move only through the transition
 * endpoints (never PATCH).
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
export type DocumentTypeField = z.infer<typeof documentTypeField>;

/** Multipart form fields — everything arrives as strings. `sensitive`
 *  is the one coercion: a form field can't carry a JSON boolean. */
const boolField = z.enum(["true", "false"]).transform((v) => v === "true");

export const uploadFields = z.object({
  documentType: documentTypeField,
  issuingCountry: z.string().trim().max(120).optional(),
  expiryDate: nullableDate,
  sensitive: boolField.optional(),
});
export type UploadFields = z.infer<typeof uploadFields>;

export const listQuery = z.object({
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(500).optional(),
  documentType: documentTypeField.optional(),
  /** §10's visibility view — absent = the live List view; `purged` is
   *  system-administrator-role-gated at the service. */
  view: z.enum(["list", "archived", "purged"]).optional(),
});
export type ListQuery = z.infer<typeof listQuery>;

/** Metadata PATCH — data fields only (§10: lifecycle columns move
 *  through the transition endpoints, never PATCH). JSON bodies carry
 *  real booleans — `boolField`'s string coercion is multipart-only. */
export const documentPatchBody = z.object({
  documentType: documentTypeField.optional(),
  issuingCountry: z.string().trim().max(120).nullable().optional(),
  expiryDate: nullableDate,
  sensitive: z.boolean().optional(),
});
export type DocumentPatchBody = z.infer<typeof documentPatchBody>;

/** §10 purge — the reason rides the audit payload, never a column. */
export const purgeBody = z.object({
  reason: z.string().trim().max(500),
});
export type PurgeBody = z.infer<typeof purgeBody>;

/** Bulk restore on the domain profile — `{ids}` only (no status
 *  prompt; the pipeline `status` isn't the doc's to restore). */
export const bulkRestoreBody = z.object({
  ids: z.array(uuid).min(1).max(500),
});
export type BulkRestoreBody = z.infer<typeof bulkRestoreBody>;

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
