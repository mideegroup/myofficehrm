// VIOLATION — the platform executor's db-catalog dependency lives in
// catalog/ only (AGENTS.md structural asymmetry); shared/ builds the
// tenant-scoped executor from db-business and never sees db-catalog.
import { name } from "@myofficehrm/db-catalog";

export const x = name;
