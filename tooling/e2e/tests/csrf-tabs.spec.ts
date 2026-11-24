import { expect, test } from "@playwright/test";

import { login } from "../src/api.js";
import { TENANTS } from "../src/e2e-env.js";

/**
 * `08` §6 "cross-tab behaviour" — the csrf-staleness race adr/0006's
 * client heals by design: two tabs (pages) share the context's cookie
 * jar but hold independent in-memory `X-CSRF-Token` values. The second
 * tab's boot hydrate re-mints the pair — the cookie rotates under the
 * first tab's stale memory token. Its next mutation answers 403
 * `CSRF_FAILED`, the client re-mints through `GET /auth/csrf` and
 * retries — the wire sees `[403, 201]` on `/api/auth/logout` and the
 * session ends cleanly instead of dying on the stale pair.
 *
 * The sign-out also revokes the shared refresh credential — tab two's
 * reload lands it on `/login`, the fail-closed cross-tab truth.
 */
const alpha = TENANTS.alpha;

test("a second tab's csrf mint heals the first tab's stale token; sign-out propagates", async ({
  browser,
}) => {
  const session = await login(alpha, alpha.adminEmail, alpha.adminPassword);
  // The request context's jar (mohr_refresh + mohr_csrf, re-scoped to
  // /api/ by the proxy) is the browser-ready storage state — the tab
  // boots with the cookie credential and hydrates through refresh.
  const context = await browser.newContext({
    storageState: await session.request.storageState(),
  });
  await session.request.dispose();

  const page1 = await context.newPage();
  await page1.goto(`${alpha.origin}/`);
  await expect(page1.getByRole("button", { name: "Sign out" })).toBeVisible();

  // Tab two's boot (csrf mint + refresh) rotates the shared cookie pair
  // — page1's in-memory token is now stale against the jar.
  const page2 = await context.newPage();
  await page2.goto(`${alpha.origin}/`);
  await expect(page2.getByRole("button", { name: "Sign out" })).toBeVisible();

  const logoutStatuses: number[] = [];
  page1.on("response", (response) => {
    if (response.url().includes("/api/auth/logout")) {
      logoutStatuses.push(response.status());
    }
  });
  await page1.getByRole("button", { name: "Sign out" }).click();
  await page1.waitForURL("**/login");

  // 403 CSRF_FAILED → silent re-mint + retry → 201 — the heal the
  // client was built for, asserted on the wire (not mocked).
  expect(logoutStatuses).toEqual([403, 201]);

  // The refresh credential was revoked with the session — the other
  // tab's next bootstrap can't hydrate and fails closed to /login.
  await page2.reload();
  await page2.waitForURL("**/login");

  await context.close();
});
