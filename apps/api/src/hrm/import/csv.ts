/**
 * employee-core §7.1–7.2 — the CSV half of the import surface.
 *
 * §7.1: UTF-8 (BOM tolerated), comma delimiter, RFC-4180 quoting,
 * header row mandatory — other delimiters/encodings are FILE-level
 * errors at `validating`, never row errors.
 * §7.2: header normalization (case/whitespace/`_`/`-` interchangeable)
 * over the FIXED registry; unknown columns → `column-ignored` warnings,
 * never errors; strict cell formats (ISO dates, the boolean vocab).
 */

export interface CsvFile {
  /** Raw header cells, trimmed (mapping keys — the confirmed binding
   *  records the header text, not the normalized form). */
  headers: string[];
  /** Data rows — one string[] per CSV record, arity === headers.length
   *  (short rows pad to arity; over-long rows truncate — the row
   *  reports `column-count` instead of silently dropping cells). */
  rows: { line: number; cells: string[]; arityError: boolean }[];
  fileErrors: { code: string; message: string }[];
}

const MAX_FIELD = 32 * 1024; // a single cell past 32 KiB is a parse blowup
const MAX_CELLS = 512; // wider-than-registry rows are ignored-column warnings
const MAX_TOTAL = 10 * 1024 * 1024; // §7.4 — the byte cap is a file error

export function parseCsv(bytes: Buffer, opts?: { maxRows?: number }): CsvFile {
  const fileErrors: CsvFile["fileErrors"] = [];
  const maxRows = opts?.maxRows;
  if (bytes.length === 0) {
    return {
      headers: [],
      rows: [],
      fileErrors: [{ code: "empty-file", message: "the file is empty" }],
    };
  }
  if (bytes.length > MAX_TOTAL) {
    return {
      headers: [],
      rows: [],
      fileErrors: [
        {
          code: "file-too-large",
          message: `file is ${bytes.length} bytes — the §7.4 cap is ${MAX_TOTAL}`,
        },
      ],
    };
  }
  // §7.1 — UTF-8, BOM tolerated; a fatal decode = wrong encoding.
  const raw = bytes.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf]))
    ? bytes.subarray(3)
    : bytes;
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(raw);
  } catch {
    return {
      headers: [],
      rows: [],
      fileErrors: [
        {
          code: "unsupported-encoding",
          message:
            "file is not valid UTF-8 (BOM tolerated; other encodings reject)",
        },
      ],
    };
  }

  // RFC-4180 scanner — quoted fields carry commas/newlines/`""` escapes.
  const records: { line: number; cells: string[] }[] = [];
  let cells: string[] = [];
  let field = "";
  let inQuotes = false;
  let recordLine = 1;
  let fieldStart = true; // first char of a cell — quote opens only there
  let parseError: string | undefined;
  let overRowCap = false;
  let dataRecords = 0;
  const pushRecord = (): void => {
    cells.push(field);
    const rec = { line: recordLine, cells };
    cells = [];
    field = "";
    fieldStart = true;
    recordLine += 1;
    // Blank single-cell records drop AT SCAN TIME — they were never
    // data (recordsTrimmed discarded them below), and buffering a
    // 10 MB file of bare newlines would allocate millions of record
    // objects in the api process. `recordLine` still advances so
    // error locations stay honest.
    if (rec.cells.length === 1 && rec.cells[0]!.trim() === "") return;
    records.push(rec);
    dataRecords += 1;
    // §7.4's row cap aborts the scan itself — an over-cap file must
    // not allocate its full record set in the api process before the
    // validate gate checks the count.
    if (maxRows !== undefined && dataRecords > maxRows + 1) {
      overRowCap = true;
    }
  };
  for (
    let i = 0;
    i < text.length && parseError === undefined && !overRowCap;
    i++
  ) {
    const ch = text[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      if (field.length > MAX_FIELD) {
        parseError = `record ${recordLine}: field exceeds ${MAX_FIELD} chars`;
      }
      continue;
    }
    if (fieldStart && ch === '"') {
      inQuotes = true;
      fieldStart = false;
      continue;
    }
    fieldStart = false;
    if (ch === ",") {
      cells.push(field);
      field = "";
      fieldStart = true;
    } else if (ch === "\r") {
      if (text[i + 1] === "\n") i += 1;
      pushRecord();
    } else if (ch === "\n") {
      pushRecord();
    } else {
      field += ch;
    }
  }
  if (inQuotes) {
    parseError = `record ${recordLine}: unterminated quoted field`;
  } else if (field !== "" || cells.length > 0) {
    pushRecord();
  }
  if (parseError !== undefined) {
    return {
      headers: [],
      rows: [],
      fileErrors: [{ code: "parse-error", message: parseError }],
    };
  }
  if (overRowCap) {
    return {
      headers: [],
      rows: [],
      fileErrors: [
        {
          code: "too-many-rows",
          message: `file carries more than ${maxRows} data rows — the §7.4 cap is ${maxRows}`,
        },
      ],
    };
  }

  // A completely empty tail record (trailing newline) drops.
  const recordsTrimmed = records.filter(
    (r) => !(r.cells.length === 1 && r.cells[0]!.trim() === ""),
  );
  if (recordsTrimmed.length === 0) {
    return {
      headers: [],
      rows: [],
      fileErrors: [
        {
          code: "header-missing",
          message: "no header row — §7.1 requires one",
        },
      ],
    };
  }
  const headers = recordsTrimmed[0]!.cells.map((h) => h.trim());
  if (headers.every((h) => h === "")) {
    return {
      headers: [],
      rows: [],
      fileErrors: [
        {
          code: "header-missing",
          message: "header row is blank — §7.1 requires one",
        },
      ],
    };
  }
  if (headers.length > MAX_CELLS) {
    return {
      headers: [],
      rows: [],
      fileErrors: [
        {
          code: "too-many-columns",
          message: `header has ${headers.length} columns — cap is ${MAX_CELLS}`,
        },
      ],
    };
  }
  const rows = recordsTrimmed.slice(1).map((r) => {
    const arityError = r.cells.length !== headers.length;
    const cells =
      r.cells.length >= headers.length
        ? r.cells.slice(0, headers.length)
        : [
            ...r.cells,
            ...Array<string>(headers.length - r.cells.length).fill(""),
          ];
    return { line: r.line, cells, arityError };
  });
  return { headers, rows, fileErrors };
}

// ── §7.2 header normalization + the fixed registry ───────────────────

/** `_`/`-`/space interchangeable + case/trim/collapse. */
export function normalizeHeader(h: string): string {
  return h
    .trim()
    .toLowerCase()
    .replace(/[\s_\-\u00a0]+/g, "");
}

/** The §7.2 registry verbatim — the ONLY importable fields (identity
 *  group members carry the scoped-permission gate; sensitive §2.3
 *  records exist nowhere here by design). */
export const IMPORT_FIELDS = [
  "firstName",
  "middleName",
  "lastName",
  "preferredName",
  "workEmail",
  "phone",
  "employeeNumber",
  "legalEntity",
  "department",
  "position",
  "grade",
  "costCenter",
  "location",
  "manager",
  "workSchedule",
  "holidayCalendar",
  "jobTitle",
  "employmentType",
  "employmentBasis",
  "startDate",
  "sendInvite",
  "personalEmail",
  "dateOfBirth",
  "address.line1",
  "address.line2",
  "address.city",
  "address.state",
  "address.postalCode",
  "address.country",
] as const;

export type ImportField = (typeof IMPORT_FIELDS)[number];

const FIELD_BY_NORMALIZED = new Map<string, ImportField>(
  IMPORT_FIELDS.map((f) => [normalizeHeader(f), f]),
);

export function fieldForHeader(h: string): ImportField | undefined {
  return FIELD_BY_NORMALIZED.get(normalizeHeader(h));
}

/** §7.2 — the `identity`-group columns: gated on `identity:write` at
 *  `validating` (scoped permission, not column encryption). */
export const IDENTITY_FIELDS: ReadonlySet<ImportField> = new Set([
  "personalEmail",
  "dateOfBirth",
  "address.line1",
  "address.line2",
  "address.city",
  "address.state",
  "address.postalCode",
  "address.country",
]);

// ── Strict cell coercion (§7.2 — never silent) ───────────────────────

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** `YYYY-MM-DD` only — and a REAL calendar date (2024-02-30 rejects). */
export function coerceDate(
  cell: string,
): { ok: true; value: string } | { ok: false } {
  const v = cell.trim();
  if (!ISO_DATE.test(v)) return { ok: false };
  const d = new Date(`${v}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== v) {
    return { ok: false };
  }
  return { ok: true, value: v };
}

const BOOL_TRUE = new Set(["true", "yes", "1"]);
const BOOL_FALSE = new Set(["false", "no", "0"]);

export function coerceBool(
  cell: string,
): { ok: true; value: boolean } | { ok: false } {
  const v = cell.trim().toLowerCase();
  if (BOOL_TRUE.has(v)) return { ok: true, value: true };
  if (BOOL_FALSE.has(v)) return { ok: true, value: false };
  return { ok: false };
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function coerceEmail(
  cell: string,
): { ok: true; value: string } | { ok: false } {
  const v = cell.trim();
  return EMAIL.test(v) ? { ok: true, value: v } : { ok: false };
}
