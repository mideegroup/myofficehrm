// VIOLATION — frontend apps never import DB drivers (P0-T11 coverage).
import { Pool } from "pg";

export const webThing = Pool;
