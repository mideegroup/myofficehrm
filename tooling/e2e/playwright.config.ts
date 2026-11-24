import { defineConfig, devices } from "@playwright/test";

/**
 * P1-T10 — the web e2e runner (spec 08 §6). Real-browser contexts are
 * required: the D7 session model (httpOnly refresh cookie + memory-only
 * access token + HMAC CSRF) cannot be simulated below the browser, and
 * trace/screenshot/video artifacts make a red run debuggable.
 *
 * Flake hygiene (08 §6's implicit bar): serial workers keep the seeded
 * fixtures + the api's fixed-window rate limit deterministic; one CI
 * retry catches infra flake without masking real flakiness; artifacts
 * on first retry/failure only — a green run stays cheap.
 */
export default defineConfig({
  testDir: "./tests",
  outputDir: "./test-results",
  globalSetup: "./src/global-setup.ts",
  timeout: 60_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI === undefined ? 0 : 1,
  reporter:
    process.env.CI === undefined
      ? [
          ["list"],
          ["html", { outputFolder: "playwright-report", open: "never" }],
        ]
      : [
          ["github"],
          ["html", { outputFolder: "playwright-report", open: "never" }],
        ],
  use: {
    trace: "on-first-retry",
    screenshot: "only-on-failure",
    video: "retain-on-failure",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
});
