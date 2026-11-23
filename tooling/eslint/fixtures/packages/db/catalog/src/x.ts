// VIOLATION — catalog and business are separate schema sets
// (spec 03 §2/§11); the db-* packages never import each other.
import { name } from "@myofficehrm/db-business";

export const x = name;
