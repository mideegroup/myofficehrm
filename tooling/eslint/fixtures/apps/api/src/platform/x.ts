// VIOLATION — domain buckets receive executors; DB drivers are denied.
import { Pool } from "pg";

export const pool = Pool;
