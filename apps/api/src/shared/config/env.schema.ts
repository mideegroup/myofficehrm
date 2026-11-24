import { z } from "zod";

/**
 * Env schema for the API process — fail-fast validation at boot via
 * ConfigModule.forRoot({ validate }). Keep in sync with .env.example.
 *
 * Database URLs are required (P1-T2): both executors connect through
 * them — as `app_runtime` (NOSUPERUSER NOBYPASSRLS, adr/0007). The
 * TENANT_* keys are the resolution sources in precedence order
 * (adr/0004): fixed id → host map → base-domain subdomain. Tenant
 * identity is NEVER browser-supplied (`00` §3).
 */
const envSchema = z.object({
  NODE_ENV: z
    .enum(["development", "test", "production"])
    .default("development"),
  API_PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  LOG_LEVEL: z
    .enum(["fatal", "error", "warn", "log", "debug", "verbose"])
    .default("log"),
  // Express `trust proxy` — when true, `req.ip` derives from
  // X-Forwarded-For (the deployment sits behind a known reverse
  // proxy/LB — SaaS). Default false: the canonical self-host install is
  // a direct connection, where XFF is client-controlled and must NOT
  // feed rate-limit keys or auth telemetry.
  TRUST_PROXY: z.preprocess(
    (v) => (v === "" ? undefined : v),
    z
      .enum(["true", "false"])
      .default("false")
      .transform((v) => v === "true"),
  ),
  CATALOG_DATABASE_URL: z.url(),
  BUSINESS_DATABASE_URL: z.url(),
  // Self-hosted single-tenant deployment: every request resolves to this
  // catalog `tenants.id` (isolation tier per adr/0007).
  TENANT_FIXED_ID: z.preprocess(
    (v) => (v === "" ? undefined : v),
    z.uuid().optional(),
  ),
  // Configured host → tenant-slug mapping, JSON object
  // ({"hrm.example.com":"acme"} — parsed + validated by TenantResolver).
  TENANT_HOST_MAP: z.preprocess(
    (v) => (v === "" ? undefined : v),
    z.string().optional(),
  ),
  // SaaS addressing (F13): <slug>.<base> resolves the tenant slug.
  TENANT_BASE_DOMAIN: z.preprocess(
    (v) => (v === "" ? undefined : v),
    z.string().optional(),
  ),

  // ── Provisioning (P1-T5, spec 14 §1–2) ────────────────────────────
  // Operator gate for POST /setup/provision. UNSET = first-run-only mode:
  // the endpoint is open while no tenant exists and closes the moment
  // the first provisioning job is born (a `provisioning` tenant counts —
  // only same-slug resumes stay legal). SET = operator mode: every
  // provision call must present the token in `x-setup-token` — the
  // scripted/SaaS-operator path (and the only way past the first tenant).
  PROVISIONING_SETUP_TOKEN: z.preprocess(
    (v) => (v === "" ? undefined : v),
    z.string().min(16).optional(),
  ),

  // ── Auth (P1-T4, adr/0006) ─────────────────────────────────────────
  // HS256 signing key for access JWTs + MFA challenges + the CSRF HMAC
  // key. ≥32 bytes when set; when UNSET an ephemeral key is generated
  // at boot (dev-safe — only outstanding 15-min access tokens die on
  // restart; refresh sessions are DB-backed).
  AUTH_TOKEN_SECRET: z.preprocess(
    (v) => (v === "" ? undefined : v),
    z.string().min(32).optional(),
  ),
  // AES-256-GCM key for `totpSecret` at rest — 64-char hex or base64
  // (32 bytes either way). Unset = the MFA mechanism is unavailable;
  // auth itself still works (07 §1 mechanism seam, not a boot gate).
  AUTH_TOTP_ENCRYPTION_KEY: z.preprocess(
    (v) => (v === "" ? undefined : v),
    z.string().optional(),
  ),
  // Authenticator-app issuer label for otpauth:// URIs.
  AUTH_MFA_ISSUER: z.preprocess(
    (v) => (v === "" ? undefined : v),
    z.string().default("myOfficeHRM"),
  ),
  // httpOnly auth-cookie flags. Secure follows TLS (off for the
  // canonical http:// self-host install; SaaS sets it). Domain is the
  // optional shared-cookie scope for multi-subdomain SaaS deployments.
  AUTH_COOKIE_SECURE: z.preprocess(
    (v) => (v === "" ? undefined : v),
    z
      .enum(["true", "false"])
      .default("false")
      .transform((v) => v === "true"),
  ),
  AUTH_COOKIE_DOMAIN: z.preprocess(
    (v) => (v === "" ? undefined : v),
    z.string().optional(),
  ),
  // Fixed-window auth-endpoint rate limit (route × client-ip).
  AUTH_RATE_LIMIT_MAX: z.coerce.number().int().min(1).default(10),
  AUTH_RATE_LIMIT_WINDOW_SECONDS: z.coerce.number().int().min(1).default(60),

  // ── Entitlement (P1-T6, adr/0005) ──────────────────────────────────
  // Ed25519 public key (base64url `x` coordinate) for OFFLINE license
  // token verification. Unset = the embedded vendor key is used — the
  // recorded override seam for vendor issuance tests + deployments
  // pinning a rotated key ahead of their release line. Self-hosted
  // deployments without a verifiable key simply run the community
  // baseline (never hard-fail).
  ENTITLEMENT_LICENSE_PUBLIC_KEY: z.preprocess(
    (v) => (v === "" ? undefined : v),
    z.string().min(32).optional(),
  ),
});

export type Env = z.infer<typeof envSchema>;

export function validateEnv(config: Record<string, unknown>): Env {
  return envSchema.parse(config);
}
