// CONTROL — shared/ is the ONE api element allowed to import drivers
// (Phase-1 executor construction home).
import { Pool } from "pg";

export const pool = Pool;
