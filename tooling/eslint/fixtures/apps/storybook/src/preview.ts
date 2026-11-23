// VIOLATION — storybook never imports DB drivers either (P0-T11).
import { Pool } from "pg";

export const preview = Pool;
