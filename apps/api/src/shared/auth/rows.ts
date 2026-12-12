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
  MfaRecoveryCodeRow,
  PasswordPolicyRow,
  PermissionRow,
  RoleRow,
  SessionRow,
  UserRoleRow,
  UserRow,
  UserTokenRow,
} from "@myofficehrm/db-business";

/** The pre-PR-C credential model can authenticate only human principals
 *  with a tenant email; api/system principals never enter interactive
 *  login or session loading even if fixture data gives them a hash. */
export type InteractiveUserRow = UserRow & { email: string };

export function isInteractiveUser(user: UserRow): user is InteractiveUserRow {
  return (
    (user.userType === "user" || user.userType === "support") &&
    typeof user.email === "string"
  );
}
