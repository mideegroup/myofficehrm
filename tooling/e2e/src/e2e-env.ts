/**
 * The e2e lane's committed constants (P1-T10) — every value fictional,
 * matching `compose.env`. The lane is a disposable compose project
 * (`-p e2e`), so these are never secrets; they exist so CI and a local
 * run agree on one fixture contract.
 */

/** The dedicated compose project — its own volume namespace. */
export const COMPOSE_PROJECT = process.env.E2E_COMPOSE_PROJECT ?? "e2e";

/** Web host ports — the two tenant origins the host map resolves. */
export const WEB_PORT = 18080;

/** Tenant fixtures (08 §2 — >=2 tenants so isolation is never assumed).
 *  Both reach the SAME listener — the server resolves the tenant from
 *  the request's Host (`TENANT_HOST_MAP`): alpha rides the loopback
 *  address, beta the fictional hostname (an explicit `Host` header on
 *  request contexts — a second loopback IP is Linux-only under Docker
 *  Desktop's Windows forwarder, and this is uniform everywhere). */
export const TENANTS = {
  alpha: {
    slug: "e2e-alpha",
    name: "Alpha Fixtures Ltd",
    origin: `http://127.0.0.1:${WEB_PORT}`,
    adminEmail: "admin@alpha.e2e.test",
    adminDisplayName: "Alpha Admin",
    adminPassword: "E2e-Alpha-Passw0rd-1",
  },
  beta: {
    slug: "e2e-beta",
    name: "Beta Fixtures Ltd",
    /** The host value the host map keys on — sent via `Host` header. */
    host: "e2e-beta.test",
    origin: `http://127.0.0.1:${WEB_PORT}`,
    /**
     * Browser access to the SAME tenant: `localhost` is a second
     * host-map key for e2e-beta (a browser can't send an explicit
     * Host header, and a fictional hostname isn't a secure context —
     * the SPA's `crypto.randomUUID` dies on it). Server-side specs
     * keep the explicit-`Host`-header target; browser specs ride this
     * loopback alias — one host-map seam, two client shapes.
     */
    browserOrigin: `http://localhost:${WEB_PORT}`,
    adminEmail: "admin@beta.e2e.test",
    adminDisplayName: "Beta Admin",
    adminPassword: "E2e-Beta-Passw0rd-1",
  },
} as const;

/** Role-less fixture users — no canon low-privilege role exists
 *  (SEED_ROLES ships `tenant-admin` only), so these land through the
 *  headless operator invite seam + the REAL invite-accept endpoint. */
export const MEMBER = {
  email: "member@alpha.e2e.test",
  displayName: "Member User",
  password: "E2e-Member-Passw0rd-1",
} as const;

export const MFA_USER = {
  email: "mfa@alpha.e2e.test",
  displayName: "MFA User",
  password: "E2e-Mfa-Passw0rd-1",
} as const;

/** Mirrors the api env — must stay in sync with compose.env. */
export const E2E_SECRETS = {
  setupToken: "e2e-setup-token-fixture-only-000000",
  authTokenSecret: "e2e-signing-secret-fixture-only-0000000000000000",
} as const;
