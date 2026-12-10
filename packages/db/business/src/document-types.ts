/**
 * `documentType` starter vocabulary (employee-core §5.2 [DECIDED],
 * mirrored by the employee_documents CHECK) — schema-domain canon, same
 * posture as `seed.ts`: the Phase-2 column is plain text against the
 * starter enum; tenant-extensible types arrive via the Phase-4 config
 * layer (`04` entities), never by writing a new literal into a row.
 *
 * `employeeSubmittable` is per-TYPE (03 §5's field comment is literal:
 * "per documentType") — ESS `POST /documents` (P2-T11) accepts only
 * submittable types; HR-side upload accepts all six. Starter ruling:
 * HR-issued records (`contract`, `policy`) are NOT submittable —
 * an employee does not create their own contract; identity/
 * qualification evidence (`idCopy`, `visa`, `certification`) and the
 * `other` bucket are.
 */
export interface DocumentTypeDef {
  readonly key: DocumentType;
  /** ESS self-upload eligible (`13` §1, employee-core §5.2). */
  readonly employeeSubmittable: boolean;
}

export type DocumentType =
  "contract" | "idCopy" | "visa" | "certification" | "policy" | "other";

export const DOCUMENT_TYPES: readonly DocumentTypeDef[] = [
  { key: "contract", employeeSubmittable: false },
  { key: "idCopy", employeeSubmittable: true },
  { key: "visa", employeeSubmittable: true },
  { key: "certification", employeeSubmittable: true },
  { key: "policy", employeeSubmittable: false },
  { key: "other", employeeSubmittable: true },
] as const;

export const DOCUMENT_TYPE_KEYS: readonly DocumentType[] = DOCUMENT_TYPES.map(
  (t) => t.key,
);

export function isDocumentType(value: string): value is DocumentType {
  return (DOCUMENT_TYPE_KEYS as readonly string[]).includes(value);
}

export function documentTypeDef(key: DocumentType): DocumentTypeDef {
  return DOCUMENT_TYPES.find((t) => t.key === key)!;
}
