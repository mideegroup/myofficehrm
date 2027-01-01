import { Module } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from "@nestjs/core";

import { AuditWriter } from "./audit/audit-writer.js";
import { AuthGuard } from "./auth/auth.guard.js";
import { AuthRepository } from "./auth/auth.repository.js";
import { AuthTokenService } from "./auth/auth.tokens.js";
import { CredentialsService } from "./auth/credentials.service.js";
import { AUTH_MAILER, NoopAuthMailer } from "./auth/mailer.js";
import { AuthRateLimitGuard } from "./auth/rate-limit.guard.js";
import { AuthRateLimitService } from "./auth/rate-limit.service.js";
import { ScopeResolver } from "./auth/scope-resolver.js";
import { TenantAccessRepository } from "./auth/tenant-access.repository.js";
import { CsrfGuard } from "./auth/csrf.guard.js";
import { RecordLockService } from "./concurrency/record-lock.service.js";
import { RecordSaveService } from "./concurrency/record-save.service.js";
import { RecordTypeRegistry } from "./concurrency/record-type.registry.js";
import { validateEnv } from "./config/env.schema.js";
import { RuntimePoolLifecycle } from "./db/runtime-pool-lifecycle.js";
import { tenantExecutorProvider } from "./db/tenant-executor.js";
import { EntitlementCheckService } from "./entitlement/entitlement-check.service.js";
import { EntitlementRepository } from "./entitlement/entitlement.repository.js";
import { licenseVerificationKeyProvider } from "./entitlement/license-token.js";
import { CanonExceptionFilter } from "./errors/canon-exception.filter.js";
import { HealthController } from "./health.controller.js";
import { avScannerBinding } from "./documents/av-scanner.js";
import { DocumentRepository } from "./documents/document.repository.js";
import { FileObjectReferenceRegistry } from "./documents/file-object-references.js";
import { ConsistencyRepository } from "./consistency/consistency.repository.js";
import { storageProviderBinding } from "./documents/storage-provider.js";
import { ScopeGroupRepository } from "./access/scope-group.repository.js";
import { CatalogRepository } from "./catalog/catalog.repository.js";
import {
  ADDRESS_LOOKUP_PROVIDER_REGISTRY,
  AddressLookupProviderRegistry,
  AddressLookupProviderService,
} from "./employee/address-lookup-provider.js";
import { EmployeeRepository } from "./employee/employee.repository.js";
import { EmployeeRowsetRepository } from "./employee/rowset.repository.js";
import { SensitiveRepository } from "./employee/sensitive.repository.js";
import { JobRepository } from "./jobs/job.repository.js";
import { PostureAuditService } from "./jobs/posture-audit.service.js";
import { LeaveRepository } from "./leave/leave.repository.js";
import { LookupDataRepository } from "./lookup-data/lookup-data.repository.js";
import {
  LookupDataReaderService,
  lookupDataReaderProvider,
} from "./lookup-data/lookup-data.service.js";
import { NotificationRepository } from "./notifications/notification.repository.js";
import { OrgRepository } from "./org/org.repository.js";
import { OutboxService } from "./outbox/outbox.service.js";
import { TenantSeedRepository } from "./provisioning/tenant-seed.repository.js";
import { RequestIdInterceptor } from "./request-id/request-id.interceptor.js";
import { TenancyController } from "./tenancy/tenancy.controller.js";
import { TenantContext } from "./tenancy/tenant-context.js";
import { TenantProbeRepository } from "./tenancy/tenant-probe.repository.js";
import { WorkflowAdminService } from "./workflows/workflow-admin.service.js";
import { WorkflowCoreService } from "./workflows/workflow-core.service.js";
import { WorkflowRepository } from "./workflows/workflow.repository.js";
import { StudioEngineService } from "./studio/studio-engine.service.js";
import { ReportAdminService } from "./reporting/report-admin.service.js";
import { WebhookRepository } from "./webhooks/webhook.repository.js";
import { WebhookService } from "./webhooks/webhook.service.js";
import { ReportRepository } from "./reporting/report.repository.js";
import { ReportService } from "./reporting/report.service.js";
import { StudioRepository } from "./studio/studio.repository.js";

/**
 * Foundation layer — infra seams every bucket may consume: validated env
 * config (global), request-ID interceptor, canon error-envelope filter,
 * health endpoint; plus the Phase-1 tenancy seams: the URL-keyed runtime
 * pool registry (one pool per configured cluster/database URL, never per
 * tenant), the placement-routing `TENANT_EXECUTOR` (`withTenant()`)
 * business data path, and request-scoped tenant context/resolution
 * (P1-T2, adr/0004, adr/0010).
 *
 * P1-T4 adds the shared auth substrate: `AuthTokenService` (token
 * mechanics, adr/0006), `AuthRepository` (the business-DB identity
 * seam — `platform/` services can't reach `db-business` directly), and
 * two global guards. Guard order is registration order: `CsrfGuard`
 * runs first (cookie-bound request check) and `AuthGuard` second —
 * fail-closed: every route requires a session unless `@Public()`.
 * P1-T6 adds the entitlement half: `EntitlementRepository` (the
 * `TenantSetting` seam — snapshot + stored license token through
 * `withTenant()`), `EntitlementCheckService` (the request-time
 * feature-check primitive domain buckets consume), and the license
 * verification-key seam (adr/0005). Imports nothing from other src
 * buckets (AGENTS.md).
 */
@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      cache: true,
      // Fail-fast: an invalid env throws during module init, before listen.
      validate: validateEnv,
    }),
  ],
  controllers: [HealthController, TenancyController],
  providers: [
    { provide: APP_INTERCEPTOR, useClass: RequestIdInterceptor },
    { provide: APP_FILTER, useClass: CanonExceptionFilter },
    CsrfGuard,
    AuthGuard,
    // useExisting: the pipeline and DI share ONE instance — the same
    // guard object the spec can pull by class (no shadow duplicate).
    { provide: APP_GUARD, useExisting: CsrfGuard },
    { provide: APP_GUARD, useExisting: AuthGuard },
    tenantExecutorProvider,
    RuntimePoolLifecycle,
    TenantContext,
    TenantProbeRepository,
    TenantSeedRepository,
    AuthTokenService,
    AuthRepository,
    // adr/0008 — the credential primitives + the business half of tenant
    // entry/invite accept, shared by catalog/accounts and platform/auth.
    TenantAccessRepository,
    CredentialsService,
    AuthRateLimitService,
    AuthRateLimitGuard,
    { provide: AUTH_MAILER, useClass: NoopAuthMailer },
    AuditWriter,
    RecordTypeRegistry,
    RecordSaveService,
    RecordLockService,
    OrgRepository,
    EmployeeRepository,
    {
      provide: ADDRESS_LOOKUP_PROVIDER_REGISTRY,
      useFactory: () => new AddressLookupProviderRegistry(),
    },
    AddressLookupProviderService,
    EmployeeRowsetRepository,
    SensitiveRepository,
    CatalogRepository,
    ScopeGroupRepository,
    ScopeResolver,
    DocumentRepository,
    FileObjectReferenceRegistry,
    storageProviderBinding,
    avScannerBinding,
    OutboxService,
    EntitlementRepository,
    EntitlementCheckService,
    licenseVerificationKeyProvider,
    JobRepository,
    PostureAuditService,
    LeaveRepository,
    LookupDataRepository,
    LookupDataReaderService,
    lookupDataReaderProvider,
    NotificationRepository,
    WorkflowRepository,
    WorkflowCoreService,
    WorkflowAdminService,
    StudioRepository,
    StudioEngineService,
    ConsistencyRepository,
    ReportRepository,
    ReportService,
    ReportAdminService,
    WebhookRepository,
    WebhookService,
  ],
  // TenantResolver is deliberately NOT provided/exported here: its
  // TENANT_DIRECTORY dependency is catalog/-implemented, so CatalogModule
  // instantiates it. The routing executor instead injects that port
  // optionally through the catalog-side @Global() ports module — absence
  // in a shared-only test composition fails closed, never silently default.
  exports: [
    tenantExecutorProvider.provide,
    TenantContext,
    TenantProbeRepository,
    TenantSeedRepository,
    AuthTokenService,
    AuthRepository,
    TenantAccessRepository,
    CredentialsService,
    AuthRateLimitService,
    AuthRateLimitGuard,
    AUTH_MAILER,
    AuditWriter,
    RecordTypeRegistry,
    RecordSaveService,
    RecordLockService,
    OrgRepository,
    EmployeeRepository,
    ADDRESS_LOOKUP_PROVIDER_REGISTRY,
    AddressLookupProviderService,
    EmployeeRowsetRepository,
    SensitiveRepository,
    CatalogRepository,
    ScopeGroupRepository,
    ScopeResolver,
    DocumentRepository,
    FileObjectReferenceRegistry,
    storageProviderBinding.provide,
    avScannerBinding.provide,
    OutboxService,
    EntitlementRepository,
    EntitlementCheckService,
    licenseVerificationKeyProvider.provide,
    JobRepository,
    PostureAuditService,
    LeaveRepository,
    LookupDataRepository,
    LookupDataReaderService,
    lookupDataReaderProvider.provide,
    NotificationRepository,
    WorkflowRepository,
    WorkflowCoreService,
    WorkflowAdminService,
    StudioRepository,
    StudioEngineService,
    ConsistencyRepository,
    ReportRepository,
    ReportService,
    ReportAdminService,
    WebhookRepository,
    WebhookService,
  ],
})
export class SharedModule {}
