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
});
