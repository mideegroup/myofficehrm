import { Inject, Injectable } from "@nestjs/common";

import {
  findActiveEmployment,
  countEmployeesWithCustomFieldKey,
  countFormFieldBindingsForCustomField,
  deleteCustomFieldDefinition,
  deleteFormDefinition,
  deleteFormSectionsForDefinition,
  findCustomFieldDefinitionById,
  findCustomFieldDefinitionByIdempotencyKey,
  findCustomFieldDefinitionByKey,
  findDepartmentById,
  findDraftFormDefinition,
  findEmployeeById,
  findEmployeeTimezone,
  findFileObjectById,
  findFormDefinitionById,
  findFormDefinitionByIdempotencyKey,
  findLocationById,
  findPublishedDashboardDefinition,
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
  updateFormDefinition,
  type BusinessTx,
  type InsertCustomFieldDefinitionInput,
  type InsertCompositeDefinitionInput,
  type InsertDashboardWidgetInput,
  type InsertFormDefinitionInput,
  type InsertFormFieldInput,
  type InsertFormSectionInput,
  type InsertMenuItemInput,
  type InsertThemeDefinitionInput,
  type InsertThemeTokenInput,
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

  findPublishedMenuDefinition(tx: BusinessTx, key: string) {
    return findPublishedMenuDefinition(tx, key);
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
  findFileObjectById(tx: BusinessTx, id: string) {
    return findFileObjectById(tx, id);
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
  listFormDefinitionsByKey(tx: BusinessTx, key: string) {
    return listFormDefinitionsByKey(tx, key);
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
  ) {
    return supersedePublishedFormDefinitions(tx, key, exceptId);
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
  insertFormField(tx: BusinessTx, input: InsertFormFieldInput) {
    return insertFormField(tx, this.tenantId(), input);
  }
  insertMenuDefinition(tx: BusinessTx, input: InsertCompositeDefinitionInput) {
    return insertMenuDefinition(tx, this.tenantId(), input);
  }
  insertMenuItem(tx: BusinessTx, input: InsertMenuItemInput) {
    return insertMenuItem(tx, this.tenantId(), input);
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
  insertThemeDefinition(tx: BusinessTx, input: InsertThemeDefinitionInput) {
    return insertThemeDefinition(tx, this.tenantId(), input);
  }
  insertThemeToken(tx: BusinessTx, input: InsertThemeTokenInput) {
    return insertThemeToken(tx, this.tenantId(), input);
  }
  purgeStudioData(tx: BusinessTx) {
    return purgeStudioData(tx);
  }
}
