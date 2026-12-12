import { Inject, Injectable } from "@nestjs/common";

import {
  findActiveEmployment,
  countEmployeesWithCustomFieldKey,
  countFormFieldBindingsForCustomField,
  countPublishedThemeLogoReferences,
  deleteCustomFieldDefinition,
  deleteFormDefinition,
  deleteDashboardWidgetsForDefinition,
  deleteFormSectionsForDefinition,
  deleteMenuItemsForDefinition,
  deleteThemeTokensForDefinition,
  upsertTenantSetting,
  lockStudioImportNames,
  listThemeDefinitionsByKey,
  listPublishedThemeDefinitions,
  listPublishedMenuDefinitions,
  listPublishedFormDefinitions,
  listPublishedDashboardDefinitions,
  listPermissionKeys,
  listMenuDefinitionsByKey,
  listDashboardDefinitionsByKey,
  insertStudioImportOperation,
  findStudioImportOperation,
  deleteThemeDefinition,
  deleteMenuDefinition,
  deleteDashboardDefinition,
  findCustomFieldDefinitionById,
  findCustomFieldDefinitionByIdempotencyKey,
  findCustomFieldDefinitionByKey,
  findDepartmentById,
  findDraftFormDefinition,
  findEmployeeById,
  findEmployeeTimezone,
  findFileObjectById,
  findUserById,
  findFormDefinitionById,
  findFormDefinitionByIdempotencyKey,
  findLocationById,
  findPublishedDashboardDefinition,
  listThemeDefinitions,
  findDraftThemeDefinition,
  findThemeDefinitionByIdempotencyKey,
  findThemeDefinitionById,
  supersedePublishedDashboardDefinitions,
  supersedePublishedThemeDefinitions,
  listDashboardDefinitions,
  findDraftDashboardDefinition,
  findDashboardDefinitionByIdempotencyKey,
  findDashboardDefinitionById,
  suspendPublishedMenuDefinitions,
  listMenuDefinitions,
  findDraftMenuDefinition,
  findMenuDefinitionByIdempotencyKey,
  findMenuDefinitionById,
  lockCompositeDefinitionCreate,
  findPublishedFormDefinition,
  findPublishedMenuDefinition,
  findPublishedThemeDefinitionByKey,
  getTenantSetting,
  insertCustomFieldDefinition,
  lockCustomFieldCreate,
  lockFormCreate,
  insertDashboardDefinition,
  insertDashboardWidget,
  insertFormDefinition,
  insertFormField,
  insertFormSection,
  insertMenuDefinition,
  insertMenuItem,
  insertThemeDefinition,
  insertThemeToken,
  listCustomFieldDefinitions,
  listCustomFieldDefinitionsByKeys,
  listAddressesByEmployee,
  listDashboardWidgets,
  listFormDefinitions,
  listFormDefinitionsByKey,
  listFormFieldsBySectionIds,
  listFormSections,
  listMenuItems,
  listThemeTokens,
  purgeStudioData,
  supersedePublishedFormDefinitions,
  updateCustomFieldDefinition,
  updateDashboardWidgetSchemaVersion,
  updateFormFieldSchemaVersion,
  updateFormSectionSchemaVersion,
  updateMenuItemSchemaVersion,
  updateThemeTokenSchemaVersion,
  updateDashboardDefinition,
  updateMenuDefinition,
  updateThemeDefinition,
  updateFormDefinition,
  type BusinessTx,
  type InsertCustomFieldDefinitionInput,
  type InsertCompositeDefinitionInput,
  type InsertMenuDefinitionInput,
  type InsertDashboardWidgetInput,
  type InsertFormDefinitionInput,
  type InsertStudioImportOperationInput,
  type InsertFormFieldInput,
  type InsertFormSectionInput,
  type InsertMenuItemInput,
  type InsertThemeDefinitionInput,
  type InsertThemeTokenInput,
  type MenuDefinitionRow,
  type MenuDefinitionStatus,
  type MenuDefinitionUpdateGuard,
  type PreconditionedUpdateResult,
  type UpdateCompositeDefinitionPatch,
  type UpdateCustomFieldDefinitionPatch,
  type UpdateFormDefinitionPatch,
} from "@myofficehrm/db-business";

import { TENANT_EXECUTOR, type TenantExecutor } from "../db/tenant-executor.js";
import { TenantContext } from "../tenancy/tenant-context.js";

/** Persistence seam for `shared/studio/` — the same tx-parameterized shape as
 *  the workflow repository. No raw pool and no non-tenant path exists here:
 *  every def/host read or fixture write rides the tenant-scoped executor. */
@Injectable()
export class StudioRepository {
  constructor(
    @Inject(TENANT_EXECUTOR) private readonly executor: TenantExecutor,
    @Inject(TenantContext) private readonly context: TenantContext,
  ) {}

  private tenantId(): string {
    return this.context.require().tenantId;
  }

  withTx<T>(fn: (tx: BusinessTx) => Promise<T>): Promise<T> {
    return this.executor.withTenant(this.tenantId(), fn);
  }

  findPublishedFormDefinition(tx: BusinessTx, key: string) {
    return findPublishedFormDefinition(tx, key);
  }
  listFormSections(tx: BusinessTx, formDefinitionId: string) {
    return listFormSections(tx, formDefinitionId);
  }
  listFormFieldsBySectionIds(tx: BusinessTx, ids: readonly string[]) {
    return listFormFieldsBySectionIds(tx, ids);
  }
  listCustomFieldDefinitionsByKeys(
    tx: BusinessTx,
    target: string,
    keys: readonly string[],
    forUpdate = false,
  ) {
    return listCustomFieldDefinitionsByKeys(tx, target, keys, forUpdate);
  }
  findCustomFieldDefinitionByKey(tx: BusinessTx, target: string, key: string) {
    return findCustomFieldDefinitionByKey(tx, target, key);
  }

  findCustomFieldDefinitionById(tx: BusinessTx, id: string, forUpdate = false) {
    return findCustomFieldDefinitionById(tx, id, forUpdate);
  }
  lockCustomFieldCreate(
    tx: BusinessTx,
    target: string,
    key: string,
    idempotencyKey: string | undefined,
  ) {
    return lockCustomFieldCreate(
      tx,
      this.tenantId(),
      target,
      key,
      idempotencyKey,
    );
  }

  findCustomFieldDefinitionByIdempotencyKey(tx: BusinessTx, key: string) {
    return findCustomFieldDefinitionByIdempotencyKey(tx, key);
  }
  listCustomFieldDefinitions(tx: BusinessTx) {
    return listCustomFieldDefinitions(tx);
  }
  deleteCustomFieldDefinition(tx: BusinessTx, id: string) {
    return deleteCustomFieldDefinition(tx, id);
  }
  countFormFieldBindingsForCustomField(tx: BusinessTx, id: string) {
    return countFormFieldBindingsForCustomField(tx, id);
  }
  countEmployeesWithCustomFieldKey(tx: BusinessTx, key: string) {
    return countEmployeesWithCustomFieldKey(tx, key);
  }

  findPublishedMenuDefinition(tx: BusinessTx) {
    return findPublishedMenuDefinition(tx);
  }
  listMenuItems(tx: BusinessTx, menuDefinitionId: string) {
    return listMenuItems(tx, menuDefinitionId);
  }
  findPublishedDashboardDefinition(tx: BusinessTx, key: string) {
    return findPublishedDashboardDefinition(tx, key);
  }
  listDashboardWidgets(tx: BusinessTx, dashboardDefinitionId: string) {
    return listDashboardWidgets(tx, dashboardDefinitionId);
  }
  findPublishedThemeDefinitionByKey(tx: BusinessTx, key: string) {
    return findPublishedThemeDefinitionByKey(tx, key);
  }
  listThemeTokens(tx: BusinessTx, themeDefinitionId: string) {
    return listThemeTokens(tx, themeDefinitionId);
  }
  countPublishedThemeLogoReferences(tx: BusinessTx, fileObjectId: string) {
    return countPublishedThemeLogoReferences(tx, fileObjectId);
  }
  getTenantSetting(tx: BusinessTx, key: string) {
    return getTenantSetting(tx, key);
  }

  findEmployeeById(tx: BusinessTx, id: string, forUpdate = false) {
    return findEmployeeById(tx, id, forUpdate);
  }
  findActiveEmployment(tx: BusinessTx, employeeId: string) {
    return findActiveEmployment(tx, employeeId);
  }
  listAddressesByEmployee(tx: BusinessTx, employeeId: string) {
    return listAddressesByEmployee(tx, employeeId);
  }
  findEmployeeTimezone(tx: BusinessTx, employeeId: string) {
    return findEmployeeTimezone(tx, employeeId);
  }
  findDepartmentById(tx: BusinessTx, id: string) {
    return findDepartmentById(tx, id);
  }
  findLocationById(tx: BusinessTx, id: string) {
    return findLocationById(tx, id);
  }
  findFileObjectById(tx: BusinessTx, id: string, forUpdate = false) {
    return findFileObjectById(tx, id, forUpdate);
  }
  findUserById(tx: BusinessTx, id: string) {
    return findUserById(tx, id);
  }

  insertCustomFieldDefinition(
    tx: BusinessTx,
    input: InsertCustomFieldDefinitionInput,
  ) {
    return insertCustomFieldDefinition(tx, this.tenantId(), input);
  }
  updateCustomFieldDefinition(
    tx: BusinessTx,
    id: string,
    patch: UpdateCustomFieldDefinitionPatch,
  ) {
    return updateCustomFieldDefinition(tx, id, patch);
  }
  insertFormDefinition(tx: BusinessTx, input: InsertFormDefinitionInput) {
    return insertFormDefinition(tx, this.tenantId(), input);
  }
  findFormDefinitionById(tx: BusinessTx, id: string, forUpdate = false) {
    return findFormDefinitionById(tx, id, forUpdate);
  }
  findFormDefinitionByIdempotencyKey(tx: BusinessTx, key: string) {
    return findFormDefinitionByIdempotencyKey(tx, key);
  }
  findDraftFormDefinition(tx: BusinessTx, key: string) {
    return findDraftFormDefinition(tx, key);
  }
  listFormDefinitions(tx: BusinessTx) {
    return listFormDefinitions(tx);
  }
  listFormDefinitionsByKey(tx: BusinessTx, key: string, forUpdate = false) {
    return listFormDefinitionsByKey(tx, key, forUpdate);
  }
  lockFormCreate(
    tx: BusinessTx,
    key: string,
    idempotencyKey: string | undefined,
  ) {
    return lockFormCreate(tx, this.tenantId(), key, idempotencyKey);
  }
  updateFormDefinition(
    tx: BusinessTx,
    id: string,
    patch: UpdateFormDefinitionPatch,
    expectedStatus?: "draft" | "published" | "superseded" | undefined,
  ) {
    return updateFormDefinition(tx, id, patch, expectedStatus);
  }
  supersedePublishedFormDefinitions(
    tx: BusinessTx,
    key: string,
    exceptId: string,
    actorId?: string,
  ) {
    return supersedePublishedFormDefinitions(tx, key, exceptId, actorId);
  }
  deleteFormDefinition(tx: BusinessTx, id: string) {
    return deleteFormDefinition(tx, id);
  }
  deleteFormSectionsForDefinition(tx: BusinessTx, formDefinitionId: string) {
    return deleteFormSectionsForDefinition(tx, formDefinitionId);
  }
  insertFormSection(tx: BusinessTx, input: InsertFormSectionInput) {
    return insertFormSection(tx, this.tenantId(), input);
  }
  updateFormSectionSchemaVersion(
    tx: BusinessTx,
    id: string,
    schemaVersion: number,
    actorId?: string,
  ) {
    return updateFormSectionSchemaVersion(tx, id, schemaVersion, actorId);
  }
  insertFormField(tx: BusinessTx, input: InsertFormFieldInput) {
    return insertFormField(tx, this.tenantId(), input);
  }
  updateFormFieldSchemaVersion(
    tx: BusinessTx,
    id: string,
    schemaVersion: number,
    actorId?: string,
  ) {
    return updateFormFieldSchemaVersion(tx, id, schemaVersion, actorId);
  }
  insertMenuDefinition(tx: BusinessTx, input: InsertMenuDefinitionInput) {
    return insertMenuDefinition(tx, this.tenantId(), input);
  }
  insertMenuItem(tx: BusinessTx, input: InsertMenuItemInput) {
    return insertMenuItem(tx, this.tenantId(), input);
  }
  updateMenuItemSchemaVersion(
    tx: BusinessTx,
    id: string,
    schemaVersion: number,
    actorId?: string,
  ) {
    return updateMenuItemSchemaVersion(tx, id, schemaVersion, actorId);
  }
  insertDashboardDefinition(
    tx: BusinessTx,
    input: InsertCompositeDefinitionInput,
  ) {
    return insertDashboardDefinition(tx, this.tenantId(), input);
  }
  insertDashboardWidget(tx: BusinessTx, input: InsertDashboardWidgetInput) {
    return insertDashboardWidget(tx, this.tenantId(), input);
  }
  updateDashboardWidgetSchemaVersion(
    tx: BusinessTx,
    id: string,
    schemaVersion: number,
    actorId?: string,
  ) {
    return updateDashboardWidgetSchemaVersion(tx, id, schemaVersion, actorId);
  }
  insertThemeDefinition(tx: BusinessTx, input: InsertThemeDefinitionInput) {
    return insertThemeDefinition(tx, this.tenantId(), input);
  }
  insertThemeToken(tx: BusinessTx, input: InsertThemeTokenInput) {
    return insertThemeToken(tx, this.tenantId(), input);
  }
  updateThemeTokenSchemaVersion(
    tx: BusinessTx,
    id: string,
    schemaVersion: number,
    actorId?: string,
  ) {
    return updateThemeTokenSchemaVersion(tx, id, schemaVersion, actorId);
  }
  upsertTenantSetting(
    tx: BusinessTx,
    key: string,
    value: unknown,
    actorId?: string | null,
  ) {
    return upsertTenantSetting(tx, this.tenantId(), key, value, actorId);
  }
  listPermissionKeys(tx: BusinessTx) {
    return listPermissionKeys(tx);
  }
  listPublishedFormDefinitions(tx: BusinessTx) {
    return listPublishedFormDefinitions(tx);
  }
  listPublishedMenuDefinitions(tx: BusinessTx) {
    return listPublishedMenuDefinitions(tx);
  }
  listPublishedDashboardDefinitions(tx: BusinessTx) {
    return listPublishedDashboardDefinitions(tx);
  }
  listPublishedThemeDefinitions(tx: BusinessTx) {
    return listPublishedThemeDefinitions(tx);
  }
  listMenuDefinitionsByKey(tx: BusinessTx, key: string, forUpdate = false) {
    return listMenuDefinitionsByKey(tx, key, forUpdate);
  }
  listDashboardDefinitionsByKey(
    tx: BusinessTx,
    key: string,
    forUpdate = false,
  ) {
    return listDashboardDefinitionsByKey(tx, key, forUpdate);
  }
  listThemeDefinitionsByKey(tx: BusinessTx, key: string, forUpdate = false) {
    return listThemeDefinitionsByKey(tx, key, forUpdate);
  }
  deleteMenuDefinition(tx: BusinessTx, id: string) {
    return deleteMenuDefinition(tx, id);
  }
  deleteDashboardDefinition(tx: BusinessTx, id: string) {
    return deleteDashboardDefinition(tx, id);
  }
  deleteThemeDefinition(tx: BusinessTx, id: string) {
    return deleteThemeDefinition(tx, id);
  }
  deleteMenuItemsForDefinition(tx: BusinessTx, menuDefinitionId: string) {
    return deleteMenuItemsForDefinition(tx, menuDefinitionId);
  }
  deleteDashboardWidgetsForDefinition(
    tx: BusinessTx,
    dashboardDefinitionId: string,
  ) {
    return deleteDashboardWidgetsForDefinition(tx, dashboardDefinitionId);
  }
  deleteThemeTokensForDefinition(tx: BusinessTx, themeDefinitionId: string) {
    return deleteThemeTokensForDefinition(tx, themeDefinitionId);
  }

  lockCompositeDefinitionCreate(
    tx: BusinessTx,
    kind: "menu" | "dashboard" | "theme",
    key: string,
    idempotencyKey: string | undefined,
  ) {
    return lockCompositeDefinitionCreate(
      tx,
      this.tenantId(),
      kind,
      key,
      idempotencyKey,
    );
  }
  findMenuDefinitionById(tx: BusinessTx, id: string, forUpdate = false) {
    return findMenuDefinitionById(tx, id, forUpdate);
  }
  findMenuDefinitionByIdempotencyKey(tx: BusinessTx, key: string) {
    return findMenuDefinitionByIdempotencyKey(tx, key);
  }
  findDraftMenuDefinition(tx: BusinessTx, key: string) {
    return findDraftMenuDefinition(tx, key);
  }
  listMenuDefinitions(tx: BusinessTx) {
    return listMenuDefinitions(tx);
  }
  suspendPublishedMenuDefinitions(
    tx: BusinessTx,
    exceptId: string,
    actorId?: string,
  ) {
    return suspendPublishedMenuDefinitions(tx, exceptId, actorId);
  }
  findDashboardDefinitionById(tx: BusinessTx, id: string, forUpdate = false) {
    return findDashboardDefinitionById(tx, id, forUpdate);
  }
  findDashboardDefinitionByIdempotencyKey(tx: BusinessTx, key: string) {
    return findDashboardDefinitionByIdempotencyKey(tx, key);
  }
  findDraftDashboardDefinition(tx: BusinessTx, key: string) {
    return findDraftDashboardDefinition(tx, key);
  }
  listDashboardDefinitions(tx: BusinessTx) {
    return listDashboardDefinitions(tx);
  }
  supersedePublishedDashboardDefinitions(
    tx: BusinessTx,
    key: string,
    exceptId: string,
    actorId?: string,
  ) {
    return supersedePublishedDashboardDefinitions(tx, key, exceptId, actorId);
  }
  supersedePublishedThemeDefinitions(
    tx: BusinessTx,
    key: string,
    exceptId: string,
    actorId?: string,
  ) {
    return supersedePublishedThemeDefinitions(tx, key, exceptId, actorId);
  }
  findThemeDefinitionById(tx: BusinessTx, id: string, forUpdate = false) {
    return findThemeDefinitionById(tx, id, forUpdate);
  }
  findThemeDefinitionByIdempotencyKey(tx: BusinessTx, key: string) {
    return findThemeDefinitionByIdempotencyKey(tx, key);
  }
  findDraftThemeDefinition(tx: BusinessTx, key: string) {
    return findDraftThemeDefinition(tx, key);
  }
  listThemeDefinitions(tx: BusinessTx) {
    return listThemeDefinitions(tx);
  }
  /** `02` §10.1 — the guard-object form is the preconditioned write
   *  (`expectedRowversion`) settling into `updated | notFound |
   *  conflict`; the positional form is the legacy unguarded write. */
  updateMenuDefinition(
    tx: BusinessTx,
    id: string,
    patch: UpdateCompositeDefinitionPatch,
    expectedStatus?: MenuDefinitionStatus | undefined,
  ): Promise<MenuDefinitionRow | undefined>;
  updateMenuDefinition(
    tx: BusinessTx,
    id: string,
    patch: UpdateCompositeDefinitionPatch,
    guard: MenuDefinitionUpdateGuard,
  ): Promise<PreconditionedUpdateResult<MenuDefinitionRow>>;
  updateMenuDefinition(
    tx: BusinessTx,
    id: string,
    patch: UpdateCompositeDefinitionPatch,
    guard?: MenuDefinitionStatus | MenuDefinitionUpdateGuard | undefined,
  ) {
    return typeof guard === "object"
      ? updateMenuDefinition(tx, id, patch, guard)
      : updateMenuDefinition(tx, id, patch, guard);
  }
  updateDashboardDefinition(
    tx: BusinessTx,
    id: string,
    patch: UpdateCompositeDefinitionPatch,
    expectedStatus?: "draft" | "published" | "superseded" | undefined,
  ) {
    return updateDashboardDefinition(tx, id, patch, expectedStatus);
  }
  updateThemeDefinition(
    tx: BusinessTx,
    id: string,
    patch: UpdateCompositeDefinitionPatch & {
      scheme?: string | undefined;
      modeDefault?: string | undefined;
    },
    expectedStatus?: "draft" | "published" | "superseded" | undefined,
  ) {
    return updateThemeDefinition(tx, id, patch, expectedStatus);
  }
  lockStudioImportNames(tx: BusinessTx, names: readonly string[]) {
    return lockStudioImportNames(tx, this.tenantId(), names);
  }
  findStudioImportOperation(tx: BusinessTx, idempotencyKey: string) {
    return findStudioImportOperation(tx, idempotencyKey);
  }
  insertStudioImportOperation(
    tx: BusinessTx,
    input: InsertStudioImportOperationInput,
  ) {
    return insertStudioImportOperation(tx, this.tenantId(), input);
  }
  purgeStudioData(tx: BusinessTx) {
    return purgeStudioData(tx);
  }
}
