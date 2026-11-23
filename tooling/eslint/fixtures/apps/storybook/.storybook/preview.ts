// VIOLATION — .storybook/ config is product code too (files glob
// widened past src/ in P0-T13); drivers are banned everywhere.
import { Pool } from "pg";

export const preview = Pool;
