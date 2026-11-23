// VIOLATION (specifier ban, P1-T2) — a namespace import evades
// importNames, so the seam module specifier itself is denied outside
// the construction seams.
import * as seam from "../shared/db/runtime-pool.js";

export const pool = seam.getRuntimePool;
