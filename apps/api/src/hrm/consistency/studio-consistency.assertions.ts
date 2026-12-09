import {
  DECODERS,
  dashboardWidgetSchema,
  decoderFloor,
  formFieldSchema,
  formSectionSchema,
  menuItemSchema,
  themeTokenSchema,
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
  | "listStudioContentRowsForConsistency"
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
  name?: string | null | undefined;
  version: number;
  status: string;
  schemaVersion: number;
  isWorkspace?: boolean | undefined;
  baseVersion?: number | null | undefined;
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
    ...(row.name === undefined ? {} : { name: row.name }),
    version: row.version,
    status: row.status,
    schemaVersion: row.schemaVersion,
    ...(row.isWorkspace === undefined
      ? {}
      : {
          isWorkspace: row.isWorkspace,
          baseVersion: row.baseVersion ?? null,
        }),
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

type ContentRowSets = Awaited<
  ReturnType<ScanRepository["listStudioContentRowsForConsistency"]>
>;

/* Registry membership is §14 S2's class, not S1's. The v1 child grammars
 * embed membership refinements (routeId/componentId) and the icon vocabulary
 * enum, so decode must drop exactly those issues — a registry that shrank
 * under a row journals the warning-grade S2 finding instead of a grammar
 * error. Type-level malformation (invalid_type) still journals S1. */
function isRegistryMembershipIssue(issue: {
  code: string;
  path: readonly (string | number)[];
  params?: unknown;
}): boolean {
  const params = issue.params as { code?: string } | undefined;
  if (params?.code === "unknown-registry-member") return true;
  const singleIcon = issue.path.length === 1 && issue.path[0] === "icon";
  return (
    singleIcon &&
    (issue.code === "invalid_enum_value" || issue.code === "invalid_value")
  );
}

function childDecodeIssue(
  schema: { safeParse: (input: unknown) => unknown },
  payload: Record<string, unknown>,
): { path: string; message: string; issueCount: number } | undefined {
  const parsed = schema.safeParse(payload) as {
    success: boolean;
    error?: {
      issues: Array<{
        code: string;
        path: (string | number)[];
        message: string;
        params?: unknown;
      }>;
    };
  };
  if (parsed.success) return undefined;
  const issues = (parsed.error?.issues ?? []).filter(
    (issue) => !isRegistryMembershipIssue(issue),
  );
  const first = issues[0];
  if (first === undefined) return undefined;
  return {
    path: first.path.map(String).join("."),
    message: first.message,
    issueCount: issues.length,
  };
}

function childAudit(row: {
  createdAt: Date;
  updatedAt: Date;
  createdBy: string | null;
}): Record<string, unknown> {
  return {
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    createdBy: row.createdBy ?? undefined,
  };
}

function sectionPayload(
  row: ContentRowSets["sections"][number],
): Record<string, unknown> {
  return {
    tenantId: row.tenantId,
    id: row.id,
    formDefinitionId: row.formDefinitionId,
    key: row.key,
    title: row.title,
    position: row.position,
    collapsible: row.collapsible,
    visibility: row.visibility ?? undefined,
    schemaVersion: row.schemaVersion,
    ...childAudit(row),
  };
}

function formFieldPayload(
  row: ContentRowSets["fields"][number],
): Record<string, unknown> {
  return {
    tenantId: row.tenantId,
    id: row.id,
    formSectionId: row.formSectionId,
    key: row.key,
    position: row.position,
    bindingKind: row.bindingKind,
    bindingRef: row.bindingRef,
    customFieldDefinitionId: row.customFieldDefinitionId ?? undefined,
    overrides: row.overrides,
    schemaVersion: row.schemaVersion,
    ...childAudit(row),
  };
}

function menuItemPayload(
  row: ContentRowSets["items"][number],
): Record<string, unknown> {
  return {
    tenantId: row.tenantId,
    id: row.id,
    menuDefinitionId: row.menuDefinitionId,
    key: row.key,
    label: row.label,
    ...(row.icon === null ? {} : { icon: row.icon }),
    position: row.position,
    parentItemId: row.parentItemId ?? undefined,
    routeId: row.routeId ?? undefined,
    badge: row.badge ?? undefined,
    requiredPermission: row.requiredPermission ?? undefined,
    requiredModule: row.requiredModule ?? undefined,
    schemaVersion: row.schemaVersion,
    ...childAudit(row),
  };
}

function widgetPayload(
  row: ContentRowSets["widgets"][number],
): Record<string, unknown> {
  return {
    tenantId: row.tenantId,
    id: row.id,
    dashboardDefinitionId: row.dashboardDefinitionId,
    key: row.key,
    componentId: row.componentId,
    position: row.position,
    title: row.title ?? undefined,
    dataConfig: row.dataConfig ?? undefined,
    requiredPermission: row.requiredPermission ?? undefined,
    requiredModule: row.requiredModule ?? undefined,
    schemaVersion: row.schemaVersion,
    ...childAudit(row),
  };
}

function tokenPayload(
  row: ContentRowSets["tokens"][number],
): Record<string, unknown> {
  return {
    tenantId: row.tenantId,
    id: row.id,
    themeDefinitionId: row.themeDefinitionId,
    token: row.token,
    value: row.value,
    schemaVersion: row.schemaVersion,
    ...childAudit(row),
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
 * config-engine §14 S1–S9. SQL scans live in db-business, persistence in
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

  /* S1/S7 over CONTENT rows — §15 versions sections/fields/items/widgets/
   * tokens independently of their parents, so the decode + floor inventory
   * must cover them with a stable per-child fingerprint. Registry membership
   * stays S2: decode drops membership-only issues. */
  const content = await repo.listStudioContentRowsForConsistency(tx);
  const childRows: Array<{
    kind: DefKind;
    childKind: "section" | "field" | "item" | "widget" | "token";
    id: string;
    key: string;
    parentDefinitionId: string;
    schemaVersion: number;
    payload: Record<string, unknown>;
    grammar: { safeParse: (input: unknown) => unknown };
  }> = [
    ...content.sections.map((row) => ({
      kind: "form" as const,
      childKind: "section" as const,
      id: row.id,
      key: row.key,
      parentDefinitionId: row.formDefinitionId,
      schemaVersion: row.schemaVersion,
      payload: sectionPayload(row),
      grammar: formSectionSchema,
    })),
    ...content.fields.map((row) => ({
      kind: "form" as const,
      childKind: "field" as const,
      id: row.id,
      key: row.key,
      parentDefinitionId: row.formSectionId,
      schemaVersion: row.schemaVersion,
      payload: formFieldPayload(row),
      grammar: formFieldSchema,
    })),
    ...content.items.map((row) => ({
      kind: "menu" as const,
      childKind: "item" as const,
      id: row.id,
      key: row.key,
      parentDefinitionId: row.menuDefinitionId,
      schemaVersion: row.schemaVersion,
      payload: menuItemPayload(row),
      grammar: menuItemSchema,
    })),
    ...content.widgets.map((row) => ({
      kind: "dashboard" as const,
      childKind: "widget" as const,
      id: row.id,
      key: row.key,
      parentDefinitionId: row.dashboardDefinitionId,
      schemaVersion: row.schemaVersion,
      payload: widgetPayload(row),
      grammar: dashboardWidgetSchema,
    })),
    ...content.tokens.map((row) => ({
      kind: "theme" as const,
      childKind: "token" as const,
      id: row.id,
      key: row.token,
      parentDefinitionId: row.themeDefinitionId,
      schemaVersion: row.schemaVersion,
      payload: tokenPayload(row),
      grammar: themeTokenSchema,
    })),
  ];
  for (const row of childRows) {
    /* Decode only when the recorded version has a decoder — the parent
     * scan's exact posture. A newer-than-current child is valid for its
     * own version, not corruption; below-floor is S7's class. When a v2
     * ships, child grammars need version dispatch the way DECODERS does
     * for parents — today v1 is the only grammar. */
    if (DECODERS[row.kind][row.schemaVersion] !== undefined) {
      const issue = childDecodeIssue(row.grammar, row.payload);
      if (issue !== undefined) {
        add(
          "studio.def.decode",
          [row.kind, row.id],
          {
            assertion: "S1",
            defKind: row.kind,
            childKind: row.childKind,
            key: row.key,
            definitionId: row.parentDefinitionId,
            childRowId: row.id,
            schemaVersion: row.schemaVersion,
            issue,
          },
          "error",
        );
      }
    }
    if (row.schemaVersion < decoderFloor(row.kind)) {
      add(
        "studio.def.below-floor",
        [row.kind, row.id],
        {
          assertion: "S7",
          defKind: row.kind,
          childKind: row.childKind,
          key: row.key,
          definitionId: row.parentDefinitionId,
          childRowId: row.id,
          schemaVersion: row.schemaVersion,
          floor: decoderFloor(row.kind),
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

  /* S9 — canonical/workspace shape for menus. The partial uniques are the
   * guarantee; this scan is the belt over the whole stored set (including
   * archived/purged rows, because hard delete is the only way the shape
   * domain ends). */
  const menuRowsByKey = new Map<string, typeof definitions.menus>();
  for (const row of definitions.menus) {
    const rows = menuRowsByKey.get(row.key) ?? [];
    rows.push(row);
    menuRowsByKey.set(row.key, rows);
  }
  for (const [key, rows] of menuRowsByKey) {
    const canonical = rows.filter((row) => !row.isWorkspace);
    const workspaces = rows.filter((row) => row.isWorkspace);
    const report = (shapeIssue: string, rowIds: readonly string[]): void => {
      add(
        "studio.def.canonical-workspace-shape",
        ["menu", key, shapeIssue],
        {
          assertion: "S9",
          defKind: "menu",
          key,
          shapeIssue,
          definitionIds: rowIds,
          canonicalCount: canonical.length,
          workspaceCount: workspaces.length,
        },
        "error",
      );
    };
    if (canonical.length > 1) {
      report(
        "multiple-canonical-records",
        canonical.map((row) => row.id),
      );
    }
    if (workspaces.length > 1) {
      report(
        "multiple-workspace-records",
        workspaces.map((row) => row.id),
      );
    }
    if (workspaces.length > 0 && canonical.length === 0) {
      report(
        "workspace-without-canonical",
        workspaces.map((row) => row.id),
      );
    }
    const namedWorkspaces = workspaces.filter((row) => row.name !== null);
    if (namedWorkspaces.length > 0) {
      report(
        "workspace-carries-name",
        namedWorkspaces.map((row) => row.id),
      );
    }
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

  const fileRows = await repo.listStudioFileObjectStates(tx);
  const files = new Map(fileRows.map((file) => [file.id, file] as const));

  // S5 — value-vs-live-definition conformance. Type grammar + CURRENT config
  // options decide; form placement and visibility are irrelevant here. File/
  // image values additionally evaluate the live config's size/MIME posture
  // against stored file metadata — a tightened restriction is drift even
  // though the reference still passes §4.3's clean gate (that stays S8).
  const businessDate = new Date().toISOString().slice(0, 10);
  for (const value of values) {
    const def = liveDecoded.get(value.key);
    if (def === undefined) continue;
    let violations: Array<{ code: string; message: string }>;
    if (def.type === "file" || def.type === "image") {
      if (!fieldValueSchemas[def.type].safeParse(value.value).success) {
        violations = [
          {
            code: "bad-value-type",
            message: `value does not conform to ${def.type}`,
          },
        ];
      } else {
        const file =
          typeof value.value === "string"
            ? files.get(value.value.toLowerCase())
            : undefined;
        violations =
          file === undefined
            ? []
            : evaluateConstraints(
                def.type,
                value.value,
                {},
                {
                  businessDate,
                  file: {
                    sizeBytes: file.sizeBytes,
                    mimeType: file.mimeDetected ?? file.mimeDeclared ?? "",
                  },
                },
                def.config,
              );
      }
    } else {
      violations = evaluateConstraints(
        def.type,
        value.value,
        {},
        { businessDate },
        def.config,
      );
    }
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
  // Purged definitions still type-identify their retained employee values:
  // purge hides the definition, never the stored reference, so dropping them
  // here would close live findings by absence without the drift changing.
  const fileTyped = new Map<string, CustomDefinitionRow>();
  for (const [key, row] of employeeCustom) {
    if (row.type === "file" || row.type === "image") fileTyped.set(key, row);
  }
  for (const value of values) {
    const def = fileTyped.get(value.key);
    if (def === undefined) continue;
    if (typeof value.value !== "string" || !uuidShape.test(value.value)) {
      continue;
    }
    // PostgreSQL serializes UUIDs lowercase while stored employee values
    // preserve the writer's casing — compare case-insensitively or every
    // uppercase reference reads as a deletion.
    const status = files.get(value.value.toLowerCase())?.status;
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
