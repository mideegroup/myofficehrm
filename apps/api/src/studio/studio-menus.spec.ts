import { describe, expect, it } from "vitest";

import {
  menuChainHeads,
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

describe("menu chain name ownership", () => {
  const row = (
    key: string,
    version: number,
    name: string,
    deletedAt: Date | null = null,
    purgedAt: Date | null = null,
  ) =>
    ({
      key,
      version,
      name,
      deletedAt,
      purgedAt,
    }) as never;

  it("reads the newest version as the chain head across visibility states", () => {
    const rows = [
      row("main-navigation", 1, "Old name"),
      row("main-navigation", 2, "Main navigation"),
      row("people-menu", 1, "People", new Date()),
      row("archive-menu", 1, "Archived", new Date(), new Date()),
    ];
    expect(menuChainHeads(rows).get("main-navigation")?.name).toBe(
      "Main navigation",
    );
    expect(menuNameTaken(rows, "Main navigation")).toBe(true);
    expect(menuNameTaken(rows, "People")).toBe(true);
    expect(menuNameTaken(rows, "Archived")).toBe(true);
    expect(menuNameTaken(rows, "Main navigation", "main-navigation")).toBe(
      false,
    );
    expect(menuNameTaken(rows, "Free name")).toBe(false);
  });

  it("folds case and surrounding whitespace when judging ownership", () => {
    const rows = [row("main-navigation", 1, "Main navigation")];
    expect(menuNameTaken(rows, "main navigation")).toBe(true);
    expect(menuNameTaken(rows, "  MAIN NAVIGATION  ")).toBe(true);
    expect(menuNameTaken(rows, "main navigation", "main-navigation")).toBe(
      false,
    );
  });
});
