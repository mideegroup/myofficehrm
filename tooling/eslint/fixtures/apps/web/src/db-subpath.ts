// VIOLATION — db-* subpath specifier. Base name `@myofficehrm/db-business`
// matches the `@myofficehrm/db-*` ban — subpaths cannot evade it.
import { x } from "@myofficehrm/db-business/schema";

export const s = x;
