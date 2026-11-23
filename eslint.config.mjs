import apiBoundaries from "@myofficehrm/eslint-config/api-boundaries";
import tseslint from "typescript-eslint";

export default tseslint.config(
  {
    ignores: [
      "**/node_modules/**",
      "**/dist/**",
      "**/.turbo/**",
      "**/storybook-static/**",
      "**/coverage/**",
      // ORM-spike scratch artifacts + generated client (tooling/orm-spike)
      "tooling/orm-spike/src/generated/**",
      "tooling/orm-spike/.scratch/**",
      "tooling/orm-spike/results/**",
      // Migration-spike scratch artifacts (tooling/migration-spike)
      "tooling/migration-spike/.scratch/**",
      // Boundary lint self-test fixtures — deliberate violators; the
      // self-test lints them programmatically (tooling/eslint P0-T11)
      "tooling/eslint/fixtures/**",
    ],
  },
  ...tseslint.configs.recommended,
  // AGENTS.md bucket boundaries for apps/api — element types + dependency
  // policies live in tooling/eslint/api-boundaries.mjs (P0-T4).
  apiBoundaries,
);
