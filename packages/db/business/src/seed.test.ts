import { describe, expect, it } from "vitest";

import {
  SEED_ADMIN_ROLE_KEY,
  SEED_MANAGER_ROLE_KEY,
  SEED_MANAGER_ROLE_PERMISSIONS,
  SEED_PERMISSIONS,
  SEED_ROLE_PERMISSIONS,
  SEED_SYSADMIN_ROLE_KEY,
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
