import { Module } from "@nestjs/common";

import { SharedModule } from "../../shared/shared.module.js";
import { RecordLocksController } from "./record-locks.controller.js";

/** The HTTP surface over `shared/concurrency`'s record locks. */
@Module({
  imports: [SharedModule],
  controllers: [RecordLocksController],
})
export class RecordLocksModule {}
