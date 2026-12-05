import { Inject, Injectable } from "@nestjs/common";

import {
  countOpenConsistencyFindings,
  listActiveWithCoverage,
  listClaimingLeaveRequests,
  listConsistencyFindingsPage,
  listDanglingLeaveWorkflowSubjects,
  listDanglingOrgRefs,
  listEmployeeMirrorDrift,
  listEntitlementsWithDanglingPolicy,
  listLeaveMaterializationDrift,
  listLiveWorkSchedules,
  listNonTerminalLeaveRequests,
  listOnLeaveWithoutCoverage,
  listOverdrawnLeaveBalances,
  listPrimaryFlagViolations,
  listWorkflowVersionStatusDrift,
  listWorkflowDefinitionRowsForConsistency,
  listWorkflowGraphRowsForConsistency,
  listWorkflowPinScanRows,
  listPublishedReportDefinitionsForConsistency,
  listReportExecutionsForConsistency,
  listRequestsWithDanglingAttachment,
  listRequestsWithDanglingType,
  listSeparatedWithActiveEmployment,
  listSubmittedLeaveBindingDrift,
  listStuckPendingWebhookDeliveries,
  listWebhookSubscriptions,
  listStudioCustomFieldValues,
  listStudioDefinitionsForConsistency,
  listStudioContentRowsForConsistency,
  listStudioFileObjectStates,
  listStudioSettingsForConsistency,
  listDuplicatePublishedStudioDefinitions,
  listPublishedDashboardTreesForConsistency,
  listPublishedFormTreesForConsistency,
  listPublishedMenuTreesForConsistency,
  resolveConsistencyFindingsNotIn,
  upsertConsistencyFinding,
  type BusinessTx,
  type ConsistencyFindingInput,
  type ConsistencyFindingsListOptions,
  type ConsistencyFindingRow,
} from "@myofficehrm/db-business";

import { TENANT_EXECUTOR, type TenantExecutor } from "../db/tenant-executor.js";
import { TenantContext } from "../tenancy/tenant-context.js";

/**
 * Persistence seam for the `consistency.check` assertion surface
 * (P3-T6 — leave.md §6.4 + employee-core §11, plus the S3 findings
 * store). Same shape as `LeaveRepository` — `hrm/` cannot import
 * `@myofficehrm/db-business`, so the scan queries + the findings
 * journal sit beside the executor while `hrm/consistency/` carries
 * the evaluation/fingerprint policy.
 *
 * Every method is tx-parameterized: the checker's whole scan +
 * journal commit is ONE `withTenant()` transaction — findings and
 * their resolution land atomically (a mid-scan failure rolls back
 * the journal too, never leaves a half-written run).
 */
@Injectable()
export class ConsistencyRepository {
  constructor(
    @Inject(TENANT_EXECUTOR) private readonly executor: TenantExecutor,
    @Inject(TenantContext) private readonly context: TenantContext,
  ) {}

  private tenantId(): string {
    return this.context.require().tenantId;
  }

  /** ONE tenant-scoped transaction — the checker's unit of work. */
  withTx<T>(fn: (tx: BusinessTx) => Promise<T>): Promise<T> {
    return this.executor.withTenant(this.tenantId(), fn);
  }

  // ── Findings journal (the S3 surface) ─────────────────────────────

  upsertFinding(tx: BusinessTx, input: ConsistencyFindingInput) {
    return upsertConsistencyFinding(tx, this.tenantId(), input);
  }

  resolveFindingsNotIn(tx: BusinessTx, keepFingerprints: readonly string[]) {
    return resolveConsistencyFindingsNotIn(tx, keepFingerprints);
  }

  listFindingsPage(
    tx: BusinessTx,
    opts: ConsistencyFindingsListOptions,
  ): Promise<ConsistencyFindingRow[]> {
    return listConsistencyFindingsPage(tx, opts);
  }

  countOpenFindings(tx: BusinessTx) {
    return countOpenConsistencyFindings(tx);
  }

  // ── §6.4 scans ────────────────────────────────────────────────────

  listLeaveMaterializationDrift(
    tx: BusinessTx,
    periodEnds: ReadonlyMap<string, string>,
  ) {
    return listLeaveMaterializationDrift(tx, periodEnds);
  }
  listOverdrawnLeaveBalances(tx: BusinessTx) {
    return listOverdrawnLeaveBalances(tx);
  }
  listEntitlementsWithDanglingPolicy(tx: BusinessTx) {
    return listEntitlementsWithDanglingPolicy(tx);
  }
  listRequestsWithDanglingType(tx: BusinessTx) {
    return listRequestsWithDanglingType(tx);
  }
  listRequestsWithDanglingAttachment(tx: BusinessTx) {
    return listRequestsWithDanglingAttachment(tx);
  }
  listOnLeaveWithoutCoverage(tx: BusinessTx, date: string) {
    return listOnLeaveWithoutCoverage(tx, date);
  }
  listActiveWithCoverage(tx: BusinessTx, date: string) {
    return listActiveWithCoverage(tx, date);
  }
  listNonTerminalLeaveRequests(tx: BusinessTx) {
    return listNonTerminalLeaveRequests(tx);
  }
  listClaimingLeaveRequests(tx: BusinessTx) {
    return listClaimingLeaveRequests(tx);
  }
  listDanglingLeaveWorkflowSubjects(tx: BusinessTx) {
    return listDanglingLeaveWorkflowSubjects(tx);
  }
  listSubmittedLeaveBindingDrift(tx: BusinessTx) {
    return listSubmittedLeaveBindingDrift(tx);
  }

  // ── config-engine §14 scans (P4-T10) ─────────────────────────────

  listStudioDefinitionsForConsistency(tx: BusinessTx) {
    return listStudioDefinitionsForConsistency(tx);
  }
  listPublishedFormTreesForConsistency(tx: BusinessTx) {
    return listPublishedFormTreesForConsistency(tx);
  }
  listPublishedMenuTreesForConsistency(tx: BusinessTx) {
    return listPublishedMenuTreesForConsistency(tx);
  }
  listPublishedDashboardTreesForConsistency(tx: BusinessTx) {
    return listPublishedDashboardTreesForConsistency(tx);
  }
  listDuplicatePublishedStudioDefinitions(tx: BusinessTx) {
    return listDuplicatePublishedStudioDefinitions(tx);
  }
  listStudioCustomFieldValues(tx: BusinessTx) {
    return listStudioCustomFieldValues(tx);
  }
  listStudioFileObjectStates(tx: BusinessTx) {
    return listStudioFileObjectStates(tx);
  }
  listStudioContentRowsForConsistency(tx: BusinessTx) {
    return listStudioContentRowsForConsistency(tx);
  }
  listStudioSettingsForConsistency(tx: BusinessTx) {
    return listStudioSettingsForConsistency(tx);
  }

  // ── §11 scans ─────────────────────────────────────────────────────

  listEmployeeMirrorDrift(tx: BusinessTx) {
    return listEmployeeMirrorDrift(tx);
  }
  listSeparatedWithActiveEmployment(tx: BusinessTx) {
    return listSeparatedWithActiveEmployment(tx);
  }
  listDanglingOrgRefs(tx: BusinessTx) {
    return listDanglingOrgRefs(tx);
  }
  listPrimaryFlagViolations(tx: BusinessTx) {
    return listPrimaryFlagViolations(tx);
  }
  listLiveWorkSchedules(tx: BusinessTx) {
    return listLiveWorkSchedules(tx);
  }

  // ── workflow-reporting §18 scans (P5-T10) ─────────────────────────

  listWorkflowVersionStatusDrift(tx: BusinessTx) {
    return listWorkflowVersionStatusDrift(tx);
  }
  listWorkflowDefinitionRowsForConsistency(tx: BusinessTx) {
    return listWorkflowDefinitionRowsForConsistency(tx);
  }
  listWorkflowGraphRowsForConsistency(
    tx: BusinessTx,
    workflowVersionId: string,
  ) {
    return listWorkflowGraphRowsForConsistency(tx, workflowVersionId);
  }
  listWorkflowPinScanRows(tx: BusinessTx) {
    return listWorkflowPinScanRows(tx);
  }
  listPublishedReportDefinitionsForConsistency(tx: BusinessTx) {
    return listPublishedReportDefinitionsForConsistency(tx);
  }
  listReportExecutionsForConsistency(tx: BusinessTx, staleBefore: Date) {
    return listReportExecutionsForConsistency(tx, staleBefore);
  }

  // ── workflow-reporting §18 WH1 scans ─────────────────────────────

  listWebhookSubscriptionsForConsistency(tx: BusinessTx) {
    return listWebhookSubscriptions(tx, this.tenantId(), "all");
  }
  listStuckPendingWebhookDeliveries(tx: BusinessTx, before: Date) {
    return listStuckPendingWebhookDeliveries(tx, this.tenantId(), before);
  }
}
