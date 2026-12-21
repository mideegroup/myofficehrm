import { and, asc, count, eq, inArray, isNull, ne, sql } from "drizzle-orm";

import type { BusinessTx } from "./executor.js";
import {
  rowversionPredicate,
  settlePreconditionedUpdate,
  type PreconditionedUpdateResult,
  type RowversionPrecondition,
} from "./precondition.js";
import {
  customFieldDefinitions,
  dashboardDefinitions,
  dashboardWidgets,
  formDefinitions,
  formFields,
  formSections,
  employees,
  menuDefinitions,
  menuItems,
  themeDefinitions,
  themeTokens,
  studioImportOperations,
} from "./schema.js";

/**
 * Studio config-definition query functions (config-engine §2/§7 — P4-T3).
 * Same seam as every other db-business query file: this is the ONLY place
 * drizzle operators are composed for the studio tables; `shared/studio/`
 * orchestrates them inside `withTenant()` and every read/write is already
 * RLS-scoped. These are persistence primitives, not the P4-T5 def-write
 * service — no publish machine, grammar validation, or cache policy here.
 */
export type CustomFieldDefinitionRow =
  typeof customFieldDefinitions.$inferSelect;
export type FormDefinitionRow = typeof formDefinitions.$inferSelect;
export type FormSectionRow = typeof formSections.$inferSelect;
export type FormFieldRow = typeof formFields.$inferSelect;
export type MenuDefinitionRow = typeof menuDefinitions.$inferSelect;
export type MenuItemRow = typeof menuItems.$inferSelect;
export type DashboardDefinitionRow = typeof dashboardDefinitions.$inferSelect;
export type DashboardWidgetRow = typeof dashboardWidgets.$inferSelect;
export type ThemeDefinitionRow = typeof themeDefinitions.$inferSelect;
export type ThemeTokenRow = typeof themeTokens.$inferSelect;

export interface InsertCustomFieldDefinitionInput {
  key: string;
  target: string;
  type: string;
  label: string;
  helpText?: string | null | undefined;
  fieldGroup?: string | null | undefined;
  config?: unknown;
  active?: boolean | undefined;
  schemaVersion: number;
  createdBy?: string | null | undefined;
  idempotencyKey?: string | null | undefined;
  idempotencyFingerprint?: string | null | undefined;
}

export interface UpdateCustomFieldDefinitionPatch {
  label?: string | undefined;
  helpText?: string | null | undefined;
  fieldGroup?: string | null | undefined;
  config?: unknown;
  active?: boolean | undefined;
  type?: string | undefined;
  schemaVersion?: number | undefined;
  deletedAt?: Date | null | undefined;
  purgedAt?: Date | null | undefined;
  deletedBy?: string | null | undefined;
  updatedBy?: string | null | undefined;
}

export async function insertCustomFieldDefinition(
  tx: BusinessTx,
  tenantId: string,
  input: InsertCustomFieldDefinitionInput,
): Promise<CustomFieldDefinitionRow> {
  const rows = await tx
    .insert(customFieldDefinitions)
    .values({ tenantId, ...input })
    .returning();
  const row = rows[0];
  if (row === undefined)
    throw new Error("custom_field_definitions insert returned no row");
  return row;
}

export async function updateCustomFieldDefinition(
  tx: BusinessTx,
  id: string,
  patch: UpdateCustomFieldDefinitionPatch,
): Promise<CustomFieldDefinitionRow | undefined> {
  const rows = await tx
    .update(customFieldDefinitions)
    .set({
      ...patch,
      rowversion: sql`${customFieldDefinitions.rowversion} + 1`,
      updatedAt: new Date(),
    })
    .where(eq(customFieldDefinitions.id, id))
    .returning();
  return rows[0];
}

export async function findCustomFieldDefinitionById(
  tx: BusinessTx,
  id: string,
  forUpdate = false,
): Promise<CustomFieldDefinitionRow | undefined> {
  const q = tx
    .select()
    .from(customFieldDefinitions)
    .where(eq(customFieldDefinitions.id, id))
    .limit(1)
    .$dynamic();
  const rows = await (forUpdate ? q.for("update") : q);
  return rows[0];
}

/** Serialize creates competing for a field key or idempotency key. A
 * unique violation aborts the PostgreSQL transaction, so catch-and-retry
 * inside the same transaction cannot recover; transaction-scoped advisory
 * locks make the preflight checks authoritative. Sorted lock names avoid
 * cross-competing deadlocks. */
export async function lockCustomFieldCreate(
  tx: BusinessTx,
  tenantId: string,
  target: string,
  key: string,
  idempotencyKey: string | undefined,
): Promise<void> {
  const names = [
    "field:" + target + ":" + key,
    ...(idempotencyKey === undefined ? [] : ["idem:" + idempotencyKey]),
  ].sort();
  for (const name of names) {
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtextextended(${tenantId + "|" + name}, 0))`,
    );
  }
}

/** Idempotency replay lookup — the key-bearing mint's first winner. */
export async function findCustomFieldDefinitionByIdempotencyKey(
  tx: BusinessTx,
  key: string,
): Promise<CustomFieldDefinitionRow | undefined> {
  const rows = await tx
    .select()
    .from(customFieldDefinitions)
    .where(eq(customFieldDefinitions.idempotencyKey, key))
    .limit(1);
  return rows[0];
}

/** Admin browse — all visibility states; callers apply §10's view. */
export async function listCustomFieldDefinitions(
  tx: BusinessTx,
): Promise<CustomFieldDefinitionRow[]> {
  return tx
    .select()
    .from(customFieldDefinitions)
    .orderBy(
      asc(customFieldDefinitions.target),
      asc(customFieldDefinitions.key),
    );
}

/** Physical delete — the §10 hard-delete path (zero references first). */
export async function deleteCustomFieldDefinition(
  tx: BusinessTx,
  id: string,
): Promise<void> {
  await tx
    .delete(customFieldDefinitions)
    .where(eq(customFieldDefinitions.id, id));
}

/** §3.2/§10 reference counting — form bindings of this custom atom. */
export async function countFormFieldBindingsForCustomField(
  tx: BusinessTx,
  customFieldDefinitionId: string,
): Promise<number> {
  const rows = await tx
    .select({ n: count() })
    .from(formFields)
    .where(eq(formFields.customFieldDefinitionId, customFieldDefinitionId));
  return rows[0]?.n ?? 0;
}

/** §3.2/§10 reference counting — any employee blob carrying this key
 *  counts as a reference. The JSONB object is keyed by key, never by
 *  def id (§4.1), so this arm key-matches rather than id-matching. */
export async function countEmployeesWithCustomFieldKey(
  tx: BusinessTx,
  key: string,
): Promise<number> {
  const rows = await tx
    .select({ n: count() })
    .from(employees)
    .where(sql`${employees.customFields} ? ${key}`);
  return rows[0]?.n ?? 0;
}

export async function findCustomFieldDefinitionByKey(
  tx: BusinessTx,
  target: string,
  key: string,
): Promise<CustomFieldDefinitionRow | undefined> {
  const rows = await tx
    .select()
    .from(customFieldDefinitions)
    .where(
      and(
        eq(customFieldDefinitions.target, target),
        eq(customFieldDefinitions.key, key),
      ),
    )
    .limit(1);
  return rows[0];
}

export async function listCustomFieldDefinitionsByKeys(
  tx: BusinessTx,
  target: string,
  keys: readonly string[],
  forUpdate = false,
): Promise<CustomFieldDefinitionRow[]> {
  if (keys.length === 0) return [];
  const q = tx
    .select()
    .from(customFieldDefinitions)
    .where(
      and(
        eq(customFieldDefinitions.target, target),
        inArray(customFieldDefinitions.key, [...keys]),
      ),
    )
    .orderBy(asc(customFieldDefinitions.key))
    .$dynamic();
  // Row locks serialize against the fields service's lifecycle writes;
  // key order keeps multi-row acquisition deterministic (deadlock-safe).
  return forUpdate ? q.for("update") : q;
}

export interface InsertCompositeDefinitionInput {
  key: string;
  /** Menus only — the tenant-visible artifact label (§7.1). */
  name?: string | null | undefined;
  version: number;
  status?: "draft" | "published" | "superseded" | "suspended" | undefined;
  schemaVersion: number;
  publishedAt?: Date | null | undefined;
  publishedBy?: string | null | undefined;
  createdBy?: string | null | undefined;
  idempotencyKey?: string | null | undefined;
  idempotencyFingerprint?: string | null | undefined;
}

/** Menu canonical+workspace rows. Canonical inserts carry the artifact
 *  name and no baseVersion; workspace inserts carry no name and the
 *  canonical version they checked out (§7.5). */
export interface InsertMenuDefinitionInput extends InsertCompositeDefinitionInput {
  name: string | null;
  isWorkspace?: boolean | undefined;
  baseVersion?: number | null | undefined;
  /** `02` §10.1 — the writer stamp; inserts carry the minting actor. */
  updatedBy?: string | null | undefined;
}

async function insertReturning<T>(rows: T[], table: string): Promise<T> {
  const row = rows[0];
  if (row === undefined) throw new Error(`${table} insert returned no row`);
  return row;
}

export interface InsertFormDefinitionInput extends InsertCompositeDefinitionInput {
  id?: string | undefined;
  idempotencyKey?: string | null | undefined;
  idempotencyFingerprint?: string | null | undefined;
}

export async function insertFormDefinition(
  tx: BusinessTx,
  tenantId: string,
  input: InsertFormDefinitionInput,
): Promise<FormDefinitionRow> {
  return insertReturning(
    await tx
      .insert(formDefinitions)
      .values({ tenantId, ...input })
      .returning(),
    "form_definitions",
  );
}

/** Serialize creates competing for a form key or create idempotency key. */
export async function lockFormCreate(
  tx: BusinessTx,
  tenantId: string,
  key: string,
  idempotencyKey: string | undefined,
): Promise<void> {
  const names = [
    `form:${key}`,
    ...(idempotencyKey === undefined ? [] : [`idem:${idempotencyKey}`]),
  ].sort();
  for (const name of names) {
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtextextended(${tenantId + "|" + name}, 0))`,
    );
  }
}

export async function findFormDefinitionByIdempotencyKey(
  tx: BusinessTx,
  key: string,
): Promise<FormDefinitionRow | undefined> {
  const rows = await tx
    .select()
    .from(formDefinitions)
    .where(eq(formDefinitions.idempotencyKey, key))
    .limit(1);
  return rows[0];
}

export async function findFormDefinitionById(
  tx: BusinessTx,
  id: string,
  forUpdate = false,
): Promise<FormDefinitionRow | undefined> {
  const q = tx
    .select()
    .from(formDefinitions)
    .where(eq(formDefinitions.id, id))
    .limit(1)
    .$dynamic();
  const rows = await (forUpdate ? q.for("update") : q);
  return rows[0];
}

export async function listFormDefinitions(
  tx: BusinessTx,
): Promise<FormDefinitionRow[]> {
  return tx
    .select()
    .from(formDefinitions)
    .orderBy(asc(formDefinitions.key), asc(formDefinitions.version));
}

export async function listFormDefinitionsByKey(
  tx: BusinessTx,
  key: string,
  forUpdate = false,
): Promise<FormDefinitionRow[]> {
  const q = tx
    .select()
    .from(formDefinitions)
    .where(eq(formDefinitions.key, key))
    .orderBy(asc(formDefinitions.version));
  return forUpdate ? q.for("update") : q;
}

export async function findDraftFormDefinition(
  tx: BusinessTx,
  key: string,
): Promise<FormDefinitionRow | undefined> {
  const rows = await tx
    .select()
    .from(formDefinitions)
    .where(
      and(
        eq(formDefinitions.key, key),
        eq(formDefinitions.status, "draft"),
        /* Live only — archived/purged drafts keep `status: "draft"`
         * (visibility is a stamp, not a status) and must not block
         * revise's "a live draft exists" guard. */
        isNull(formDefinitions.deletedAt),
        isNull(formDefinitions.purgedAt),
      ),
    )
    .limit(1);
  return rows[0];
}

export interface UpdateFormDefinitionPatch {
  status?: "draft" | "published" | "superseded" | undefined;
  schemaVersion?: number | undefined;
  publishedAt?: Date | null | undefined;
  publishedBy?: string | null | undefined;
  deletedAt?: Date | null | undefined;
  purgedAt?: Date | null | undefined;
  deletedBy?: string | null | undefined;
  updatedBy?: string | null | undefined;
}

export async function updateFormDefinition(
  tx: BusinessTx,
  id: string,
  patch: UpdateFormDefinitionPatch,
  expectedStatus?: "draft" | "published" | "superseded" | undefined,
): Promise<FormDefinitionRow | undefined> {
  const rows = await tx
    .update(formDefinitions)
    .set({
      ...patch,
      rowversion: sql`${formDefinitions.rowversion} + 1`,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(formDefinitions.id, id),
        ...(expectedStatus === undefined
          ? []
          : [eq(formDefinitions.status, expectedStatus)]),
      ),
    )
    .returning();
  return rows[0];
}

/** Blind incumbent supersession — publish never SELECT-then-decides; the
 * singleton-publish partial unique remains the race backstop. */
export async function supersedePublishedFormDefinitions(
  tx: BusinessTx,
  key: string,
  exceptId: string,
  actorId?: string,
): Promise<FormDefinitionRow[]> {
  return tx
    .update(formDefinitions)
    .set({
      rowversion: sql`${formDefinitions.rowversion} + 1`,
      status: "superseded",
      ...(actorId === undefined ? {} : { updatedBy: actorId }),
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(formDefinitions.key, key),
        eq(formDefinitions.status, "published"),
        sql`${formDefinitions.id} <> ${exceptId}`,
      ),
    )
    .returning();
}

export async function deleteFormDefinition(
  tx: BusinessTx,
  id: string,
): Promise<void> {
  await tx.delete(formDefinitions).where(eq(formDefinitions.id, id));
}

export async function findPublishedFormDefinition(
  tx: BusinessTx,
  key: string,
): Promise<FormDefinitionRow | undefined> {
  const rows = await tx
    .select()
    .from(formDefinitions)
    .where(
      and(
        eq(formDefinitions.key, key),
        eq(formDefinitions.status, "published"),
      ),
    )
    .limit(1);
  return rows[0];
}

export interface InsertFormSectionInput {
  id?: string | undefined;
  formDefinitionId: string;
  key: string;
  title: string;
  position: number;
  collapsible?: boolean | undefined;
  visibility?: unknown;
  schemaVersion: number;
  createdBy?: string | null | undefined;
}

export async function insertFormSection(
  tx: BusinessTx,
  tenantId: string,
  input: InsertFormSectionInput,
): Promise<FormSectionRow> {
  return insertReturning(
    await tx
      .insert(formSections)
      .values({ tenantId, ...input })
      .returning(),
    "form_sections",
  );
}

/** Publish normalization — §8.1 writes store the CURRENT grammar version.
 *  The mismatch predicate keeps ordinary publishes write-quiet; only a
 *  down-versioned stored child is rewritten. */
export async function updateFormSectionSchemaVersion(
  tx: BusinessTx,
  id: string,
  schemaVersion: number,
  actorId?: string,
): Promise<void> {
  await tx
    .update(formSections)
    .set({
      rowversion: sql`${formSections.rowversion} + 1`,
      schemaVersion,
      ...(actorId === undefined ? {} : { updatedBy: actorId }),
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(formSections.id, id),
        ne(formSections.schemaVersion, schemaVersion),
      ),
    );
}

export async function listFormSections(
  tx: BusinessTx,
  formDefinitionId: string,
): Promise<FormSectionRow[]> {
  return tx
    .select()
    .from(formSections)
    .where(eq(formSections.formDefinitionId, formDefinitionId))
    .orderBy(asc(formSections.position), asc(formSections.key));
}

/** Tree replacement deletes the version's sections inside the caller's one
 * transaction; form_fields cascade with their sections. */
export async function deleteFormSectionsForDefinition(
  tx: BusinessTx,
  formDefinitionId: string,
): Promise<void> {
  await tx
    .delete(formSections)
    .where(eq(formSections.formDefinitionId, formDefinitionId));
}

export interface InsertFormFieldInput {
  id?: string | undefined;
  formSectionId: string;
  key: string;
  position: number;
  bindingKind: "builtin" | "custom";
  bindingRef: string;
  customFieldDefinitionId?: string | null | undefined;
  overrides?: unknown;
  schemaVersion: number;
  createdBy?: string | null | undefined;
}

export async function insertFormField(
  tx: BusinessTx,
  tenantId: string,
  input: InsertFormFieldInput,
): Promise<FormFieldRow> {
  return insertReturning(
    await tx
      .insert(formFields)
      .values({ tenantId, ...input })
      .returning(),
    "form_fields",
  );
}

export async function updateFormFieldSchemaVersion(
  tx: BusinessTx,
  id: string,
  schemaVersion: number,
  actorId?: string,
): Promise<void> {
  await tx
    .update(formFields)
    .set({
      rowversion: sql`${formFields.rowversion} + 1`,
      schemaVersion,
      ...(actorId === undefined ? {} : { updatedBy: actorId }),
      updatedAt: new Date(),
    })
    .where(
      and(eq(formFields.id, id), ne(formFields.schemaVersion, schemaVersion)),
    );
}

export async function listFormFieldsBySectionIds(
  tx: BusinessTx,
  formSectionIds: readonly string[],
): Promise<FormFieldRow[]> {
  if (formSectionIds.length === 0) return [];
  return tx
    .select()
    .from(formFields)
    .where(inArray(formFields.formSectionId, [...formSectionIds]))
    .orderBy(asc(formFields.position), asc(formFields.key));
}

export async function insertMenuDefinition(
  tx: BusinessTx,
  tenantId: string,
  input: InsertMenuDefinitionInput,
): Promise<MenuDefinitionRow> {
  return insertReturning(
    await tx
      .insert(menuDefinitions)
      .values({ tenantId, ...input })
      .returning(),
    "menu_definitions",
  );
}

export async function findPublishedMenuDefinition(
  tx: BusinessTx,
): Promise<MenuDefinitionRow | undefined> {
  const rows = await tx
    .select()
    .from(menuDefinitions)
    .where(eq(menuDefinitions.status, "published"))
    .limit(1);
  return rows[0];
}

export interface InsertMenuItemInput {
  id?: string | undefined;
  menuDefinitionId: string;
  key: string;
  label: string;
  icon?: string | null | undefined;
  position: number;
  parentItemId?: string | null | undefined;
  routeId?: string | null | undefined;
  badge?: unknown;
  requiredPermission?: string | null | undefined;
  requiredModule?: string | null | undefined;
  schemaVersion: number;
  createdBy?: string | null | undefined;
}

export async function insertMenuItem(
  tx: BusinessTx,
  tenantId: string,
  input: InsertMenuItemInput,
): Promise<MenuItemRow> {
  return insertReturning(
    await tx
      .insert(menuItems)
      .values({ tenantId, ...input })
      .returning(),
    "menu_items",
  );
}

export async function updateMenuItemSchemaVersion(
  tx: BusinessTx,
  id: string,
  schemaVersion: number,
  actorId?: string,
): Promise<void> {
  await tx
    .update(menuItems)
    .set({
      rowversion: sql`${menuItems.rowversion} + 1`,
      schemaVersion,
      ...(actorId === undefined ? {} : { updatedBy: actorId }),
      updatedAt: new Date(),
    })
    .where(
      and(eq(menuItems.id, id), ne(menuItems.schemaVersion, schemaVersion)),
    );
}

export async function listMenuItems(
  tx: BusinessTx,
  menuDefinitionId: string,
): Promise<MenuItemRow[]> {
  return tx
    .select()
    .from(menuItems)
    .where(eq(menuItems.menuDefinitionId, menuDefinitionId))
    .orderBy(asc(menuItems.position), asc(menuItems.key));
}

export async function insertDashboardDefinition(
  tx: BusinessTx,
  tenantId: string,
  input: InsertCompositeDefinitionInput,
): Promise<DashboardDefinitionRow> {
  return insertReturning(
    await tx
      .insert(dashboardDefinitions)
      .values({ tenantId, ...input })
      .returning(),
    "dashboard_definitions",
  );
}

export async function findPublishedDashboardDefinition(
  tx: BusinessTx,
  key: string,
): Promise<DashboardDefinitionRow | undefined> {
  const rows = await tx
    .select()
    .from(dashboardDefinitions)
    .where(
      and(
        eq(dashboardDefinitions.key, key),
        eq(dashboardDefinitions.status, "published"),
      ),
    )
    .limit(1);
  return rows[0];
}

export interface InsertDashboardWidgetInput {
  id?: string | undefined;
  dashboardDefinitionId: string;
  key: string;
  componentId: string;
  position: unknown;
  title?: string | null | undefined;
  dataConfig?: unknown;
  requiredPermission?: string | null | undefined;
  requiredModule?: string | null | undefined;
  schemaVersion: number;
  createdBy?: string | null | undefined;
}

export async function insertDashboardWidget(
  tx: BusinessTx,
  tenantId: string,
  input: InsertDashboardWidgetInput,
): Promise<DashboardWidgetRow> {
  return insertReturning(
    await tx
      .insert(dashboardWidgets)
      .values({ tenantId, ...input })
      .returning(),
    "dashboard_widgets",
  );
}

export async function updateDashboardWidgetSchemaVersion(
  tx: BusinessTx,
  id: string,
  schemaVersion: number,
  actorId?: string,
): Promise<void> {
  await tx
    .update(dashboardWidgets)
    .set({
      rowversion: sql`${dashboardWidgets.rowversion} + 1`,
      schemaVersion,
      ...(actorId === undefined ? {} : { updatedBy: actorId }),
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(dashboardWidgets.id, id),
        ne(dashboardWidgets.schemaVersion, schemaVersion),
      ),
    );
}

export async function listDashboardWidgets(
  tx: BusinessTx,
  dashboardDefinitionId: string,
): Promise<DashboardWidgetRow[]> {
  return tx
    .select()
    .from(dashboardWidgets)
    .where(eq(dashboardWidgets.dashboardDefinitionId, dashboardDefinitionId))
    .orderBy(asc(dashboardWidgets.key));
}

export interface InsertThemeDefinitionInput extends InsertCompositeDefinitionInput {
  scheme: string;
  modeDefault: "light" | "dark" | "system";
}

export async function insertThemeDefinition(
  tx: BusinessTx,
  tenantId: string,
  input: InsertThemeDefinitionInput,
): Promise<ThemeDefinitionRow> {
  return insertReturning(
    await tx
      .insert(themeDefinitions)
      .values({ tenantId, ...input })
      .returning(),
    "theme_definitions",
  );
}

export async function findPublishedThemeDefinitionByKey(
  tx: BusinessTx,
  key: string,
): Promise<ThemeDefinitionRow | undefined> {
  const rows = await tx
    .select()
    .from(themeDefinitions)
    .where(
      and(
        eq(themeDefinitions.key, key),
        eq(themeDefinitions.status, "published"),
      ),
    )
    .limit(1);
  return rows[0];
}

export interface InsertThemeTokenInput {
  id?: string | undefined;
  themeDefinitionId: string;
  token: string;
  value: string;
  schemaVersion: number;
  createdBy?: string | null | undefined;
}

export async function insertThemeToken(
  tx: BusinessTx,
  tenantId: string,
  input: InsertThemeTokenInput,
): Promise<ThemeTokenRow> {
  return insertReturning(
    await tx
      .insert(themeTokens)
      .values({ tenantId, ...input })
      .returning(),
    "theme_tokens",
  );
}

export async function updateThemeTokenSchemaVersion(
  tx: BusinessTx,
  id: string,
  schemaVersion: number,
  actorId?: string,
): Promise<void> {
  await tx
    .update(themeTokens)
    .set({
      rowversion: sql`${themeTokens.rowversion} + 1`,
      schemaVersion,
      ...(actorId === undefined ? {} : { updatedBy: actorId }),
      updatedAt: new Date(),
    })
    .where(
      and(eq(themeTokens.id, id), ne(themeTokens.schemaVersion, schemaVersion)),
    );
}

export async function listThemeTokens(
  tx: BusinessTx,
  themeDefinitionId: string,
): Promise<ThemeTokenRow[]> {
  return tx
    .select()
    .from(themeTokens)
    .where(eq(themeTokens.themeDefinitionId, themeDefinitionId))
    .orderBy(asc(themeTokens.token));
}

export type StudioImportOperationRow =
  typeof studioImportOperations.$inferSelect;

/** Export reads — published rows only; RLS supplies the tenant boundary. */
export async function listPublishedFormDefinitions(
  tx: BusinessTx,
): Promise<FormDefinitionRow[]> {
  return tx
    .select()
    .from(formDefinitions)
    .where(eq(formDefinitions.status, "published"))
    .orderBy(asc(formDefinitions.key), asc(formDefinitions.version));
}

export async function listPublishedMenuDefinitions(
  tx: BusinessTx,
): Promise<MenuDefinitionRow[]> {
  return tx
    .select()
    .from(menuDefinitions)
    .where(eq(menuDefinitions.status, "published"))
    .orderBy(asc(menuDefinitions.key), asc(menuDefinitions.version));
}

export async function listPublishedDashboardDefinitions(
  tx: BusinessTx,
): Promise<DashboardDefinitionRow[]> {
  return tx
    .select()
    .from(dashboardDefinitions)
    .where(eq(dashboardDefinitions.status, "published"))
    .orderBy(asc(dashboardDefinitions.key), asc(dashboardDefinitions.version));
}

export async function listPublishedThemeDefinitions(
  tx: BusinessTx,
): Promise<ThemeDefinitionRow[]> {
  return tx
    .select()
    .from(themeDefinitions)
    .where(eq(themeDefinitions.status, "published"))
    .orderBy(asc(themeDefinitions.key), asc(themeDefinitions.version));
}

export async function listMenuDefinitionsByKey(
  tx: BusinessTx,
  key: string,
  forUpdate = false,
): Promise<MenuDefinitionRow[]> {
  const q = tx
    .select()
    .from(menuDefinitions)
    .where(eq(menuDefinitions.key, key))
    .orderBy(asc(menuDefinitions.isWorkspace), asc(menuDefinitions.version));
  return forUpdate ? q.for("update") : q;
}

export async function listDashboardDefinitionsByKey(
  tx: BusinessTx,
  key: string,
  forUpdate = false,
): Promise<DashboardDefinitionRow[]> {
  const q = tx
    .select()
    .from(dashboardDefinitions)
    .where(eq(dashboardDefinitions.key, key))
    .orderBy(asc(dashboardDefinitions.version));
  return forUpdate ? q.for("update") : q;
}

export async function listThemeDefinitionsByKey(
  tx: BusinessTx,
  key: string,
  forUpdate = false,
): Promise<ThemeDefinitionRow[]> {
  const q = tx
    .select()
    .from(themeDefinitions)
    .where(eq(themeDefinitions.key, key))
    .orderBy(asc(themeDefinitions.version));
  return forUpdate ? q.for("update") : q;
}

export async function deleteMenuDefinition(
  tx: BusinessTx,
  id: string,
): Promise<void> {
  await tx.delete(menuDefinitions).where(eq(menuDefinitions.id, id));
}

export async function deleteDashboardDefinition(
  tx: BusinessTx,
  id: string,
): Promise<void> {
  await tx.delete(dashboardDefinitions).where(eq(dashboardDefinitions.id, id));
}

export async function deleteThemeDefinition(
  tx: BusinessTx,
  id: string,
): Promise<void> {
  await tx.delete(themeDefinitions).where(eq(themeDefinitions.id, id));
}

/** In-place draft replacement primitives — import (and T8's write paths)
 *  rewrite a draft's content by replacing its dependent children inside the
 *  same parent row. The parent row itself is never physically deleted outside
 *  the hard-delete gate (spec 03 §10): purged rows are frozen entirely, and
 *  even live drafts are lifecycle entities whose physical removal is
 *  hard-delete-class. */
export async function deleteMenuItemsForDefinition(
  tx: BusinessTx,
  menuDefinitionId: string,
): Promise<void> {
  await tx
    .delete(menuItems)
    .where(eq(menuItems.menuDefinitionId, menuDefinitionId));
}

export async function deleteDashboardWidgetsForDefinition(
  tx: BusinessTx,
  dashboardDefinitionId: string,
): Promise<void> {
  await tx
    .delete(dashboardWidgets)
    .where(eq(dashboardWidgets.dashboardDefinitionId, dashboardDefinitionId));
}

export async function deleteThemeTokensForDefinition(
  tx: BusinessTx,
  themeDefinitionId: string,
): Promise<void> {
  await tx
    .delete(themeTokens)
    .where(eq(themeTokens.themeDefinitionId, themeDefinitionId));
}

export interface UpdateCompositeDefinitionPatch {
  status?: "draft" | "published" | "superseded" | "suspended" | undefined;
  name?: string | null | undefined;
  version?: number | undefined;
  schemaVersion?: number | undefined;
  publishedAt?: Date | null | undefined;
  publishedBy?: string | null | undefined;
  deletedAt?: Date | null | undefined;
  purgedAt?: Date | null | undefined;
  deletedBy?: string | null | undefined;
  updatedBy?: string | null | undefined;
}

export type MenuDefinitionStatus =
  "draft" | "published" | "superseded" | "suspended";

/** The preconditioned form's guard — `02` §10.1's `expectedRowversion`
 *  plus the existing lifecycle-status guard. */
export interface MenuDefinitionUpdateGuard extends RowversionPrecondition {
  expectedStatus?: MenuDefinitionStatus | undefined;
}

/**
 * §10.1 reference implementation of the precondition pattern.
 *
 * - Legacy form (`expectedStatus?` positional): unchanged — returns the
 *   updated row or `undefined`; existing callers keep working.
 * - Preconditioned form (a {@link MenuDefinitionUpdateGuard} object):
 *   `expectedRowversion`, when present, joins the WHERE as
 *   `rowversion = expected`, and the call settles into
 *   `updated | notFound | conflict` — never a silent zero-rows.
 */
export function updateMenuDefinition(
  tx: BusinessTx,
  id: string,
  patch: UpdateCompositeDefinitionPatch,
  expectedStatus?: MenuDefinitionStatus | undefined,
): Promise<MenuDefinitionRow | undefined>;
export function updateMenuDefinition(
  tx: BusinessTx,
  id: string,
  patch: UpdateCompositeDefinitionPatch,
  guard: MenuDefinitionUpdateGuard,
): Promise<PreconditionedUpdateResult<MenuDefinitionRow>>;
export async function updateMenuDefinition(
  tx: BusinessTx,
  id: string,
  patch: UpdateCompositeDefinitionPatch,
  guard?: MenuDefinitionStatus | MenuDefinitionUpdateGuard | undefined,
): Promise<
  MenuDefinitionRow | undefined | PreconditionedUpdateResult<MenuDefinitionRow>
> {
  const preconditioned = typeof guard === "object";
  const { expectedStatus, expectedRowversion }: MenuDefinitionUpdateGuard =
    preconditioned ? guard : { expectedStatus: guard };
  const rows = await tx
    .update(menuDefinitions)
    .set({
      ...patch,
      rowversion: sql`${menuDefinitions.rowversion} + 1`,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(menuDefinitions.id, id),
        ...(expectedStatus === undefined
          ? []
          : [eq(menuDefinitions.status, expectedStatus)]),
        ...rowversionPredicate(menuDefinitions.rowversion, expectedRowversion),
      ),
    )
    .returning();
  if (!preconditioned) return rows[0];
  return settlePreconditionedUpdate(rows, () => findMenuDefinitionById(tx, id));
}

export async function updateDashboardDefinition(
  tx: BusinessTx,
  id: string,
  patch: UpdateCompositeDefinitionPatch,
  expectedStatus?: "draft" | "published" | "superseded" | undefined,
): Promise<DashboardDefinitionRow | undefined> {
  const rows = await tx
    .update(dashboardDefinitions)
    .set({
      ...patch,
      rowversion: sql`${dashboardDefinitions.rowversion} + 1`,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(dashboardDefinitions.id, id),
        ...(expectedStatus === undefined
          ? []
          : [eq(dashboardDefinitions.status, expectedStatus)]),
      ),
    )
    .returning();
  return rows[0];
}

export async function updateThemeDefinition(
  tx: BusinessTx,
  id: string,
  patch: UpdateCompositeDefinitionPatch & {
    scheme?: string | undefined;
    modeDefault?: string | undefined;
  },
  expectedStatus?: "draft" | "published" | "superseded" | undefined,
): Promise<ThemeDefinitionRow | undefined> {
  const rows = await tx
    .update(themeDefinitions)
    .set({
      ...patch,
      rowversion: sql`${themeDefinitions.rowversion} + 1`,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(themeDefinitions.id, id),
        ...(expectedStatus === undefined
          ? []
          : [eq(themeDefinitions.status, expectedStatus)]),
      ),
    )
    .returning();
  return rows[0];
}

/** Transaction-scoped advisory locks for the import replacement/mint paths.
 *  Names are sorted by the caller so competing multi-def imports acquire in
 *  one deterministic order. */
export async function lockStudioImportNames(
  tx: BusinessTx,
  tenantId: string,
  names: readonly string[],
): Promise<void> {
  for (const name of [...new Set(names)].sort()) {
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtextextended(${tenantId + "|" + name}, 0))`,
    );
  }
}

export async function findStudioImportOperation(
  tx: BusinessTx,
  idempotencyKey: string,
): Promise<StudioImportOperationRow | undefined> {
  const rows = await tx
    .select()
    .from(studioImportOperations)
    .where(eq(studioImportOperations.idempotencyKey, idempotencyKey))
    .limit(1);
  return rows[0];
}

export interface InsertStudioImportOperationInput {
  idempotencyKey: string;
  idempotencyFingerprint: string;
  result: unknown;
  createdBy?: string | null | undefined;
}

export async function insertStudioImportOperation(
  tx: BusinessTx,
  tenantId: string,
  input: InsertStudioImportOperationInput,
): Promise<StudioImportOperationRow> {
  return insertReturning(
    await tx
      .insert(studioImportOperations)
      .values({ tenantId, ...input })
      .returning(),
    "studio_import_operations",
  );
}

/** Test-fixture teardown. `studio_import_operations` is deliberately NOT
 *  purged here: import idempotency receipts are append-only by grant posture
 *  (SELECT,INSERT — `app_runtime` holds no DELETE, mirroring the audit
 *  chain), so teardown could not delete them without breaking the very
 *  invariant it exercises. Tenant-scoped deletion of receipts is the
 *  erasure engine's job (registered in the erasure manifest), and specs
 *  avoid cross-run interference by randomizing idempotency keys. */

export async function findMenuDefinitionById(
  tx: BusinessTx,
  id: string,
  forUpdate = false,
): Promise<MenuDefinitionRow | undefined> {
  const q = tx
    .select()
    .from(menuDefinitions)
    .where(eq(menuDefinitions.id, id))
    .limit(1)
    .$dynamic();
  const rows = await (forUpdate ? q.for("update") : q);
  return rows[0];
}

export async function findMenuDefinitionByIdempotencyKey(
  tx: BusinessTx,
  key: string,
): Promise<MenuDefinitionRow | undefined> {
  const rows = await tx
    .select()
    .from(menuDefinitions)
    .where(eq(menuDefinitions.idempotencyKey, key))
    .limit(1);
  return rows[0];
}

export async function findDraftMenuDefinition(
  tx: BusinessTx,
  key: string,
): Promise<MenuDefinitionRow | undefined> {
  const rows = await tx
    .select()
    .from(menuDefinitions)
    .where(
      and(
        eq(menuDefinitions.key, key),
        eq(menuDefinitions.status, "draft"),
        /* Live only — see findDraftFormDefinition. */
        isNull(menuDefinitions.deletedAt),
        isNull(menuDefinitions.purgedAt),
      ),
    )
    .limit(1);
  return rows[0];
}

export async function listMenuDefinitions(
  tx: BusinessTx,
): Promise<MenuDefinitionRow[]> {
  return tx
    .select()
    .from(menuDefinitions)
    .orderBy(asc(menuDefinitions.key), asc(menuDefinitions.version));
}

/** Canonical-model menus suspend the incumbent by status flip ONLY —
 *  content, version, and published audit stamps stay untouched so a later
 *  republish is the lightweight rollback (config-engine §7.1). */
export async function suspendPublishedMenuDefinitions(
  tx: BusinessTx,
  exceptId: string,
  actorId?: string,
): Promise<MenuDefinitionRow[]> {
  return tx
    .update(menuDefinitions)
    .set({
      rowversion: sql`${menuDefinitions.rowversion} + 1`,
      status: "suspended",
      ...(actorId === undefined ? {} : { updatedBy: actorId }),
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(menuDefinitions.status, "published"),
        eq(menuDefinitions.isWorkspace, false),
        ne(menuDefinitions.id, exceptId),
      ),
    )
    .returning();
}

export async function findDashboardDefinitionById(
  tx: BusinessTx,
  id: string,
  forUpdate = false,
): Promise<DashboardDefinitionRow | undefined> {
  const q = tx
    .select()
    .from(dashboardDefinitions)
    .where(eq(dashboardDefinitions.id, id))
    .limit(1)
    .$dynamic();
  const rows = await (forUpdate ? q.for("update") : q);
  return rows[0];
}

export async function findDashboardDefinitionByIdempotencyKey(
  tx: BusinessTx,
  key: string,
): Promise<DashboardDefinitionRow | undefined> {
  const rows = await tx
    .select()
    .from(dashboardDefinitions)
    .where(eq(dashboardDefinitions.idempotencyKey, key))
    .limit(1);
  return rows[0];
}

export async function findDraftDashboardDefinition(
  tx: BusinessTx,
  key: string,
): Promise<DashboardDefinitionRow | undefined> {
  const rows = await tx
    .select()
    .from(dashboardDefinitions)
    .where(
      and(
        eq(dashboardDefinitions.key, key),
        eq(dashboardDefinitions.status, "draft"),
        /* Live only — see findDraftFormDefinition. */
        isNull(dashboardDefinitions.deletedAt),
        isNull(dashboardDefinitions.purgedAt),
      ),
    )
    .limit(1);
  return rows[0];
}

export async function listDashboardDefinitions(
  tx: BusinessTx,
): Promise<DashboardDefinitionRow[]> {
  return tx
    .select()
    .from(dashboardDefinitions)
    .orderBy(asc(dashboardDefinitions.key), asc(dashboardDefinitions.version));
}

export async function supersedePublishedDashboardDefinitions(
  tx: BusinessTx,
  key: string,
  exceptId: string,
  actorId?: string,
): Promise<DashboardDefinitionRow[]> {
  return tx
    .update(dashboardDefinitions)
    .set({
      rowversion: sql`${dashboardDefinitions.rowversion} + 1`,
      status: "superseded",
      publishedAt: null,
      publishedBy: null,
      ...(actorId === undefined ? {} : { updatedBy: actorId }),
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(dashboardDefinitions.key, key),
        eq(dashboardDefinitions.status, "published"),
        ne(dashboardDefinitions.id, exceptId),
      ),
    )
    .returning();
}

export async function findThemeDefinitionById(
  tx: BusinessTx,
  id: string,
  forUpdate = false,
): Promise<ThemeDefinitionRow | undefined> {
  const q = tx
    .select()
    .from(themeDefinitions)
    .where(eq(themeDefinitions.id, id))
    .limit(1)
    .$dynamic();
  const rows = await (forUpdate ? q.for("update") : q);
  return rows[0];
}

export async function findThemeDefinitionByIdempotencyKey(
  tx: BusinessTx,
  key: string,
): Promise<ThemeDefinitionRow | undefined> {
  const rows = await tx
    .select()
    .from(themeDefinitions)
    .where(eq(themeDefinitions.idempotencyKey, key))
    .limit(1);
  return rows[0];
}

export async function findDraftThemeDefinition(
  tx: BusinessTx,
  key: string,
): Promise<ThemeDefinitionRow | undefined> {
  const rows = await tx
    .select()
    .from(themeDefinitions)
    .where(
      and(
        eq(themeDefinitions.key, key),
        eq(themeDefinitions.status, "draft"),
        /* Live only — see findDraftFormDefinition. */
        isNull(themeDefinitions.deletedAt),
        isNull(themeDefinitions.purgedAt),
      ),
    )
    .limit(1);
  return rows[0];
}

export async function listThemeDefinitions(
  tx: BusinessTx,
): Promise<ThemeDefinitionRow[]> {
  return tx
    .select()
    .from(themeDefinitions)
    .orderBy(asc(themeDefinitions.key), asc(themeDefinitions.version));
}

export async function purgeStudioData(tx: BusinessTx): Promise<void> {
  await tx.delete(formFields);
  await tx.delete(formSections);
  await tx.delete(menuItems);
  await tx.delete(dashboardWidgets);
  await tx.delete(themeTokens);
  await tx.delete(formDefinitions);
  await tx.delete(menuDefinitions);
  await tx.delete(dashboardDefinitions);
  await tx.delete(themeDefinitions);
  await tx.delete(customFieldDefinitions);
}

/** P4-T8 composite-builder persistence primitives. The advisory lock is
 * kind-namespaced per endpoint family; the partial idempotency unique on
 * each table remains the race backstop. */
export async function lockCompositeDefinitionCreate(
  tx: BusinessTx,
  tenantId: string,
  kind: "menu" | "dashboard" | "theme",
  key: string,
  idempotencyKey: string | undefined,
): Promise<void> {
  const names = [
    `${kind}:${key}`,
    ...(idempotencyKey === undefined ? [] : [`${kind}:idem:${idempotencyKey}`]),
  ].sort();
  for (const name of names) {
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtextextended(${tenantId + "|" + name}, 0))`,
    );
  }
}

/** Theme publish supersedes only earlier published rows of the SAME logical
 * key; differently named themes are the tenant library and are untouched. */
export async function supersedePublishedThemeDefinitions(
  tx: BusinessTx,
  key: string,
  exceptId: string,
  actorId?: string,
): Promise<ThemeDefinitionRow[]> {
  return tx
    .update(themeDefinitions)
    .set({
      rowversion: sql`${themeDefinitions.rowversion} + 1`,
      status: "superseded",
      publishedAt: null,
      publishedBy: null,
      ...(actorId === undefined ? {} : { updatedBy: actorId }),
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(themeDefinitions.key, key),
        eq(themeDefinitions.status, "published"),
        ne(themeDefinitions.id, exceptId),
      ),
    )
    .returning();
}

/** Published theme logo anchors on a FileObject. Document hard delete must
 * treat these as inbound references: deleting the bytes would otherwise leave
 * a live published theme pointing at a missing logo. */
export async function countPublishedThemeLogoReferences(
  tx: BusinessTx,
  fileObjectId: string,
): Promise<number> {
  const rows = await tx
    .select({ count: sql<number>`count(*)::int` })
    .from(themeTokens)
    .innerJoin(
      themeDefinitions,
      and(
        eq(themeTokens.tenantId, themeDefinitions.tenantId),
        eq(themeTokens.themeDefinitionId, themeDefinitions.id),
      ),
    )
    .where(
      and(
        eq(themeTokens.token, "logoFileObjectId"),
        eq(
          sql<string>`lower(${themeTokens.value})`,
          fileObjectId.toLowerCase(),
        ),
        eq(themeDefinitions.status, "published"),
      ),
    );
  return rows[0]?.count ?? 0;
}
