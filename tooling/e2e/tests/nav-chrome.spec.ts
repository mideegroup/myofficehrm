import { expect, test } from "@playwright/test";

import { login } from "../src/api.js";
import { MEMBER, TENANTS } from "../src/e2e-env.js";

/**
 * `08` §6 nav-chrome (P2-T1) — the ported shell on the real session:
 *
 * - the shell renders post-login on BOTH fixture tenants — alpha on
 *   `127.0.0.1`, beta on the `localhost` loopback host-map alias (a
 *   browser can't send an explicit `Host` header; `localhost` is the
 *   same Host-keyed resolution seam through a real, secure-context
 *   origin — see `compose.env`);
 * - a permission-gated nav item is ABSENT for the role-less member
 *   (`00` §3 — hidden items are dropped, not styled away);
 * - the env banner renders (the lane bakes `VITE_APP_ENV=demo` — the
 *   banner's config surface proven end-to-end);
 * - the ⌘K palette opens and runs a nav-data command;
 * - logout round-trips through the shell (sidebar + user menu).
 */
const alpha = TENANTS.alpha;
const beta = TENANTS.beta;

test("alpha admin: shell chrome renders, gated nav is present, palette runs, sign out round-trips", async ({
  browser,
}) => {
  const session = await login(alpha, alpha.adminEmail, alpha.adminPassword);
  const context = await browser.newContext({
    storageState: await session.request.storageState(),
  });
  await session.request.dispose();
  const page = await context.newPage();
  await page.goto(`${alpha.origin}/`);

  // Chrome: banner (config-baked), sidebar nav, tenant identity, breadcrumb.
  await expect(page.getByText("Demo environment")).toBeVisible();
  const nav = page.getByRole("navigation", {
    name: "Application navigation",
  });
  await expect(nav).toBeVisible();
  await expect(page.getByTestId("tenant-name")).toHaveText(alpha.name);
  const breadcrumb = page.getByRole("navigation", { name: "Breadcrumb" });
  await expect(breadcrumb).toContainText(alpha.name);
  await expect(breadcrumb).toContainText("Dashboard");
  await expect(page.getByRole("button", { name: "User menu" })).toBeVisible();

  // The admin holds every seeded key — all gated entries present.
  for (const label of [
    "Dashboard",
    "Employee",
    "Organization",
    "User Management",
    "Security",
  ]) {
    await expect(nav.getByText(label, { exact: true })).toBeVisible();
  }

  // ⌘K — the palette derives its commands from the gated nav data.
  await page.keyboard.press("Control+k");
  const palette = page.getByRole("dialog");
  await expect(palette).toBeVisible();
  // Anchored — the flattened child rows label themselves
  // "Studio › Dashboards" (a bare /Dashboard/ matches them too), and the
  // accessible name concatenates the group ("DashboardWORKSPACE"), so
  // exact-match never hits.
  await expect(
    palette.getByRole("option", { name: /^Dashboard/ }),
  ).toBeVisible();
  await palette.getByRole("option", { name: /^Dashboard/ }).click();
  await expect(palette).not.toBeVisible();
  expect(page.url()).toBe(`${alpha.origin}/`);

  // Sidebar sign-out → /login (the shell round-trip).
  await page.getByRole("button", { name: "Sign out" }).click();
  await page.waitForURL("**/login");

  await context.close();
});

test("beta admin: the same shell renders under the host-mapped tenant", async ({
  browser,
}) => {
  // `localhost` IS the tenant identity here — the context sends
  // `Host: localhost` from the URL and the host map resolves e2e-beta;
  // the jar mints under localhost so the browser context needs no
  // cookie surgery.
  const betaBrowser = { origin: beta.browserOrigin };
  const session = await login(betaBrowser, beta.adminEmail, beta.adminPassword);
  const context = await browser.newContext({
    storageState: await session.request.storageState(),
  });
  await session.request.dispose();
  const page = await context.newPage();
  await page.goto(`${beta.browserOrigin}/`);

  await expect(page.getByText("Demo environment")).toBeVisible();
  await expect(
    page.getByRole("navigation", { name: "Application navigation" }),
  ).toBeVisible();
  await expect(page.getByTestId("tenant-name")).toHaveText(beta.name);
  await expect(page.getByRole("button", { name: "Sign out" })).toBeVisible();

  await context.close();
});

test("the role-less member: permission-gated nav items are absent, not styled away", async ({
  browser,
}) => {
  const session = await login(alpha, MEMBER.email, MEMBER.password);
  const context = await browser.newContext({
    storageState: await session.request.storageState(),
  });
  await session.request.dispose();
  const page = await context.newPage();
  await page.goto(`${alpha.origin}/`);

  const nav = page.getByRole("navigation", {
    name: "Application navigation",
  });
  await expect(nav).toBeVisible();
  // Hydration anchor — the identity/tenant/permission reads resolve in
  // one batch, so the org name proving on screen means the member
  // session loaded; without this wait the zero-count checks could pass
  // against the initial EMPTY permission set and never test the member.
  await expect(page.getByTestId("tenant-name")).toHaveText(alpha.name);
  // Ungated surfaces stay (a member still lands on the workspace) —
  // the gated entries are ABSENT from the DOM entirely.
  await expect(nav.getByText("Dashboard", { exact: true })).toBeVisible();
  for (const label of [
    "Employee",
    "Organization",
    "User Management",
    "Security",
  ]) {
    await expect(nav.getByText(label, { exact: true })).toHaveCount(0);
  }
  // The gated group heading drops with its items — no empty
  // ADMINISTRATION section renders.
  await expect(nav.getByText("ADMINISTRATION")).toHaveCount(0);
  // The palette shares the same gated groups — a gated label can't
  // surface there either.
  await page.keyboard.press("Control+k");
  const palette = page.getByRole("dialog");
  await expect(palette).toBeVisible();
  await expect(palette.getByText("User Management")).toHaveCount(0);
  await page.keyboard.press("Escape");

  await context.close();
});

test("sign out through the user menu returns to /login", async ({
  browser,
}) => {
  const session = await login(alpha, alpha.adminEmail, alpha.adminPassword);
  const context = await browser.newContext({
    storageState: await session.request.storageState(),
  });
  await session.request.dispose();
  const page = await context.newPage();
  await page.goto(`${alpha.origin}/`);

  await page.getByRole("button", { name: "User menu" }).click();
  // Identity block — the real `me` + the resolved tenant name line.
  await expect(page.getByRole("menuitem", { name: "Sign out" })).toBeVisible();
  await expect(page.getByText(alpha.adminEmail)).toBeVisible();
  await expect(page.getByText(`Workspace: ${alpha.name}`)).toBeVisible();

  await page.getByRole("menuitem", { name: "Sign out" }).click();
  await page.waitForURL("**/login");

  await context.close();
});
