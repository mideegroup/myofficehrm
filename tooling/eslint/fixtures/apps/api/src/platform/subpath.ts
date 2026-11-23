// VIOLATION — driver subpath specifier. `module.source` is normalized
// to the base package name (`drizzle-orm`), so `drizzle-orm*` on the
// denylist matches — subpaths cannot evade the driver ban.
import { pgTable } from "drizzle-orm/pg-core";

export const t = pgTable;
