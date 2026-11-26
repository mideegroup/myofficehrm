import { Module } from "@nestjs/common";

import { SharedModule } from "../shared/shared.module.js";
import { OrgController } from "./org/org.controller.js";
import { OrgService } from "./org/org.service.js";

/**
 * Core HR bucket (spec 02 §5) — P2-T5 lands the first member: the org
 * surface (`org/*`). Services carry the §4 invariants; the data path
 * is `OrgRepository` in `shared/` (the element matrix bars domain
 * buckets from `@myofficehrm/db-business` — adr/0004's deferred
 * domain-repo seam resolved by the AuthRepository precedent).
 */
@Module({
  imports: [SharedModule],
  controllers: [OrgController],
  providers: [OrgService],
})
export class HrmModule {}
