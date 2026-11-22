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
    ],
  },
  ...tseslint.configs.recommended,
  // AGENTS.md bucket boundaries for apps/api — element types + dependency
  // policies live in tooling/eslint/api-boundaries.mjs (P0-T4).
  apiBoundaries,
);
