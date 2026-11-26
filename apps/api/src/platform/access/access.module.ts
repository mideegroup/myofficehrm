import { Module } from "@nestjs/common";

import { SharedModule } from "../../shared/shared.module.js";
import { ScopeGroupController } from "./scope-group.controller.js";
import { ScopeGroupService } from "./scope-group.service.js";

/**
 * Access-admin surface (P2-T8 scope-groups extension) — the named,
 * reusable scope collections `user_roles.scope_group_id` binds to.
 * Persistence lives one layer down in `shared/access` (the driver
 * denylist bars `platform/` from `db-business`); the resolver's live
 * expansion lives in `shared/auth/scope-resolver.ts`.
 */
@Module({
  imports: [SharedModule],
  controllers: [ScopeGroupController],
  providers: [ScopeGroupService],
})
export class AccessModule {}
