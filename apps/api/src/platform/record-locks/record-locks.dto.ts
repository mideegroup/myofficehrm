import { z } from "zod";

const uuid = z
  .string()
  .uuid()
  .transform((value) => value.toLowerCase());
const recordType = z.string().trim().min(1).max(200);

export const uuidParam = uuid;
export const recordLockKey = z.object({ recordType, recordId: uuid });

export const recordLockListQuery = z.object({
  cursor: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  /** Substring of the holder's name, the record type or the record id. */
  q: z.string().trim().min(1).max(200).optional(),
});
