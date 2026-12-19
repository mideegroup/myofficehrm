import "reflect-metadata";

import { Module } from "@nestjs/common";
import { ConfigModule, ConfigService } from "@nestjs/config";
import { NestFactory } from "@nestjs/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  ENV_SCHEMA_KEYS,
  parseBusinessDatabaseUrls,
  validateEnv,
} from "./env.schema.js";

/**
 * The empty-string env trap (P1-T11) — the "" = unset boundary.
 *
 * The failure this specs: injectors (compose map-form `environment:`
 * `${VAR:-}`, `docker run -e VAR=`, k8s `env: value: ""`) materialize
 * unset optional vars as empty strings, and an injected "" reads as
 * SET — `TENANT_FIXED_ID=""` crashed `selectTenantForProvisioning` on
 * the virgin-install path. The z.preprocess ""→undefined guards heal
 * only the VALIDATED view: `ConfigService.get` falls through
 * internalConfig → validatedEnv → `process.env`, and the third hop
 * still returned "". `validateEnv` now deletes empty-string schema
 * keys from `process.env` + the merged config object, closing every
 * consumer (get() paths and direct process.env readers alike).
 *
 * `ConfigModule.forRoot` evaluates `validate` synchronously when the
 * call evaluates — inside `bootConfig`, after process.env is staged —
 * so each test boots a REAL ConfigService over staged env.
 */

const REQUIRED = {
  CATALOG_DATABASE_URL: "postgresql://app_runtime:x@localhost:5432/spec",
  BUSINESS_DATABASE_URL: "postgresql://app_runtime:x@localhost:5432/spec",
};

// The optional keys an injector can poison — the four observed on the
// virgin-install path plus the rest of the optional surface.
const TRAP_KEYS = [
  "BUSINESS_DATABASE_URLS",
  "TENANT_FIXED_ID",
  "TENANT_HOST_MAP",
  "TENANT_BASE_DOMAIN",
  "PROVISIONING_SETUP_TOKEN",
  "AUTH_TOKEN_SECRET",
  "KMS_MASTER_KEY",
  "KMS_MASTER_KEY_PREVIOUS",
  "AUTH_COOKIE_DOMAIN",
  "ENTITLEMENT_LICENSE_PUBLIC_KEY",
] as const;

// Snapshot EVERY schema key — `assignVariablesToProcess` plants
// validated defaults into process.env for absent keys at boot, and
// leaked mutations must not reach sibling spec files on this worker.
const snapshot = new Map<string, string | undefined>();

beforeAll(() => {
  for (const k of ENV_SCHEMA_KEYS) snapshot.set(k, process.env[k]);
  Object.assign(process.env, REQUIRED);
});

afterAll(() => {
  for (const [k, v] of snapshot) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

async function bootConfig(): Promise<ConfigService> {
  @Module({
    imports: [
      ConfigModule.forRoot({
        isGlobal: true,
        cache: true,
        validate: validateEnv,
      }),
    ],
  })
  class TestConfigModule {}
  const app = await NestFactory.createApplicationContext(TestConfigModule, {
    logger: false,
  });
  await app.init();
  const config = app.get(ConfigService);
  await app.close();
  return config;
}

describe("empty-string normalization (the injector trap)", () => {
  it('deletes an injected "" from process.env for every optional schema key', async () => {
    for (const k of TRAP_KEYS) process.env[k] = "";
    const config = await bootConfig();
    for (const k of TRAP_KEYS) {
      expect(process.env[k], `process.env.${k}`).toBeUndefined();
      expect(config.get(k), `config.get(${k})`).toBeUndefined();
    }
    // The card's load-bearing assertion — "" injected via process.env
    // must not reach config.get on ANY hop.
    expect(config.get("TENANT_FIXED_ID")).toBeUndefined();
  });

  it("treats an empty-string value in the merged config object as unset", () => {
    const config: Record<string, unknown> = {
      ...REQUIRED,
      TENANT_FIXED_ID: "",
      PROVISIONING_SETUP_TOKEN: "",
    };
    const env = validateEnv(config);
    expect(config.TENANT_FIXED_ID).toBeUndefined();
    expect(config.PROVISIONING_SETUP_TOKEN).toBeUndefined();
    expect(env.TENANT_FIXED_ID).toBeUndefined();
    expect(env.PROVISIONING_SETUP_TOKEN).toBeUndefined();
  });

  it('still applies defaults after a "" is deleted (defaulted keys heal to their default)', async () => {
    process.env.AUTH_MFA_ISSUER = "";
    process.env.AUTH_COOKIE_SECURE = "";
    const config = await bootConfig();
    expect(config.get("AUTH_MFA_ISSUER")).toBe("myOfficeHRM");
    expect(config.get("AUTH_COOKIE_SECURE")).toBe(false);
  });

  it('still fails required keys — the honest "required" error, not a misleading url error', () => {
    expect(() =>
      validateEnv({ CATALOG_DATABASE_URL: "", BUSINESS_DATABASE_URL: "" }),
    ).toThrow();
  });

  it('leaves real values untouched (only "" is normalized)', async () => {
    process.env.TENANT_HOST_MAP = '{"h.test":"acme"}';
    const config = await bootConfig();
    expect(config.get("TENANT_HOST_MAP")).toBe('{"h.test":"acme"}');
  });
});

describe("BUSINESS_DATABASE_URLS placement map validation", () => {
  const additionalUrl =
    "postgresql://app_runtime:secret@cluster-a.internal:5432/myofficehrm";

  it("accepts a valid additional logical-cluster map while BUSINESS_DATABASE_URL remains authoritative for default", () => {
    const raw = JSON.stringify({ "cluster-a": additionalUrl });
    const env = validateEnv({ ...REQUIRED, BUSINESS_DATABASE_URLS: raw });
    expect(env.BUSINESS_DATABASE_URLS).toBe(raw);
    expect(parseBusinessDatabaseUrls(env.BUSINESS_DATABASE_URLS)).toEqual({
      "cluster-a": additionalUrl,
    });
  });

  it.each([
    ["malformed JSON", "{"],
    ["a JSON array", "[]"],
    ["a JSON scalar", '"cluster-a"'],
    ["an empty key", JSON.stringify({ "": additionalUrl })],
    ["a non-string value", JSON.stringify({ "cluster-a": 42 })],
    ["an empty URL", JSON.stringify({ "cluster-a": "" })],
    ["an invalid URL", JSON.stringify({ "cluster-a": "not a url" })],
    [
      "reserved default redefinition",
      JSON.stringify({ default: additionalUrl }),
    ],
  ])("fails fast on %s", (_label, raw) => {
    expect(() =>
      validateEnv({ ...REQUIRED, BUSINESS_DATABASE_URLS: raw }),
    ).toThrow(/BUSINESS_DATABASE_URLS/);
  });

  it("never echoes connection strings or credentials in validation errors", () => {
    let text = "";
    try {
      validateEnv({
        ...REQUIRED,
        BUSINESS_DATABASE_URLS: JSON.stringify({
          "cluster-a": "not a url",
          default: additionalUrl,
        }),
      });
    } catch (error) {
      text = error instanceof Error ? error.message : String(error);
    }
    expect(text).toContain("BUSINESS_DATABASE_URLS");
    expect(text).toContain("cluster-a");
    expect(text).not.toContain(additionalUrl);
    expect(text).not.toContain("secret");
    expect(text).not.toContain("cluster-a.internal");
  });
});

describe("TENANT_FIXED_ID canonicalization", () => {
  it("accepts uppercase UUID spelling and serves PostgreSQL-canonical lowercase", async () => {
    const upper = "AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA";
    const lower = upper.toLowerCase();
    expect(
      validateEnv({ ...REQUIRED, TENANT_FIXED_ID: upper }).TENANT_FIXED_ID,
    ).toBe(lower);

    process.env.TENANT_FIXED_ID = upper;
    try {
      const config = await bootConfig();
      expect(config.get("TENANT_FIXED_ID")).toBe(lower);
    } finally {
      delete process.env.TENANT_FIXED_ID;
    }
  });
});

describe("DEPLOYMENT_TOPOLOGY", () => {
  it("defaults to the canonical self-hosted topology and validates the SaaS input", () => {
    expect(validateEnv({ ...REQUIRED }).DEPLOYMENT_TOPOLOGY).toBe("selfhosted");
    expect(
      validateEnv({ ...REQUIRED, DEPLOYMENT_TOPOLOGY: "saas" })
        .DEPLOYMENT_TOPOLOGY,
    ).toBe("saas");
    expect(() =>
      validateEnv({ ...REQUIRED, DEPLOYMENT_TOPOLOGY: "hosted" }),
    ).toThrow();
  });
});

describe("job/scan sizing keys — numeric coercion at boot", () => {
  it("WORKFLOW_SLA_BATCH + CONSISTENCY_SCAN_PAGE validate to NUMBERS — a raw string would strip drizzle's .limit()", () => {
    const env = validateEnv({
      ...REQUIRED,
      WORKFLOW_SLA_BATCH: "1",
      CONSISTENCY_SCAN_PAGE: "1",
    });
    expect(env.WORKFLOW_SLA_BATCH).toBe(1);
    expect(env.CONSISTENCY_SCAN_PAGE).toBe(1);
    const defaulted = validateEnv({ ...REQUIRED });
    expect(defaulted.WORKFLOW_SLA_BATCH).toBe(25);
    expect(defaulted.CONSISTENCY_SCAN_PAGE).toBe(500);
  });

  it("rejects out-of-range sizing at boot", () => {
    expect(() =>
      validateEnv({ ...REQUIRED, WORKFLOW_SLA_BATCH: "0" }),
    ).toThrow();
    expect(() =>
      validateEnv({ ...REQUIRED, CONSISTENCY_SCAN_PAGE: "0" }),
    ).toThrow();
  });
});

describe("AUTH_COOKIE_DOMAIN", () => {
  it("accepts a valid domain-value", () => {
    const env = validateEnv({
      ...REQUIRED,
      AUTH_COOKIE_DOMAIN: ".example.com",
    });
    expect(env.AUTH_COOKIE_DOMAIN).toBe(".example.com");
  });

  it("rejects a malformed domain at boot — the serializer would throw per-request otherwise", () => {
    expect(() =>
      validateEnv({ ...REQUIRED, AUTH_COOKIE_DOMAIN: "not a domain" }),
    ).toThrow(/AUTH_COOKIE_DOMAIN/);
    expect(() =>
      validateEnv({ ...REQUIRED, AUTH_COOKIE_DOMAIN: "bad_domain!.com" }),
    ).toThrow();
  });
});
