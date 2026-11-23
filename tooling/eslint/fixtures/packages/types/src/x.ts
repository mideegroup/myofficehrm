// VIOLATION — plain packages never import DB drivers.
import { Pool } from "pg";

export const x = Pool;
