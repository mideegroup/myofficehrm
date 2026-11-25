import { createHash } from "node:crypto";

import { expect, test } from "@playwright/test";

import { acceptInvite, canLogin, login } from "../src/api.js";
import { psql } from "../src/compose.js";
import { loadFixtures } from "../src/fixtures.js";
import { TENANTS } from "../src/e2e-env.js";

/**
 * `08` §6 password-reset UX (P2-T2 — the carried Phase-1 gap closes):
 * the `/forgot-password` request step → `POST /auth/password-reset/
 * request` → the `/reset-password?token=` confirm step →
 * `POST /auth/password-reset/confirm`, end to end in a real browser.
 *
 * The mailer seam is `NoopAuthMailer`, so the token the api issued
 * through the request is unrecoverable by design — the spec plants a
 * `user_tokens` `passwordReset` row directly (`token_hash` =
 * sha256(raw)), the SAME seam global-setup uses for fixture invites,
 * then drives the confirm UI with the known raw. The dedicated
 * fixture user lands through a `user_tokens` invite row + the real
 * invite-accept endpoint (also the global-setup pattern); the reset
 * target password is unique per run so the password-history rule
 * (`PASSWORD_POLICY_VIOLATION`/`recently-used`) never collides with a
 * previous run's rotation on a live lane.
 *
 * The no-enumeration contract (`07` §1): the request response is
 * identical whether or not the email resolves — asserted for a real
 * user AND a ghost in the same UI session, and the api answers the
 * same `{ ok: true }` envelope to both.
 */
const alpha = TENANTS.alpha;

const RESET_USER = {
  email: "reset@alpha.e2e.test",
  displayName: "Reset User",
  password: "E2e-Reset-Passw0rd-1",
};
const INVITE_TOKEN_RAW = `e2e-${RESET_USER.email}-invite`;
const RESET_TOKEN_RAW = "e2e-password-reset-token-fixture";

const sha256 = (value: string): string =>
  createHash("sha256").update(value, "utf8").digest("hex");

/** Converge the fixture user and report the password it currently
 *  accepts, when knowable: the seed password on a fresh lane or an
 *  un-rotated carryover; `null` when a prior run's unique reset target
 *  survives (unrecoverable — and unneeded — by design). Lands the user
 *  through the invite row + the real accept endpoint when absent. */
async function ensureResetUser(tenantId: string): Promise<string | null> {
  if (await canLogin(alpha, RESET_USER.email, RESET_USER.password)) {
    return RESET_USER.password;
  }
  const userId = await psql`SELECT id FROM business.users
    WHERE tenant_id = ${tenantId}
    AND normalized_email = lower(${RESET_USER.email})`;
  if (userId !== "") return null;
  // Delete-then-insert: a used fixture invite row from an earlier run
  // must not block the fresh pending one (`ON CONFLICT DO NOTHING`
  // would keep the consumed row and the accept would die on it).
  await psql`DELETE FROM business.user_tokens
    WHERE tenant_id = ${tenantId} AND token_hash = ${sha256(INVITE_TOKEN_RAW)}`;
  await psql`INSERT INTO business.user_tokens
    (tenant_id, email, type, token_hash, expires_at, status)
    VALUES (${tenantId}, ${RESET_USER.email},
    'invite', ${sha256(INVITE_TOKEN_RAW)}, now() + interval '3 days',
    'pending')`;
  await acceptInvite(alpha, {
    token: INVITE_TOKEN_RAW,
    password: RESET_USER.password,
    displayName: RESET_USER.displayName,
  });
  return RESET_USER.password;
}

test("forgot-password request is oracle-free; the reset link round-trips to a new password", async ({
  page,
}) => {
  const fixtures = await loadFixtures();
  const tenantId = fixtures.alpha.tenantId;
  const priorPassword = await ensureResetUser(tenantId);
  // Unique per run — the recently-used history rule must never see the
  // reset target as the current (or a previous) credential.
  const newPassword = `E2e-Reset-Passw0rd-${Date.now().toString(36)}`;

  // ── Request step, real user — the sent state is the ONE shape. ──
  // The first mutating call on a freshly-booted page rides the csrf
  // self-heal — the boot minted + cleared the pair (the cookie stays,
  // memory doesn't), so the wire sees 403 CSRF_FAILED then the healed
  // retry (the same [403, 201] shape csrf-tabs.spec asserts). The
  // assertions wait for the healed 201, not the first response.
  await page.goto(`${alpha.origin}/forgot-password`);
  let requestOk = page.waitForResponse(
    (r) =>
      r.url().includes("/api/auth/password-reset/request") &&
      r.status() === 201,
  );
  await page.locator("#reset-email").fill(RESET_USER.email);
  await page.getByRole("button", { name: "Send reset link" }).click();
  await requestOk;
  await expect(
    page.getByRole("heading", { name: "Check your inbox" }),
  ).toBeVisible();
  await expect(
    page.getByText(/If an account exists for that address/),
  ).toBeVisible();

  // ── Ghost email — byte-identical surface, never a "not found". ──
  await page.getByRole("button", { name: "try another address" }).click();
  requestOk = page.waitForResponse(
    (r) =>
      r.url().includes("/api/auth/password-reset/request") &&
      r.status() === 201,
  );
  await page.locator("#reset-email").fill("ghost@alpha.e2e.test");
  await page.getByRole("button", { name: "Send reset link" }).click();
  await requestOk;
  await expect(
    page.getByRole("heading", { name: "Check your inbox" }),
  ).toBeVisible();
  await expect(
    page.getByText(/If an account exists for that address/),
  ).toBeVisible();

  // ── The token the link carries — planted the way global-setup does. ──
  const userId = await psql`SELECT id FROM business.users
    WHERE tenant_id = ${tenantId}
    AND normalized_email = lower(${RESET_USER.email})`;
  await psql`DELETE FROM business.user_tokens
    WHERE tenant_id = ${tenantId} AND token_hash = ${sha256(RESET_TOKEN_RAW)}`;
  await psql`INSERT INTO business.user_tokens
    (tenant_id, user_id, type, token_hash, expires_at, status)
    VALUES (${tenantId}, ${userId}, 'passwordReset',
    ${sha256(RESET_TOKEN_RAW)}, now() + interval '30 minutes', 'pending')`;

  // ── Confirm step — the emailed link's shape. ──
  await page.goto(`${alpha.origin}/reset-password?token=${RESET_TOKEN_RAW}`);
  await page.locator("#reset-password").fill(newPassword);
  await page.locator("#reset-confirm").fill(newPassword);
  await page.getByRole("button", { name: "Reset password" }).click();
  await expect(
    page.getByRole("heading", { name: "Password updated" }),
  ).toBeVisible();

  // The credential actually rotated. The pre-reset password dies with
  // it — asserted when this run knows it (fresh invite or un-rotated
  // carryover); a prior run's unique target is unrecoverable by design.
  const session = await login(alpha, RESET_USER.email, newPassword);
  await session.request.dispose();
  if (priorPassword !== null) {
    expect(await canLogin(alpha, RESET_USER.email, priorPassword)).toBe(false);
  }
});
