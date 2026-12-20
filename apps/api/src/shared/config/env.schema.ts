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
 *
 * Empty string = unset (P1-T11): the `z.preprocess "" → undefined`
 * pattern below normalizes only the VALIDATED view — an injected ""
 * still reads as set on `config.get`'s `process.env` hop and for
 * direct `process.env` readers. `validateEnv` therefore deletes
 * empty-string schema keys from BOTH the merged config object and
 * `process.env` itself — see its docstring for the verified mechanics.
 */

function inspectBusinessDatabaseUrls(raw: string): {
  urls: Record<string, string>;
  errors: string[];
} {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return {
      urls: {},
      errors: ["BUSINESS_DATABASE_URLS must be valid JSON"],
    };
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return {
      urls: {},
      errors: [
        "BUSINESS_DATABASE_URLS must be a JSON object keyed by cluster name",
      ],
    };
  }

  const urls: Record<string, string> = {};
  const errors: string[] = [];
  for (const [key, value] of Object.entries(parsed)) {
    if (key.length === 0) {
      errors.push("BUSINESS_DATABASE_URLS keys must be non-empty strings");
      continue;
    }
    if (key === "default") {
      errors.push(
        "BUSINESS_DATABASE_URLS must not redefine the reserved cluster key 'default'",
      );
      continue;
    }
    if (typeof value !== "string" || value.length === 0) {
      errors.push(
        `BUSINESS_DATABASE_URLS['${key}'] must be a non-empty URL string`,
      );
      continue;
    }
    try {
      new URL(value);
    } catch {
      errors.push(`BUSINESS_DATABASE_URLS['${key}'] must be a valid URL`);
      continue;
    }
    urls[key] = value;
  }
  return { urls, errors };
}

/**
 * Parse the optional logical-cluster → connection-URL map (adr/0010).
 * `BUSINESS_DATABASE_URL` remains authoritative for `default`; this map
 * carries only additional keys. Validation errors name logical keys but
 * never echo connection strings or credentials.
 */
export function parseBusinessDatabaseUrls(
  raw: string | undefined,
): Readonly<Record<string, string>> {
  if (raw === undefined) return {};
  const { urls, errors } = inspectBusinessDatabaseUrls(raw);
  if (errors.length > 0) throw new Error(errors.join("; "));
  return Object.freeze(urls);
}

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
  // Authoritative connection URL for the reserved logical cluster key
  // `default` (adr/0010). Optional additional placement keys live in the
  // JSON map below — env-only, never catalog rows.
  BUSINESS_DATABASE_URL: z.url(),
  BUSINESS_DATABASE_URLS: z.preprocess(
    (v) => (v === "" ? undefined : v),
    z
      .string()
      .optional()
      .superRefine((raw, ctx) => {
        if (raw === undefined) return;
        try {
          parseBusinessDatabaseUrls(raw);
        } catch (error) {
          ctx.addIssue({
            code: "custom",
            message: error instanceof Error ? error.message : String(error),
          });
        }
      }),
  ),
  // The deployment topology (spec 14 §1). Security-relevant because SaaS
  // implies MFA for privileged tenant roles (07 §1); self-hosted and
  // dedicated deployments leave MFA to the tenant SecurityPolicy.
  DEPLOYMENT_TOPOLOGY: z.preprocess(
    (v) => (v === "" ? undefined : v),
    z.enum(["selfhosted", "saas", "dedicated"]).default("selfhosted"),
  ),
  // Self-hosted single-tenant deployment: every request resolves to this
  // catalog `tenants.id` (isolation tier per adr/0007). UUID spelling is
  // case-insensitive; canonicalize to PostgreSQL's lowercase output so
  // deployment config, catalog ids, auto-select and host binding compare
  // the same value.
  TENANT_FIXED_ID: z.preprocess(
    (v) => (v === "" ? undefined : typeof v === "string" ? v.toLowerCase() : v),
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
  // The Account `totpSecret` is sealed under the PLATFORM DEK (`pdek1.`,
  // adr/0008) — wrapped by the same KMS_MASTER_KEY as tenant DEKs; the
  // legacy `v1.` app-key + dek-write rollout-flag scheme is
  // retired (pre-release consolidation).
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
  // Domain must be a valid RFC 6265 domain-value when set: the cookie
  // serializer silently drops "" (no Domain attribute is ever emitted)
  // but THROWS TypeError on a malformed value — an invalid domain would
  // 500 every auth Set-Cookie at request time instead of failing here.
  AUTH_COOKIE_DOMAIN: z.preprocess(
    (v) => (v === "" ? undefined : v),
    z
      .string()
      .regex(
        /^([.]?[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)([.][a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/i,
        "AUTH_COOKIE_DOMAIN must be a valid cookie domain (e.g. example.com or .example.com)",
      )
      .optional(),
  ),
  // Fixed-window auth-endpoint rate limit (route × client-ip).
  AUTH_RATE_LIMIT_MAX: z.coerce.number().int().min(1).default(10),
  AUTH_RATE_LIMIT_WINDOW_SECONDS: z.coerce.number().int().min(1).default(60),

  // ── Envelope encryption (P2-T4, adr/0007 cond 10, 07 §4) ───────────
  // The KEK source for the per-tenant DEK layer. `selfhosted` = the
  // deployment master key below; `saas` = the hosted-tier KMS adapter
  // (seam recorded, adapter lands with the tier).
  KMS_PROVIDER: z.preprocess(
    (v) => (v === "" ? undefined : v),
    z.enum(["selfhosted", "saas"]).default("selfhosted"),
  ),
  // Deployment master key (KEK) — 64-char hex or base64, 32 bytes
  // either way; env/sealed-config only, NEVER a DB row (07 §4). Unset =
  // envelope encryption fail-closed unavailable; format is checked at
  // provider binding, not here — a typo'd key degrades the crypto seam,
  // it must not boot-kill a deployment that never encrypts.
  KMS_MASTER_KEY: z.preprocess(
    (v) => (v === "" ? undefined : v),
    z.string().optional(),
  ),
  // Retired KEKs, comma-separated in the same grammar — what a KEK
  // rotation can still unwrap while `rewrapStaleDeks` re-seals rows
  // under the new key. Drop once the sweep reports zero stale rows.
  KMS_MASTER_KEY_PREVIOUS: z.preprocess(
    (v) => (v === "" ? undefined : v),
    z.string().optional(),
  ),

  // ── File storage + AV pipeline (P2-T7, spec 02 §2 / 07 §5) ────────
  // The object-storage backend for FileObject bytes: `local` = disk
  // under FILE_STORAGE_ROOT (the 14 §1 Postgres-only baseline);
  // `s3` = the recorded hosted-tier seam — selecting it binds a
  // fail-closed stub until the adapter lands (the SaasKmsProvider
  // posture, never a silent fallback).
  FILE_STORAGE_PROVIDER: z.preprocess(
    (v) => (v === "" ? undefined : v),
    z.enum(["local", "s3"]).default("local"),
  ),
  // Local-disk root — `<root>/<bucket>/<generated-key>`; the generated
  // uuid key is the only path segment (originalName never touches the
  // filesystem). The canonical compose mounts a volume at /data/files.
  FILE_STORAGE_ROOT: z.preprocess(
    (v) => (v === "" ? undefined : v),
    z.string().default("./data/files"),
  ),
  // Per-file cap (employee-core §5.1 [DECIDED] — 25 MB default,
  // deployment-adjustable; imports cap tighter per §7.4). Enforced at
  // the multipart edge (busboy limit → 413) and re-asserted at the
  // service.
  FILE_MAX_BYTES: z.coerce.number().int().min(1).default(26214400),
  // Deployment allowlist override — comma-separated MIME list
  // REPLACING the code default (§5.1: config-level, never
  // tenant-editable). Unset = the canon V1 list.
  FILE_ALLOWED_MIME: z.preprocess(
    (v) => (v === "" ? undefined : v),
    z.string().optional(),
  ),
  // Signed-download TTL — short by contract (`13` §1 signed URL);
  // the issuance audit lands at mint.
  FILE_DOWNLOAD_TTL_SECONDS: z.coerce
    .number()
    .int()
    .min(30)
    .max(3600)
    .default(300),
  // The AV provider port (07 §5 — mandatory). `clamav` = the clamd TCP
  // service (an additive compose service, not a datastore — the
  // Postgres-only baseline survives). `disabled` binds the fail-
  // closed stub: uploads queue at `scanning` and never serve.
  AV_SCANNER: z.preprocess(
    (v) => (v === "" ? undefined : v),
    z.enum(["clamav", "disabled"]).default("clamav"),
  ),
  CLAMAV_HOST: z.preprocess(
    (v) => (v === "" ? undefined : v),
    z.string().default("127.0.0.1"),
  ),
  CLAMAV_PORT: z.coerce.number().int().min(1).max(65535).default(3310),
  // Single-scan socket timeout — bounds INSTREAM writes + the reply
  // wait; a timeout is unavailability (fail-queued `scanning`).
  CLAMAV_TIMEOUT_MS: z.coerce.number().int().min(1000).default(30000),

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

  // ── Job runner (P2-T9, adr/0007 cond 11) ───────────────────────────
  // The in-process interval driver — Phase-2's scheduler IS the api
  // (a second replica claiming concurrently is safe via SKIP LOCKED).
  // Disabled in specs so the spec drives `runOnce()` deterministically.
  // Explicit enum + transform — NOT coerce.boolean(): JS truthiness
  // maps the string "false" to true, which would silently keep a
  // scheduler-off replica claiming jobs (and defeat the operator
  // scripts' `??= "false"` suppression).
  JOBS_RUNNER_ENABLED: z.preprocess(
    (v) => (v === "" ? undefined : v),
    z
      .enum(["true", "false"])
      .default("true")
      .transform((v) => v === "true"),
  ),
  JOBS_POLL_INTERVAL_MS: z.coerce.number().int().min(1000).default(15000),
  JOBS_CLAIM_BATCH: z.coerce.number().int().min(1).max(500).default(25),
  // A `running` row whose locked_at is older than this is a lost claim
  // — reclaimed to pending (the heartbeat seam: handlers touch
  // locked_at to stay inside the window).
  JOBS_STALE_SECONDS: z.coerce.number().int().min(60).default(600),
  // Attempts cap — a job that keeps throwing lands `failed` with
  // last_error (the §11 finding channel), never loops forever.
  JOBS_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(20).default(5),
  // workflow.sla sweep claim batch (§8.3's small tenant-scoped batches).
  // Must be schema-declared: an undeclared key reaches ConfigService as
  // the raw env STRING, and drizzle drops .limit() outright on a
  // non-number — the "bound" would silently read the whole due set.
  WORKFLOW_SLA_BATCH: z.coerce.number().int().min(1).max(500).default(25),
  // W5 SLA-drift scan page size — same coercion posture as the claim
  // batch: the keyset loop pages to completion either way, but the
  // per-page bound must actually reach SQL.
  CONSISTENCY_SCAN_PAGE: z.coerce.number().int().min(1).max(1000).default(500),
  // workflow-reporting §18 W4 — the explicit contract cutoff. NULL legacy
  // pins are warning-grade before this ISO timestamp and error-grade at/after
  // it. Unset means the deployment has not declared convergence yet (warning).
  WORKFLOW_LEGACY_CONTRACT_CUTOFF_AT: z.preprocess(
    (v) => (v === "" ? undefined : v),
    z.string().datetime({ offset: true }).optional(),
  ),
  /** §5.2 — the `document.expiring` sweep's configured lead times
   *  (comma list of day counts; a document emits once per lead point
   *  its expiryDate crosses). */
  JOBS_DOC_EXPIRING_LEAD_DAYS: z
    .string()
    .regex(/^(\s*\d+\s*,)*\s*\d+\s*$/)
    .default("30,14,7"),
});

export type Env = z.infer<typeof envSchema>;

/** Every key this schema owns — the "" = unset normalization surface. */
export const ENV_SCHEMA_KEYS = Object.keys(envSchema.shape) as (keyof Env)[];

/**
 * Boot validation — and the "" = unset boundary (P1-T11).
 *
 * The trap: injectors that materialize unset optional vars as empty
 * strings — compose map-form `environment:` `${VAR:-}`, `docker run
 * -e VAR=`, k8s `env: value: ""`. An injected "" reads as SET, which
 * poisoned four keys on the virgin-install path (`PROVISIONING_SETUP_
 * TOKEN` — the first-run window shut without a token; `TENANT_FIXED_ID`
 * — `selectTenantForProvisioning(tx, "")` invalid-uuid crash;
 * `ENTITLEMENT_LICENSE_PUBLIC_KEY` — malformed-key degradation;
 * `AUTH_COOKIE_DOMAIN`).
 *
 * Why the z.preprocess guards could not close it (verified against
 * @nestjs/config 4.x): `ConfigService.get` resolves
 * internalConfig → validatedEnv → `process.env` — and the merged raw
 * object passed here is NOT what becomes internalConfig (the host is a
 * separate object carrying only `_PROCESS_ENV_VALIDATED`). So the
 * preprocess healed the validated view while `process.env[key] === ""`
 * still won the third lookup hop — and `assignVariablesToProcess` never
 * repairs it (it only writes keys ABSENT from process.env).
 *
 * The fix is therefore at this boundary: delete empty-string schema
 * keys from `config` (the object the module parsed — keeps the parse
 * input honest and defends against a future version that merges it)
 * AND from `process.env` itself — the injector's real target, which
 * also covers direct `process.env` readers (seed/entitlement scripts,
 * post-boot). Safe by construction: "" satisfies no rule in this
 * schema, so a required key still fails validation — with the honest
 * "required" error instead of a misleading "invalid url".
 */
export function validateEnv(config: Record<string, unknown>): Env {
  for (const key of ENV_SCHEMA_KEYS) {
    if (config[key] === "") delete config[key];
    if (process.env[key] === "") delete process.env[key];
  }
  return envSchema.parse(config);
}
