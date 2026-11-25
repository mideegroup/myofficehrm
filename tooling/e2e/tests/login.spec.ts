import { expect, test } from "@playwright/test";

import { TENANTS } from "../src/e2e-env.js";

/**
 * `08` §6 "login" — the ONE UI-driven login in the suite (every other
 * spec bootstraps its session programmatically): `/` → boot hydrate →
 * `/login` → credentials → shell + the `GET /auth/me` identity read →
 * sign out → `/login`. Plus the no-enumeration contract — a wrong
 * password and an unknown user render the IDENTICAL generic error.
 */
const alpha = TENANTS.alpha;

test("password login reaches the shell, identity resolves, sign out returns to /login", async ({
  page,
}) => {
  await page.goto(`${alpha.origin}/`);
  await page.waitForURL("**/login");

  const meResponse = page.waitForResponse("**/api/auth/me");
  await page.locator("#login-email").fill(alpha.adminEmail);
  await page.locator("#login-password").fill(alpha.adminPassword);
  await page.getByRole("button", { name: "Sign in" }).click();

  await page.waitForURL(`${alpha.origin}/`);
  // The identity read is the cookie-session proof — assert the envelope
  // AND its rendered surface (the display name rides the header; the
  // email + tenant line live in the user menu, P2-T1).
  expect((await meResponse).status()).toBe(200);
  await expect(page.getByText(alpha.adminDisplayName)).toBeVisible();
  await page.getByRole("button", { name: "User menu" }).click();
  await expect(page.getByText(alpha.adminEmail)).toBeVisible();
  await page.keyboard.press("Escape");

  await page.getByRole("button", { name: "Sign out" }).click();
  await page.waitForURL("**/login");
});

test("wrong password and unknown user render the same generic error", async ({
  page,
}) => {
  await page.goto(`${alpha.origin}/login`);
  await page.waitForURL("**/login");

  // Wrong password for a real account.
  await page.locator("#login-email").fill(alpha.adminEmail);
  await page.locator("#login-password").fill("Wrong-Passw0rd-1");
  await page.getByRole("button", { name: "Sign in" }).click();
  const alert = page.getByRole("alert");
  await expect(alert).toHaveText("Invalid email or password.");

  // A user that does not exist gets the byte-identical message — the
  // response is never an enumeration oracle (07 §1).
  await page.locator("#login-email").fill("ghost@alpha.e2e.test");
  await page.locator("#login-password").fill("Wrong-Passw0rd-1");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(alert).toHaveText("Invalid email or password.");
  expect(page.url()).toContain("/login");
});
