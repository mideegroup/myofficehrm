import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// Forced-colors mode (Windows contrast themes) suppresses box shadows, so the
// accent focus ring is invisible there. `focus-visible:outline-none` also
// removes the browser outline fallback, leaving keyboard focus with no visible
// indicator at all. `outline-hidden` keeps the transparent-outline fallback
// forced-colors users rely on while rendering identically in standard mode, so
// the unsuffixed suppression is banned in component sources.
const srcDir = join(process.cwd(), "src");
const componentFiles = readdirSync(srcDir).filter(
  (file) =>
    file.endsWith(".tsx") &&
    !file.endsWith(".test.tsx") &&
    !file.endsWith(".stories.tsx"),
);

describe("forced-colors focus visibility", () => {
  it("no component suppresses the browser outline with focus-visible:outline-none", () => {
    const offenders = componentFiles.filter((file) =>
      readFileSync(join(srcDir, file), "utf8").includes(
        "focus-visible:outline-none",
      ),
    );

    expect(offenders).toEqual([]);
  });

  it("every ring-based focus-visible treatment keeps the outline-hidden fallback", () => {
    const offenders = componentFiles.filter((file) => {
      const source = readFileSync(join(srcDir, file), "utf8");
      return (
        source.includes("focus-visible:ring-2") &&
        !source.includes("focus-visible:outline-hidden")
      );
    });

    expect(offenders).toEqual([]);
  });
});
