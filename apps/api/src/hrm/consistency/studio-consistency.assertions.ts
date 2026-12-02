import {
  DECODERS,
  decoderFloor,
  evaluateConstraints,
  FIELD_BINDINGS,
  fieldValueSchemas,
  ICON_SET,
  LAYOUTS,
  NAV_ROUTE_REGISTRY,
  SCHEME_NAMES,
  WIDGET_REGISTRY,
  type DefKind,
  type FieldType,
} from "@myofficehrm/studio-schemas";

import type { ConsistencyRepository } from "../../shared/consistency/consistency.repository.js";
import type { BusinessTx } from "../../shared/db/tenant-executor.js";

type ScanRepository = Pick<
  ConsistencyRepository,
  | "listStudioDefinitionsForConsistency"
  | "listPublishedFormTreesForConsistency"
  | "listPublishedMenuTreesForConsistency"
  | "listPublishedDashboardTreesForConsistency"
  | "listDuplicatePublishedStudioDefinitions"
  | "listStudioCustomFieldValues"
  | "listStudioFileObjectStates"
  | "listStudioSettingsForConsistency"
>;

export type StudioConsistencyAdd = (
  kind: string,
  fingerprintParts: string[],
  detail: Record<string, unknown>,
  severity: "error" | "warning",
  subjectEmployeeId?: string,
) => void;

type CustomDefinitionRow = Awaited<
  ReturnType<ScanRepository["listStudioDefinitionsForConsistency"]>
>["fields"][number];

type CompositeRow = {
  tenantId: string;
  id: string;
  key: string;
  version: number;
  status: string;
  schemaVersion: number;
  publishedAt: Date | null;
  publishedBy: string | null;
  createdAt: Date;
  updatedAt: Date;
  createdBy: string | null;
  deletedAt: Date | null;
  purgedAt: Date | null;
};

const uuidShape =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function iso(value: Date | null): string | null {
  return value === null ? null : value.toISOString();
}

function compositePayload(row: CompositeRow): Record<string, unknown> {
  return {
    tenantId: row.tenantId,
    id: row.id,
    key: row.key,
    version: row.version,
    status: row.status,
    schemaVersion: row.schemaVersion,
    publishedAt: iso(row.publishedAt),
    publishedBy: row.publishedBy,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    createdBy: row.createdBy,
    deletedAt: iso(row.deletedAt),
    purgedAt: iso(row.purgedAt),
  };
}

function fieldPayload(row: CustomDefinitionRow): Record<string, unknown> {
  return {
    tenantId: row.tenantId,
    id: row.id,
    key: row.key,
    target: row.target,
    type: row.type,
    label: row.label,
    helpText: row.helpText,
    fieldGroup: row.fieldGroup,
    config: row.config,
    active: row.active,
    schemaVersion: row.schemaVersion,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    createdBy: row.createdBy,
    deletedAt: iso(row.deletedAt),
    purgedAt: iso(row.purgedAt),
  };
}

function isLiveDefinition(row: {
  deletedAt: Date | null;
  purgedAt: Date | null;
}) {
  return row.deletedAt === null && row.purgedAt === null;
}

function definitionDecodeIssue(
  kind: DefKind,
  schemaVersion: number,
  payload: Record<string, unknown>,
): { path: string; message: string; issueCount: number } | undefined {
  const decoder = DECODERS[kind][schemaVersion];
  if (decoder === undefined) return undefined;
  const parsed = decoder.safeParse(payload);
  if (parsed.success) return undefined;
  const first = parsed.error.issues[0];
  return {
    path: first === undefined ? "" : first.path.map(String).join("."),
    message: first?.message ?? "decode failed",
    issueCount: parsed.error.issues.length,
  };
}

function decodedCustomField(
  row: CustomDefinitionRow,
): { type: FieldType; config: unknown } | undefined {
  const decoder = DECODERS.field[row.schemaVersion];
  if (decoder === undefined) return undefined;
  const parsed = decoder.safeParse(fieldPayload(row));
  if (!parsed.success) return undefined;
  const value = parsed.data as { type: FieldType; config: unknown };
  return { type: value.type, config: value.config };
}

function customResolutionState(
  row: CustomDefinitionRow | undefined,
):
  | "resolvable"
  | "missing"
  | "inactive"
  | "archived"
  | "purged"
  | "undecodable" {
  if (row === undefined) return "missing";
  if (row.purgedAt !== null) return "purged";
  if (row.deletedAt !== null) return "archived";
  if (row.active !== true) return "inactive";
  return decodedCustomField(row) === undefined ? "undecodable" : "resolvable";
}

/**
 * config-engine §14 S1–S8. SQL scans live in db-business, persistence in
 * `ConsistencyRepository`, and fingerprint/journal policy stays in
 * `ConsistencyService` — the P3-T6 split. Nothing here repairs stored drift.
 */
export async function collectStudioConsistencyFindings(
  tx: BusinessTx,
  repo: ScanRepository,
  add: StudioConsistencyAdd,
): Promise<void> {
  const definitions = await repo.listStudioDefinitionsForConsistency(tx);

  const decodeRows: Array<{
    kind: DefKind;
    key: string;
    id: string;
    schemaVersion: number;
    payload: Record<string, unknown>;
  }> = [
    ...definitions.fields.map((row) => ({
      kind: "field" as const,
      key: row.key,
      id: row.id,
      schemaVersion: row.schemaVersion,
      payload: fieldPayload(row),
    })),
    ...definitions.forms.map((row) => ({
      kind: "form" as const,
      key: row.key,
      id: row.id,
      schemaVersion: row.schemaVersion,
      payload: compositePayload(row),
    })),
    ...definitions.menus.map((row) => ({
      kind: "menu" as const,
      key: row.key,
      id: row.id,
      schemaVersion: row.schemaVersion,
      payload: compositePayload(row),
    })),
    ...definitions.dashboards.map((row) => ({
      kind: "dashboard" as const,
      key: row.key,
      id: row.id,
      schemaVersion: row.schemaVersion,
      payload: compositePayload(row),
    })),
    ...definitions.themes.map((row) => ({
      kind: "theme" as const,
      key: row.key,
      id: row.id,
      schemaVersion: row.schemaVersion,
      payload: {
        ...compositePayload(row),
        scheme: row.scheme,
        modeDefault: row.modeDefault,
      },
    })),
  ];

  // S1 — grammar failure under a readable recorded version. Newer-than-
  // current and below-floor versions are separate contracts, not corruption.
  for (const row of decodeRows) {
    const issue = definitionDecodeIssue(
      row.kind,
      row.schemaVersion,
      row.payload,
    );
    if (issue !== undefined) {
      add(
        "studio.def.decode",
        [row.kind, row.id],
        {
          assertion: "S1",
          defKind: row.kind,
          key: row.key,
          definitionId: row.id,
          schemaVersion: row.schemaVersion,
          issue,
        },
        "error",
      );
    }
  }

  // S7 — below the decode floor; resolution carries "upgrade required".
  for (const row of decodeRows) {
    const floor = decoderFloor(row.kind);
    if (row.schemaVersion < floor) {
      add(
        "studio.def.below-floor",
        [row.kind, row.id],
        {
          assertion: "S7",
          defKind: row.kind,
          key: row.key,
          definitionId: row.id,
          schemaVersion: row.schemaVersion,
          floor,
        },
        "error",
      );
    }
  }

  const customByTargetKey = new Map<string, CustomDefinitionRow>();
  for (const row of definitions.fields) {
    customByTargetKey.set(`${row.target}:${row.key}`, row);
  }
  const routeIds = new Set<string>(
    NAV_ROUTE_REGISTRY.map((route) => route.routeId),
  );
  const icons = new Set<string>(ICON_SET);
  const schemes = new Set<string>(SCHEME_NAMES);

  const registryFinding = (
    defKind: DefKind,
    definition: { id: string; key: string; version: number },
    referenceKind: "component_id" | "route_id" | "binding" | "icon" | "scheme",
    reference: string,
    location: Record<string, unknown>,
    reason = "unknown-registry-member",
  ) => {
    const locationKey =
      [
        location["sectionKey"],
        location["fieldKey"],
        location["itemKey"],
        location["widgetKey"],
      ]
        .filter((part): part is string => typeof part === "string")
        .join("/") || "definition";
    add(
      "studio.def.registry-reference",
      [defKind, definition.key, referenceKind, reference, locationKey],
      {
        assertion: "S2",
        defKind,
        key: definition.key,
        definitionId: definition.id,
        version: definition.version,
        referenceKind,
        reference,
        reason,
        ...location,
      },
      "warning",
    );
  };

  // S2 — published trees referencing registry members that no longer resolve.
  for (const row of await repo.listPublishedFormTreesForConsistency(tx)) {
    const field = row.field;
    if (field === null) continue;
    const definition = row.definition;
    const location = {
      sectionKey: row.section.key,
      fieldKey: field.key,
      fieldId: field.id,
    };
    if (field.bindingKind === "builtin") {
      const targetBindings =
        FIELD_BINDINGS[definition.key as keyof typeof FIELD_BINDINGS];
      const exists =
        targetBindings !== undefined &&
        Object.hasOwn(targetBindings, field.bindingRef);
      if (!exists) {
        registryFinding(
          "form",
          definition,
          "binding",
          `builtin:${field.bindingRef}`,
          location,
        );
      }
    } else {
      const custom = customByTargetKey.get(
        `${definition.key}:${field.bindingRef}`,
      );
      const state = customResolutionState(custom);
      if (state !== "resolvable") {
        registryFinding(
          "form",
          definition,
          "binding",
          `custom:${field.bindingRef}`,
          { ...location, customFieldDefinitionId: custom?.id ?? null },
          `custom-field-${state}`,
        );
      }
    }
  }

  for (const row of await repo.listPublishedMenuTreesForConsistency(tx)) {
    const location = { itemKey: row.item.key, itemId: row.item.id };
    if (row.item.routeId !== null && !routeIds.has(row.item.routeId)) {
      registryFinding(
        "menu",
        row.definition,
        "route_id",
        row.item.routeId,
        location,
      );
    }
    if (row.item.icon !== null && !icons.has(row.item.icon)) {
      registryFinding("menu", row.definition, "icon", row.item.icon, location);
    }
  }

  for (const row of await repo.listPublishedDashboardTreesForConsistency(tx)) {
    if (!Object.hasOwn(WIDGET_REGISTRY, row.widget.componentId)) {
      registryFinding(
        "dashboard",
        row.definition,
        "component_id",
        row.widget.componentId,
        { widgetKey: row.widget.key, widgetId: row.widget.id },
      );
    }
  }

  for (const row of definitions.themes) {
    if (row.status === "published" && !schemes.has(row.scheme)) {
      registryFinding("theme", row, "scheme", row.scheme, {});
    }
  }

  // S3 — the belt under the target-bound one-published partial unique.
  for (const row of await repo.listDuplicatePublishedStudioDefinitions(tx)) {
    add(
      "studio.def.single-published",
      [row.kind, row.key],
      {
        assertion: "S3",
        defKind: row.kind,
        key: row.key,
        publishedCount: row.publishedCount,
        definitionIds: row.definitionIds,
      },
      "error",
    );
  }

  const values = await repo.listStudioCustomFieldValues(tx);
  const employeeCustom = new Map<string, CustomDefinitionRow>();
  for (const row of definitions.fields) {
    if (row.target === "employee" && !employeeCustom.has(row.key)) {
      employeeCustom.set(row.key, row);
    }
  }
  const liveDecoded = new Map<
    string,
    { row: CustomDefinitionRow; type: FieldType; config: unknown }
  >();
  for (const [key, row] of employeeCustom) {
    if (!isLiveDefinition(row)) continue;
    const decoded = decodedCustomField(row);
    if (decoded !== undefined) liveDecoded.set(key, { row, ...decoded });
  }

  // S4 — archived defs are restorable orphans; purged defs name their
  // stronger lifecycle state; missing defs are permanently orphaned.
  // Deactivation alone is not orphaning.
  for (const value of values) {
    const row = employeeCustom.get(value.key);
    if (row !== undefined && isLiveDefinition(row)) continue;
    const archived =
      row !== undefined && row.deletedAt !== null && row.purgedAt === null;
    const purged = row !== undefined && row.purgedAt !== null;
    add(
      "studio.custom-field.orphaned-value",
      [value.employeeId, value.key],
      {
        assertion: "S4",
        employeeId: value.employeeId,
        key: value.key,
        orphanClass: archived
          ? "archived-definition"
          : purged
            ? "purged-definition"
            : "hard-deleted-definition",
        definitionId: row?.id ?? null,
        definitionState:
          row === undefined
            ? "missing"
            : row.purgedAt !== null
              ? "purged"
              : row.deletedAt !== null
                ? "archived"
                : "live",
      },
      "warning",
      value.employeeId,
    );
  }

  // S5 — value-vs-live-definition conformance. Type grammar + CURRENT config
  // options decide; form placement and visibility are irrelevant here.
  const businessDate = new Date().toISOString().slice(0, 10);
  for (const value of values) {
    const def = liveDecoded.get(value.key);
    if (def === undefined) continue;
    const violations =
      def.type === "file" || def.type === "image"
        ? fieldValueSchemas[def.type].safeParse(value.value).success
          ? []
          : [
              {
                code: "bad-value-type",
                message: `value does not conform to ${def.type}`,
              },
            ]
        : evaluateConstraints(
            def.type,
            value.value,
            {},
            { businessDate },
            def.config,
          );
    if (violations.length > 0) {
      add(
        "studio.custom-field.value-drift",
        [value.employeeId, value.key],
        {
          assertion: "S5",
          employeeId: value.employeeId,
          key: value.key,
          definitionId: def.row.id,
          type: def.type,
          violations,
        },
        "warning",
        value.employeeId,
      );
    }
  }

  // S8 — file/image values must pass the §4.3 clean-file serving gate.
  const files = new Map(
    (await repo.listStudioFileObjectStates(tx)).map((file) => [
      file.id,
      file.status,
    ]),
  );
  const fileTyped = new Map<string, CustomDefinitionRow>();
  for (const [key, row] of employeeCustom) {
    if (row.purgedAt !== null) continue;
    if (row.type === "file" || row.type === "image") fileTyped.set(key, row);
  }
  for (const value of values) {
    const def = fileTyped.get(value.key);
    if (def === undefined) continue;
    if (typeof value.value !== "string" || !uuidShape.test(value.value)) {
      continue;
    }
    const status = files.get(value.value);
    if (status !== "clean") {
      add(
        "studio.custom-field.file-reference",
        [value.employeeId, value.key],
        {
          assertion: "S8",
          employeeId: value.employeeId,
          key: value.key,
          definitionId: def.id,
          fileObjectId: value.value,
          fileStatus: status ?? null,
          fileState: status === undefined ? "deleted" : "non-clean",
        },
        "warning",
        value.employeeId,
      );
    }
  }

  // S6 — settings-driven resolution fell back to builtin. Malformed values
  // are stored configuration drift even though the engine treats them absent.
  const publishedThemes = new Set(
    definitions.themes
      .filter((row) => row.status === "published" && isLiveDefinition(row))
      .map((row) => row.key),
  );
  const layouts = new Set<string>(LAYOUTS);
  for (const setting of await repo.listStudioSettingsForConsistency(tx)) {
    const value = typeof setting.value === "string" ? setting.value : undefined;
    const dangling =
      setting.key === "studio.layout"
        ? value === undefined || !layouts.has(value)
        : value === undefined || !publishedThemes.has(value);
    if (dangling) {
      add(
        "studio.setting.dangling",
        [setting.key],
        {
          assertion: "S6",
          settingKey: setting.key,
          value: value ?? null,
          expected:
            setting.key === "studio.layout"
              ? "LAYOUTS member"
              : "published live theme definition key",
        },
        "warning",
      );
    }
  }
}
