import { Module } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { APP_FILTER, APP_INTERCEPTOR } from "@nestjs/core";

import { validateEnv } from "./config/env.schema.js";
import { RuntimePoolLifecycle } from "./db/runtime-pool-lifecycle.js";
import { tenantExecutorProvider } from "./db/tenant-executor.js";
import { CanonExceptionFilter } from "./errors/canon-exception.filter.js";
import { HealthController } from "./health.controller.js";
import { RequestIdInterceptor } from "./request-id/request-id.interceptor.js";
import { TenancyController } from "./tenancy/tenancy.controller.js";
import { TenantContext } from "./tenancy/tenant-context.js";
import { TenantProbeRepository } from "./tenancy/tenant-probe.repository.js";

/**
 * Foundation layer — infra seams every bucket may consume: validated env
 * config (global), request-ID interceptor, canon error-envelope filter,
 * health endpoint; plus the Phase-1 tenancy seams: the shared runtime
 * pool registry, the `TENANT_EXECUTOR` (`withTenant()`) business data
 * path, and request-scoped tenant context/resolution (P1-T2, adr/0004).
 * Imports nothing from other src buckets (AGENTS.md).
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
    tenantExecutorProvider,
    RuntimePoolLifecycle,
    TenantContext,
    TenantProbeRepository,
  ],
  // TenantResolver is deliberately NOT provided/exported here: its
  // TENANT_DIRECTORY dependency is catalog/-provided, so CatalogModule
  // instantiates it (the catalog read can never live in shared/).
  exports: [
    tenantExecutorProvider.provide,
    TenantContext,
    TenantProbeRepository,
  ],
})
export class SharedModule {}
