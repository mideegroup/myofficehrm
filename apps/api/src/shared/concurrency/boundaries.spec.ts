import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

import ts from "typescript";
import { describe, expect, it } from "vitest";

/**
 * C3 — the platform's concurrency code knows no module, and its public
 * contract knows no framework. Lint already keeps `shared/` from importing
 * a domain bucket; this adds what lint cannot see: record-type names in
 * the platform's text, the web half, and the contract's own import list.
 */
const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "../../../../..");
const API_SRC = join(REPO, "apps/api/src");
const WEB_SRC = join(REPO, "apps/web/src");
const CONTRACT = join(HERE, "contract");

/** The web half of the platform's concurrency code. */
const WEB_PLATFORM = [
  "lib/merge-draft.ts",
  "hooks/concurrent-record.ts",
  "hooks/use-concurrent-record.tsx",
  "hooks/record-editor.ts",
  "hooks/use-record-editor.tsx",
  "hooks/record-edit-lock.ts",
  "services/record-locks.ts",
  "components/app/record-lock-dialog.tsx",
  "features/record-locks/locked-records-page.tsx",
  "components/app/conflict-modal.tsx",
  "components/app/stale-action-dialog.tsx",
].map((file) => join(WEB_SRC, file));

const CONTRACT_PACKAGES = ["@myofficehrm/contracts", "@myofficehrm/types"];

function sources(dir: string): string[] {
  return readdirSync(dir, { recursive: true, encoding: "utf8" })
    .filter((file) => /\.tsx?$/.test(file))
    .map((file) => join(dir, file));
}
const isTest = (file: string) => /\.(spec|test)\.tsx?$/.test(file);
const read = (file: string) => readFileSync(file, "utf8");
const label = (file: string) => relative(REPO, file).split(sep).join("/");

function importsOf(file: string): string[] {
  return ts
    .preProcessFile(read(file), true, true)
    .importedFiles.map(({ fileName }) => fileName);
}

const API_PLATFORM = sources(HERE).filter((file) => !isTest(file));
const PLATFORM = [...API_PLATFORM, ...WEB_PLATFORM];

/** Every record type a module declares, found where it is declared — a new
 *  module is covered without touching this file. */
function declaredRecordTypes(): string[] {
  const names = new Set<string>();
  for (const file of sources(API_SRC)) {
    if (isTest(file) || file.startsWith(HERE + sep)) continue;
    for (const [, name] of read(file).matchAll(
      /(?:recordType:|RECORD_TYPE\s*=)\s*["'`]([^"'`]+)["'`]/g,
    ))
      names.add(name!);
  }
  return [...names];
}

describe("platform concurrency code is module-agnostic", () => {
  it("contains no module's record type name", () => {
    const names = declaredRecordTypes();
    expect(names).toEqual(
      expect.arrayContaining(["hrm.employee", "payroll.pay-component"]),
    );
    const leaks = PLATFORM.flatMap((file) =>
      names
        .filter((name) => read(file).includes(name))
        .map((name) => `${label(file)} contains '${name}'`),
    );
    expect(leaks).toEqual([]);
  });

  it("imports nothing from a module", () => {
    const allowed = (file: string, specifier: string): boolean => {
      if (!specifier.startsWith(".")) return true;
      const target = resolve(dirname(file), specifier);
      const within = (dir: string) => target.startsWith(dir + sep);
      return file.startsWith(API_SRC + sep)
        ? within(join(API_SRC, "shared")) &&
            !within(join(API_SRC, "shared/testing")) &&
            !within(join(API_SRC, "shared/employee")) &&
            !within(join(API_SRC, "shared/studio"))
        : !within(join(WEB_SRC, "features")) &&
            !within(join(WEB_SRC, "studio")) &&
            (!within(join(WEB_SRC, "services")) ||
              ["api", "record-locks"].includes(basename(target)));
    };
    const leaks = PLATFORM.flatMap((file) =>
      importsOf(file)
        .filter((specifier) => !allowed(file, specifier))
        .map((specifier) => `${label(file)} imports '${specifier}'`),
    );
    expect(leaks).toEqual([]);
  });

  it("lists web files that exist", () => {
    expect(WEB_PLATFORM.filter((file) => !existsSync(file))).toEqual([]);
  });
});

describe("the public contract", () => {
  const files = sources(CONTRACT);

  it("imports only packages/contracts, packages/types and itself", () => {
    const leaks = files.flatMap((file) =>
      importsOf(file)
        .filter((specifier) =>
          specifier.startsWith(".")
            ? !resolve(dirname(file), specifier).startsWith(CONTRACT + sep)
            : !CONTRACT_PACKAGES.includes(specifier),
        )
        .map((specifier) => `${label(file)} imports '${specifier}'`),
    );
    expect(leaks).toEqual([]);
  });

  it("compiles on its own", { timeout: 60_000 }, () => {
    const program = ts.createProgram(files, {
      strict: true,
      exactOptionalPropertyTypes: true,
      noImplicitOverride: true,
      noEmit: true,
      skipLibCheck: true,
      target: ts.ScriptTarget.ES2023,
      module: ts.ModuleKind.NodeNext,
      moduleResolution: ts.ModuleResolutionKind.NodeNext,
      /* No ambient packages — a leaked Node or Nest type must not resolve. */
      types: [],
    });
    const problems = ts
      .getPreEmitDiagnostics(program)
      .map((entry) => ts.flattenDiagnosticMessageText(entry.messageText, "\n"));
    expect(problems).toEqual([]);
  });
});
