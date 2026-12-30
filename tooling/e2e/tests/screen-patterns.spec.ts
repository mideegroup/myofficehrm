import { expect, test } from "@playwright/test";

import { login } from "../src/api.js";
import { TENANTS } from "../src/e2e-env.js";

/**
 * `08` §6 screen-pattern substrate (P2-T3) — every ported pattern
 * asserted in a REAL mount on the live shell (a gallery nobody mounts
 * is dead code). The mounts this card owns:
 *
 * - `PageIntro` — the dashboard's own header;
 * - `NotificationList` + `EmptyState` — the header bell's honest empty
 *   feed (no feed exists yet — mock rows would be fake data);
 * - `StatusPill` + the status map, `Stepper`, `DatePicker` — the
 *   dashboard's pattern-check section (the substrate surface P0-T5
 *   established for exactly this purpose);
 * - `SortableHead` + `TableSkeleton` + `Pagination` + in-table
 *   `EmptyState` — the session-gated nav-model table: real session
 *   reads give the skeleton a genuine window (the spec gates
 *   `/api/tenancy/context` deterministically — a held request, never
 *   a sleep);
 * - `Sheet` — the side-panel check, hosting the `FileUpload` selection
 *   check (upload destinations are P2-T7's FileObject pipeline — the
 *   only recorded pattern deferral, named on the mount itself);
 * - `SettingsCard` + `ConfirmDialog` — the Preferences card drives the
 *   one real client preference (dark mode, localStorage["mode"]);
 * - `navigationGuard` + `UnsavedChangesDialog` — the guard-check field
 *   arms the registered guard; the ⌘K palette's command run consults
 *   it, so the dialog must intercept the leave both ways (discard AND
 *   keep-editing).
 */
const alpha = TENANTS.alpha;

/** Minimal shape for in-page probes — the e2e tsconfig is Node-only,
 *  so `window`/`StorageEvent` are typed inline (`globalThis` IS the
 *  page's `window` inside evaluate/waitForFunction callbacks). */
type ProbeWindow = {
  __modeWrites: number;
  addEventListener(
    type: "storage",
    listener: (event: { key: string | null }) => void,
  ): void;
};

test("the ported screen patterns mount in place on the real shell", async ({
  browser,
}) => {
  const session = await login(alpha, alpha.adminEmail, alpha.adminPassword);
  const context = await browser.newContext({
    storageState: await session.request.storageState(),
  });
  await session.request.dispose();
  const page = await context.newPage();
  await page.goto(`${alpha.origin}/`);

  // ── PageIntro — the page's own header (h1, distinct from the
  //    breadcrumb's "Dashboard" text). ─────────────────────────────
  await expect(
    page.getByRole("heading", { name: "Dashboard", level: 1 }),
  ).toBeVisible();

  // ── NotificationList + EmptyState — the bell's honest empty feed. ──
  await page.getByRole("button", { name: "Notifications" }).click();
  await expect(page.getByText("No notifications yet")).toBeVisible();
  await page.keyboard.press("Escape");

  // ── StatusPill — the canonical map renders through the tone
  //    registry (these labels exist nowhere else on the page). ──────
  for (const status of ["On leave", "Probation", "Rejected", "Disabled"]) {
    await expect(page.getByText(status, { exact: true })).toBeVisible();
  }

  // ── Stepper — steps render with the current-step affordance. ─────
  await expect(page.getByText("Details", { exact: true })).toBeVisible();
  await expect(page.getByText("Review", { exact: true })).toBeVisible();
  const currentStep = page.locator("[aria-current='step']");
  await expect(currentStep).toBeVisible();
  await expect(currentStep).toHaveText("2");

  // ── Nav-model table — real session data, real sort + pager. The row
  //    count tracks the session's gated nav. Parent-module chrome is
  //    no longer a flat link list, so parse the table's own pager and
  //    use that real count to exercise sorting and pagination. ───────
  const table = page.getByTestId("nav-pattern-table");
  await expect(table.getByText("Dashboard", { exact: true })).toBeVisible();
  await expect(table.getByText(/Showing 1–5 of \d+ nav items/)).toBeVisible();
  const pagerText = await table
    .getByText(/Showing 1–5 of \d+ nav items/)
    .textContent();
  const navTotal = Number(/of (\d+) nav items/.exec(pagerText ?? "")?.[1]);
  expect(navTotal).toBeGreaterThan(5);
  // SortableHead — aria-sort tracks the active column both directions.
  const sectionHead = table.getByRole("button", { name: "Section" });
  await sectionHead.click();
  await expect(table.locator("th[aria-sort='ascending']")).toContainText(
    "Section",
  );
  await sectionHead.click();
  await expect(table.locator("th[aria-sort='descending']")).toContainText(
    "Section",
  );
  // Pagination — page 2 renders the rest; the filter's empty branch is
  // the in-table EmptyState.
  await table.getByRole("button", { name: "Next page" }).click();
  await expect(
    table.getByText(
      `Showing 6–${Math.min(10, navTotal)} of ${navTotal} nav items`,
    ),
  ).toBeVisible();
  await table.getByLabel("Filter nav rows").fill("zzz-no-match");
  await expect(table.getByText("No items match")).toBeVisible();
  await table.getByLabel("Filter nav rows").fill("");

  // ── DatePicker — pick a day; the trigger's label becomes the date.
  //    The accessible name changes on select ("Pick a date" → the
  //    platform-locale rendering "Mar 15, 2026"), so the locator is a
  //    name regex covering both. ──────────────────────────────────
  const dateField = page.getByRole("button", {
    name: /Pick a date|\w+ \d{1,2}, \d{4}/,
  });
  await dateField.click();
  await page.getByRole("button", { name: "15", exact: true }).first().click();
  await expect(dateField).toContainText("15");

  // ── Sheet + FileUpload — the panel slides open; file selection is
  //    the component's real contract (upload = P2-T7). ─────────────
  await page.getByRole("button", { name: "Open panel" }).click();
  const panel = page.getByRole("dialog", { name: "PANEL" });
  await expect(panel).toBeVisible();
  await expect(panel.getByText("Drag files here, or browse")).toBeVisible();
  const fileInput = page.locator("input[type='file']");
  await fileInput.setInputFiles({
    name: "report.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.from("pdf-bytes"),
  });
  await expect(panel.getByText("report.pdf")).toBeVisible();
  // Oversize rejects through the toast surface (Toaster is mounted at
  // the app root — the feedback taxonomy works end-to-end).
  await fileInput.setInputFiles({
    name: "oversize.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.alloc(6 * 1024 * 1024),
  });
  await expect(page.getByText("oversize.pdf is too large")).toBeVisible();
  // `accept` is enforced in the shared selection path — a `.png`
  // dropped through the same channel a native picker would filter
  // is rejected with feedback too.
  await fileInput.setInputFiles({
    name: "photo.png",
    mimeType: "image/png",
    buffer: Buffer.from("png-bytes"),
  });
  await expect(
    page.getByText("photo.png isn't a supported file type"),
  ).toBeVisible();
  await panel.getByRole("button", { name: "Remove report.pdf" }).click();
  await expect(panel.getByText("report.pdf")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(panel).toHaveCount(0);

  // ── SettingsCard + ConfirmDialog — a REAL client preference: the
  //    toggle stages, Save applies `.dark`, Reset confirms through the
  //    canonical dialog and restores light. ─────────────────────────
  const darkSwitch = page.getByRole("switch", { name: /Dark mode/ });
  await darkSwitch.click();
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByText("Changes saved")).toBeVisible();
  await expect(page.locator("html")).toHaveClass(/dark/);
  await page.getByRole("button", { name: "Reset", exact: true }).click();
  const resetDialog = page.getByRole("dialog", {
    name: "Reset preferences?",
  });
  await expect(resetDialog).toBeVisible();
  await resetDialog.getByRole("button", { name: "Reset" }).click();
  await expect(page.locator("html")).not.toHaveClass(/dark/);

  // ── navigationGuard + UnsavedChangesDialog — the guard-check field
  //    arms the registered guard. "Simulate a leave" is a REAL consult
  //    through the registry whose deferred action reports via toast;
  //    same-route navs (palette → Dashboard on /) are NOT leaves and
  //    bypass the guard by design — both semantics asserted. ─────────
  const palette = page.getByRole("dialog", { name: "Command palette" });
  const guardDialog = page.getByRole("dialog", {
    name: "You have unsaved changes",
  });
  const guardNote = page.getByLabel("Guard check note");
  const simulateLeave = page.getByRole("button", {
    name: "Simulate a leave",
  });
  const leaveToast = page.getByText("Leave ran — the deferred action fired");
  await guardNote.fill("unsaved draft");

  // Dirty consult — the deferred action is held behind the dialog.
  await simulateLeave.click();
  await expect(guardDialog).toBeVisible();
  await guardDialog.getByRole("button", { name: "Keep editing" }).click();
  await expect(guardDialog).toHaveCount(0);
  await expect(leaveToast).toHaveCount(0);
  // Second consult — Discard runs the deferred action.
  await simulateLeave.click();
  await expect(guardDialog).toBeVisible();
  await guardDialog.getByRole("button", { name: "Discard" }).click();
  await expect(guardDialog).toHaveCount(0);
  await expect(leaveToast.first()).toBeVisible();
  // Let that toast auto-dismiss — the clean-consult assertion below
  // must see a FRESH toast, not this one's residue.
  await expect(leaveToast).toHaveCount(0);

  // Still dirty: a same-route consult is not a leave — the palette
  // closes silently, no dialog, and the draft survives untouched.
  await page.keyboard.press("Control+k");
  await expect(palette).toBeVisible();
  await palette.getByRole("option", { name: /^Dashboard/ }).click();
  await expect(palette).toHaveCount(0);
  await expect(guardDialog).toHaveCount(0);
  await expect(guardNote).toHaveValue("unsaved draft");

  // A clean surface consults straight through — the deferred action
  // runs with no dialog.
  await guardNote.fill("");
  await simulateLeave.click();
  await expect(leaveToast).toBeVisible();
  await expect(guardDialog).toHaveCount(0);

  await context.close();
});

test("the nav table's skeleton holds while its session read is in flight", async ({
  browser,
}) => {
  const session = await login(alpha, alpha.adminEmail, alpha.adminPassword);
  const context = await browser.newContext({
    storageState: await session.request.storageState(),
  });
  await session.request.dispose();
  const page = await context.newPage();

  // Hold /api/tenancy/context until the spec releases it — the table's
  // TableSkeleton must cover the window; rows appear on release. A held
  // REQUEST, not a sleep — deterministic in both directions.
  let release!: () => void;
  const gate = new Promise<void>((r) => {
    release = r;
  });
  await page.route("**/api/tenancy/context", async (route) => {
    await gate;
    await route.continue();
  });

  await page.goto(`${alpha.origin}/`);
  const table = page.getByTestId("nav-pattern-table");
  await expect(table.locator(".animate-pulse").first()).toBeVisible();
  // The loading pager shows its skeleton variant too — no "Showing" yet.
  await expect(table.getByText("Showing")).toHaveCount(0);

  release();
  // The skeleton's job is done once the pager reports REAL rows — the
  // count itself is the sibling test's assertion (the gated set grows
  // with each nav change; hardcoding it here rots).
  await expect(table.getByText(/Showing 1–5 of \d+ nav items/)).toBeVisible();
  await expect(table.locator(".animate-pulse")).toHaveCount(0);

  await context.close();
});

test("a pinned auth page tracks a cross-tab theme change without a stale restore", async ({
  browser,
}) => {
  const session = await login(alpha, alpha.adminEmail, alpha.adminPassword);
  const context = await browser.newContext({
    storageState: await session.request.storageState(),
  });
  await session.request.dispose();

  // Tab A — the workspace. The `storage`-event sync + the usePinLight
  // class pin share ONE owner of `.dark` (the useDarkMode store): a
  // cross-tab mode write must update the pinned tab's PREFERENCE
  // without overriding its light class, and releasing the pin must
  // re-sync from the live preference — never a mount-time snapshot.
  const workspace = await context.newPage();
  await workspace.goto(`${alpha.origin}/`);
  const html = (p: typeof workspace) => p.locator("html");
  await workspace.getByRole("button", { name: "Switch to dark mode" }).click();
  await expect(html(workspace)).toHaveClass(/dark/);

  // Tab B — pinned light on a recovery surface while the workspace
  // sits in dark mode. The probe installs AFTER navigation (the
  // pre-goto document dies with it) — the store's own storage
  // listener registered during app boot, so it runs before this one
  // on every event: by the time the counter ticks, any class write
  // the store made has already landed.
  const recovery = await context.newPage();
  await recovery.goto(`${alpha.origin}/forgot-password`);
  await expect(
    recovery.getByRole("heading", { name: "Reset your password" }),
  ).toBeVisible();
  await expect(html(recovery)).not.toHaveClass(/dark/);
  await recovery.evaluate(() => {
    const w = globalThis as unknown as ProbeWindow;
    w.__modeWrites = 0;
    w.addEventListener("storage", (e) => {
      if (e.key === "mode") w.__modeWrites += 1;
    });
  });

  // A dark-mode write while pinned must not override the pin. The
  // writes are SEQUENCED — the listener re-reads the CURRENT
  // localStorage value (not e.newValue), so two rapid writes could
  // both be delivered after the second commits: each would read
  // "dark", hit the `next === mode` early-return, and assert
  // nothing. Waiting for each event's dispatch before the next
  // write keeps every step a real transition on the pinned tab.
  await workspace.getByRole("button", { name: "Switch to light mode" }).click();
  await recovery.waitForFunction(
    () => (globalThis as unknown as ProbeWindow).__modeWrites >= 1,
  );
  await workspace.getByRole("button", { name: "Switch to dark mode" }).click();
  await recovery.waitForFunction(
    () => (globalThis as unknown as ProbeWindow).__modeWrites >= 2,
  );
  await expect(html(recovery)).not.toHaveClass(/dark/);

  // Back to light so the release lands the workspace in light — the
  // stale-snapshot regression would re-add `.dark` here.
  await workspace.getByRole("button", { name: "Switch to light mode" }).click();
  await recovery.waitForFunction(
    () => (globalThis as unknown as ProbeWindow).__modeWrites >= 3,
  );

  // The pinned tab heads back through the real client-side path:
  // "Back to sign in" unmounts the recovery pin, and the seeded
  // session makes /login <Navigate> to the shell — each unmount
  // releases a pin whose class must come from the live store.
  await recovery.getByRole("link", { name: "Back to sign in" }).click();
  await recovery.waitForURL(`${alpha.origin}/`);

  // Light class + a control that agrees ("Switch to dark mode"
  // offered ⇔ the store reports light) — class and controls can't
  // diverge.
  await expect(html(recovery)).not.toHaveClass(/dark/);
  await expect(
    recovery.getByRole("button", { name: "Switch to dark mode" }),
  ).toBeVisible();

  await context.close();
});
