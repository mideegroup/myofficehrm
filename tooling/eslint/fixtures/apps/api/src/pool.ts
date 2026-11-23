// VIOLATION (symbol ban, P1-T2) — the api composition root wires
// modules; it is not a construction seam, so the raw pool is denied
// here too (api → shared is matrix-allowed — symbol-only proof).
import { getRuntimePool } from "./shared/db/runtime-pool.js";

export const pool = getRuntimePool;
