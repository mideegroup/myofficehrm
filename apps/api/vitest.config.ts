import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["src/**/*.spec.ts"],
    // DB-gated specs share ONE physical database — assertions on global
    // catalog state (the first-run gate's "no other tenant exists")
    // cannot tolerate another file inserting a tenant mid-test. Files
    // stay module-isolated either way; serialization is the honest
    // posture for a shared-DB suite.
    // Forward note: if the suite grows enough that serial spec files
    // hurt, move DB-gated specs to a dedicated vitest project so unit
    // specs regain parallelism — global-state assertions stay serial.
    fileParallelism: false,
  },
});
