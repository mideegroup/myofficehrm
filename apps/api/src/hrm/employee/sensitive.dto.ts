import { z } from "zod";

/**
 * employee-core §2.3 sensitive-trio request DTOs (P2-T10, spec 13 §5) —
 * same conventions as `employee.dto.ts`/`rowset.dto.ts`: `undefined` =
 * absent (leave unchanged), explicit `null` = clear.
 *
 * `amountMinor` rides the `13` §5 money wire shape — a decimal integer
 * STRING of minor units (never a JSON number, never major units).
 * The §9-encrypted columns enter as PLAINTEXT here — the request
 * boundary is where plaintext legitimately exists; the repository
 * seals it before it becomes a row, and it never lands in a DTO,
 * audit payload, or log.
 */
const uuid = z
  .string()
  .uuid()
  .transform((value) => value.toLowerCase());
const nameField = z.string().trim().min(1).max(200);
const minorUnits = z
  .string()
  .regex(/^-?\d+$/, "expected a decimal integer string of minor units");
const currencyCode = z
  .string()
  .trim()
  .regex(/^[A-Z]{3}$/, "expected ISO-4217 alpha-3");
const dateField = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "expected ISO-8601 YYYY-MM-DD")
  .refine((v) => {
    const d = new Date(`${v}T00:00:00Z`);
    return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
  }, "not a valid calendar date");
const nullableDate = dateField.nullable().optional();
const nullableText = (max: number) =>
  z.string().trim().max(max).nullable().optional();

// ── CompensationRecord (`compensation` group — append-only) ────────

/** §2.3's shared block — the POST body AND the promotion-event's
 *  `compensation` member share this shape. `id` is server-managed:
 *  the lifecycle path pre-mints it into the event payload so the
 *  pending-apply reconstruction re-uses it (the §3.2 "comp ref"); a
 *  client-supplied id is honored verbatim (idempotent record ids). */
export const compensationBlock = z.object({
  id: uuid.optional(),
  amountMinor: minorUnits,
  currencyCode,
  payFrequency: z.enum(["hourly", "monthly", "annual"]),
  effectiveTo: nullableDate,
});
export type CompensationBlock = z.infer<typeof compensationBlock>;

export const compensationBody = z
  .object({
    effectiveFrom: dateField,
    effectiveTo: nullableDate,
    amountMinor: minorUnits,
    currencyCode,
    payFrequency: z.enum(["hourly", "monthly", "annual"]),
    reason: z.enum(["hire", "review", "promotion", "correction"]),
    /** Required iff reason=correction — names the row this one voids. */
    supersedesId: uuid.optional(),
  })
  .refine(
    (d) =>
      d.effectiveTo === undefined ||
      d.effectiveTo === null ||
      d.effectiveTo > d.effectiveFrom,
    {
      path: ["effectiveTo"],
      message: "effectiveTo must be after effectiveFrom",
    },
  )
  .refine(
    (d) => (d.reason === "correction") === (d.supersedesId !== undefined),
    {
      path: ["supersedesId"],
      message: "supersedesId is required iff reason is correction",
    },
  );
export type CompensationBody = z.infer<typeof compensationBody>;

// ── BankAccount (`financial` group — account/routing encrypted) ────

export const bankAccountBody = z.object({
  accountHolder: nameField,
  accountNumber: z.string().trim().min(4).max(64),
  routingCode: z.string().trim().min(1).max(64).nullable().optional(),
  bankName: nullableText(200),
  currencyCode: currencyCode.nullable().optional(),
  isPrimary: z.boolean().optional(),
});
export type BankAccountBody = z.infer<typeof bankAccountBody>;

export const bankAccountPatchBody = z.object({
  accountHolder: nameField.optional(),
  accountNumber: z.string().trim().min(4).max(64).optional(),
  routingCode: z.string().trim().min(1).max(64).nullable().optional(),
  bankName: nullableText(200),
  currencyCode: currencyCode.nullable().optional(),
  isPrimary: z.boolean().optional(),
});
export type BankAccountPatchBody = z.infer<typeof bankAccountPatchBody>;

// ── TaxIdentifier (`identity` group — value encrypted) ─────────────

export const taxIdentifierBody = z.object({
  /** ISO-3166 alpha-2 — plaintext (the unique + reporting axis). */
  country: z
    .string()
    .trim()
    .regex(/^[A-Za-z]{2}$/, "expected ISO-3166 alpha-2")
    .transform((v) => v.toUpperCase()),
  type: z.enum(["nationalId", "taxId", "passport", "workPermit"]),
  value: z.string().trim().min(1).max(128),
  expiryDate: nullableDate,
});
export type TaxIdentifierBody = z.infer<typeof taxIdentifierBody>;

/** country/type identify the record — a change is a new identifier
 *  (delete + create), not a patch. */
export const taxIdentifierPatchBody = z.object({
  value: z.string().trim().min(1).max(128).optional(),
  expiryDate: nullableDate,
});
export type TaxIdentifierPatchBody = z.infer<typeof taxIdentifierPatchBody>;
