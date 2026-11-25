import { expect, test } from "@playwright/test";

import { login } from "../src/api.js";
import { TENANTS } from "../src/e2e-env.js";

/**
 * `08` §6 error pages (P2-T2) — the ported 403/404/500 surface wired
 * at the router level:
 *
 * - the `*` catch-all renders the 404 page INSIDE the authed shell
 *   (the chrome stays up around it), and "Back to dashboard" navigates
 *   home;
 * - `/403` is the explicit permission-denied target — the page future
 *   guards navigate to — rendered under the same chrome.
 *
 * The 500 variant is the route `errorElement` path: it renders only
 * when a route actually throws, and no shipped route throws — the
 * boundary is wired (shell children + a standalone top-level copy on
 * the auth routes) but deliberately not faked here.
 */
const alpha = TENANTS.alpha;

test("the route catch-all renders the ported 404 inside the shell and navigates home", async ({
  browser,
}) => {
  const session = await login(alpha, alpha.adminEmail, alpha.adminPassword);
  const context = await browser.newContext({
    storageState: await session.request.storageState(),
  });
  await session.request.dispose();
  const page = await context.newPage();
  await page.goto(`${alpha.origin}/definitely-not-a-page`);

  // The shell chrome survives — the error page lives inside it.
  await expect(
    page.getByRole("navigation", { name: "Application navigation" }),
  ).toBeVisible();
  await expect(page.getByText("404 · PAGE NOT FOUND")).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "This page doesn't exist" }),
  ).toBeVisible();

  await page.getByRole("link", { name: "Back to dashboard" }).click();
  await page.waitForURL(`${alpha.origin}/`);

  await context.close();
});

test("/403 renders the permission-denied page inside the shell", async ({
  browser,
}) => {
  const session = await login(alpha, alpha.adminEmail, alpha.adminPassword);
  const context = await browser.newContext({
    storageState: await session.request.storageState(),
  });
  await session.request.dispose();
  const page = await context.newPage();
  await page.goto(`${alpha.origin}/403`);

  await expect(
    page.getByRole("navigation", { name: "Application navigation" }),
  ).toBeVisible();
  await expect(page.getByText("403 · ACCESS RESTRICTED")).toBeVisible();
  await expect(
    page.getByRole("heading", {
      name: "You don't have access to this page",
    }),
  ).toBeVisible();
  await expect(
    page.getByRole("link", { name: "Back to dashboard" }),
  ).toBeVisible();

  await context.close();
});
