import { z } from "zod";

import { validationFailed } from "../../shared/auth/errors.js";
import type { FileObjectRow } from "../../shared/documents/document.repository.js";
import type { ImportJobRow } from "../../shared/jobs/job.repository.js";

/**
 * The import surface's wire shapes (P2-T9, employee-core §7 + spec
 * `03` §8). The endpoints are thin: stage (multipart) → status reads →
 * confirm — the validate/execute halves ride `scheduled_jobs`.
 */

/** Multipart TEXT fields beside the `file` part — all optional. */
export const stageFields = z.object({
  /** Job-level `sendInvite` (§7.3 — flag OR column; the column wins
   *  per row when present). Multipart text parts arrive as strings. */
  sendInvite: z.enum(["true", "false"]).optional(),
  /** Confirmed header→field binding as a JSON object
   *  (`{"<header text>": "<registry field>" | "ignore"}`). Absent =
   *  auto-map by §7.2 normalization. */
  mapping: z.string().max(8192).optional(),
});
export type StageFields = z.infer<typeof stageFields>;

export const uuidParam = z.string().uuid();

export const listQuery = z.object({
  limit: z.coerce.number().int().min(1).max(100).optional(),
});
export type ListQuery = z.infer<typeof listQuery>;

export function parseBody<T>(schema: z.ZodType<T>, body: unknown): T {
  const result = schema.safeParse(body);
  if (!result.success) {
    const issues = result.error.issues.map((i) => ({
      path: i.path.join("."),
      message: i.message,
    }));
    throw validationFailed(issues);
  }
  return result.data;
}

/** §7.4's summary shape verbatim + the additive keys the dry-run
 *  carries (`preview` — the would-do report the confirm acts on;
 *  `warnings` — column-ignored notices; `fileErrors` — the
 *  file-level reject set `failed` reports). */
export interface ImportSummary {
  rowsTotal: number;
  rowsInserted: number;
  rowsUpdated: number;
  rowsSkipped: number;
  rowErrors: { row: number; field?: string; code: string; message: string }[];
  preview?: {
    row: number;
    action: "insert" | "update" | "skip" | "error";
    employeeId?: string;
    anchor?: string;
  }[];
  warnings?: { field?: string; code: string; message: string }[];
}

export function importJobDto(
  job: ImportJobRow,
  file?: FileObjectRow | undefined,
): {
  id: string;
  type: string;
  status: string;
  fileObjectId: string;
  fileStatus?: string;
  mapping: Record<string, unknown>;
  summary: ImportSummary | null;
  actorId: string;
  createdAt: string;
  updatedAt: string;
} {
  const summary = (job.summary ?? null) as ImportSummary | null;
  return {
    id: job.id,
    type: job.type,
    status: job.status,
    fileObjectId: job.fileObjectId,
    ...(file === undefined ? {} : { fileStatus: file.status }),
    mapping: job.mapping as Record<string, unknown>,
    summary,
    actorId: job.actorId,
    createdAt: job.createdAt.toISOString(),
    updatedAt: job.updatedAt.toISOString(),
  };
}
