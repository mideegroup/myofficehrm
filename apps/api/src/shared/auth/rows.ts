/**
 * Business row types re-exported for domain buckets (`platform/` and
 * friends) — the boundary matrix bars them from `@myofficehrm/db-*`
 * even for types, so `shared/` is the legal edge (same reason the
 * repository itself lives here). Type-only re-export: no runtime edge,
 * no driver surface — a `UserRow` shape, not a way to reach the DB.
 */
import type { UserRow } from "@myofficehrm/db-business";

export type {
  AuthenticationEventRow,
  PermissionRow,
  RoleRow,
  SecurityPolicyRow,
  SessionRow,
  UserRoleRow,
  UserRow,
  UserTokenRow,
} from "@myofficehrm/db-business";

/**
 * Only human principals with a tenant contact email can enter
 * interactively (adr/0009): `api_user`/`system_job` principals never
 * pass tenant entry or tenant-session loading, whatever the token says.
 */
export type InteractiveUserRow = UserRow & { email: string };

export function isInteractiveUser(user: UserRow): user is InteractiveUserRow {
  return (
    (user.userType === "user" || user.userType === "support") &&
    typeof user.email === "string"
  );
}
