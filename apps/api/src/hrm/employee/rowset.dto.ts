import { z } from "zod";

/**
 * employee-core §6 row-set request DTOs (P2-T8, spec 13 §5) — same
 * conventions as `employee.dto.ts`: `undefined` = absent (leave
 * unchanged), explicit `null` = clear.
 */
const uuid = z
  .string()
  .uuid()
  .transform((value) => value.toLowerCase());
const nameField = z.string().trim().min(1).max(200);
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

// ── EmployeeNote (`notes` field group — content is restricted) ─────

export const noteBody = z.object({
  body: z.string().trim().min(1).max(4000),
  pinned: z.boolean().optional(),
});
export type NoteBody = z.infer<typeof noteBody>;

export const notePatchBody = z.object({
  body: z.string().trim().min(1).max(4000).optional(),
  pinned: z.boolean().optional(),
});
export type NotePatchBody = z.infer<typeof notePatchBody>;

// ── EmergencyContact ────────────────────────────────────────────────

export const contactBody = z.object({
  name: nameField,
  relationship: z.string().trim().min(1).max(64),
  phone: z.string().trim().min(1).max(64),
  altPhone: nullableText(64),
  email: z.string().trim().email().max(320).nullable().optional(),
  isPrimary: z.boolean().optional(),
});
export type ContactBody = z.infer<typeof contactBody>;

export const contactPatchBody = z.object({
  name: nameField.optional(),
  relationship: z.string().trim().min(1).max(64).optional(),
  phone: z.string().trim().min(1).max(64).optional(),
  altPhone: nullableText(64),
  email: z.string().trim().email().max(320).nullable().optional(),
  isPrimary: z.boolean().optional(),
});
export type ContactPatchBody = z.infer<typeof contactPatchBody>;

// ── EmployeeDependent ───────────────────────────────────────────────

export const dependantBody = z
  .object({
    name: nameField,
    relationship: z.string().trim().min(1).max(64),
    dateOfBirth: dateField,
    coversFrom: nullableDate,
    coversTo: nullableDate,
  })
  .refine(
    (d) =>
      d.coversFrom === undefined ||
      d.coversFrom === null ||
      d.coversTo === undefined ||
      d.coversTo === null ||
      d.coversTo >= d.coversFrom,
    { path: ["coversTo"], message: "coversTo must be on or after coversFrom" },
  );
export type DependantBody = z.infer<typeof dependantBody>;

export const dependantPatchBody = z
  .object({
    name: nameField.optional(),
    relationship: z.string().trim().min(1).max(64).optional(),
    dateOfBirth: dateField.optional(),
    coversFrom: nullableDate,
    coversTo: nullableDate,
  })
  .refine(
    (d) =>
      d.coversFrom === undefined ||
      d.coversFrom === null ||
      d.coversTo === undefined ||
      d.coversTo === null ||
      d.coversTo >= d.coversFrom,
    { path: ["coversTo"], message: "coversTo must be on or after coversFrom" },
  );
export type DependantPatchBody = z.infer<typeof dependantPatchBody>;

// ── Skill ───────────────────────────────────────────────────────────

/**
 * §6 catalog pattern — `name` is the TYPED catalog name; the service
 * resolves it reuse-on-write (exact → redirect → create), never stores
 * it. Skill catalog names are ≤100 chars.
 */
const catalogNameField = z.string().trim().min(1).max(100);

export const skillBody = z.object({
  name: catalogNameField,
  level: z.enum(["beginner", "intermediate", "advanced", "expert"]),
  /** Decimal years — serialized numeric. */
  yearsOfExperience: z.coerce.number().min(0).max(80).nullable().optional(),
});
export type SkillBody = z.infer<typeof skillBody>;

export const skillPatchBody = z.object({
  name: catalogNameField.optional(),
  level: z.enum(["beginner", "intermediate", "advanced", "expert"]).optional(),
  yearsOfExperience: z.coerce.number().min(0).max(80).nullable().optional(),
});
export type SkillPatchBody = z.infer<typeof skillPatchBody>;

// ── Qualification ───────────────────────────────────────────────────
//
// §6 type/title split: `type` is the CLASS ("BSc") — resolved through
// the qualification_types catalog (reuse-on-write); `title` stays free
// text — the SPECIFIC attainment ("Computer Science").

export const qualificationBody = z.object({
  type: catalogNameField,
  title: nameField,
  institution: nullableText(200),
  field: nullableText(200),
  completedAt: nullableDate,
  expiryDate: nullableDate,
  attachmentFileObjectId: uuid.nullable().optional(),
});
export type QualificationBody = z.infer<typeof qualificationBody>;

export const qualificationPatchBody = z.object({
  type: catalogNameField.optional(),
  title: nameField.optional(),
  institution: nullableText(200),
  field: nullableText(200),
  completedAt: nullableDate,
  expiryDate: nullableDate,
  attachmentFileObjectId: uuid.nullable().optional(),
});
export type QualificationPatchBody = z.infer<typeof qualificationPatchBody>;

// ── Delegation (coverage — never a grant) ───────────────────────────

export const delegationBody = z
  .object({
    delegateId: uuid,
    scope: z.enum(["leaveApprovals", "attendanceApprovals", "all"]),
    fromDate: dateField,
    /** §6 — INCLUSIVE end date. */
    toDate: dateField,
  })
  .refine((d) => d.toDate >= d.fromDate, {
    path: ["toDate"],
    message: "toDate must be on or after fromDate",
  });
export type DelegationBody = z.infer<typeof delegationBody>;
