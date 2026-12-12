import { Inject, Injectable } from "@nestjs/common";

import { ScopeGroupRepository } from "../access/scope-group.repository.js";
import type { BusinessTx } from "../db/tenant-executor.js";
import { EmployeeRepository } from "../employee/employee.repository.js";
import {
  FIELD_GROUP_KEYS,
  selfGroupDownload,
  selfGroupRead,
  type FieldGroup,
} from "./field-groups.js";
import type { AuthPrincipal } from "./principal.js";

/**
 * P2-T8's scope resolution — `03` §3's `scope_*` columns consumed +
 * employee-core §4.4/§8.2's `team:read` subtree. The principal carries
 * the raw `ScopedGrant`s; this service expands them inside the
 * caller's transaction into the employee-row set each grant reaches.
 * Row-filtering is deliberately NOT in the guard (the guard's
 * permission check is flat metadata; scope is a data read).
 *
 * Model — intersection, never union:
 *  - Each grant's `scope_*` bounds intersect into ONE bounded set the
 *    grant's keys reach (`scopeManagerId` → that manager's subtree,
 *    dept/location → direct membership — expanding a dept subtree is
 *    a config decision canon has not recorded). No bounds → "all".
 *  - `scopeGroupId` is ONE bound in the same intersect — the group's
 *    member bounds UNION into a single employee set first (a group is
 *    a collection), then narrow like every other bound. Membership
 *    resolves LIVE from `scope_group_members` each resolve — adding a
 *    bound to the group widens every grant bound to it with zero
 *    `user_roles` writes (member = node-only; subtree groups are a
 *    recorded deferral).
 *  - `team:read` is the ONE key whose set is computed differently:
 *    the subtree rooted at `scopeManagerId` when bound, else at the
 *    actor's OWN linked employee — still intersected with any
 *    dept/location/group bounds on the grant.
 *  - The `self` axis is separate: `ownEmployeeId` is the actor's
 *    linked employee (§8.3's self column applies on it alone).
 */
export interface ResolvedGrant {
  /** The permission keys this grant's role confers. */
  keys: ReadonlySet<string>;
  /** The bounded employee set for non-team keys — "all" when unbounded. */
  employees: "all" | ReadonlySet<string>;
  /** `team:read`'s resolved set (subtree ∩ bounds) — present only when
   *  the grant holds `team:read`; empty when the actor has no linked
   *  employee to root at. */
  teamEmployees: ReadonlySet<string> | undefined;
}

export interface EmployeeScope {
  /** The actor's linked employee (the §8.3 self axis) — undefined when
   *  no employee row carries `user_id = actor.userId`. */
  ownEmployeeId: string | undefined;
  grants: readonly ResolvedGrant[];
}

function intersect(sets: readonly ReadonlySet<string>[]): Set<string> {
  const [first, ...rest] = sets;
  const out = new Set(first ?? []);
  for (const s of rest) {
    for (const id of out) if (!s.has(id)) out.delete(id);
  }
  return out;
}

@Injectable()
export class ScopeResolver {
  constructor(
    @Inject(EmployeeRepository)
    private readonly employees: EmployeeRepository,
    @Inject(ScopeGroupRepository)
    private readonly scopeGroups: ScopeGroupRepository,
  ) {}

  /**
   * Expand the principal's scope descriptor into the per-grant
   * employee-row sets. Runs inside the caller's tenant transaction —
   * each bounded set is one indexed read; subtree roots + group
   * member expansions are cached so two grants rooting at the same
   * manager (or binding the same group) walk once.
   */
  async resolve(tx: BusinessTx, actor: AuthPrincipal): Promise<EmployeeScope> {
    const own = await this.employees.findEmployeeByUserId(tx, actor.userId);
    const ownEmployeeId = own?.id;
    const subtrees = new Map<string, Promise<ReadonlySet<string>>>();
    const subtreeOf = (employeeId: string): Promise<ReadonlySet<string>> => {
      let pending = subtrees.get(employeeId);
      if (pending === undefined) {
        pending = this.employees
          .listSubtreeEmployeeIds(tx, employeeId)
          .then((ids) => new Set(ids));
        subtrees.set(employeeId, pending);
      }
      return pending;
    };
    // The group's member bounds UNION into one set — the collection
    // semantics — resolved LIVE (never a materialized flat list, so
    // org + membership changes propagate). A deactivated/archived
    // group expands to ZERO bounds — the empty set still pushes, so
    // suspension narrows the grant to nobody, never widens it.
    // Memoized per resolve.
    const groupSets = new Map<string, Promise<ReadonlySet<string>>>();
    const groupSetOf = (groupId: string): Promise<ReadonlySet<string>> => {
      let pending = groupSets.get(groupId);
      if (pending === undefined) {
        pending = this.scopeGroups
          .listScopeGroupMemberBounds(tx, groupId)
          .then(async (members) => {
            const out = new Set<string>();
            for (const member of members) {
              const ids =
                member.departmentId !== null
                  ? await this.employees.listEmployeeIdsByDepartment(
                      tx,
                      member.departmentId,
                    )
                  : await this.employees.listEmployeeIdsByLocation(
                      tx,
                      member.locationId!,
                    );
              for (const id of ids) out.add(id);
            }
            return out;
          });
        groupSets.set(groupId, pending);
      }
      return pending;
    };
    const grants: ResolvedGrant[] = [];
    for (const grant of actor.scope.grants) {
      // adr/0009's explicit modes — never infer meaning from NULL shape.
      // `self` is exactly the principal's linked employee row (the lookup
      // intentionally carries separated employees; alumni keep their own
      // record) and never widens into team or tenant visibility.
      if (grant.scopeType === "self") {
        grants.push({
          keys: grant.keys,
          employees:
            ownEmployeeId === undefined
              ? new Set<string>()
              : new Set([ownEmployeeId]),
          teamEmployees: grant.keys.has("team:read")
            ? new Set<string>()
            : undefined,
        });
        continue;
      }

      const bounds: ReadonlySet<string>[] = [];
      if (grant.scopeManagerId !== null) {
        bounds.push(await subtreeOf(grant.scopeManagerId));
      }
      if (grant.scopeDepartmentId !== null) {
        bounds.push(
          new Set(
            await this.employees.listEmployeeIdsByDepartment(
              tx,
              grant.scopeDepartmentId,
            ),
          ),
        );
      }
      if (grant.scopeLocationId !== null) {
        bounds.push(
          new Set(
            await this.employees.listEmployeeIdsByLocation(
              tx,
              grant.scopeLocationId,
            ),
          ),
        );
      }
      if (grant.scopeGroupId !== null) {
        bounds.push(await groupSetOf(grant.scopeGroupId));
      }
      let teamEmployees: ReadonlySet<string> | undefined;
      if (grant.keys.has("team:read")) {
        const root = grant.scopeManagerId ?? ownEmployeeId;
        const subtree =
          root === undefined ? new Set<string>() : await subtreeOf(root);
        teamEmployees = intersect([subtree, ...bounds]);
      }
      grants.push({
        keys: grant.keys,
        employees:
          grant.scopeType === "all"
            ? "all"
            : bounds.length === 0
              ? new Set<string>()
              : intersect(bounds),
        teamEmployees,
      });
    }
    return { ownEmployeeId, grants };
  }
}

// ── Set algebra on the resolved scope ────────────────────────────────

/** Does a grant holding `key` cover `employeeId`? `team:read` reads
 *  its subtree set; every other key reads the bounded set ("all" when
 *  the grant is unbounded). */
export function scopeCovers(
  scope: EmployeeScope,
  employeeId: string,
  key: string,
): boolean {
  for (const grant of scope.grants) {
    if (!grant.keys.has(key)) continue;
    if (key === "team:read") {
      if (grant.teamEmployees?.has(employeeId) === true) return true;
    } else if (grant.employees === "all" || grant.employees.has(employeeId)) {
      return true;
    }
  }
  return false;
}

export function scopeCoversAny(
  scope: EmployeeScope,
  employeeId: string,
  keys: readonly string[],
): boolean {
  return keys.some((k) => scopeCovers(scope, employeeId, k));
}

/** The union of employee ids `keys` reach — `"all"` when any
 *  qualifying grant is unbounded. Used to filter list queries. */
export function scopeVisibleIds(
  scope: EmployeeScope,
  keys: readonly string[],
): "all" | Set<string> {
  const out = new Set<string>();
  for (const grant of scope.grants) {
    for (const key of keys) {
      if (!grant.keys.has(key)) continue;
      if (key === "team:read") {
        grant.teamEmployees?.forEach((id) => out.add(id));
      } else if (grant.employees === "all") {
        return "all";
      } else {
        grant.employees.forEach((id) => out.add(id));
      }
    }
  }
  return out;
}

/** Does ANY grant hold one of `keys` (regardless of bound)? The
 *  "is there a read path at all" question — list routes deny it. */
export function scopeHoldsKey(
  scope: EmployeeScope,
  keys: readonly string[],
): boolean {
  return scope.grants.some((g) => keys.some((k) => g.keys.has(k)));
}

/**
 * Group read ON A ROW — §8.2's intersection: a grant must hold the
 * group's read key AND cover the employee row; or the §8.3 self column
 * applies (own record — `identity`/`compensation` yes, `financial`
 * masked, `documents` non-sensitive only, `notes` never).
 */
export function scopeGroupRead(
  scope: EmployeeScope,
  group: FieldGroup,
  employeeId: string,
  opts?: { sensitive?: boolean },
): boolean {
  if (scopeCovers(scope, employeeId, FIELD_GROUP_KEYS[group].read)) {
    return true;
  }
  return employeeId === scope.ownEmployeeId && selfGroupRead(group, opts);
}

/** The group's write key covering the row — deny-on-write is scoped
 *  the same way (a bounded grant writes only within its bound). */
export function scopeGroupWrite(
  scope: EmployeeScope,
  group: FieldGroup,
  employeeId: string,
): boolean {
  return scopeCovers(scope, employeeId, FIELD_GROUP_KEYS[group].write);
}

export function scopeGroupDownload(
  scope: EmployeeScope,
  employeeId: string,
  opts?: { sensitive?: boolean },
): boolean {
  if (scopeCovers(scope, employeeId, "documents:download")) return true;
  return (
    employeeId === scope.ownEmployeeId && selfGroupDownload("documents", opts)
  );
}
