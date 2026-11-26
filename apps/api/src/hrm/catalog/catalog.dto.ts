import { z } from "zod";

/**
 * §6 tenant-catalog request DTOs (P2-T8 retrofit) — same conventions
 * as `employee.dto.ts`.
 */
const uuid = z
  .string()
  .uuid()
  .transform((value) => value.toLowerCase());

export const catalogQuery = z.object({
  /** Picker text — the auto-populate/did-you-mean input. Empty/absent
   *  lists the catalog (live first). */
  q: z.string().trim().max(200).optional(),
});
export type CatalogQuery = z.infer<typeof catalogQuery>;

export const mergeBody = z.object({
  toId: uuid,
});
export type MergeBody = z.infer<typeof mergeBody>;

export const purgeBody = z.object({
  reason: z.string().trim().min(1).max(500),
});
export type PurgeBody = z.infer<typeof purgeBody>;
