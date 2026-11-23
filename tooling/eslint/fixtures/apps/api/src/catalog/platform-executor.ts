// CONTROL + TARGET — catalog/ IS a construction seam: importing the
// raw-pool registry from shared/ is its legitimate edge. Exports the
// platform-executor names business code must never reach.
import { getRuntimePool } from "../shared/db/runtime-pool.js";

export const PLATFORM_EXECUTOR = "PLATFORM_EXECUTOR";
export const platformExecutorProvider = { useFactory: getRuntimePool };
export const PlatformExecutor = {};
