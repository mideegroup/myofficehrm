import { Module } from "@nestjs/common";

import { SharedModule } from "../shared/shared.module.js";
import { EmployeeController } from "./employee/employee.controller.js";
import { EmployeeService } from "./employee/employee.service.js";
import { OrgController } from "./org/org.controller.js";
import { OrgService } from "./org/org.service.js";

/**
 * Core HR bucket (spec 02 §5) — P2-T5 landed the org surface (`org/*`);
 * P2-T6 adds the employee surface (`employees`, `employments`,
 * lifecycle events) — the phase's first domain entity. Services carry
 * the §2–§4 invariants; the data path is `EmployeeRepository` +
 * `OrgRepository` in `shared/` (the element matrix bars domain buckets
 * from `@myofficehrm/db-business` — adr/0004's deferred domain-repo
 * seam resolved by the AuthRepository precedent).
 */
@Module({
  imports: [SharedModule],
  controllers: [OrgController, EmployeeController],
  providers: [OrgService, EmployeeService],
})
export class HrmModule {}
