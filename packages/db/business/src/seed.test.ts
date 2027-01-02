import { describe, expect, it } from "vitest";

import {
  SEED_ADMIN_ROLE_KEY,
  SEED_ALUMNI_ROLE_KEY,
  SEED_LOOKUP_DATA_LISTS,
  SEED_MANAGER_ROLE_KEY,
  SEED_MANAGER_ROLE_PERMISSIONS,
  SEED_PERMISSIONS,
  SEED_ROLE_PERMISSIONS,
  SEED_SYSADMIN_ROLE_KEY,
  SYSTEM_PRINCIPAL_ID,
} from "./seed.js";

/** P5-T1 — workflow-reporting §9.1's seed contract. */
const WORKFLOW_PERMISSIONS = [
  "workflow:read",
  "workflow:write",
  "workflow:publish",
  "workflow:archive",
  "workflow:restore",
  "workflow:purge",
  "workflow:hard-delete",
] as const;

/** P5-T6 — workflow-reporting §13.1's verbatim report key set. */
const REPORT_PERMISSIONS = [
  "report:read",
  "report:write",
  "report:publish",
  "report:execute",
  "report:export",
  "report:archive",
  "report:restore",
  "report:purge",
  "report:hard-delete",
] as const;

/** P5-T9 — workflow-reporting §16.3's verbatim webhook key set. */
const WEBHOOK_PERMISSIONS = [
  "webhook:read",
  "webhook:write",
  "webhook:archive",
  "webhook:restore",
  "webhook:purge",
  "webhook:hard-delete",
] as const;

/** config-engine §7.5 — the Locked Records key pair. */
const RECORD_LOCK_PERMISSIONS = [
  "record-locks:read",
  "record-locks:unlock",
] as const;

describe("workflow permission seeds", () => {
  it("seeds the verbatim workflow:* key set on both administrator roles and not manager", () => {
    for (const key of WORKFLOW_PERMISSIONS) {
      expect(SEED_PERMISSIONS).toContain(key);
      expect(SEED_ROLE_PERMISSIONS[SEED_ADMIN_ROLE_KEY]).toContain(key);
      expect(SEED_ROLE_PERMISSIONS[SEED_SYSADMIN_ROLE_KEY]).toContain(key);
      expect(SEED_MANAGER_ROLE_PERMISSIONS).not.toContain(key);
    }
    expect(SEED_ROLE_PERMISSIONS[SEED_MANAGER_ROLE_KEY]).toEqual(
      SEED_MANAGER_ROLE_PERMISSIONS,
    );
  });

  it("seeds the verbatim report:* key set on both administrator roles and not manager", () => {
    for (const key of REPORT_PERMISSIONS) {
      expect(SEED_PERMISSIONS).toContain(key);
      expect(SEED_ROLE_PERMISSIONS[SEED_ADMIN_ROLE_KEY]).toContain(key);
      expect(SEED_ROLE_PERMISSIONS[SEED_SYSADMIN_ROLE_KEY]).toContain(key);
      expect(SEED_MANAGER_ROLE_PERMISSIONS).not.toContain(key);
    }
  });

  it("seeds the verbatim webhook:* key set on both administrator roles and not manager", () => {
    for (const key of WEBHOOK_PERMISSIONS) {
      expect(SEED_PERMISSIONS).toContain(key);
      expect(SEED_ROLE_PERMISSIONS[SEED_ADMIN_ROLE_KEY]).toContain(key);
      expect(SEED_ROLE_PERMISSIONS[SEED_SYSADMIN_ROLE_KEY]).toContain(key);
      expect(SEED_MANAGER_ROLE_PERMISSIONS).not.toContain(key);
    }
  });
});

describe("record-lock permission seeds", () => {
  it("seeds both keys on both administrator roles and not manager", () => {
    for (const key of RECORD_LOCK_PERMISSIONS) {
      expect(SEED_ROLE_PERMISSIONS[SEED_ADMIN_ROLE_KEY]).toContain(key);
      expect(SEED_ROLE_PERMISSIONS[SEED_SYSADMIN_ROLE_KEY]).toContain(key);
      expect(SEED_MANAGER_ROLE_PERMISSIONS).not.toContain(key);
    }
  });
});

describe("D27 lookup-data seeds", () => {
  const KEYS = [
    "lookup-data:read",
    "lookup-data:write",
    "lookup-data:archive",
    "lookup-data:restore",
  ] as const;

  it("seeds exactly the four-key permission family on administrator roles and read on every seeded role", () => {
    expect(
      SEED_PERMISSIONS.filter((key) => key.startsWith("lookup-data:")).sort(),
    ).toEqual([...KEYS].sort());
    for (const key of KEYS) {
      expect(SEED_ROLE_PERMISSIONS[SEED_ADMIN_ROLE_KEY]).toContain(key);
      expect(SEED_ROLE_PERMISSIONS[SEED_SYSADMIN_ROLE_KEY]).toContain(key);
    }
    for (const grants of Object.values(SEED_ROLE_PERMISSIONS)) {
      expect(grants).toContain("lookup-data:read");
    }
    expect(SEED_PERMISSIONS).not.toContain("lookup-data:purge");
    expect(SEED_PERMISSIONS).not.toContain("lookup-data:hard-delete");
    expect(SEED_ROLE_PERMISSIONS[SEED_MANAGER_ROLE_KEY]).not.toContain(
      "lookup-data:write",
    );
  });

  it("pins the initial vocabulary with unique fixed UUIDs and ordered labels", () => {
    expect(SEED_LOOKUP_DATA_LISTS.map((list) => list.code)).toEqual([
      "SYS_PERSON_TITLE",
      "SYS_GENDER",
      "SYS_MARITAL_STATUS",
      "SYS_EMERGENCY_CONTACT_RELATIONSHIP",
      "SYS_DEPENDANT_RELATIONSHIP",
      "SYS_EMPLOYMENT_TYPE",
      "SYS_EMPLOYMENT_BASIS",
    ]);
    const expectedLabels: Record<string, readonly string[]> = {
      SYS_PERSON_TITLE: ["Mr", "Mrs", "Ms", "Miss", "Dr", "Prof"],
      SYS_GENDER: ["Male", "Female"],
      SYS_MARITAL_STATUS: [
        "Single",
        "Married",
        "Divorced",
        "Widowed",
        "Separated",
      ],
      SYS_EMERGENCY_CONTACT_RELATIONSHIP: [
        "Spouse",
        "Parent",
        "Child",
        "Sibling",
        "Relative",
        "Friend",
        "Guardian",
        "Other",
      ],
      SYS_DEPENDANT_RELATIONSHIP: [
        "Spouse",
        "Child",
        "Parent",
        "Sibling",
        "Other",
      ],
      SYS_EMPLOYMENT_TYPE: ["Permanent", "Contract", "Temporary", "Intern"],
      SYS_EMPLOYMENT_BASIS: ["Full-time", "Part-time", "Casual"],
    };
    for (const list of SEED_LOOKUP_DATA_LISTS) {
      expect(list.module).toBe("hr");
      expect(list.values.map((value) => value.label)).toEqual(
        expectedLabels[list.code],
      );
    }
    const ids = SEED_LOOKUP_DATA_LISTS.flatMap((list) => [
      list.id,
      ...list.values.map((value) => value.id),
    ]);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) {
      expect(id).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
      );
    }
    for (const list of SEED_LOOKUP_DATA_LISTS) {
      expect(list.values.map((value) => value.position)).toEqual(
        list.values.map((_, index) => index + 1),
      );
    }
  });
});

describe("adr/0009 seed principals and alumni self surface", () => {
  it("pins the constant tenant system principal id", () => {
    expect(SYSTEM_PRINCIPAL_ID).toBe("00000000-0000-0000-0000-000000000001");
  });

  it("seeds alumni as a system role with only the explicit self-service read surface", () => {
    expect(SEED_ROLE_PERMISSIONS[SEED_ALUMNI_ROLE_KEY]).toBeDefined();
    expect(SEED_ROLE_PERMISSIONS[SEED_ALUMNI_ROLE_KEY]).toEqual([
      "leave:read",
      "lookup-data:read",
    ]);
    expect(SEED_PERMISSIONS).toContain("leave:read");
    expect(SEED_ROLE_PERMISSIONS[SEED_ADMIN_ROLE_KEY]).not.toEqual(
      SEED_ROLE_PERMISSIONS[SEED_ALUMNI_ROLE_KEY],
    );
  });
});
