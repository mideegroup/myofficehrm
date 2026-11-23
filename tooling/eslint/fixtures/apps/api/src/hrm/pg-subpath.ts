// VIOLATION — driver subpath specifier; base `pg` is an exact denylist
// entry (`pg/lib/utils` → source `pg`).
import { types } from "pg/lib/utils";

export const p = types;
