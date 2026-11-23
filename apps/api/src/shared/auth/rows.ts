/**
 * Business row types re-exported for domain buckets (`platform/` and
 * friends) — the boundary matrix bars them from `@myofficehrm/db-*`
 * even for types, so `shared/` is the legal edge (same reason the
 * repository itself lives here). Type-only re-export: no runtime edge,
 * no driver surface — a `UserRow` shape, not a way to reach the DB.
 */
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
