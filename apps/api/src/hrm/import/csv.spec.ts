import { describe, expect, it } from "vitest";

import {
  coerceBool,
  coerceDate,
  coerceEmail,
  fieldForHeader,
  IMPORT_FIELDS,
  normalizeHeader,
  parseCsv,
} from "./csv.js";

/**
 * The §7.1–§7.2 CSV half — pure unit coverage, no DB: RFC-4180
 * scanning, the file-level reject set, header normalization over the
 * fixed registry, and the strict cell coercions.
 */

describe("parseCsv — RFC-4180 scanning (§7.1)", () => {
  it("parses a simple header + rows; CRLF and LF both end records", () => {
    const csv = parseCsv(Buffer.from("a,b\r\n1,2\n3,4\r\n", "utf-8"));
    expect(csv.fileErrors).toEqual([]);
    expect(csv.headers).toEqual(["a", "b"]);
    expect(csv.rows.map((r) => r.cells)).toEqual([
      ["1", "2"],
      ["3", "4"],
    ]);
    expect(csv.rows[0]?.line).toBe(2);
  });

  it("quoted fields carry commas, newlines, and double-quote escapes", () => {
    const csv = parseCsv(
      Buffer.from('name,note\r\n"Doe, Jane","said ""hi""\r\nline2"', "utf-8"),
    );
    expect(csv.fileErrors).toEqual([]);
    expect(csv.rows).toHaveLength(1);
    expect(csv.rows[0]?.cells).toEqual(["Doe, Jane", 'said "hi"\r\nline2']);
  });

  it("tolerates a UTF-8 BOM; rejects non-UTF-8 bytes as a file error", () => {
    const bom = parseCsv(Buffer.from([0xef, 0xbb, 0xbf, 0x61, 0x0a, 0x31]));
    expect(bom.fileErrors).toEqual([]);
    expect(bom.headers).toEqual(["a"]);
    const latin = parseCsv(Buffer.from([0x61, 0x0a, 0xe9, 0x0a]));
    expect(latin.fileErrors[0]?.code).toBe("unsupported-encoding");
  });

  it("file-level rejects: empty, missing header, unterminated quote, over-cap", () => {
    expect(parseCsv(Buffer.alloc(0)).fileErrors[0]?.code).toBe("empty-file");
    expect(parseCsv(Buffer.from("\n\n\n")).fileErrors[0]?.code).toBe(
      "header-missing",
    );
    expect(
      parseCsv(Buffer.from('a,b\n1,"unterminated')).fileErrors[0]?.code,
    ).toBe("parse-error");
    const big = parseCsv(Buffer.alloc(10 * 1024 * 1024 + 1, 0x61));
    expect(big.fileErrors[0]?.code).toBe("file-too-large");
  });

  it("short rows pad and flag arityError; a blank tail record drops", () => {
    const csv = parseCsv(Buffer.from("a,b,c\n1,2\n3,4,5\n"));
    expect(csv.fileErrors).toEqual([]);
    expect(csv.rows[0]?.cells).toEqual(["1", "2", ""]);
    expect(csv.rows[0]?.arityError).toBe(true);
    expect(csv.rows[1]?.arityError).toBe(false);
  });

  it("the §7.4 row cap ignores blank records — 5,000 data rows + blank lines pass", () => {
    const csv =
      "employeeNumber,firstName\n" + "EMP-1,A\n".repeat(5000) + "\n\n\n";
    const parsed = parseCsv(Buffer.from(csv), { maxRows: 5000 });
    expect(parsed.fileErrors).toEqual([]);
    expect(parsed.rows).toHaveLength(5000);
  });

  it("the §7.4 row cap rejects 5,001 actual data rows", () => {
    const csv = "employeeNumber,firstName\n" + "EMP-1,A\n".repeat(5001);
    const parsed = parseCsv(Buffer.from(csv), { maxRows: 5000 });
    expect(parsed.fileErrors[0]?.code).toBe("too-many-rows");
  });
});

describe("§7.2 header normalization + registry", () => {
  it("case/whitespace/_/- are interchangeable", () => {
    for (const h of [
      "firstName",
      "First Name",
      "FIRST_NAME",
      "first-name",
      " First  Name ",
      "first_name",
    ]) {
      expect(fieldForHeader(h), h).toBe("firstName");
    }
    expect(fieldForHeader("Employee Number")).toBe("employeeNumber");
    expect(fieldForHeader("address.line1")).toBe("address.line1");
    expect(fieldForHeader("ADDRESS.LINE1")).toBe("address.line1");
    // `.` is literal — the registry's namespaced spelling (§7.2's
    // insensitivity set is case/whitespace/_/- only).
    expect(fieldForHeader("Address Line1")).toBeUndefined();
  });

  it("unknown columns resolve undefined (the column-ignored warning set)", () => {
    expect(fieldForHeader("compensation")).toBeUndefined();
    expect(fieldForHeader("bankAccount")).toBeUndefined();
    expect(fieldForHeader("taxId")).toBeUndefined();
    expect(fieldForHeader("totallyBogus")).toBeUndefined();
  });

  it("the registry is the §7.2 verbatim list — sensitive §2.3 absent", () => {
    expect(IMPORT_FIELDS).toContain("sendInvite");
    expect(IMPORT_FIELDS).toContain("holidayCalendar");
    for (const f of IMPORT_FIELDS) {
      expect(fieldForHeader(f)).toBe(f);
    }
    // §2.3's sensitive records exist nowhere in the registry.
    const flat = IMPORT_FIELDS.map((f) => normalizeHeader(f));
    expect(flat).not.toContain("salary");
    expect(flat).not.toContain("bankaccount");
  });
});

describe("strict cell coercion (§7.2 — never silent)", () => {
  it("dates: ISO YYYY-MM-DD only, real calendar dates only", () => {
    expect(coerceDate("2024-02-29")).toEqual({ ok: true, value: "2024-02-29" });
    expect(coerceDate("2024-02-30").ok).toBe(false);
    expect(coerceDate("02/29/2024").ok).toBe(false);
    expect(coerceDate("2024-2-9").ok).toBe(false);
    expect(coerceDate(" 2024-01-15 ")).toEqual({
      ok: true,
      value: "2024-01-15",
    });
  });

  it("booleans: the fixed vocab, nothing else", () => {
    for (const v of ["true", "yes", "1", "TRUE", " Yes "]) {
      expect(coerceBool(v)).toEqual({ ok: true, value: true });
    }
    for (const v of ["false", "no", "0", "FALSE"]) {
      expect(coerceBool(v)).toEqual({ ok: true, value: false });
    }
    expect(coerceBool("y").ok).toBe(false);
    expect(coerceBool("invite").ok).toBe(false);
  });

  it("emails: shape-checked, trimmed", () => {
    expect(coerceEmail("a@b.co")).toEqual({ ok: true, value: "a@b.co" });
    expect(coerceEmail("not-an-email").ok).toBe(false);
    expect(coerceEmail("a b@c.d").ok).toBe(false);
  });
});
