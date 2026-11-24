import { expect, test } from "@playwright/test";

import { authed, login } from "../src/api.js";
import { E2E_SECRETS, MFA_USER, TENANTS } from "../src/e2e-env.js";
import { loadFixtures } from "../src/fixtures.js";
import { expiredMfaChallenge } from "../src/jwt.js";
import { base32Decode, totpCode } from "../src/totp.js";

/**
 * `08` §6 "MFA flow" — the `mfaRequired` branch exercised end-to-end
 * (the lane pins `AUTH_TOTP_ENCRYPTION_KEY` so enrollment is real):
 * enroll + confirm via the api, then the UI's two-step login.
 *
 * The load-bearing assertion is the P1-T9 carry: a verify call whose
 * challenge is dead on arrival must render "Session expired — sign in
 * again." and return the user to the password step (challenge reset),
 * never the generic error. The dead credential is a VALIDLY-SIGNED
 * challenge JWT with `exp` in the past — the api verifies the
 * signature with the lane's pinned `AUTH_TOKEN_SECRET` and rejects on
 * `exp`: the real rejection path, only the clock is faked. Page-level
 * `route` swaps the challenge the page captured — the page behaviour
 * under test (submit → error mapping → step reset) stays untouched.
 *
 * A live `mfa/verify` with the real TOTP closes the loop — enrollment
 * and the second factor work, not just the error branch.
 */
const alpha = TENANTS.alpha;

test("expired mfa challenge returns the user to sign-in; a live totp completes the session", async ({
  page,
}) => {
  const fixtures = await loadFixtures();

  // Enroll through the real api path — enrollment material shown once.
  const session = await login(alpha, MFA_USER.email, MFA_USER.password);
  const enrolled = await authed(session, "POST", "/api/auth/mfa/enroll");
  expect(enrolled.status).toBe(201);
  const secret = enrolled.body?.data?.["secret"];
  expect(typeof secret).toBe("string");
  const secretBytes = base32Decode(secret as string);
  const confirmed = await authed(session, "POST", "/api/auth/mfa/confirm", {
    code: totpCode(secretBytes, Date.now()),
  });
  expect(confirmed.status).toBe(201);
  await session.request.dispose();

  await page.goto(`${alpha.origin}/login`);
  await expect(page.locator("#login-email")).toBeVisible();

  // Forge expiry on the FIRST verify call only — the second leg proves
  // the live path through the same UI.
  let forged = false;
  await page.route("**/api/auth/mfa/verify", async (route) => {
    if (forged) {
      await route.continue();
      return;
    }
    forged = true;
    const body = route.request().postDataJSON() as Record<string, unknown>;
    body["challenge"] = expiredMfaChallenge({
      sub: session.user.id,
      tid: fixtures.alpha.tenantId,
      secret: E2E_SECRETS.authTokenSecret,
    });
    await route.continue({ postData: JSON.stringify(body) });
  });

  await page.locator("#login-email").fill(MFA_USER.email);
  await page.locator("#login-password").fill(MFA_USER.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.locator("#login-mfa")).toBeVisible();

  // The dead challenge → UNAUTHENTICATED → the session-expired mapping
  // (a generic "something went wrong" here is the P1-T9 defect).
  await page.locator("#login-mfa").fill("000000");
  await page.getByRole("button", { name: "Verify" }).click();
  await expect(page.getByRole("alert")).toHaveText(
    "Session expired — sign in again.",
  );
  await expect(page.locator("#login-email")).toBeVisible();

  // Live second factor — the real challenge + a real TOTP lands the shell.
  await page.locator("#login-email").fill(MFA_USER.email);
  await page.locator("#login-password").fill(MFA_USER.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.locator("#login-mfa")).toBeVisible();
  await page.locator("#login-mfa").fill(totpCode(secretBytes, Date.now()));
  await page.getByRole("button", { name: "Verify" }).click();
  await page.waitForURL(`${alpha.origin}/`);
  await expect(page.getByText(MFA_USER.displayName)).toBeVisible();
});
