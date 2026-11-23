// VIOLATION — statutory packs are data + bindings, never drivers.
import { Pool } from "pg";

export const x = Pool;
