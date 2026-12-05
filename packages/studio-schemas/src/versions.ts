import type { z } from "zod";

import { defGrammars } from "./definitions.js";
import { StudioEvaluationError } from "./evaluator.js";

export const SCHEMA_VERSION_UNSUPPORTED = "SCHEMA_VERSION_UNSUPPORTED" as const;
export const SCHEMA_VERSION_BELOW_FLOOR = "SCHEMA_VERSION_BELOW_FLOOR" as const;

export const SCHEMA_VERSIONS = {
  field: 1,
  form: 1,
  menu: 1,
  dashboard: 1,
  theme: 1,
  workflow: 1,
  report: 1,
} as const;
export type DefKind = keyof typeof SCHEMA_VERSIONS;

/** The portable definition-bundle surface. Workflow joined the Phase-4
 *  envelope with its lifecycle routes; report joins in P5-T8 now that
 *  report administration/import-export exists — the kind is selectable
 *  through the shared bundle under its own authority keys, never through
 *  bare `studio:*` (the default-kinds exclusion below). */
export const STUDIO_DEFINITION_KINDS = [
  "field",
  "form",
  "menu",
  "dashboard",
  "theme",
  "workflow",
  "report",
] as const satisfies readonly DefKind[];

/** The unfiltered Studio bundle keeps its Phase-4 membership. Workflow and
 *  report definitions join only when the caller explicitly selects the kind
 *  because workflow/report authority is disjoint from `studio:read`. */
export const STUDIO_EXPORT_DEFAULT_KINDS = STUDIO_DEFINITION_KINDS.filter(
  (kind) => kind !== "workflow" && kind !== "report",
) as Exclude<DefKind, "workflow" | "report">[];

export const DECODERS: {
  readonly [K in DefKind]: Readonly<Record<number, z.ZodType<unknown>>>;
} = {
  field: { 1: defGrammars.field },
  form: { 1: defGrammars.form },
  menu: { 1: defGrammars.menu },
  dashboard: { 1: defGrammars.dashboard },
  theme: { 1: defGrammars.theme },
  workflow: { 1: defGrammars.workflow },
  report: { 1: defGrammars.report },
};

export function decoderFloor(kind: DefKind): number {
  return Math.min(...Object.keys(DECODERS[kind]).map(Number));
}

type MigrationStep = (content: unknown) => unknown;

function migrateSnakeCaseMetadata(content: unknown): unknown {
  if (
    typeof content !== "object" ||
    content === null ||
    Array.isArray(content)
  ) {
    return content;
  }
  const row = { ...(content as Record<string, unknown>) };
  const rename = (from: string, to: string): void => {
    if (from in row && !(to in row)) {
      row[to] = row[from];
      delete row[from];
    }
  };
  rename("schema_version", "schemaVersion");
  rename("help_text", "helpText");
  rename("field_group", "fieldGroup");
  rename("published_at", "publishedAt");
  rename("published_by", "publishedBy");
  rename("created_at", "createdAt");
  rename("updated_at", "updatedAt");
  rename("created_by", "createdBy");
  rename("deleted_at", "deletedAt");
  rename("purged_at", "purgedAt");
  row["schemaVersion"] = 1;
  return row;
}

export const MIGRATION_STEPS: {
  readonly [K in DefKind]: Readonly<Record<number, MigrationStep>>;
} = {
  field: { 0: migrateSnakeCaseMetadata },
  form: { 0: migrateSnakeCaseMetadata },
  menu: { 0: migrateSnakeCaseMetadata },
  dashboard: { 0: migrateSnakeCaseMetadata },
  theme: { 0: migrateSnakeCaseMetadata },
  // Workflow enters the machinery at v1. The kind is registered so the
  // shared chain is total over DefKind; there is no historical v0 workflow
  // grammar to migrate, and v0 therefore fails below-floor honestly.
  workflow: {},
  // Report enters the machinery at v1 as well. There is no historical v0
  // report grammar; below-floor rejection is the honest posture.
  report: {},
};

export function migrateDef(
  kind: DefKind,
  content: unknown,
  fromVersion: number,
): unknown {
  const current = SCHEMA_VERSIONS[kind];
  if (!Number.isInteger(fromVersion) || fromVersion < 0) {
    throw new StudioEvaluationError(
      "bad-schema-version",
      "schema version must be a non-negative integer",
    );
  }
  if (fromVersion > current) {
    throw new StudioEvaluationError(
      SCHEMA_VERSION_UNSUPPORTED,
      `${kind} schema version ${fromVersion} is newer than supported version ${current}`,
    );
  }
  let migrated = content;
  for (let version = fromVersion; version < current; version += 1) {
    const step = MIGRATION_STEPS[kind][version];
    if (step === undefined) {
      throw new StudioEvaluationError(
        SCHEMA_VERSION_BELOW_FLOOR,
        `no migration step exists for ${kind} schema version ${version}`,
      );
    }
    migrated = step(migrated);
  }
  return migrated;
}

export function decodeDef(
  kind: DefKind,
  schemaVersion: number,
  content: unknown,
): unknown {
  const current = SCHEMA_VERSIONS[kind];
  if (schemaVersion > current) {
    throw new StudioEvaluationError(
      SCHEMA_VERSION_UNSUPPORTED,
      `${kind} schema version ${schemaVersion} is newer than supported version ${current}`,
    );
  }
  if (schemaVersion < decoderFloor(kind)) {
    throw new StudioEvaluationError(
      SCHEMA_VERSION_BELOW_FLOOR,
      `${kind} schema version ${schemaVersion} is below the readable floor ${decoderFloor(kind)}`,
    );
  }
  const decoder = DECODERS[kind][schemaVersion];
  if (decoder === undefined) {
    throw new StudioEvaluationError(
      SCHEMA_VERSION_UNSUPPORTED,
      `no decoder exists for ${kind} schema version ${schemaVersion}`,
    );
  }
  return decoder.parse(content);
}
