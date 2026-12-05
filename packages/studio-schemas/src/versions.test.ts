import { describe, expect, it } from "vitest";

import {
  decodeDef,
  decoderFloor,
  DECODERS,
  migrateDef,
  MIGRATION_STEPS,
  SCHEMA_VERSION_UNSUPPORTED,
  SCHEMA_VERSIONS,
  STUDIO_DEFINITION_KINDS,
  STUDIO_EXPORT_DEFAULT_KINDS,
} from "./versions.js";

const tenantId = "123e4567-e89b-42d3-a456-426614174001";
const id = "123e4567-e89b-42d3-a456-426614174002";
const now = "2026-01-31T00:00:00Z";
const fieldV1 = {
  tenantId,
  id,
  key: "allergies",
  target: "employee",
  type: "text",
  label: "Allergies",
  helpText: null,
  fieldGroup: "identity",
  config: { maxLength: 200 },
  active: true,
  schemaVersion: 1,
  createdAt: now,
  updatedAt: now,
};

describe("§8 schema-version machinery", () => {
  it("pins every registered definition grammar at v1", () => {
    expect(SCHEMA_VERSIONS).toEqual({
      field: 1,
      form: 1,
      menu: 1,
      dashboard: 1,
      theme: 1,
      workflow: 1,
      report: 1,
    });
    for (const kind of Object.keys(
      SCHEMA_VERSIONS,
    ) as (keyof typeof SCHEMA_VERSIONS)[]) {
      expect(Object.keys(DECODERS[kind])).toEqual(["1"]);
      expect(decoderFloor(kind)).toBe(1);
    }
  });

  it("widens the definition-bundle surface as lifecycle routes land — workflow in P5-T5, report in P5-T8", () => {
    expect(STUDIO_DEFINITION_KINDS).toEqual([
      "field",
      "form",
      "menu",
      "dashboard",
      "theme",
      "workflow",
      "report",
    ]);
    // Report authority is disjoint from `studio:read` exactly like
    // workflow's: neither joins the unfiltered default export bundle.
    expect(STUDIO_EXPORT_DEFAULT_KINDS).toEqual([
      "field",
      "form",
      "menu",
      "dashboard",
      "theme",
    ]);
    expect(SCHEMA_VERSIONS).toHaveProperty("workflow");
    expect(MIGRATION_STEPS.workflow).toEqual({});
    expect(MIGRATION_STEPS.report).toEqual({});
  });

  it("decodes readable v1 definitions under their own grammar", () => {
    expect(decodeDef("field", 1, fieldV1)).toEqual(fieldV1);
    const reportV1 = {
      tenantId,
      id,
      key: "headcount",
      keyNormalized: "headcount",
      version: 1,
      schemaVersion: 1,
      status: "published",
      name: "Headcount",
      dataSource: "employee",
      definition: {
        columns: [{ key: "employeeNumber", label: "Employee #" }],
        outputFormats: ["table"],
      },
      publishedAt: now,
      createdAt: now,
      updatedAt: now,
    };
    expect(decodeDef("report", 1, reportV1)).toEqual(reportV1);
    expect(migrateDef("report", reportV1, 1)).toBe(reportV1);
    expect(() =>
      decodeDef("field", 1, { ...fieldV1, schemaVersion: 2 }),
    ).toThrow();
  });

  it("is identity at current version without dropping the chain interface", () => {
    expect(migrateDef("field", fieldV1, 1)).toBe(fieldV1);
  });

  it("proves the step chain with a v0-to-v1 fixture", () => {
    const v0 = {
      tenantId,
      id,
      key: "allergies",
      target: "employee",
      type: "text",
      label: "Allergies",
      help_text: null,
      field_group: "identity",
      config: { maxLength: 200 },
      active: true,
      schema_version: 0,
      created_at: now,
      updated_at: now,
    };
    const migrated = migrateDef("field", v0, 0) as Record<string, unknown>;
    expect(migrated["schemaVersion"]).toBe(1);
    expect(migrated["schema_version"]).toBeUndefined();
    expect(migrated["createdAt"]).toBe(now);
    expect(migrated["created_at"]).toBeUndefined();
    expect((migrated as typeof fieldV1).key).toBe("allergies");
    expect(decodeDef("field", 1, migrated)).toEqual(fieldV1);
  });

  it("rejects newer-than-current versions with the exported contract code", () => {
    expect(SCHEMA_VERSION_UNSUPPORTED).toBe("SCHEMA_VERSION_UNSUPPORTED");
    expect(() => decodeDef("form", 2, {})).toThrow(/newer than supported/);
    try {
      decodeDef("form", 2, {});
      expect.unreachable();
    } catch (error) {
      expect((error as { code?: string }).code).toBe(
        SCHEMA_VERSION_UNSUPPORTED,
      );
    }
  });

  it("keeps below-floor stored rows unreadable by contract", () => {
    expect(() => decodeDef("field", 0, {})).toThrow(/below the readable floor/);
    expect(() => decodeDef("report", 0, {})).toThrow(
      /below the readable floor/,
    );
    expect(() => decodeDef("report", 2, {})).toThrow(/newer than supported/);
  });
});
