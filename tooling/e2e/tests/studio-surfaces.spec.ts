import { expect, test, type Browser, type Page } from "@playwright/test";

import { authed, login, type Session } from "../src/api.js";
import { psql } from "../src/compose.js";
import { MEMBER, TENANTS } from "../src/e2e-env.js";
import { loadFixtures } from "../src/fixtures.js";

/**
 * P4-T9 — descriptor-driven web surfaces. The setup writes through the
 * studio REST routes (never direct def tables), publishes the resulting
 * definitions, and only uses SQL for fixture-only residue/corruption the
 * product surface has no route to produce. Re-runs converge by reusing the
 * singleton form/menu/dashboard draft chain and fixed custom-field keys.
 */

const alpha = TENANTS.alpha;
const beta = TENANTS.beta;
const ADMIN = {
  email: alpha.adminEmail,
  password: alpha.adminPassword,
};
const SHOTS = "../../docs/roadmap/evidence/p4-t9";

let admin: Session;
let member: Session;
let tenantId = "";
let adminEmployeeId = "";
let memberEmployeeId = "";
let studioRoleId = "";

function items<T>(body: unknown): T[] {
  const data = (body as { data?: { items?: T[] } } | undefined)?.data;
  return data?.items ?? [];
}
function item<T>(body: unknown): T {
  return (body as { data?: { item?: T } } | undefined)?.data?.item as T;
}
function data<T>(body: unknown): T {
  return (body as { data?: T } | undefined)?.data as T;
}
async function pageAs(
  browser: Browser,
  creds: { email: string; password: string },
  path: string,
): Promise<{ page: Page; close: () => Promise<void> }> {
  const session = await login(alpha, creds.email, creds.password);
  const context = await browser.newContext({
    storageState: await session.request.storageState(),
  });
  const page = await context.newPage();
  await page.goto(`${alpha.origin}${path}`);
  return {
    page,
    close: async () => {
      await context.close();
      await session.request.dispose().catch(() => {});
    },
  };
}
/** `02` §10.1 — the version the employee PATCH requires. */
async function employeeVersion(id: string): Promise<number> {
  const employee = await authed(admin, "GET", `/api/employees/${id}`);
  return data<{ rowversion: number }>(employee.body).rowversion;
}

/** The employee page opens read-only; Edit takes the record lock. */
async function startEditing(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await expect(page.getByRole("button", { name: "Save" })).toBeVisible();
}

async function ensureField(input: {
  key: string;
  type: string;
  label: string;
  access: { read: string; write: string };
  fieldGroup?: string;
}): Promise<void> {
  const existing = await authed(
    admin,
    "GET",
    "/api/studio/fields?target=employee&limit=200",
  );
  if (
    items<{ key: string }>(existing.body).some((row) => row.key === input.key)
  ) {
    return;
  }
  const created = await authed(admin, "POST", "/api/studio/fields", {
    key: input.key,
    target: "employee",
    type: input.type,
    label: input.label,
    config: { access: input.access },
    ...(input.fieldGroup === undefined ? {} : { fieldGroup: input.fieldGroup }),
  });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
}
async function ensureCompositeDraft(
  path: "forms" | "menus" | "dashboards",
  key: string,
): Promise<string> {
  if (path === "menus") {
    /* Menus run the canonical+workspace lifecycle: content editing needs
     * a draft canonical (never-published, edited in place) or a
     * workspace checked out of a published/suspended artifact. */
    const rows = items<{
      id: string;
      isWorkspace?: boolean;
      status?: string;
    }>(
      await authed(admin, "GET", `/api/studio/menus?key=${key}&limit=20`).then(
        (r) => r.body,
      ),
    );
    const workspace = rows.find((row) => row.isWorkspace === true);
    if (workspace !== undefined) return workspace.id;
    const canonical = rows.find((row) => row.isWorkspace !== true);
    if (canonical?.status === "draft") return canonical.id;
    if (canonical !== undefined) {
      const editing = await authed(
        admin,
        "POST",
        `/api/studio/menus/${canonical.id}/edit`,
        {},
      );
      expect(editing.status, JSON.stringify(editing.body)).toBe(201);
      return data<{ id: string }>(editing.body).id;
    }
    const createdMenu = await authed(admin, "POST", "/api/studio/menus", {
      name: "Main navigation",
    });
    expect(createdMenu.status, JSON.stringify(createdMenu.body)).toBe(201);
    return data<{ id: string }>(createdMenu.body).id;
  }
  const drafts = await authed(
    admin,
    "GET",
    `/api/studio/${path}?key=${key}&status=draft&limit=20`,
  );
  const draft = items<{ id: string }>(drafts.body)[0];
  if (draft !== undefined) return draft.id;
  const published = await authed(
    admin,
    "GET",
    `/api/studio/${path}?key=${key}&status=published&limit=20`,
  );
  const publishedRow = items<{ id: string }>(published.body)[0];
  if (publishedRow !== undefined) {
    const revised = await authed(
      admin,
      "POST",
      `/api/studio/${path}/${publishedRow.id}/revise`,
      {},
    );
    expect(revised.status, JSON.stringify(revised.body)).toBe(201);
    return data<{ id: string }>(revised.body).id;
  }
  const superseded = await authed(
    admin,
    "GET",
    `/api/studio/${path}?key=${key}&status=superseded&limit=20`,
  );
  const supersededRow = items<{ id: string }>(superseded.body)[0];
  if (supersededRow !== undefined) {
    const revised = await authed(
      admin,
      "POST",
      `/api/studio/${path}/${supersededRow.id}/revise`,
      {},
    );
    expect(revised.status, JSON.stringify(revised.body)).toBe(201);
    return data<{ id: string }>(revised.body).id;
  }
  /* Menus never reach the legacy path — their canonical+workspace branch
   * above returns early; only key-addressed legacy kinds remain here. */
  const created = await authed(admin, "POST", `/api/studio/${path}`, { key });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  return data<{ id: string }>(created.body).id;
}
async function patchAndPublish(
  path: "forms" | "menus" | "dashboards",
  id: string,
  patch: Record<string, unknown>,
): Promise<void> {
  const patched = await authed(
    admin,
    "PATCH",
    `/api/studio/${path}/${id}`,
    patch,
  );
  expect(patched.status, JSON.stringify(patched.body)).toBe(200);
  const published = await authed(
    admin,
    "POST",
    `/api/studio/${path}/${id}/publish`,
    {},
  );
  expect(published.status, JSON.stringify(published.body)).toBe(201);
}

test.describe.configure({ mode: "serial" });
test.setTimeout(180_000);

test.beforeAll(async () => {
  const fixtures = await loadFixtures();
  tenantId = fixtures.alpha.tenantId;
  admin = await login(alpha, ADMIN.email, ADMIN.password);
  member = await login(alpha, MEMBER.email, MEMBER.password);

  // Studio read fixture role — the descriptor routes are studio:read-gated;
  // this grants ONLY that key to the otherwise role-less member so the
  // employee:read-gated menu item is exercised server-side rather than by
  // the descriptor call failing closed.
  await psql`INSERT INTO business.roles (tenant_id, key, name)
    VALUES (${tenantId}, 'e2e-studio-reader', 'E2E Studio Reader')
    ON CONFLICT (tenant_id, key) DO NOTHING`;
  const roleId = await psql`SELECT id FROM business.roles
    WHERE tenant_id = ${tenantId} AND key = 'e2e-studio-reader'`;
  studioRoleId = roleId;
  const permissionId = await psql`SELECT id FROM business.permissions
    WHERE tenant_id = ${tenantId} AND key = 'studio:read'`;
  await psql`INSERT INTO business.role_permissions
    (tenant_id, role_id, permission_id)
    VALUES (${tenantId}, ${roleId}, ${permissionId})
    ON CONFLICT (tenant_id, role_id, permission_id) DO NOTHING`;
  await psql`INSERT INTO business.user_roles (tenant_id, user_id, role_id)
    VALUES (${tenantId}, ${member.user.id}, ${roleId})
    ON CONFLICT DO NOTHING`;
  // Role resolution is part of the session snapshot on some auth paths —
  // re-login after the fixture grant so the descriptor routes see it.
  await member.request.dispose().catch(() => {});
  member = await login(alpha, MEMBER.email, MEMBER.password);

  // Minimal org scaffold + linked employees (self-service requires the
  // user↔employee link; ids are reused on reruns).
  const entities = await authed(
    admin,
    "GET",
    "/api/org/legal-entities?limit=500",
  );
  let entity = items<{ id: string; code: string }>(entities.body).find(
    (row) => row.code === "E2ESTHQ",
  );
  if (entity === undefined) {
    const created = await authed(admin, "POST", "/api/org/legal-entities", {
      name: "E2E Studio Holdings",
      code: "E2ESTHQ",
      country: "LK",
      currencyCode: "LKR",
      timezone: "Asia/Colombo",
    });
    expect(created.status).toBe(201);
    entity = item<{ id: string; code: string }>(created.body);
  }
  const schedules = await authed(
    admin,
    "GET",
    "/api/org/work-schedules?limit=500",
  );
  let schedule = items<{ id: string; name: string }>(schedules.body).find(
    (row) => row.name === "E2E Studio 40",
  );
  if (schedule === undefined) {
    const created = await authed(admin, "POST", "/api/org/work-schedules", {
      name: "E2E Studio 40",
      weeklyPattern: { mon: 8, tue: 8, wed: 8, thu: 8, fri: 8 },
      hoursPerWeek: 40,
      timezone: "Asia/Colombo",
    });
    expect(created.status).toBe(201);
    schedule = item<{ id: string; name: string }>(created.body);
  }
  const employees = await authed(admin, "GET", "/api/employees?limit=500");
  const byNumber = new Map(
    items<{ id: string; employeeNumber: string; userId: string | null }>(
      employees.body,
    ).map((row) => [row.employeeNumber, row]),
  );
  async function ensureEmployee(
    employeeNumber: string,
    firstName: string,
    userId?: string,
  ): Promise<string> {
    const existing = byNumber.get(employeeNumber);
    if (existing !== undefined) {
      if (userId !== undefined && existing.userId === null) {
        await authed(admin, "PATCH", `/api/employees/${existing.id}`, {
          userId,
          workScheduleId: schedule!.id,
          expectedRowversion: await employeeVersion(existing.id),
        });
      }
      return existing.id;
    }
    const created = await authed(admin, "POST", "/api/employees", {
      firstName,
      lastName: "Studio",
      employeeNumber,
      legalEntityId: entity!.id,
      startDate: "2024-01-15",
      ...(userId === undefined ? {} : { userId }),
      workScheduleId: schedule!.id,
    });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    return item<{ id: string }>(created.body).id;
  }
  // The admin target is deliberately UNLINKED: editing the admin's own
  // record would make the self axis true and could not prove admin/self
  // descriptor filtering.
  adminEmployeeId = await ensureEmployee("E2E-ST-TARGET", "StudioTarget");
  memberEmployeeId = await ensureEmployee(
    "E2E-ST-MEMBER",
    "StudioMember",
    member.user.id,
  );

  // Field definitions. e2e_admin_note is access-admin + identity-grouped;
  // e2e_self_note is self:self, so only the ESS axis resolves it.
  await ensureField({
    key: "e2e_admin_note",
    type: "text",
    label: "E2E admin note",
    access: { read: "admin", write: "admin" },
    fieldGroup: "identity",
  });
  await ensureField({
    key: "e2e_self_note",
    type: "text",
    label: "E2E self note",
    access: { read: "self", write: "self" },
  });
  await ensureField({
    key: "e2e_toggle",
    type: "boolean",
    label: "E2E toggle",
    access: { read: "admin", write: "admin" },
  });
  await ensureField({
    key: "e2e_dependent",
    type: "text",
    label: "E2E dependent",
    access: { read: "admin", write: "admin" },
  });
  await ensureField({
    key: "e2e_locked",
    type: "text",
    label: "E2E locked",
    access: { read: "admin", write: "admin" },
  });

  // Publish the descriptor inputs through the real builder routes.
  const formId = await ensureCompositeDraft("forms", "employee");
  const field = (
    key: string,
    bindingRef: string,
    position: number,
    label: string,
    overrides: Record<string, unknown> = {},
  ) => ({
    key,
    position,
    bindingKind: "custom",
    bindingRef,
    overrides: { label, ...overrides },
  });
  await patchAndPublish("forms", formId, {
    sections: [
      {
        key: "studio-e2e",
        title: "Studio E2E",
        position: 1,
        collapsible: true,
        fields: [
          field("f-e2e-admin-note", "e2e_admin_note", 1, "E2E Admin Note"),
          field("f-e2e-self-note", "e2e_self_note", 2, "E2E Self Note"),
          field("f-e2e-toggle", "e2e_toggle", 3, "E2E Toggle"),
          field("f-e2e-dependent", "e2e_dependent", 4, "E2E Dependent", {
            visibility: { field: "f-e2e-toggle", op: "eq", value: true },
          }),
          field("f-e2e-locked", "e2e_locked", 5, "E2E Locked", {
            readOnly: true,
          }),
        ],
      },
    ],
  });

  const menuId = await ensureCompositeDraft("menus", "main-navigation");
  await patchAndPublish("menus", menuId, {
    items: [
      {
        key: "e2e-hr-link",
        label: "E2E Studio Link",
        position: 1,
        routeId: "employees",
        requiredPermission: "employee:read",
      },
    ],
  });

  const dashboardId = await ensureCompositeDraft("dashboards", "home");
  await patchAndPublish("dashboards", dashboardId, {
    widgets: [
      {
        key: "e2e-quick-actions",
        componentId: "quick-actions",
        position: { x: 0, y: 0, w: 4, h: 2 },
        title: "E2E quick actions",
      },
      {
        key: "e2e-unresolved",
        componentId: "chart",
        position: { x: 4, y: 0, w: 4, h: 2 },
        title: "E2E unresolved probe",
      },
    ],
  });
  await psql`UPDATE business.dashboard_widgets
    SET component_id = 'not-a-registered-widget'
    WHERE tenant_id = ${tenantId}
      AND key = 'e2e-unresolved'
      AND dashboard_definition_id = ${dashboardId}`;

  // Theme — unique key per run, then publish + apply through the verbs.
  const runTag = Date.now().toString(36);
  const themeKey = `e2e-theme-${runTag}`;
  const createdTheme = await authed(admin, "POST", "/api/studio/themes", {
    key: themeKey,
    scheme: "teal",
    modeDefault: "system",
    tokens: { radius: "16px", sidebarWidth: "288px" },
  });
  expect(createdTheme.status, JSON.stringify(createdTheme.body)).toBe(201);
  const themeId = data<{ id: string }>(createdTheme.body).id;
  const publishedTheme = await authed(
    admin,
    "POST",
    `/api/studio/themes/${themeId}/publish`,
    {},
  );
  expect(publishedTheme.status, JSON.stringify(publishedTheme.body)).toBe(201);
  const appliedTheme = await authed(
    admin,
    "POST",
    `/api/studio/themes/${themeId}/apply`,
    {},
  );
  expect(appliedTheme.status, JSON.stringify(appliedTheme.body)).toBe(201);
});

test.afterAll(async () => {
  // Restore the lane's builtin chrome/consumers so studio fixtures do not
  // contaminate the pre-existing shell specs on back-to-back runs. Discover
  // the published row rather than trusting the draft id — revise/publish
  // chains can leave superseded versions behind across interrupted runs.
  for (const [path, key] of [
    ["forms", "employee"],
    ["menus", "main-navigation"],
    ["dashboards", "home"],
  ] as const) {
    const listed = await authed(
      admin,
      "GET",
      `/api/studio/${path}?key=${key}&status=published&limit=20`,
    ).catch(() => undefined);
    for (const row of items<{ id: string }>(listed?.body)) {
      await authed(
        admin,
        "POST",
        `/api/studio/${path}/${row.id}/unpublish`,
        {},
      ).catch(() => undefined);
    }
  }
  await psql`DELETE FROM business.tenant_settings
    WHERE tenant_id = ${tenantId} AND key = 'studio.activeTheme'`;
  await psql`DELETE FROM business.user_roles
    WHERE tenant_id = ${tenantId} AND user_id = ${member.user.id}
      AND role_id = ${studioRoleId}`;
  await admin?.request.dispose().catch(() => {});
  await member?.request.dispose().catch(() => {});
});

test("admin employee form renders the published descriptor, writes customFields, and evaluates conditions live", async ({
  browser,
}) => {
  const { page, close } = await pageAs(
    browser,
    ADMIN,
    `/employees/${adminEmployeeId}`,
  );
  try {
    const adminNote = page.getByLabel("E2E Admin Note");
    await expect(adminNote).toBeVisible({ timeout: 20_000 });
    await expect(page.getByLabel("E2E Self Note")).toHaveCount(0);
    await expect(page.getByLabel("E2E Dependent")).toHaveCount(0);
    await startEditing(page);
    await expect(page.getByLabel("E2E Locked")).toBeDisabled();

    const stamp = `admin-${Date.now().toString(36)}`;
    await adminNote.fill(stamp);
    const toggle = page.getByLabel("E2E Toggle");
    await toggle.check();
    const dependent = page.getByLabel("E2E Dependent");
    await expect(dependent).toBeVisible();
    await dependent.fill("conditional value");
    await page.screenshot({
      path: `${SHOTS}/employee-descriptor.png`,
      fullPage: true,
    });
    await page.getByRole("button", { name: "Save" }).click();
    await expect(page.getByText("Employee saved.")).toBeVisible();

    const readback = await authed(
      admin,
      "GET",
      `/api/employees/${adminEmployeeId}`,
    );
    const custom = data<{ customFields?: Record<string, unknown> }>(
      readback.body,
    ).customFields;
    expect(custom?.["e2e_admin_note"]).toBe(stamp);
    expect(custom?.["e2e_dependent"]).toBe("conditional value");

    await page.reload();
    await expect(page.getByLabel("E2E Admin Note")).toHaveValue(stamp);

    // Hidden writes are denied server-side and carry the field-mapped code.
    await startEditing(page);
    await page.getByLabel("E2E Toggle").uncheck();
    await expect(page.getByLabel("E2E Dependent")).toHaveCount(0);
    // Persist the false toggle first — the server evaluates the hidden-write
    // probe against the stored candidate record, not the browser's unsaved draft.
    await page.getByRole("button", { name: "Save" }).click();
    await expect(page.getByText("Employee saved.")).toBeVisible();
    const hiddenWrite = await authed(
      admin,
      "PATCH",
      `/api/employees/${adminEmployeeId}`,
      {
        customFields: { e2e_dependent: "client lie" },
        expectedRowversion: await employeeVersion(adminEmployeeId),
      },
    );
    expect(hiddenWrite.status).toBe(422);
    expect(JSON.stringify(hiddenWrite.body)).toContain("hidden-field");
    expect(JSON.stringify(hiddenWrite.body)).toContain(
      "customFields.e2e_dependent",
    );
  } finally {
    await close();
  }
});

test("theme/menu/dashboard descriptors visibly apply; unresolved widgets skip without blanking the dashboard", async ({
  browser,
}) => {
  const { page, close } = await pageAs(browser, ADMIN, "/");
  try {
    const warnings: string[] = [];
    page.on("console", (message) => {
      if (message.type() === "warning") warnings.push(message.text());
    });
    await page.goto(`${alpha.origin}/`);
    await expect(
      page.getByRole("link", { name: "E2E Studio Link" }),
    ).toBeVisible({
      timeout: 20_000,
    });
    await expect(page.getByText("E2E quick actions")).toBeVisible();
    await expect(page.getByText("E2E unresolved probe")).toHaveCount(0);
    const radius = await page.evaluate(
      "getComputedStyle(document.documentElement).getPropertyValue('--radius')",
    );
    expect(String(radius).trim()).toBe("16px");
    await page.screenshot({
      path: `${SHOTS}/dashboard-menu-theme.png`,
      fullPage: true,
    });
    expect(
      warnings.some((line) => line.toLowerCase().includes("unresolved")),
    ).toBe(true);
  } finally {
    await close();
  }
});

test("ESS profile renders only the self axis and round-trips its custom value", async ({
  browser,
}) => {
  const { page, close } = await pageAs(browser, MEMBER, "/profile");
  try {
    const selfNote = page.getByLabel("E2E Self Note");
    await expect(selfNote).toBeVisible({ timeout: 20_000 });
    await expect(page.getByLabel("E2E Admin Note")).toHaveCount(0);
    const stamp = `self-${Date.now().toString(36)}`;
    await selfNote.fill(stamp);
    await page.screenshot({ path: `${SHOTS}/ess-profile.png`, fullPage: true });
    await page.getByRole("button", { name: "Save" }).click();
    await expect(page.getByText("Profile saved.")).toBeVisible();

    const readback = await authed(member, "GET", "/api/bff/v1/me/profile");
    const custom = data<{
      employee?: { customFields?: Record<string, unknown>; id?: string };
    }>(readback.body).employee?.customFields;
    expect(custom?.["e2e_self_note"]).toBe(stamp);
    expect(custom).not.toHaveProperty("e2e_admin_note");

    await page.reload();
    await expect(page.getByLabel("E2E Self Note")).toHaveValue(stamp);
    expect(memberEmployeeId).not.toBe("");
  } finally {
    await close();
  }
});

test("member without employee:read does not receive the gated configured nav item", async ({
  browser,
}) => {
  // The resolve routes are authenticated-only (ungated in the P4-T9
  // review round) — this leg no longer passes vacuously on a 403. The
  // per-caller born-filtering IS the protection: an ungated builtin nav
  // item (Profile/Team depending on the member's own grants) must be
  // present — proving resolution succeeded — while the
  // employee:read-gated configured item is filtered out.
  const resolved = await authed(member, "GET", "/api/studio/resolve/menu");
  expect(resolved.status, JSON.stringify(resolved.body)).toBe(200);
  const bodyText = JSON.stringify(resolved.body);
  expect(bodyText).not.toContain("e2e-hr-link");
  expect(bodyText).toContain("main-nav");
  const keys = JSON.stringify(
    data<{ groups?: { items?: { key?: string; routeId?: string }[] }[] }>(
      resolved.body,
    ),
  );
  expect(keys).toContain("dashboard");
  const { page, close } = await pageAs(browser, MEMBER, "/");
  try {
    await expect(
      page.getByRole("link", { name: "E2E Studio Link" }),
    ).toHaveCount(0);
  } finally {
    await close();
  }
});

test("studio JSON builder maps server validation details inline", async ({
  browser,
}) => {
  const existingDrafts = await authed(
    admin,
    "GET",
    "/api/studio/forms?key=employee&status=draft&limit=20",
  );
  if (items<{ id: string }>(existingDrafts.body).length === 0) {
    const published = await authed(
      admin,
      "GET",
      "/api/studio/forms?key=employee&status=published&limit=20",
    );
    const publishedRow = items<{ id: string }>(published.body)[0];
    expect(publishedRow).toBeDefined();
    const revised = await authed(
      admin,
      "POST",
      `/api/studio/forms/${publishedRow!.id}/revise`,
      {},
    );
    expect(revised.status, JSON.stringify(revised.body)).toBe(201);
  }
  const { page, close } = await pageAs(browser, ADMIN, "/studio/forms");
  try {
    await page
      .locator("tr", { hasText: "draft" })
      .first()
      .getByRole("button", { name: "Edit" })
      .click();
    const editor = page.locator("textarea").first();
    await editor.fill('[{"key": false}]');
    await page.getByRole("button", { name: "Save" }).click();
    await expect(page.getByText("bad-value-type").first()).toBeVisible();
    await expect(page.getByText("sections.0.key").first()).toBeVisible();
    await page.screenshot({
      path: `${SHOTS}/studio-validation.png`,
      fullPage: true,
    });
  } finally {
    await close();
  }
});

test("dangling active theme falls back to default with a console warning", async ({
  browser,
}) => {
  const { page, close } = await pageAs(browser, ADMIN, "/");
  try {
    await psql`INSERT INTO business.tenant_settings (tenant_id, key, value)
      VALUES (${tenantId}, 'studio.activeTheme', '"missing-e2e-theme"'::jsonb)
      ON CONFLICT (tenant_id, key)
      DO UPDATE SET value = '"missing-e2e-theme"'::jsonb, updated_at = now()`;
    // Direct SQL bypasses the write-path invalidation hook. Creating any
    // theme draft rides the real route and evicts the theme descriptor
    // family without touching the dangling setting itself.
    const evict = await authed(admin, "POST", "/api/studio/themes", {
      key: `e2e-cache-evict-${Date.now().toString(36)}`,
      scheme: "default",
      modeDefault: "system",
      tokens: {},
    });
    expect(evict.status, JSON.stringify(evict.body)).toBe(201);
    const warnings: string[] = [];
    page.on("console", (message) => {
      if (message.type() === "warning") warnings.push(message.text());
    });
    await page.goto(`${alpha.origin}/`);
    await page.waitForTimeout(3000);
    await expect(page.getByText("E2E quick actions")).toBeVisible({
      timeout: 20_000,
    });
    const radius = await page.evaluate(
      "getComputedStyle(document.documentElement).getPropertyValue('--radius')",
    );
    expect(String(radius).trim()).not.toBe("16px");
    expect(
      warnings.some((line) => line.toLowerCase().includes("unresolved")),
    ).toBe(true);
    await page.screenshot({
      path: `${SHOTS}/theme-fallback.png`,
      fullPage: true,
    });
  } finally {
    await close();
  }
});

test("menu/dashboard create buttons create empty drafts; detail round-trip saves", async ({
  browser,
}) => {
  test.slow();
  // Regression (P4-T9 review): create bodies are strict {key} — the UI
  // must not send items/widgets — and the editor loads a PATCH-shaped
  // projection so a loaded detail saves back without a 422. The leg runs
  // against BETA: create-draft requires an empty key chain, and alpha's
  // seeded main-nav/home chains are live fixtures other legs depend on.
  // The seeded items make the round-trip real — an empty draft never
  // exercises the parentItemId→parentKey / id-stripping projection.
  const betaTarget = { origin: beta.browserOrigin };
  const betaAdmin = await login(
    betaTarget,
    beta.adminEmail,
    beta.adminPassword,
  );
  try {
    // Converge re-runs: HARD-DELETE any chain a previous execution
    // left. Purge is wrong here — it keeps the row (restorable trash;
    // unpurge is sysadmin-only) and a purged chain still blocks key
    // reuse. Hard-delete is the live-draft teardown; archived rows
    // restore first (hard-delete requires live).
    for (const [path, key] of [
      ["menus", "main-navigation"],
      ["dashboards", "home"],
    ] as const) {
      const rows = await authed(
        betaAdmin,
        "GET",
        `/api/studio/${path}?${path === "menus" ? "" : `key=${key}&`}view=all&limit=50`,
      );
      for (const row of items<{ id: string; status?: string }>(rows.body)) {
        const gone = await authed(
          betaAdmin,
          "DELETE",
          `/api/studio/${path}/${row.id}`,
        );
        if (gone.status >= 400) {
          await authed(
            betaAdmin,
            "POST",
            `/api/studio/${path}/${row.id}/restore`,
            {},
          );
          const retry = await authed(
            betaAdmin,
            "DELETE",
            `/api/studio/${path}/${row.id}`,
          );
          expect(
            retry.status < 400,
            `convergence delete of ${path}/${row.id}: ${JSON.stringify(retry.body)}`,
          ).toBe(true);
        }
      }
    }

    // ── Menu leg: create, seed a parent+child tree, round-trip it. ──
    const context = await browser.newContext({
      storageState: await betaAdmin.request.storageState(),
    });
    const page = await context.newPage();
    try {
      await page.goto(`${beta.browserOrigin}/studio/menus`);
      /* Re-runs converge by reusing the named chain's draft. Creation now
       * goes through the name dialog; the server mints the e2e-menu chain
       * slug from the tenant-visible name. */
      const existingMenus = await authed(
        betaAdmin,
        "GET",
        "/api/studio/menus?key=e2e-menu&status=draft&limit=5",
      );
      if (items<{ id: string }>(existingMenus.body).length === 0) {
        await page.getByRole("button", { name: /add menu/i }).click();
        const createMenuDialog = page.getByRole("dialog");
        await createMenuDialog.getByLabel(/menu name/i).fill("E2E Menu");
        await createMenuDialog
          .getByRole("button", { name: /add menu/i })
          .click();
      }
      // The draft lands in the version grid — a 422 surfaces in the
      // error details instead.
      await expect(
        page.locator("tr", { hasText: "draft" }).first(),
      ).toBeVisible({ timeout: 20_000 });
      await expect(page.getByText("unexpected-key")).toHaveCount(0);

      // The row check is a substring match — it can pass before the
      // create POST commits (a grid row already containing "draft"
      // text), so poll the API for the draft rather than reading once.
      let draftId: string | undefined;
      let draftsBody: unknown;
      await expect(async () => {
        const drafts = await authed(
          betaAdmin,
          "GET",
          "/api/studio/menus?key=e2e-menu&status=draft&limit=5",
        );
        draftsBody = drafts.body;
        draftId = items<{ id: string }>(drafts.body)[0]?.id;
        expect(draftId).toBeTruthy();
      }).toPass({ timeout: 20_000 });
      expect(
        draftId,
        `a draft menu exists after create — ${JSON.stringify(draftsBody)}`,
      ).toBeTruthy();
      // Seed a parent + child tree through the §10.1 PATCH route — the
      // projection under test must convert the child's parentItemId back
      // to parentKey and strip the server ids on load.
      const seeded = await authed(
        betaAdmin,
        "PATCH",
        `/api/studio/menus/${draftId}`,
        {
          items: [
            {
              key: "e2e-parent",
              label: "E2E Parent",
              icon: "LayoutDashboard",
              position: 1,
              parentKey: null,
              routeId: "dashboard",
            },
            {
              key: "e2e-child",
              label: "E2E Child",
              position: 2,
              parentKey: "e2e-parent",
              routeId: "employees",
            },
          ],
        },
      );
      expect(seeded.status, JSON.stringify(seeded.body)).toBe(200);

      await page.reload();
      // The grid row loads the record into the hierarchy panel — the
      // JSON editor sits behind the "View JSON" toggle in the new
      // builder (tree view is the default).
      await page.locator("tr", { hasText: "draft" }).first().click();
      // Menus open read-only — Edit takes the record lock.
      await page
        .getByRole("button", { name: "Edit", exact: true })
        .click({ timeout: 20_000 });
      await expect(
        page.getByRole("button", { name: "Add top-level item" }),
      ).toBeVisible({ timeout: 20_000 });
      await page
        .getByRole("button", { name: "View JSON" })
        .click({ timeout: 20_000 });
      // The editor must show the PROJECTED shape — parentKey, no ids —
      // proof projectContentForPatch ran on real items.
      const editor = page.locator("textarea").first();
      await expect(editor).toHaveValue(/e2e-child/, { timeout: 20_000 });
      const loaded = await editor.inputValue();
      expect(loaded).toContain('"parentKey"');
      expect(loaded).not.toContain("parentItemId");
      expect(loaded).not.toContain('"id"');

      // Save a one-label edit — an unchanged save proves nothing (the
      // seeded tree is already in place); the renamed label landing in
      // the detail is the positive proof the PATCH round-tripped. The
      // builder applies JSON through its validate gate into the tree,
      // then "Save draft" issues the PATCH.
      await editor.fill(loaded.replace("E2E Child", "E2E Child Renamed"));
      await page.getByRole("button", { name: "Apply to tree" }).click();
      await page
        .getByRole("button", { name: "Save draft" })
        .click({ timeout: 20_000 });
      await expect(page.getByText("strict-shape")).toHaveCount(0);
      await expect(page.getByText(/STUDIO_/)).toHaveCount(0);
      await expect
        .poll(
          async () => {
            const detail = await authed(
              betaAdmin,
              "GET",
              `/api/studio/menus/${draftId}`,
            );
            const rows = (data<{ items?: Record<string, unknown>[] }>(
              detail.body,
            )?.items ?? []) as {
              key: string;
              label?: string;
            }[];
            return rows.find((row) => row.key === "e2e-child")?.label;
          },
          { timeout: 10_000 },
        )
        .toBe("E2E Child Renamed");
      const detail = await authed(
        betaAdmin,
        "GET",
        `/api/studio/menus/${draftId}`,
      );
      const rows = (data<{ items?: unknown[] }>(detail.body)?.items ?? []) as {
        key: string;
        id: string;
        parentItemId: string | null;
        icon?: string | null;
      }[];
      const parent = rows.find((row) => row.key === "e2e-parent");
      const child = rows.find((row) => row.key === "e2e-child") as
        { label?: string; parentItemId: string | null } | undefined;
      expect(parent, "parent item survives the round-trip").toBeTruthy();
      expect(child, "child item survives the round-trip").toBeTruthy();
      expect(child?.parentItemId).toBe(parent?.id);
      expect(parent?.icon).toBe("LayoutDashboard");
      // The positive proof: the label edit made in the editor landed.
      expect(child?.label).toBe("E2E Child Renamed");
      await page.screenshot({
        path: `${SHOTS}/studio-menu-roundtrip.png`,
        fullPage: true,
      });
    } finally {
      await context.close();
    }

    // ── Dashboard leg: create, seed a widget, round-trip it. ──
    // A fresh login per context — the first context's activity rotates
    // the session cookies, so reusing its storage snapshot lands the
    // second context on the login screen.
    const betaAdminDash = await login(
      betaTarget,
      beta.adminEmail,
      beta.adminPassword,
    );
    const dashContext = await browser.newContext({
      storageState: await betaAdminDash.request.storageState(),
    });
    const dash = await dashContext.newPage();
    try {
      await dash.goto(`${beta.browserOrigin}/studio/dashboards`);
      await dash.getByRole("button", { name: /create draft/i }).click();
      await expect(
        dash.locator("tr", { hasText: "draft" }).first(),
      ).toBeVisible({ timeout: 20_000 });
      await expect(dash.getByText("unexpected-key")).toHaveCount(0);

      // Same substring-match race as the menu leg — poll for the draft.
      let draftId: string | undefined;
      let draftsBody: unknown;
      await expect(async () => {
        const drafts = await authed(
          betaAdmin,
          "GET",
          "/api/studio/dashboards?key=home&status=draft&limit=5",
        );
        draftsBody = drafts.body;
        draftId = items<{ id: string }>(drafts.body)[0]?.id;
        expect(draftId).toBeTruthy();
      }).toPass({ timeout: 20_000 });
      expect(
        draftId,
        `a draft dashboard exists after create — ${JSON.stringify(draftsBody)}`,
      ).toBeTruthy();
      const seeded = await authed(
        betaAdmin,
        "PATCH",
        `/api/studio/dashboards/${draftId}`,
        {
          widgets: [
            {
              key: "e2e-stats",
              componentId: "employee-stats",
              position: { x: 0, y: 0, w: 4, h: 2 },
              title: "E2E Stats",
            },
          ],
        },
      );
      expect(seeded.status, JSON.stringify(seeded.body)).toBe(200);

      await dash.reload();
      await dash
        .locator("tr", { hasText: "draft" })
        .first()
        .getByRole("button", { name: "Edit" })
        .click();
      const editor = dash.locator("textarea").first();
      await expect(editor).toHaveValue(/e2e-stats/, { timeout: 20_000 });
      const loadedDash = await editor.inputValue();
      expect(loadedDash).not.toContain('"id"');
      await editor.fill(loadedDash.replace("E2E Stats", "E2E Stats Renamed"));
      await dash.getByRole("button", { name: "Save" }).click();
      await expect(dash.getByText(/STUDIO_/)).toHaveCount(0);
      await expect
        .poll(
          async () => {
            const detail = await authed(
              betaAdmin,
              "GET",
              `/api/studio/dashboards/${draftId}`,
            );
            const widgets = (data<{ widgets?: unknown[] }>(detail.body)
              ?.widgets ?? []) as { key: string; title?: string | null }[];
            return widgets.find((widget) => widget.key === "e2e-stats")?.title;
          },
          { timeout: 10_000 },
        )
        .toBe("E2E Stats Renamed");
    } finally {
      await dashContext.close();
      await betaAdminDash.request.dispose().catch(() => {});
    }
  } finally {
    await betaAdmin.request.dispose().catch(() => {});
  }
});

test("hidden-field edits are not submitted — no server 422 on hidden-write", async ({
  browser,
}) => {
  // Regression (P4-T9 review): submission skips values for fields a
  // live condition hides. Edit the dependent while visible, hide it by
  // the toggle, then change a VISIBLE field and save — the hidden value
  // must not ride the payload (the server would correctly 422 it).
  const { page, close } = await pageAs(
    browser,
    ADMIN,
    `/employees/${adminEmployeeId}`,
  );
  try {
    const adminNote = page.getByLabel("E2E Admin Note");
    await expect(adminNote).toBeVisible({ timeout: 20_000 });
    await startEditing(page);
    const toggle = page.getByLabel("E2E Toggle");
    await toggle.check();
    const dependent = page.getByLabel("E2E Dependent");
    await expect(dependent).toBeVisible();
    await dependent.fill("hidden-edit");
    await toggle.uncheck();
    await expect(dependent).toHaveCount(0);
    await adminNote.fill(`vis-${Date.now().toString(36)}`);
    await page.getByRole("button", { name: "Save" }).click();
    await expect(page.getByText("Employee saved.")).toBeVisible({
      timeout: 20_000,
    });
    await expect(page.getByText("hidden-field")).toHaveCount(0);
    // The hidden edit must not have persisted either.
    const readback = await authed(
      admin,
      "GET",
      `/api/employees/${adminEmployeeId}`,
    );
    const custom = data<{ customFields?: Record<string, unknown> }>(
      readback.body,
    ).customFields;
    expect(custom?.["e2e_dependent"]).not.toBe("hidden-edit");
  } finally {
    await close();
  }
});
