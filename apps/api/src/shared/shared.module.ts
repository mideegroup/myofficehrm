import { Module } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { APP_FILTER, APP_INTERCEPTOR } from "@nestjs/core";

import { validateEnv } from "./config/env.schema.js";
import { CanonExceptionFilter } from "./errors/canon-exception.filter.js";
import { HealthController } from "./health.controller.js";
import { RequestIdInterceptor } from "./request-id/request-id.interceptor.js";

/**
 * Foundation layer — infra seams every bucket may consume: validated env
 * config (global), request-ID interceptor, canon error-envelope filter,
 * health endpoint. Imports nothing from other src buckets (AGENTS.md).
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
  controllers: [HealthController],
  providers: [
    { provide: APP_INTERCEPTOR, useClass: RequestIdInterceptor },
    { provide: APP_FILTER, useClass: CanonExceptionFilter },
  ],
})
export class SharedModule {}
