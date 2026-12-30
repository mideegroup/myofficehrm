import { readFileSync } from "node:fs";

import { expect, test, type Browser, type Page } from "@playwright/test";

import {
  acceptInvite,
  authed,
  login,
  tenantRequest,
  type Session,
} from "../src/api.js";
import { inviteUser, psql } from "../src/compose.js";
import { TENANTS } from "../src/e2e-env.js";
import { loadFixtures } from "../src/fixtures.js";

/**
 * P3-T9's leave journey as committed specs — the §8.1 spine + the
 * `00` §3 gating matrix against the lane's REAL seeded tenant
 * (alpha), mirroring the evidence drive recorded on the P3-T9 card
 * (`docs/roadmap/phase-3-backlog.md` ~line 1142).
 *
 * SEED RECIPE (this file's `beforeAll` is self-describing + fully
 * idempotent — re-runs converge, never duplicate):
 *   1. admin session (tenant-admin — holds every seeded key incl.
 *      `leave:approve`/`leave:write`/`leave:read`);
 *   2. org scaffold via REST: legal entity `E2ELV-HQ` + the
 *      `E2E Standard 40` work schedule (Mon–Fri × 8h, Colombo);
 *   3. three fixture users via the SAME headless invite seam
 *      global-setup uses (`dist/invite.js` issuance consumed through
 *      the real `/auth/invite/accept` — the mailer is Noop, so the
 *      operator seam is how the credential is recovered);
 *   4. employees via `POST /employees` with `userId` linked at
 *      hire: EMP → reports to MGR (managerId on the employment);
 *      POOL → NO manager (its submits mint a NULL-assignee task —
 *      the §7.3 parked pool); MGR's user gets the `manager` role
 *      ({team:read, org:read}) via a `user_roles` fixture row;
 *   5. leave catalog via REST: E2EANN (day+halves), E2ENHF (day,
 *      no halves), E2ESICK (requiresAttachment), E2EHRS (hour),
 *      E2EUNP (day, NO entitlement — the zero-materialized card);
 *      each gets a `none`/`yearly` policy window effective
 *      2025-01-01 (eligibility empty = everyone eligible);
 *   6. entitlements for the CURRENT and NEXT leave-year period
 *      (`leave.yearStart` = the seeded `01-01` default) — forward
 *      dates stay covered whichever side of Dec-31 the run lands;
 *   7. residue sweep: prior runs' `e2e-lv-*` requests cancelled so
 *      overlap gates never collide across re-runs.
 *
 * DATES — forward weekday offsets from today (the fixture pattern
 *   is Mon–Fri; no holiday calendar is seeded). Assertions never
 *   depend on the dates themselves — only the seeded leave year
 *   constrains them, and per-request spans never straddle it.
 *
 * RULINGS ASSERTED (assert what ships, not what should):
 *   • approved self-cancel mints `leave.cancelled` for the task's
 *     ASSIGNEE — "decided work undone" (P3-T8 derivation,
 *     notifications.service.ts §326: pending→cancelled withdrew live
 *     work; approved reversed a recorded decision — both notify the
 *     assignee, the canceller themselves gets nothing);
 *   • a `leave`-module-false session CANNOT be seeded today —
 *     `capabilities.modules` is the build ship-list (always true);
 *     the gating semantics are exercised through a route-stubbed
 *     capabilities read, which drives the REAL RequireGate/nav
 *     path end-to-end (recorded here + in the card's evidence).
 *   • parked rows render + decide under `leave:approve` (admin);
 *     a `manager`-only user is NOT pool-covered — pool coverage
 *     is asserted via admin, never via the manager fixture.
 */
const alpha = TENANTS.alpha;
const runTag = `e2e-lv-${Date.now().toString(36)}`;

/** A real multipart payload for the attachment round-trip leg — the
 *  canonical 1×1 transparent PNG (70 bytes): its IDAT inflates to a
 *  valid scanline, so a byte-for-byte download also returns an image a
 *  viewer can open. The detected mime agrees with the declared one
 *  (the §5.1 mismatch gate governs on detection, never the claim). */
const PNG_BYTES = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "base64",
);

/** Fixture users — fictional; the only seam for a non-admin user. */
const EMP = {
  email: "e2e-leave-emp@alpha.e2e.test",
  displayName: "E2e Leave Employee",
  password: "E2e-Leave-Emp-Passw0rd-1",
};
const MGR = {
  email: "e2e-leave-mgr@alpha.e2e.test",
  displayName: "E2e Leave Manager",
  password: "E2e-Leave-Mgr-Passw0rd-1",
};
const POOL = {
  email: "e2e-leave-pool@alpha.e2e.test",
  displayName: "E2e Pool Employee",
  password: "E2e-Leave-Pool-Passw0rd-1",
};

const TYPES = {
  annual: {
    code: "E2EANN",
    name: "E2E Annual",
    unit: "day",
    allowHalfDay: true,
    paid: true,
    color: "#0e9f6e",
    policy: { accrualFrequency: "yearly", accrualRate: 14 },
  },
  noHalf: {
    code: "E2ENHF",
    name: "E2E NoHalf",
    unit: "day",
    policy: { accrualFrequency: "none" },
  },
  sick: {
    code: "E2ESICK",
    name: "E2E Sick",
    unit: "day",
    requiresAttachment: true,
    policy: { accrualFrequency: "none" },
  },
  hours: {
    code: "E2EHRS",
    name: "E2E Hours",
    unit: "hour",
    policy: { accrualFrequency: "none" },
  },
  unpaid: {
    code: "E2EUNP",
    name: "E2E Unpaid",
    unit: "day",
    policy: { accrualFrequency: "none" },
  },
} as const;

// ── Run state — seeded in beforeAll, consumed by the ordered legs ──
let tenantId = "";
let admin!: Session;
let emp!: Session;
let mgr!: Session;
let pool!: Session;
/** Catalog type ids keyed on their seeded codes (`E2EANN`…). */
const typeIds: Record<string, string> = {};

interface Span {
  start: string;
  end: string;
}
/** Allocated working-day spans — assigned in beforeAll. */
let spans!: Record<
  "spine" | "reject" | "apiReject" | "sick" | "pool" | "draft" | "attach",
  Span
>;
let spineRequestId = "";
let apiRejectRequestId = "";
let poolRequestId = "";

interface EnvelopeList<T> {
  data?: { items?: T[]; item?: T };
}

const items = <T>(body: EnvelopeList<T> | undefined): T[] =>
  (body?.data?.items ?? body?.data?.item ?? []) as T[];

/** A mutating BFF call with an explicit Idempotency-Key header — the
 *  same transport shape the web client sends. */
async function apiMutate(
  session: Session,
  method: "POST" | "PATCH" | "DELETE",
  path: string,
  body?: unknown,
) {
  const response = await session.request.fetch(path, {
    method,
    headers: {
      Authorization: `Bearer ${session.accessToken}`,
      "X-CSRF-Token": session.csrfToken,
      "Idempotency-Key": crypto.randomUUID(),
    },
    ...(body === undefined ? {} : { data: body }),
  });
  const json = (await response.json().catch(() => undefined)) as
    | { data?: { item?: Record<string, unknown> }; error?: { code?: string } }
    | undefined;
  return { status: response.status(), body: json };
}

const isoOf = (d: Date): string =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(
    d.getDate(),
  ).padStart(2, "0")}`;

/** `count` strictly-forward weekday dates after `from` (local calendar
 *  days — the grid + the seeded Mon–Fri pattern agree on weekdays in
 *  every tz the lane runs). */
function forwardWeekdays(from: Date, count: number): string[] {
  const out: string[] = [];
  const d = new Date(from.getFullYear(), from.getMonth(), from.getDate());
  while (out.length < count) {
    d.setDate(d.getDate() + 1);
    const dow = d.getDay();
    if (dow !== 0 && dow !== 6) out.push(isoOf(d));
  }
  return out;
}

/** A 2-day span collapses to a single day rather than straddle the
 *  leave-year boundary (LEAVE_PERIOD_SPAN is the server's gate). */
const pair = (a: string, b: string): Span => ({
  start: a,
  end: a.slice(0, 4) === b.slice(0, 4) ? b : a,
});

/** The Field wrapper around a labelled control — the DatePicker's
 *  trigger is the first button under it. */
function fieldControl(page: Page, label: string) {
  return page
    .locator("div", {
      has: page.locator("label", { hasText: label }),
    })
    .last()
    .getByRole("button")
    .first();
}

/** Drive the popover month-grid to `iso` and click the in-month cell. */
async function pickDate(page: Page, fieldLabel: string, iso: string) {
  await fieldControl(page, fieldLabel).click();
  const popover = page.locator("[data-radix-popper-content-wrapper]").last();
  await expect(popover).toBeVisible();
  const [year, month, day] = iso.split("-").map(Number);
  const monthLabel = popover.locator("b").first();
  const wanted = `${new Date(year!, month! - 1, 1).toLocaleString("en-AU", {
    month: "long",
  })} ${year}`;
  for (let i = 0; i < 24; i += 1) {
    if ((await monthLabel.textContent()) === wanted) break;
    await popover.getByRole("button", { name: "Next month" }).click();
  }
  await expect(monthLabel).toHaveText(wanted);
  // In-month cells only — the grid pads with muted adjacent-month days.
  await popover
    .locator("button:not([class*='muted-foreground'])")
    .getByText(String(day), { exact: true })
    .click();
  await expect(popover).toHaveCount(0);
}

/** A browser page on `path` under a FRESH session for `creds` — the
 *  D7 refresh secret rotates per use, so a shared Session's stored
 *  cookie dies after the first browser context consumes it. A login
 *  per context keeps each secret's first (and only) use real — the
 *  same convention the lane's other specs follow. */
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
      await session.request.dispose();
    },
  };
}

async function submitRequest(
  session: Session,
  input: {
    leaveTypeId: string;
    startDate: string;
    endDate: string;
    reason?: string;
  },
) {
  const r = await apiMutate(session, "POST", "/api/bff/v1/leave/requests", {
    ...input,
    status: "submitted",
  });
  expect(r.status).toBe(201);
  return (r.body?.data?.item as { id: string }).id;
}

/** The requests-list row carrying this run's reason tag. */
const rowFor = (page: Page, reason: string) =>
  page.getByRole("row", { name: new RegExp(reason.slice(0, 40)) });

/** Page the requests list until the run-tag row renders — cancelled
 *  and rejected residue rows STAY listed (the audit posture), so
 *  accumulated runs eventually push this run's rows behind Load more.
 *  Polls rather than early-exits: right after `goto` the list itself
 *  is still loading, so "Load more" is absent without meaning "last
 *  page"; and the button's label flips to "Loading…" mid-fetch —
 *  `isEnabled` is the real click gate.
 *
 *  The period filter is first widened to "All periods": the list
 *  default-filters to the CURRENT calendar year, and the seeded
 *  spans run 10 weekdays forward — a run in the last days of
 *  December seeds most of its requests in January of the next year,
 *  where the default filter can never show them (the year dropdown
 *  carries the current and past years only). Every lookup in this
 *  spec is for a just-created request, so the widened filter is
 *  always the correct vantage. */
async function rowVisible(page: Page, reason: string) {
  const period = page.getByRole("combobox", { name: "Period" });
  await period.waitFor();
  if ((await period.textContent())?.trim() !== "All periods") {
    await period.click();
    await page.getByRole("option", { name: "All periods" }).click();
  }
  const row = rowFor(page, reason);
  const more = page.getByRole("button", { name: /^(Load more|Loading)/ });
  for (let i = 0; i < 30 && (await row.count()) === 0; i += 1) {
    if ((await more.count()) > 0 && (await more.isEnabled())) {
      await more.click();
    }
    await page.waitForTimeout(400);
  }
  return row;
}

// ────────────────────────────────────────────────────────────────────
// Seed — everything the legs need, convergent across re-runs.
// ────────────────────────────────────────────────────────────────────
test.beforeAll(async () => {
  test.setTimeout(240_000);
  const fixtures = await loadFixtures();
  tenantId = fixtures.alpha.tenantId;
  admin = await login(alpha, alpha.adminEmail, alpha.adminPassword);

  // 1. Org scaffold ───────────────────────────────────────────────
  const entities = await authed(
    admin,
    "GET",
    "/api/org/legal-entities?limit=500",
  );
  let entity = items<{ id: string; code: string }>(entities.body).find(
    (e) => e.code === "E2ELVHQ",
  );
  if (entity === undefined) {
    const created = await authed(admin, "POST", "/api/org/legal-entities", {
      name: "E2E Leave Holdings",
      code: "E2ELVHQ",
      country: "LK",
      currencyCode: "LKR",
      timezone: "Asia/Colombo",
    });
    expect(created.status).toBe(201);
    entity = (created.body?.data as { item: { id: string; code: string } })
      .item;
  }
  const legalEntityId = entity.id;

  const schedules = await authed(
    admin,
    "GET",
    "/api/org/work-schedules?limit=500",
  );
  let schedule = items<{ id: string; name: string }>(schedules.body).find(
    (s) => s.name === "E2E Standard 40",
  );
  if (schedule === undefined) {
    const created = await authed(admin, "POST", "/api/org/work-schedules", {
      name: "E2E Standard 40",
      weeklyPattern: { mon: 8, tue: 8, wed: 8, thu: 8, fri: 8 },
      hoursPerWeek: 40,
      timezone: "Asia/Colombo",
    });
    expect(created.status).toBe(201);
    schedule = (created.body?.data as { item: { id: string; name: string } })
      .item;
  }
  const workScheduleId = schedule.id;

  // 2. Fixture users — operator invite + real accept (global-setup's
  //    seam). Principal status is authoritative: credential validity
  //    alone cannot prove this tenant membership under adr/0008.
  const userIds: Record<string, string> = {};
  for (const u of [EMP, MGR, POOL]) {
    const status = await psql`SELECT status FROM business.users
      WHERE tenant_id = ${tenantId}
        AND normalized_email = lower(${u.email})`;
    if (status === "" || status === "invited") {
      const invite = await inviteUser({
        tenantSlug: alpha.slug,
        email: u.email,
        displayName: u.displayName,
      });
      await acceptInvite(alpha, {
        token: invite.token,
        password: u.password,
        displayName: u.displayName,
      });
    } else if (status !== "active") {
      throw new Error(
        `${u.email}: fixture principal has unexpected status ${status}`,
      );
    }
    userIds[u.email] = await psql`SELECT id FROM business.users
      WHERE tenant_id = ${tenantId}
        AND normalized_email = lower(${u.email})`;
  }

  // 3. `manager` role for the manager user — {team:read, org:read}.
  const roleId = await psql`SELECT id FROM business.roles
    WHERE tenant_id = ${tenantId} AND key = 'manager'`;
  const bound = await psql`SELECT id FROM business.user_roles
    WHERE tenant_id = ${tenantId}
      AND user_id = ${userIds[MGR.email]!}
      AND role_id = ${roleId}`;
  if (bound === "") {
    await psql`INSERT INTO business.user_roles (tenant_id, user_id, role_id)
      VALUES (${tenantId}, ${userIds[MGR.email]!}, ${roleId})`;
  }

  // 4. Employees — created manager-first so EMP can report to them
  //    at hire (`managerId` is employment-level: no PATCH surface).
  const employees = await authed(admin, "GET", "/api/employees?limit=500");
  const byNumber = new Map(
    items<{ id: string; employeeNumber: string; userId: string | null }>(
      employees.body,
    ).map((e) => [e.employeeNumber, e]),
  );
  async function ensureEmployee(
    employeeNumber: string,
    input: {
      firstName: string;
      lastName: string;
      userId: string;
      managerId?: string;
    },
  ): Promise<string> {
    const existing = byNumber.get(employeeNumber);
    if (existing !== undefined) {
      if (existing.userId === null) {
        const current = await authed(
          admin,
          "GET",
          `/api/employees/${existing.id}`,
        );
        await authed(admin, "PATCH", `/api/employees/${existing.id}`, {
          userId: input.userId,
          workScheduleId,
          expectedRowversion: (current.body as { data: { rowversion: number } })
            .data.rowversion,
        });
      }
      return existing.id;
    }
    const created = await authed(admin, "POST", "/api/employees", {
      firstName: input.firstName,
      lastName: input.lastName,
      employeeNumber,
      legalEntityId,
      startDate: "2024-01-15",
      userId: input.userId,
      workScheduleId,
      ...(input.managerId === undefined ? {} : { managerId: input.managerId }),
    });
    expect(created.status).toBe(201);
    return (created.body?.data as { item: { id: string } }).item.id;
  }

  const mgrEmployeeId = await ensureEmployee("E2E-LV-MGR", {
    firstName: "E2e",
    lastName: "LeaveManager",
    userId: userIds[MGR.email]!,
  });
  const empEmployeeId = await ensureEmployee("E2E-LV-EMP", {
    firstName: "E2e",
    lastName: "LeaveEmployee",
    userId: userIds[EMP.email]!,
    managerId: mgrEmployeeId,
  });
  const poolEmployeeId = await ensureEmployee("E2E-LV-POOL", {
    firstName: "E2e",
    lastName: "PoolEmployee",
    userId: userIds[POOL.email]!,
  });

  // 5. Leave catalog — types by code (archived residue restores).
  for (const t of Object.values(TYPES)) {
    const live = await authed(admin, "GET", "/api/leave/types?limit=500");
    let type = items<{ id: string; code: string }>(live.body).find(
      (x) => x.code === t.code,
    );
    if (type === undefined) {
      const archived = await authed(
        admin,
        "GET",
        "/api/leave/types?view=archived&limit=500",
      );
      type = items<{ id: string; code: string }>(archived.body).find(
        (x) => x.code === t.code,
      );
      if (type !== undefined) {
        const restored = await authed(
          admin,
          "POST",
          `/api/leave/types/${type.id}/restore`,
          {},
        );
        expect(restored.status).toBe(200);
      }
    }
    if (type === undefined) {
      const created = await authed(admin, "POST", "/api/leave/types", {
        code: t.code,
        name: t.name,
        unit: t.unit,
        ...("allowHalfDay" in t ? { allowHalfDay: t.allowHalfDay } : {}),
        ...("requiresAttachment" in t
          ? { requiresAttachment: t.requiresAttachment }
          : {}),
        ...("paid" in t ? { paid: t.paid } : {}),
        ...("color" in t ? { color: t.color } : {}),
      });
      expect(created.status).toBe(201);
      type = (created.body?.data as { item: { id: string; code: string } })
        .item;
    }
    typeIds[t.code] = type.id;

    // One policy window per type — eligibility empty = everyone.
    const policies = await authed(
      admin,
      "GET",
      `/api/leave/policies?leaveTypeId=${type.id}&limit=100`,
    );
    if (items(policies.body).length === 0) {
      const createdPolicy = await authed(admin, "POST", "/api/leave/policies", {
        leaveTypeId: type.id,
        name: `${t.code} window`,
        effectiveFrom: "2025-01-01",
        accrualFrequency: t.policy.accrualFrequency,
        ...("accrualRate" in t.policy
          ? { accrualRate: t.policy.accrualRate }
          : {}),
      });
      expect(createdPolicy.status).toBe(201);
    }
  }
  const annualTypeId = typeIds["E2EANN"]!;
  const hoursTypeId = typeIds["E2EHRS"]!;
  const noHalfTypeId = typeIds["E2ENHF"]!;
  const sickTypeId = typeIds["E2ESICK"]!;

  // 6. Entitlements — the current + next leave-year periods so a
  //    December run's forward dates stay covered either side.
  const periods = [
    `${new Date().getFullYear()}-01-01`,
    `${new Date().getFullYear() + 1}-01-01`,
  ];
  for (const [employeeId, grants] of [
    [empEmployeeId, [annualTypeId, hoursTypeId, noHalfTypeId, sickTypeId]],
    [poolEmployeeId, [annualTypeId]],
  ] as const) {
    for (const period of periods) {
      const existing = await authed(
        admin,
        "GET",
        `/api/leave/entitlements?employeeId=${employeeId}&period=${period}&limit=100`,
      );
      const held = new Set(
        items<{ leaveTypeId: string }>(existing.body).map((e) => e.leaveTypeId),
      );
      for (const leaveTypeId of grants) {
        if (held.has(leaveTypeId)) continue;
        const posted = await authed(admin, "POST", "/api/leave/entitlements", {
          employeeId,
          leaveTypeId,
          period,
          amount: leaveTypeId === hoursTypeId ? 16 : 14,
        });
        expect(posted.status).toBe(201);
      }
    }
  }

  // 7. Sessions + residue sweep — prior runs' `e2e-lv-*` requests die
  //    here so overlap gates never collide across re-runs.
  emp = await login(alpha, EMP.email, EMP.password);
  mgr = await login(alpha, MGR.email, MGR.password);
  pool = await login(alpha, POOL.email, POOL.password);

  for (const session of [emp, pool]) {
    const mine = await authed(
      session,
      "GET",
      "/api/bff/v1/leave/requests?limit=200",
    );
    for (const r of items<{
      id: string;
      status: string;
      reason: string | null;
    }>(mine.body)) {
      if (!r.reason?.startsWith("e2e-lv-")) continue;
      if (["cancelled", "rejected"].includes(r.status)) continue;
      const cancelled = await apiMutate(
        session,
        "DELETE",
        `/api/bff/v1/leave/requests/${r.id}`,
        {},
      );
      if (cancelled.status >= 400) {
        // An approved request past its endDate refuses the self path —
        // the admin cancel axis still takes it.
        await authed(admin, "POST", `/api/leave/requests/${r.id}/cancel`, {
          reason: "e2e residue sweep",
        });
      }
    }
  }

  // 8. Forward working-day spans — distinct dates per request so the
  //    per-employee overlap cap can never collide with itself.
  const days = forwardWeekdays(new Date(), 10);
  spans = {
    spine: pair(days[0]!, days[1]!),
    reject: { start: days[2]!, end: days[2]! },
    apiReject: { start: days[3]!, end: days[3]! },
    sick: { start: days[4]!, end: days[4]! },
    pool: { start: days[5]!, end: days[5]! },
    draft: pair(days[6]!, days[7]!),
    attach: { start: days[8]!, end: days[8]! },
  };
});

test.afterAll(async () => {
  for (const s of [admin, emp, mgr, pool]) {
    await s?.request.dispose().catch(() => {});
  }
});

// ────────────────────────────────────────────────────────────────────
// Leg 1 — employee: balances → descriptor form → submit (UI-driven).
// ────────────────────────────────────────────────────────────────────
test("employee: balances cards → day-unit submit lands `submitted` in my requests", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const { page, close } = await pageAs(browser, EMP, "/leave");

  // Balances — eligible types render as cards; the entitlement-less
  // UNPAID renders identical (zero-materialized, still requestable).
  const balances = page.locator("section[aria-labelledby='leave-balances']");
  await expect(balances).toBeVisible();
  for (const name of ["E2E Annual", "E2E Hours", "E2E Unpaid"]) {
    await expect(balances.getByText(name, { exact: true })).toBeVisible();
  }

  await page.getByRole("button", { name: "New request" }).click();
  await page.waitForURL("**/leave/new");
  await page.locator("#leave-type").click();
  await page.getByRole("option", { name: /E2E Annual/ }).click();
  await pickDate(page, "From", spans.spine.start);
  await pickDate(page, "To", spans.spine.end);
  await page.locator("#reason").fill(`${runTag} spine`);
  // The id comes from the server's own create body, never scraped off
  // the address bar: `page.url()` is read while the post-submit
  // navigation is still settling, and a malformed capture (empty or
  // suffixed segment) silently poisons every later deep link — leg 4
  // boots `/leave/requests/<garbage>` straight onto the route
  // catch-all, which surfaced as the 404 flake. The listener must
  // register before the click so the response can't race past it.
  const createdResponse = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      new URL(response.url()).pathname === "/api/bff/v1/leave/requests",
  );
  await page.getByRole("button", { name: "Submit request" }).click();

  // Detail — persisted + the server's frozen amount renders. The URL
  // wait pins the captured id, so a navigation anywhere else fails
  // here instead of corrupting the legs below.
  const created = await createdResponse;
  expect(created.status()).toBe(201);
  spineRequestId =
    ((await created.json()) as { data?: { item?: { id?: string } } }).data?.item
      ?.id ?? "";
  expect(spineRequestId).not.toBe("");
  await page.waitForURL(`**/leave/requests/${spineRequestId}`);
  await expect(
    page.getByText("Submitted", { exact: true }).first(),
  ).toBeVisible();
  const expectedDays =
    spans.spine.start === spans.spine.end ? "1 day" : "2 days";
  await expect(
    page.getByText(expectedDays, { exact: true }).first(),
  ).toBeVisible();

  // Back on the list — the row carries the submitted status + reason.
  await page.goto(`${alpha.origin}/leave`);
  const row = await rowVisible(page, `${runTag} spine`);
  await expect(row).toBeVisible();
  await expect(row.getByText("Submitted")).toBeVisible();
  await close();
});

// ────────────────────────────────────────────────────────────────────
// Leg 2 — manager inbox: subject block verbatim → approve → row leaves.
// ────────────────────────────────────────────────────────────────────
test("manager: inbox subject block → inline approve clears the task", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const { page, close } = await pageAs(browser, MGR, "/approvals");
  const card = page
    .locator("div.rounded-xl", { hasText: `${runTag} spine` })
    .first();
  await expect(card).toBeVisible();
  // The subject block verbatim — requester, type chip, dates, amount.
  await expect(card.getByText("E2e LeaveEmployee")).toBeVisible();
  await expect(card.getByText("E2E Annual")).toBeVisible();
  await expect(card.getByText(`${runTag} spine`)).toBeVisible();
  await expect(card.getByText("Pool — unassigned")).toHaveCount(0);

  await card.getByRole("button", { name: "Approve" }).click();
  await card.getByRole("button", { name: "Approve" }).last().click();
  await expect(card).toHaveCount(0);
  await close();
});

// ────────────────────────────────────────────────────────────────────
// Leg 3 — requester notification: unread → click → read round-trip.
// ────────────────────────────────────────────────────────────────────
test("employee: `leave.approved` notification unread → read clears the unread mark", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  // The derivation lands inside the decide's dispatch — poll briefly
  // for the row before driving the browser (at-least-once timing).
  await expect(async () => {
    const unread = await authed(
      emp,
      "GET",
      "/api/bff/v1/notifications?unread=true&limit=100",
    );
    const hit = items<{ payload: { title: string; body: string } }>(
      unread.body,
    ).find(
      (n) =>
        n.payload.title === "Leave request approved" &&
        n.payload.body.includes("E2E Annual"),
    );
    expect(hit).toBeTruthy();
  }).toPass({ timeout: 20_000, intervals: [1_000] });

  const unreadBefore = items(
    (
      await authed(
        emp,
        "GET",
        "/api/bff/v1/notifications?unread=true&limit=500",
      )
    ).body,
  ).length;

  const { page, close } = await pageAs(browser, EMP, "/notifications");
  // Unread badge on the nav affordance while unread exists.
  const nav = page.getByRole("navigation", { name: "Application navigation" });
  await expect(nav.getByText("Notifications")).toBeVisible();

  // The feed is newest-first (`createdAt DESC` on the keyset page),
  // so the just-derived approval is always the top approved row — a
  // STATE-INDEPENDENT locator names it across the read-flip. Filtering
  // by the "Unread" badge would kill the locator the instant the flip
  // lands, and `getByText("Read")` cannot wait for the flip either:
  // playwright's string matching is case-insensitive substring, so
  // "Read" already matches the attached "Unread" badge pre-click —
  // the vacuous wait let `close()` race the in-flight POST, which is
  // the flake this leg took (the count measured before the write).
  const row = page
    .getByRole("button")
    .filter({ hasText: "Leave request approved" })
    .first();
  await expect(row).toBeVisible();
  await expect(row.getByText(/was approved\./)).toBeVisible();
  await expect(row.getByText("Unread", { exact: true })).toBeAttached();
  const readResponse = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      /\/api\/bff\/v1\/notifications\/[^/]+\/read$/.test(
        new URL(response.url()).pathname,
      ),
  );
  await row.click();
  // The response IS the read barrier — the mutation is committed once
  // it answers, so the count below can no longer measure mid-flight.
  expect((await readResponse).ok()).toBe(true);
  await expect(row.getByText("Read", { exact: true })).toBeAttached();
  await close();

  const unreadAfter = items(
    (
      await authed(
        emp,
        "GET",
        "/api/bff/v1/notifications?unread=true&limit=500",
      )
    ).body,
  ).length;
  expect(unreadAfter).toBe(unreadBefore - 1);
});

// ────────────────────────────────────────────────────────────────────
// Leg 4 — approved self-cancel: `cancelled`; the T8 ruling — the
// assignee gets `leave.cancelled` ("decided work undone"), the
// canceller gets nothing.
// ────────────────────────────────────────────────────────────────────
test("employee: approved self-cancel → `cancelled`; the assignee is notified", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const cancelledCount = async (session: Session) =>
    items<{ payload: { title: string } }>(
      (await authed(session, "GET", "/api/bff/v1/notifications?limit=500"))
        .body,
    ).filter((n) => n.payload.title === "Leave request cancelled").length;
  const [empBefore, mgrBefore] = await Promise.all([
    cancelledCount(emp),
    cancelledCount(mgr),
  ]);

  const { page, close } = await pageAs(
    browser,
    EMP,
    `/leave/requests/${spineRequestId}`,
  );
  // Pin the deep link before asserting content: this leg once flaked
  // onto the shell's 404 catch-all, a render that cannot distinguish
  // a corrupted id from a routing defect — the URL can. With the id
  // now read off the create response (leg 1), a mismatch here would
  // prove a genuine navigation fault rather than a scrape artifact.
  await expect(page).toHaveURL(
    `${alpha.origin}/leave/requests/${spineRequestId}`,
  );
  await expect(
    page.getByText("Approved", { exact: true }).first(),
  ).toBeVisible();
  await page.getByRole("button", { name: "Cancel request" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText("Cancel this request?")).toBeVisible();
  await dialog.getByRole("button", { name: "Cancel request" }).click();

  await page.waitForURL("**/leave");
  const row = await rowVisible(page, `${runTag} spine`);
  await expect(row.getByText("Cancelled")).toBeVisible();
  await close();

  // §12.2's ruling, asserted as shipped: self-cancel notifies the
  // task's assignee — approved undid a recorded decision — while the
  // canceller themselves gets no self-notification.
  expect(await cancelledCount(emp)).toBe(empBefore);
  expect(await cancelledCount(mgr)).toBe(mgrBefore + 1);
});

// ────────────────────────────────────────────────────────────────────
// Leg 5 — reject: client-required comment AND the server's 422, then
// the requester's `rejected` state.
// ────────────────────────────────────────────────────────────────────
test("manager: reject requires a comment — client gate, server 422, requester sees `rejected`", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const rejectRequestId = await submitRequest(emp, {
    leaveTypeId: typeIds["E2EANN"]!,
    startDate: spans.reject.start,
    endDate: spans.reject.end,
    reason: `${runTag} reject`,
  });
  expect(rejectRequestId).toBeTruthy();

  const { page, close } = await pageAs(browser, MGR, "/approvals");
  const card = page
    .locator("div.rounded-xl", { hasText: `${runTag} reject` })
    .first();
  await expect(card).toBeVisible();
  await card.getByRole("button", { name: "Reject" }).click();
  // Client gate — the empty comment refuses before any call.
  await card.getByRole("button", { name: "Reject" }).last().click();
  await expect(card.getByRole("alert")).toHaveText(
    "A comment is required to reject.",
  );
  await card
    .locator("textarea")
    .fill(`${runTag} rejected — insufficient cover`);
  await card.getByRole("button", { name: "Reject" }).last().click();
  await expect(card).toHaveCount(0);
  await close();

  // The server's own 422 — an API reject without comment fails
  // VALIDATION_FAILED (the form's gate mirrors it, never replaces it).
  apiRejectRequestId = await submitRequest(emp, {
    leaveTypeId: typeIds["E2EANN"]!,
    startDate: spans.apiReject.start,
    endDate: spans.apiReject.end,
    reason: `${runTag} api-reject`,
  });
  const inbox = await authed(mgr, "GET", "/api/bff/v1/approvals?limit=200");
  const task = items<{
    task: { id: string };
    subject: { id: string } | null;
  }>(inbox.body).find(
    (i) => (i.subject as { id: string } | null)?.id === apiRejectRequestId,
  )!;
  const bare = await apiMutate(
    mgr,
    "POST",
    `/api/bff/v1/approvals/${task.task.id}/decision`,
    { decision: "rejected" },
  );
  expect(bare.status).toBe(422);
  expect(bare.body?.error?.code).toBe("VALIDATION_FAILED");
  const decided = await apiMutate(
    mgr,
    "POST",
    `/api/bff/v1/approvals/${task.task.id}/decision`,
    { decision: "rejected", comment: `${runTag} api reject note` },
  );
  expect(decided.status).toBe(201);

  // The requester sees `rejected`.
  const { page: empPage, close: closeEmp } = await pageAs(
    browser,
    EMP,
    "/leave",
  );
  const row = await rowVisible(empPage, `${runTag} reject`);
  await expect(row.getByText("Rejected")).toBeVisible();
  await closeEmp();
});

// ────────────────────────────────────────────────────────────────────
// Leg 6 — the descriptor drives the form: unit/allowHalfDay/
// requiresAttachment from the balances enumeration, never assumptions.
// ────────────────────────────────────────────────────────────────────
test("form: unit/half-day/attachment flags drive the rendered field set", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const { page, close } = await pageAs(browser, EMP, "/leave/new");
  const typePicker = page.locator("#leave-type");
  const option = (name: string) =>
    page.getByRole("option", { name: new RegExp(name) });
  const halfStart = page.getByText("First day is a half day");
  const hoursLabel = page.locator("label", { hasText: "Hours" });
  const fromLabel = page.locator("label", { hasText: "From" });

  // Day + halves — edges render, no hour field.
  await typePicker.click();
  await option("E2E Annual").click();
  await expect(fromLabel).toBeVisible();
  await expect(halfStart).toBeVisible();
  await expect(hoursLabel).toHaveCount(0);

  // Day, NO halves — toggles absent, still the date range.
  await typePicker.click();
  await option("E2E NoHalf").click();
  await expect(halfStart).toHaveCount(0);
  await expect(hoursLabel).toHaveCount(0);

  // Hour unit — single Date + Hours; the day range never renders.
  await typePicker.click();
  await option("E2E Hours").click();
  await expect(hoursLabel).toBeVisible();
  await expect(fromLabel).toHaveCount(0);
  await expect(halfStart).toHaveCount(0);

  // requiresAttachment — the required marker + the client gate on
  // submit, then the server's own LEAVE_ATTACHMENT_REQUIRED code.
  await typePicker.click();
  await option("E2E Sick").click();
  await expect(page.getByText("Required by this leave type.")).toBeVisible();
  await pickDate(page, "From", spans.sick.start);
  await pickDate(page, "To", spans.sick.end);
  await page.locator("#reason").fill(`${runTag} sick-no-file`);
  await page.getByRole("button", { name: "Submit request" }).click();
  await expect(
    page.getByText("This leave type requires an attachment."),
  ).toBeVisible();
  await close();

  const bare = await apiMutate(emp, "POST", "/api/bff/v1/leave/requests", {
    leaveTypeId: typeIds["E2ESICK"]!,
    startDate: spans.sick.start,
    endDate: spans.sick.end,
    reason: `${runTag} sick-api`,
    status: "submitted",
  });
  expect(bare.status).toBe(422);
  expect(bare.body?.error?.code).toBe("LEAVE_ATTACHMENT_REQUIRED");
});

// ────────────────────────────────────────────────────────────────────
// Leg 7 — the parked pool: no manager ⇒ NULL-assignee task; admin
// decides under the `leave:approve` bound.
// ────────────────────────────────────────────────────────────────────
test("pool: a manager-less submit parks — admin sees `Pool — unassigned` and decides", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  poolRequestId = await submitRequest(pool, {
    leaveTypeId: typeIds["E2EANN"]!,
    startDate: spans.pool.start,
    endDate: spans.pool.end,
    reason: `${runTag} pool`,
  });

  const { page, close } = await pageAs(
    browser,
    { email: alpha.adminEmail, password: alpha.adminPassword },
    "/approvals",
  );
  const card = page
    .locator("div.rounded-xl", { hasText: `${runTag} pool` })
    .first();
  await expect(card).toBeVisible();
  await expect(card.getByText("Pool — unassigned")).toBeVisible();
  await expect(card.getByText("E2e PoolEmployee")).toBeVisible();
  await card.getByRole("button", { name: "Approve" }).click();
  await card.getByRole("button", { name: "Approve" }).last().click();
  await expect(card).toHaveCount(0);
  await close();
});

// ────────────────────────────────────────────────────────────────────
// Leg 8 — the `00` §3 deny + gating matrix: affordance AND route.
// ────────────────────────────────────────────────────────────────────
test("deny: ESS-only user — no Team/Admin affordance; routes refuse; foreign id 404s", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const { page, close } = await pageAs(browser, EMP, "/");
  const nav = page.getByRole("navigation", { name: "Application navigation" });
  await expect(nav).toBeVisible();
  // ESS posture: Leave + Approvals + Notifications stay; Team +
  // ADMINISTRATION are absent (permission-gated, not styled away).
  for (const label of ["Leave", "Approvals", "Notifications"]) {
    await expect(nav.getByText(label, { exact: true }).first()).toBeVisible();
  }
  await expect(nav.getByText("Team", { exact: true })).toHaveCount(0);
  await expect(nav.getByText("Administration", { exact: true })).toHaveCount(0);

  for (const path of ["/team", "/admin/leave"]) {
    await page.goto(`${alpha.origin}${path}`);
    await expect(
      page.getByText("You don't have access to this page"),
    ).toBeVisible();
  }

  // A foreign request id — the own-axis read refuses as not-found.
  await page.goto(`${alpha.origin}/leave/requests/${poolRequestId}`);
  await expect(page.getByText("Request not found")).toBeVisible();
  await close();
});

test("deny: a leave-module-false session drops the affordance AND refuses the route", async ({
  browser,
}) => {
  test.setTimeout(60_000);
  // The ship-list is build-constant today — the closest honest fixture
  // drives the REAL gate: the capabilities read returns leave:false
  // and both the nav item and the route respond to it. Fresh session —
  // the refresh secret rotates on first browser use (see pageAs).
  const stubSession = await login(alpha, EMP.email, EMP.password);
  const context = await browser.newContext({
    storageState: await stubSession.request.storageState(),
  });
  const page = await context.newPage();
  await page.route("**/api/bff/v1/capabilities", async (route) => {
    const response = await route.fetch();
    const json = (await response.json()) as {
      data: { modules: Record<string, boolean> };
    };
    json.data.modules["leave"] = false;
    await route.fulfill({ response, json });
  });
  await page.goto(`${alpha.origin}/`);

  const nav = page.getByRole("navigation", { name: "Application navigation" });
  await expect(nav).toBeVisible();
  await expect(nav.getByText("Approvals", { exact: true })).toBeVisible();
  await expect(nav.getByText("Leave", { exact: true })).toHaveCount(0);
  await expect(nav.getByText("Team", { exact: true })).toHaveCount(0);

  await page.goto(`${alpha.origin}/leave`);
  await expect(
    page.getByText("You don't have access to this page"),
  ).toBeVisible();
  await context.close();
  await stubSession.request.dispose();
});

// ────────────────────────────────────────────────────────────────────
// Leg 9 — draft lifecycle: save → edit → PATCH → submit-later.
// ────────────────────────────────────────────────────────────────────
test("employee: draft save → edit patch → detail Submit lands `submitted`", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const { page, close } = await pageAs(browser, EMP, "/leave/new");
  await page.locator("#leave-type").click();
  await page.getByRole("option", { name: /E2E NoHalf/ }).click();
  await pickDate(page, "From", spans.draft.start);
  await pickDate(page, "To", spans.draft.end);
  await page.getByRole("button", { name: "Save draft" }).click();

  await page.waitForURL("**/leave/requests/*");
  await expect(page.getByText("Draft", { exact: true }).first()).toBeVisible();
  // Draft amount reads "Computed on submit" — a draft carries no
  // frozen figure; the server computes it at the submit transition.
  const amountRow = page.locator("dt", { hasText: "Amount" }).locator("..");
  await expect(amountRow.locator("dd")).toHaveText("Computed on submit");

  // Edit → the PATCH leg (reason filled later — drafts allow empty).
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await page.waitForURL("**/edit");
  await page.locator("#reason").fill(`${runTag} drafted`);
  await page.getByRole("button", { name: "Save draft" }).click();
  await page.waitForURL("**/leave/requests/*");

  // Submit-later — the `POST /{id}/submit` transition off the detail.
  await page.getByRole("button", { name: "Submit", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText("Submit this request?")).toBeVisible();
  await dialog.getByRole("button", { name: "Submit request" }).click();
  await expect(
    page.getByText("Submitted", { exact: true }).first(),
  ).toBeVisible();
  await expect(
    page.getByText(`${runTag} drafted`, { exact: true }),
  ).toBeVisible();
  await close();
});

// ────────────────────────────────────────────────────────────────────
// Leg 11 — the §11 attachment round-trip over real multipart (the
// descriptor leg stops at LEAVE_ATTACHMENT_REQUIRED): upload → the
// request-bound bare FileObject → signed issuance → bytes through the
// web origin's /files/ pass-through, on BOTH serve axes §11 names —
// the requester AND the decide-covered approver — then the REAL
// browser Download click on BOTH surfaces (the requester's detail
// page AND the approver's ApprovalCard; a `window.open` download is
// attributed to the opener page, not an API fetch).
// ────────────────────────────────────────────────────────────────────
test("attachments: upload → bound request → signed bytes for requester + approver", async ({
  browser,
}) => {
  test.setTimeout(180_000);

  // The bare-FileObject staging mount — real multipart over the wire.
  const upload = await emp.request.fetch(
    "/api/bff/v1/leave/requests/attachments",
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${emp.accessToken}`,
        "X-CSRF-Token": emp.csrfToken,
      },
      multipart: {
        file: {
          name: `${runTag}.png`,
          mimeType: "image/png",
          buffer: PNG_BYTES,
        },
      },
    },
  );
  expect(upload.status()).toBe(201);
  const fileObject = (
    (await upload.json()) as EnvelopeList<{ id: string; status: string }>
  ).data!.item!;
  // `scanning` on a cold lane, `clean` once clamd is warm enough to
  // answer inside the upload's own drive — both are the real posture.
  expect(fileObject.status).toMatch(/^(scanning|clean)$/);

  // A submitted E2ESICK binds it — mgr gets the pending decide task.
  const created = await apiMutate(emp, "POST", "/api/bff/v1/leave/requests", {
    leaveTypeId: typeIds["E2ESICK"]!,
    startDate: spans.attach.start,
    endDate: spans.attach.end,
    reason: `${runTag} attach`,
    attachmentFileObjectId: fileObject.id,
    status: "submitted",
  });
  expect(created.status).toBe(201);
  const attachRequestId = (created.body!.data!.item as { id: string }).id;

  // Both §11 serve axes issue — the requester (requestReadable) and the
  // approver on the bound pending task (requestDecideable). Issuance
  // polls: a cold clamd queues the verdict, and each attempt lazily
  // re-drives the scan (the fail-queued contract) — 409 = still
  // scanning, anything else is a real failure.
  for (const session of [emp, mgr]) {
    let url: string | undefined;
    for (let attempt = 0; attempt < 50; attempt += 1) {
      const issued = await apiMutate(
        session,
        "POST",
        `/api/bff/v1/leave/requests/${attachRequestId}/attachment/download`,
        {},
      );
      if (issued.status === 201) {
        url = (issued.body!.data!.item as { url: string }).url;
        break;
      }
      expect(issued.status).toBe(409);
      await new Promise((resolve) => setTimeout(resolve, 2_000));
    }
    expect(url).toContain("/content?token=");

    // The minted link answers the FILE from the web origin — the
    // /files/ proxy location is the deployment fact under test; an
    // index.html fallback would serve the SPA instead.
    const ctx = await tenantRequest(alpha);
    const download = await ctx.get(url!);
    expect(download.status()).toBe(200);
    expect(download.headers()["content-type"]).not.toContain("text/html");
    expect(download.headers()["content-disposition"]).toContain("attachment");
    expect(await download.body()).toEqual(PNG_BYTES);
    await ctx.dispose();
  }

  // The browser leg: the detail page's Download affordance mints
  // issuance and `window.open`s the signed URL — the popup's
  // navigation IS a real download through the web origin's /files/
  // pass-through (a popup-blocked open would strand the promise; an
  // SPA-fallback proxy would download index.html instead of bytes).
  const { page, close } = await pageAs(
    browser,
    EMP,
    `/leave/requests/${attachRequestId}`,
  );
  try {
    const downloadButton = page.getByRole("button", { name: "Download" });
    await expect(downloadButton).toBeVisible();
    // Playwright attributes a `window.open`-triggered download to the
    // OPENER (the popup stays an empty shell — probed live). Register
    // before the click so the event can't race the response.
    const downloadedPromise = page.waitForEvent("download");
    await downloadButton.click();
    const downloaded = await downloadedPromise;
    expect(downloaded.url()).toContain(`${alpha.origin}/files/`);
    expect(downloaded.url()).toContain("content?token=");
    expect(downloaded.suggestedFilename()).toContain(runTag);
    const downloadPath = await downloaded.path();
    expect(readFileSync(downloadPath)).toEqual(PNG_BYTES);
  } finally {
    await close();
  }

  // The approver's surface is a DIFFERENT handler (the ApprovalCard's
  // own `download`) — exercise it in the browser too: inbox card →
  // Download → the same signed-bytes assertion.
  const { page: mgrPage, close: closeMgr } = await pageAs(
    browser,
    MGR,
    "/approvals",
  );
  try {
    const card = mgrPage
      .locator("div.rounded-xl", { hasText: `${runTag} attach` })
      .first();
    await expect(card).toBeVisible();
    const mgrDownloadPromise = mgrPage.waitForEvent("download");
    await card.getByRole("button", { name: "Download" }).click();
    const mgrDownloaded = await mgrDownloadPromise;
    expect(mgrDownloaded.url()).toContain(`${alpha.origin}/files/`);
    expect(mgrDownloaded.url()).toContain("content?token=");
    const mgrDownloadPath = await mgrDownloaded.path();
    expect(readFileSync(mgrDownloadPath)).toEqual(PNG_BYTES);
  } finally {
    await closeMgr();
  }
});
