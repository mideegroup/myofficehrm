// VIOLATION (symbol ban, P1-T2) — a relative escape from a package into
// the api seam: the matrix denies it AND the importNames ban fires —
// pool names are banned outside the construction seams everywhere.
import { getRuntimePool } from "../../apps/api/src/shared/db/runtime-pool.js";

export const pool = getRuntimePool;
