// VIOLATION (symbol ban, P1-T2) — hrm → shared is an ALLOWED element
// edge, so the matrix stays silent; only the importNames ban catches the
// raw pool riding that path into business code.
import { getRuntimePool } from "../shared/db/runtime-pool.js";

export const pool = getRuntimePool;
