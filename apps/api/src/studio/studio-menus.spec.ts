import { describe, expect, it } from "vitest";

import {
  menuKeyBaseFromName,
  menuNameTaken,
  mintMenuKey,
} from "./studio-menus.service.js";

describe("named multi-menu slug minting", () => {
  it("derives bounded slugs and dedupes collisions with numeric suffixes", () => {
    expect(menuKeyBaseFromName("Main navigation")).toBe("main-navigation");
    expect(menuKeyBaseFromName("  People   & Culture  ")).toBe(
      "people-culture",
    );
    expect(menuKeyBaseFromName("123 ops")).toBe("menu-123-ops");
    expect(menuKeyBaseFromName("")).toBe("menu");

    const longName = "operations ".repeat(10);
    const base = menuKeyBaseFromName(longName);
    expect(base.length).toBeLessThanOrEqual(64);
    expect(base).toMatch(/^[a-z][a-z0-9-]*$/u);

    const used = new Set(["main-navigation", "main-navigation-2"]);
    expect(mintMenuKey("Main navigation", used)).toBe("main-navigation-3");

    const longBase = "a".repeat(64);
    const suffixed = mintMenuKey(longBase, new Set([longBase]));
    expect(suffixed.length).toBeLessThanOrEqual(64);
    expect(suffixed.endsWith("-2")).toBe(true);
    expect(suffixed).toMatch(/^[a-z][a-z0-9-]*$/u);
  });
});

describe("canonical-row name ownership", () => {
  /** §7.1's uniqueness domain: the folded name across every
   *  non-hard-deleted CANONICAL row, whatever its visibility state.
   *  Workspace rows carry no name and never participate — passing them
   *  in must not change the answer. */
  const row = (key: string, name: string | null, isWorkspace = false) =>
    ({
      key,
      name,
      isWorkspace,
    }) as never;

  it("judges canonical rows in every visibility state", () => {
    const rows = [
      row("main-navigation", "Main navigation"),
      row("people-menu", "People"),
      row("archive-menu", "Archived"),
    ];
    expect(menuNameTaken(rows, "Main navigation")).toBe(true);
    expect(menuNameTaken(rows, "People")).toBe(true);
    expect(menuNameTaken(rows, "Archived")).toBe(true);
    expect(menuNameTaken(rows, "Main navigation", "main-navigation")).toBe(
      false,
    );
    expect(menuNameTaken(rows, "Free name")).toBe(false);
  });

  it("ignores workspace rows outright", () => {
    const rows = [row("main-navigation", null, true)];
    expect(menuNameTaken(rows, "Anything")).toBe(false);
  });

  it("folds case and surrounding whitespace when judging ownership", () => {
    const rows = [row("main-navigation", "Main navigation")];
    expect(menuNameTaken(rows, "main navigation")).toBe(true);
    expect(menuNameTaken(rows, "  MAIN NAVIGATION  ")).toBe(true);
    expect(menuNameTaken(rows, "main navigation", "main-navigation")).toBe(
      false,
    );
  });
});
