import { z } from "zod";

import { validationFailed } from "../../shared/auth/errors.js";

/** `GET /consistency/findings` — the §6.4/§11 findings surface
 *  (P3-T6's S3 item). `status` partitions open vs resolved (default:
 *  open — the live set is what an operator checks); `kind` narrows
 *  to one assertion class; `cursor`/`limit` are the standard
 *  keyset page controls. */
export const listFindingsQuery = z.object({
  status: z.enum(["open", "resolved"]).optional(),
  kind: z.string().optional(),
  cursor: z.string().uuid().optional(),
  limit: z.coerce.number().int().min(1).max(500).optional(),
});
export type ListFindingsQuery = z.infer<typeof listFindingsQuery>;

/** Query validation → canon `VALIDATION_FAILED` (spec 13 §5). */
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
