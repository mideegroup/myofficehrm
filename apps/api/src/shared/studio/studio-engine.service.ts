import { createHash } from "node:crypto";

import { Inject, Injectable } from "@nestjs/common";
import {
  accessAxisIsSubset,
  DEFAULT_FIELD_ACCESS,
  DEFAULT_FORMS,
  FIELD_BINDINGS,
  LAYOUTS,
  NAV_ROUTE_REGISTRY,
  SCHEMA_VERSIONS,
  WIDGET_REGISTRY,
  collectConditionFields,
  decodeDef,
  evaluateConstraints,
  evaluateFieldRules,
  decoderFloor,
  evaluateCondition,
  StudioEvaluationError,
  type ConditionOrLiteralBoolean,
  type CustomFieldDefinition,
  type FieldAccess,
  type FieldType,
  type FormTarget,
  SCHEMA_VERSION_BELOW_FLOOR,
  SCHEMA_VERSION_UNSUPPORTED,
} from "@myofficehrm/studio-schemas";
import {
  isTimeZone,
  todayIn,
  toTimeZone,
  type TimeZone,
} from "@myofficehrm/types";

import type { AuthPrincipal } from "../auth/principal.js";
import {
  type EmployeeScope,
  ScopeResolver,
  scopeCovers,
  scopeGroupRead,
  scopeGroupWrite,
} from "../auth/scope-resolver.js";
import type { BusinessTx } from "../db/tenant-executor.js";
import {
  labelKeyForBinding,
  parseTenantLabelOverrides,
  resolveLabel,
  STUDIO_LABELS_SETTING_KEY,
  type TenantLabelOverrides,
} from "../i18n/labels.js";
import { StudioRepository } from "./studio.repository.js";
import {
  studioHostNotFound,
  studioSchemaVersionUnsupported,
  studioValidationFailed,
  type StudioValidationIssue,
} from "./studio.errors.js";

/** The caller context the engine authorizes against. `subjectEmployeeId` is
 *  supplied by record-aware consumers (the employee PATCH); when absent a
 *  `self` surface uses the caller's own linked employee and row-scoped axes
 *  that cannot be decided conservatively fail closed. */
export interface StudioCaller {
  principal: AuthPrincipal;
  subjectEmployeeId?: string | undefined;
  modules?: Readonly<Record<string, boolean>> | undefined;
  /** Exact locale key for server-resolved labels; defaults to `en`. */
  locale?: string | undefined;
}

export type StudioSurfaceAxis = "admin" | "self" | (string & {});
export type DescriptorSource = "builtin" | "definition";

export interface UnresolvedMark {
  unresolved?: true | undefined;
  reason?: string | undefined;
}

export interface ResolvedReference {
  id: string;
  displayName: string;
}

export interface ResolvedFormField extends UnresolvedMark {
  key: string;
  position: number;
  bindingKind: "builtin" | "custom";
  bindingRef: string;
  /** The JSONB key a value write names — present on custom bindings. */
  valueKey?: string | undefined;
  type?: FieldType | undefined;
  label: string;
  helpText?: string | undefined;
  placeholder?: string | undefined;
  default?: unknown;
  required: boolean;
  readOnly: ConditionOrLiteralBoolean;
  visibility?: ConditionOrLiteralBoolean | undefined;
  validation: Record<string, unknown>;
  access?: FieldAccess | undefined;
  group?: string | undefined;
  writable: boolean;
  config?: unknown;
  options?: readonly { key: string; label: string }[] | undefined;
  reference?: ResolvedReference | undefined;
}

export interface ResolvedFormSection extends UnresolvedMark {
  key: string;
  title: string;
  position: number;
  collapsible: boolean;
  visibility?: ConditionOrLiteralBoolean | undefined;
  fields: ResolvedFormField[];
}

export interface ResolvedFormDescriptor extends UnresolvedMark {
  kind: "form";
  target: FormTarget;
  surfaceAxis: string;
  source: DescriptorSource;
  schemaVersion: number;
  definition?: { id: string; key: string; version: number } | undefined;
  sections: ResolvedFormSection[];
}

export interface ResolvedMenuItem extends UnresolvedMark {
  key: string;
  label: string;
  icon?: string | undefined;
  position: number;
  routeId?: string | undefined;
  path?: string | undefined;
  requiredPermission?: string | undefined;
  requiredModule?: string | undefined;
  badge?: unknown;
  source: DescriptorSource;
  children: ResolvedMenuItem[];
}

export interface ResolvedMenuGroup {
  key: string;
  title: string;
  items: ResolvedMenuItem[];
}

export interface ResolvedMenuDescriptor extends UnresolvedMark {
  kind: "menu";
  target: string;
  source: DescriptorSource;
  schemaVersion: number;
  definition?: { id: string; key: string; version: number } | undefined;
  groups: ResolvedMenuGroup[];
}

export interface ResolvedDashboardWidget extends UnresolvedMark {
  key: string;
  componentId: string;
  title?: string | undefined;
  registryTitle?: string | undefined;
  position: unknown;
  dataConfig?: unknown;
  defaultSize?: { w: number; h: number } | undefined;
  requiredPermission?: string | undefined;
  requiredModule?: string | undefined;
}

export interface ResolvedDashboardDescriptor extends UnresolvedMark {
  kind: "dashboard";
  key: string;
  source: DescriptorSource;
  schemaVersion: number;
  definition?: { id: string; key: string; version: number } | undefined;
  widgets: ResolvedDashboardWidget[];
}

export interface ResolvedThemeDescriptor extends UnresolvedMark {
  kind: "theme";
  source: DescriptorSource;
  key: string;
  scheme: string;
  modeDefault: "light" | "dark" | "system";
  tokens: Record<string, string>;
  definition?: { id: string; key: string; version: number } | undefined;
}

export interface ResolvedLayoutDescriptor extends UnresolvedMark {
  kind: "layout";
  source: DescriptorSource;
  layout: (typeof LAYOUTS)[number];
}

export interface ValidateValuesInput {
  target: FormTarget;
  surfaceAxis: StudioSurfaceAxis;
  employeeId: string;
  caller: StudioCaller;
  values: Readonly<Record<string, unknown>>;
  /** Scalar host-field writes riding the same PATCH — visibility/read-only
   * rules evaluate the candidate record, not the pre-patch row. */
  hostPatch?: Readonly<Record<string, unknown>> | undefined;
}

export interface ValidateValuesResult {
  /** The accepted per-key patch exactly as submitted (no coercion). */
  values: Record<string, unknown>;
  /** `host blob + patch` merge — null-named keys are absent here. */
  mergedCustomFields: Record<string, unknown>;
  references: Record<string, ResolvedReference>;
}

/** config-engine §4.2's merge posture, exported for P4-T6's host write:
 *  only named keys change; `null` clears its key and every other key keeps
 *  its stored value/object identity semantics. */
export function mergeCustomFieldValues(
  host: unknown,
  patch: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  const base =
    typeof host === "object" && host !== null && !Array.isArray(host)
      ? { ...(host as Record<string, unknown>) }
      : {};
  for (const [key, value] of Object.entries(patch)) {
    if (value === null) delete base[key];
    else base[key] = value;
  }
  return base;
}

/** The package evaluator is THE implementation — this export is the seam
 *  descriptor consumers use so condition logic is never reimplemented in
 *  domain buckets. */
export function evaluateConditions(
  fields: Parameters<typeof evaluateFieldRules>[0],
  values: Readonly<Record<string, unknown>>,
  context: Parameters<typeof evaluateFieldRules>[2],
): ReturnType<typeof evaluateFieldRules> {
  return evaluateFieldRules(fields, values, context);
}

const ADMIN_ROLES = new Set(["tenant-admin", "system-administrator"]);
const BUILTIN_MODULES: Readonly<Record<string, boolean>> = {
  me: true,
  profile: true,
  documents: true,
  directory: true,
  team: true,
  leave: true,
  attendance: false,
  schedule: false,
  approvals: true,
  payslips: false,
  notifications: true,
  ask: false,
};

interface BuiltinNavItem {
  key: string;
  label: string;
  icon?: string | undefined;
  routeId?: string | undefined;
  permission?: string | undefined;
  module?: string | undefined;
  badge?: unknown;
  children?: readonly BuiltinNavItem[] | undefined;
}

/** The api-side mirror of `apps/web/src/config/nav.ts` (api can never import
 *  web). Keys are stable slugs; only `to`-bearing entries carry route ids. */
export const BUILTIN_NAV: readonly {
  key: string;
  title: string;
  items: readonly BuiltinNavItem[];
}[] = [
  {
    key: "workspace",
    title: "Workspace",
    items: [
      {
        key: "dashboard",
        label: "Dashboard",
        icon: "LayoutDashboard",
        routeId: "dashboard",
      },
      {
        key: "notifications",
        label: "Notifications",
        icon: "Bell",
        routeId: "notifications",
        module: "notifications",
        badge: { kind: "count", source: "unreadNotifications" },
      },
    ],
  },
  {
    key: "hr",
    title: "HR",
    items: [
      {
        key: "people",
        label: "People",
        icon: "Users",
        children: [
          {
            key: "employee",
            label: "Employees",
            routeId: "employees",
            permission: "employee:read",
          },
          { key: "clients", label: "Clients" },
          { key: "contacts", label: "Contacts" },
          { key: "suppliers", label: "Suppliers" },
        ],
      },
      {
        key: "recruitment",
        label: "Recruitment",
        icon: "Inbox",
        children: [
          { key: "job-orders", label: "Job Orders" },
          { key: "post-jobs", label: "Post Jobs" },
          { key: "recruitment-settings", label: "Settings" },
        ],
      },
      {
        key: "onboarding",
        label: "Onboarding",
        icon: "Inbox",
        children: [
          { key: "shortlists", label: "Shortlists" },
          { key: "interviews", label: "Interviews" },
          { key: "employee-checks", label: "Employee Checks" },
          { key: "onboard", label: "Onboard" },
        ],
      },
      { key: "benefits", label: "Benefits", icon: "ShieldCheck" },
      {
        key: "training-development",
        label: "Training & Development",
        icon: "CalendarCheck",
      },
      { key: "termination", label: "Termination", icon: "CircleUserRound" },
    ],
  },
  {
    key: "time-leave",
    title: "Time & Leave",
    items: [
      {
        key: "leave",
        label: "Leave",
        icon: "CalendarDays",
        routeId: "leave",
        module: "leave",
      },
      {
        key: "approvals",
        label: "Approvals",
        icon: "Inbox",
        routeId: "approvals",
        module: "approvals",
      },
      {
        key: "team",
        label: "Team",
        icon: "Users",
        routeId: "team",
        permission: "team:read",
        module: "leave",
      },
      { key: "attendance", label: "Time & Attendance", icon: "Clock3" },
    ],
  },
  {
    key: "payroll",
    title: "Payroll",
    items: [
      { key: "payroll", label: "Payroll Processing", icon: "Wallet" },
      { key: "billing", label: "Billing", icon: "FileSpreadsheet" },
    ],
  },
  {
    key: "reports",
    title: "Reports",
    items: [
      {
        key: "admin-reports",
        label: "Reports",
        icon: "FileSpreadsheet",
        routeId: "admin-reports",
        permission: "report:read",
      },
    ],
  },
  {
    key: "administration",
    title: "Administration",
    items: [
      {
        key: "studio",
        label: "Studio",
        icon: "LayoutGrid",
        permission: "studio:read",
        children: [
          { key: "studio-fields", label: "Fields", routeId: "studio-fields" },
          {
            key: "studio-forms",
            label: "Form Builder",
            routeId: "studio-forms",
          },
          {
            key: "studio-menus",
            label: "Menu Builder",
            routeId: "studio-menus",
          },
          {
            key: "studio-dashboards",
            label: "Dashboard Builder",
            routeId: "studio-dashboards",
          },
          {
            key: "studio-themes",
            label: "Theme Builder",
            routeId: "studio-themes",
          },
          {
            key: "studio-layout",
            label: "Layout Builder",
            routeId: "studio-layout",
          },
          {
            key: "studio-definitions",
            label: "Import/Export",
            routeId: "studio-definitions",
          },
        ],
      },
      {
        key: "security",
        label: "Security",
        icon: "ShieldCheck",
        permission: "settings:write",
        children: [
          { key: "security-groups", label: "Groups" },
          { key: "security-roles", label: "Roles" },
          { key: "security-password-policy", label: "Password Policy" },
          { key: "security-2fa", label: "2FA" },
          { key: "security-sso", label: "SSO" },
        ],
      },
      {
        key: "maintenance",
        label: "Maintenance",
        icon: "Settings2",
        children: [
          {
            key: "admin-workflows",
            label: "Workflows",
            routeId: "admin-workflows",
            permission: "workflow:read",
          },
          {
            key: "admin-leave",
            label: "Leave configuration",
            routeId: "admin-leave",
            permission: "leave:read",
            module: "leave",
          },
          {
            key: "admin-lookup-data",
            label: "Lookup Data",
            routeId: "admin-lookup-data",
            permission: "lookup-data:read",
          },
          {
            key: "admin-record-locks",
            label: "Locked records",
            routeId: "admin-record-locks",
            permission: "record-locks:read",
          },
        ],
      },
    ],
  },
];

function iso(value: Date | null): string | null {
  return value === null ? null : value.toISOString();
}

function definitionSkeleton(row: {
  tenantId: string;
  id: string;
  key: string;
  version: number;
  status: string;
  schemaVersion: number;
  publishedAt: Date | null;
  publishedBy: string | null;
  createdAt: Date;
  updatedAt: Date;
  createdBy: string | null;
  deletedAt: Date | null;
  purgedAt: Date | null;
  name?: string | null | undefined;
  isWorkspace?: boolean | undefined;
  baseVersion?: number | null | undefined;
}): Record<string, unknown> {
  return {
    tenantId: row.tenantId,
    id: row.id,
    key: row.key,
    ...(row.name === undefined ? {} : { name: row.name }),
    ...(row.isWorkspace === undefined
      ? {}
      : {
          isWorkspace: row.isWorkspace,
          baseVersion: row.baseVersion ?? null,
        }),
    version: row.version,
    status: row.status,
    schemaVersion: row.schemaVersion,
    publishedAt: iso(row.publishedAt),
    publishedBy: row.publishedBy,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    createdBy: row.createdBy,
    deletedAt: iso(row.deletedAt),
    purgedAt: iso(row.purgedAt),
  };
}

function versionIssue(
  kind: keyof typeof SCHEMA_VERSIONS,
  version: number,
): string | undefined {
  if (version > SCHEMA_VERSIONS[kind]) return SCHEMA_VERSION_UNSUPPORTED;
  if (version < decoderFloor(kind)) return SCHEMA_VERSION_BELOW_FLOOR;
  return undefined;
}

function mark(reason: string): { unresolved: true; reason: string } {
  return { unresolved: true, reason };
}

/** Reference/file values name uuid primary keys — a malformed value must
 *  fail as a typed `bad-value-type` BEFORE any lookup reaches Postgres,
 *  whose uuid-comparison error (22P02) would otherwise surface as an
 *  untyped 500 instead of the §10 grammar's 422. */
const UUID_SHAPE =
  /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

/** The custom-field types whose values are entity/file references carrying
 *  `{id, displayName}` pairs in resolved descriptors (§4.3). */
const REFERENCE_TYPES = new Set([
  "employee-ref",
  "department-ref",
  "location-ref",
  "file",
  "image",
]);

function objectOrEmpty(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/** Does a visibility/read-only rule depend on any field key the filtered
 *  descriptor omitted? Literal booleans carry no dependency. */
function conditionUsesOmittedField(
  rule: ConditionOrLiteralBoolean | undefined,
  omittedFieldKeys: ReadonlySet<string>,
): boolean {
  return (
    typeof rule === "object" &&
    rule !== null &&
    collectConditionFields(rule).some((field) => omittedFieldKeys.has(field))
  );
}

type RuleDependencyPruning = {
  /** Seed unavailable inputs plus every control pruned through the cascade. */
  unavailableFieldKeys: Set<string>;
  /** Non-seed controls the cascade removed (descriptor filtering). */
  prunedFieldKeys: Set<string>;
  /** Sections whose visibility rule cannot be evaluated. */
  prunedSectionKeys: Set<string>;
};

/** Compute the rule-dependency closure shared by filtered descriptors and
 *  write validation. Seeds are inputs the caller cannot use (filtered away,
 *  unresolved, or otherwise unreadable); the closure then cascades through
 *  visibility/read-only rules because a pruned control is itself unavailable
 *  as an input to downstream rules. The unavailable set is computed to its
 *  fixpoint BEFORE anything is classified against it — assigning outcomes
 *  mid-iteration would make them depend on form ordering. */
function pruneRuleDependents(
  sections: readonly ResolvedFormSection[],
  seedUnavailableFieldKeys: ReadonlySet<string>,
): RuleDependencyPruning {
  const unavailableFieldKeys = new Set(seedUnavailableFieldKeys);
  let changed = true;
  while (changed) {
    changed = false;
    for (const section of sections) {
      const sectionHidden = conditionUsesOmittedField(
        section.visibility,
        unavailableFieldKeys,
      );
      for (const field of section.fields) {
        if (unavailableFieldKeys.has(field.key)) continue;
        if (
          sectionHidden ||
          conditionUsesOmittedField(field.visibility, unavailableFieldKeys) ||
          conditionUsesOmittedField(field.readOnly, unavailableFieldKeys)
        ) {
          unavailableFieldKeys.add(field.key);
          changed = true;
        }
      }
    }
  }
  const prunedFieldKeys = new Set<string>();
  const prunedSectionKeys = new Set<string>();
  for (const section of sections) {
    if (conditionUsesOmittedField(section.visibility, unavailableFieldKeys))
      prunedSectionKeys.add(section.key);
    for (const field of section.fields) {
      if (
        !seedUnavailableFieldKeys.has(field.key) &&
        unavailableFieldKeys.has(field.key)
      )
        prunedFieldKeys.add(field.key);
    }
  }
  return { unavailableFieldKeys, prunedFieldKeys, prunedSectionKeys };
}

function accessFromConfig(config: unknown): FieldAccess | undefined {
  const access = objectOrEmpty(config)["access"];
  return typeof access === "object" && access !== null
    ? (access as FieldAccess)
    : undefined;
}

function displayName(parts: {
  preferredName?: string | null;
  firstName?: string | null;
  lastName?: string | null;
  name?: string | null;
  originalName?: string | null;
}): string {
  if (parts.preferredName != null && parts.preferredName !== "")
    return parts.preferredName;
  if (parts.name != null && parts.name !== "") return parts.name;
  if (parts.originalName != null && parts.originalName !== "")
    return parts.originalName;
  return [parts.firstName, parts.lastName]
    .filter((v) => v != null && v !== "")
    .join(" ");
}

function canonicalAxisHash(caller: StudioCaller): string {
  const p = caller.principal;
  const grants = p.scope.grants.map((g) => ({
    roleKey: g.roleKey,
    keys: [...g.keys].sort(),
    scopeType: g.scopeType,
    scopeDepartmentId: g.scopeDepartmentId,
    scopeLocationId: g.scopeLocationId,
    scopeManagerId: g.scopeManagerId,
    scopeGroupId: g.scopeGroupId,
  }));
  return createHash("sha256")
    .update(
      JSON.stringify({
        userId: p.userId,
        roles: [...p.roles].sort(),
        permissions: [...p.permissions].sort(),
        grants,
        subjectEmployeeId: caller.subjectEmployeeId ?? null,
        modules: caller.modules ?? null,
        locale: caller.locale ?? "en",
      }),
    )
    .digest("hex");
}

function pathGet(root: unknown, dotted: string): unknown {
  let current = root;
  for (const part of dotted.split(".")) {
    if (typeof current !== "object" || current === null) return undefined;
    current = (current as Record<string, unknown>)[part];
  }
  return current;
}

@Injectable()
export class StudioEngineService {
  constructor(
    @Inject(StudioRepository) private readonly repo: StudioRepository,
    @Inject(ScopeResolver) private readonly scopeResolver: ScopeResolver,
  ) {}

  private readonly cache = new Map<string, unknown>();

  /* Bound on cached descriptor skeletons. The cache key embeds the
   * caller-axis hash (canonicalAxisHash covers userId/roles/permissions/
   * grants), so an unbounded map grows with users × forms × tenants —
   * a memory-exhaustion surface any authenticated member can inflate by
   * resolving forms. LRU eviction bounds memory at the cost of hit rate
   * only: correctness never depends on an entry surviving (read-through
   * produce + the write-path invalidation hooks are the coherence
   * contract either way). */
  private static readonly CACHE_MAX_ENTRIES = 512;

  private cacheGet(key: string): unknown {
    const value = this.cache.get(key);
    if (value !== undefined) {
      // Refresh recency — Map iteration is insertion-ordered, so the
      // eviction victim is always the first key.
      this.cache.delete(key);
      this.cache.set(key, value);
    }
    return value;
  }

  private cacheSet(key: string, value: unknown): void {
    this.cache.delete(key);
    this.cache.set(key, value);
    while (this.cache.size > StudioEngineService.CACHE_MAX_ENTRIES) {
      const oldest = this.cache.keys().next();
      if (oldest.done === true) break;
      this.cache.delete(oldest.value);
    }
  }

  withTx<T>(fn: (tx: BusinessTx) => Promise<T>): Promise<T> {
    return this.repo.withTx(fn);
  }

  private cacheKey(tenantId: string, parts: readonly string[]): string {
    return [tenantId, ...parts].join("\u0000");
  }

  /** P4-T5's write-service hook: a composite definition mutation evicts that
   *  `(tenant, kind, key)` descriptor family. Theme and layout descriptors
   *  cache under the `active` indirection regardless of the selected def's
   *  key (the TenantSetting names the def at resolve time), so a mutation of
   *  ANY theme/layout def must evict the kind's whole family — key-scoped
   *  eviction would miss the `active` entry the resolver actually populated. */
  invalidateDefinition(tenantId: string, kind: string, key: string): void {
    const family = kind === "theme" || kind === "layout" ? [kind] : [kind, key];
    const prefix = this.cacheKey(tenantId, family);
    for (const keyOfCache of [...this.cache.keys()]) {
      if (keyOfCache.startsWith(prefix)) this.cache.delete(keyOfCache);
    }
  }

  /** Custom-field atoms are embedded in form descriptors — a field mutation
   *  conservatively evicts the tenant's form cache for the atom's target. */
  invalidateCustomField(tenantId: string, target: string): void {
    this.invalidateDefinition(tenantId, "form", target);
  }

  /** Setting writes evict the affected descriptor families. Label overrides
   *  are embedded in form skeletons, so they conservatively evict every
   *  tenant form descriptor; theme/layout keep their narrower families. */
  invalidateSetting(
    tenantId: string,
    settingKey: "studio.activeTheme" | "studio.layout" | "studio.labels",
  ): void {
    if (settingKey === "studio.labels") {
      const prefix = this.cacheKey(tenantId, ["form"]);
      for (const keyOfCache of [...this.cache.keys()]) {
        if (keyOfCache.startsWith(prefix)) this.cache.delete(keyOfCache);
      }
      return;
    }
    this.invalidateDefinition(
      tenantId,
      settingKey === "studio.activeTheme" ? "theme" : "layout",
      "active",
    );
  }

  invalidateTenant(tenantId: string): void {
    const prefix = `${tenantId}\u0000`;
    for (const key of [...this.cache.keys()]) {
      if (key.startsWith(prefix)) this.cache.delete(key);
    }
  }

  clearCache(): void {
    this.cache.clear();
  }

  /** The `02` §9 cache read-through, rollback-safe by construction. Cache
   *  READS are always safe — entries only ever reflect committed state —
   *  but a cache WRITE inside a caller-supplied tx would publish a
   *  descriptor derived from that tx's uncommitted writes, surviving its
   *  rollback. Writes therefore happen only for engine-owned txs, after
   *  `withTx` has resolved (commit completed). Composition callers riding
   *  their own tx get fresh produce + cache hits, never new entries; the
   *  write-path invalidation hooks stay the coherence contract either way.
   *  `embellish` runs per request inside the tx on the (possibly cached)
   *  skeleton — per-record state like reference labels never enters the
   *  cache, so it stays exactly as fresh as the requesting tx. */
  private async cacheReadThrough<S, R = S>(
    tx: BusinessTx | undefined,
    tenantId: string,
    parts: readonly string[],
    produce: (trx: BusinessTx) => Promise<S>,
    embellish?: (trx: BusinessTx, skeleton: S) => Promise<R>,
  ): Promise<R> {
    const key = this.cacheKey(tenantId, parts);
    let produced: S | undefined;
    const run = async (trx: BusinessTx): Promise<R> => {
      let skeleton = this.cacheGet(key) as S | undefined;
      if (skeleton === undefined) {
        skeleton = await produce(trx);
        produced = skeleton;
      }
      return embellish !== undefined
        ? embellish(trx, skeleton)
        : (skeleton as unknown as R);
    };
    if (tx !== undefined) return run(tx);
    const out = await this.repo.withTx(run);
    if (produced !== undefined) this.cacheSet(key, produced);
    return out;
  }

  private unboundedGrant(scope: EmployeeScope, key: string): boolean {
    return scope.grants.some(
      (grant) => grant.keys.has(key) && grant.employees === "all",
    );
  }

  private subjectFor(
    surfaceAxis: string,
    caller: StudioCaller,
    scope: EmployeeScope,
  ): string | undefined {
    return (
      caller.subjectEmployeeId ??
      (surfaceAxis === "self" ? scope.ownEmployeeId : undefined)
    );
  }

  private axisHolds(
    axis: string,
    caller: StudioCaller,
    scope: EmployeeScope,
    subjectEmployeeId: string | undefined,
  ): boolean {
    if (axis === "admin") {
      return [...caller.principal.roles].some((role) => ADMIN_ROLES.has(role));
    }
    if (axis === "self") {
      return (
        subjectEmployeeId !== undefined &&
        subjectEmployeeId === scope.ownEmployeeId
      );
    }
    if (axis === "manager") {
      return (
        subjectEmployeeId !== undefined &&
        scopeCovers(scope, subjectEmployeeId, "team:read")
      );
    }
    if (axis.startsWith("permission:")) {
      const key = axis.slice("permission:".length);
      return subjectEmployeeId === undefined
        ? this.unboundedGrant(scope, key)
        : scopeCovers(scope, subjectEmployeeId, key);
    }
    return false;
  }

  private groupReadHolds(
    group: string,
    scope: EmployeeScope,
    subjectEmployeeId: string | undefined,
  ): boolean {
    if (subjectEmployeeId !== undefined) {
      return scopeGroupRead(scope, group as never, subjectEmployeeId);
    }
    const key = `${group}:read`;
    return this.unboundedGrant(scope, key);
  }

  /** config-engine §4.4's custom-value hard gate: the employee-core
   *  self column does not substitute for a custom field's `<group>:read`
   *  grant — the own-read exemption covers audit noise, never access. */
  private customGroupReadHolds(
    group: string,
    scope: EmployeeScope,
    subjectEmployeeId: string | undefined,
  ): boolean {
    const key = `${group}:read`;
    if (subjectEmployeeId !== undefined) {
      return scopeCovers(scope, subjectEmployeeId, key);
    }
    return this.unboundedGrant(scope, key);
  }

  private groupWriteHolds(
    group: string,
    scope: EmployeeScope,
    subjectEmployeeId: string | undefined,
  ): boolean {
    if (subjectEmployeeId !== undefined) {
      return scopeGroupWrite(scope, group as never, subjectEmployeeId);
    }
    return this.unboundedGrant(scope, `${group}:write`);
  }

  private modules(caller: StudioCaller): Readonly<Record<string, boolean>> {
    return caller.modules ?? BUILTIN_MODULES;
  }

  private async decodeParent(
    kind: keyof typeof SCHEMA_VERSIONS,
    row: Parameters<typeof definitionSkeleton>[0],
    extra: Record<string, unknown> = {},
  ): Promise<{
    parsed?: Record<string, unknown> | undefined;
    issue?: string | undefined;
  }> {
    const versioned = { ...definitionSkeleton(row), ...extra };
    const direct = versionIssue(kind, row.schemaVersion);
    if (direct !== undefined) return { issue: direct };
    try {
      return {
        parsed: decodeDef(kind, row.schemaVersion, versioned) as Record<
          string,
          unknown
        >,
      };
    } catch {
      return { issue: "bad-value-type" };
    }
  }

  private async resolveReference(
    tx: BusinessTx,
    type: string,
    id: string,
  ): Promise<ResolvedReference | undefined> {
    if (type === "employee-ref") {
      const row = await this.repo.findEmployeeById(tx, id);
      return row === undefined
        ? undefined
        : { id, displayName: displayName(row) };
    }
    if (type === "department-ref") {
      const row = await this.repo.findDepartmentById(tx, id);
      return row === undefined ? undefined : { id, displayName: row.name };
    }
    if (type === "location-ref") {
      const row = await this.repo.findLocationById(tx, id);
      return row === undefined ? undefined : { id, displayName: row.name };
    }
    if (type === "file" || type === "image") {
      const row = await this.repo.findFileObjectById(tx, id);
      return row === undefined
        ? undefined
        : { id, displayName: row.originalName };
    }
    return undefined;
  }

  private compileFormRows(args: {
    target: FormTarget;
    surfaceAxis: string;
    source: DescriptorSource;
    definition?:
      | { id: string; key: string; version: number; schemaVersion: number }
      | undefined;
    sections: readonly {
      key: string;
      title: string;
      position: number;
      collapsible?: boolean | undefined;
      visibility?: unknown;
      schemaVersion?: number | undefined;
    }[];
    fields: readonly {
      formSectionId?: string | undefined;
      sectionKey?: string | undefined;
      key: string;
      position: number;
      bindingKind: "builtin" | "custom";
      bindingRef: string;
      overrides?: unknown;
      schemaVersion?: number | undefined;
      /** Internal marker distinguishing the canonical builtin fallback label
       *  from a tenant-authored arrangement label override. */
      canonicalDefault?: boolean | undefined;
    }[];
    labelResolver?:
      ((bindingRef: string, fallback: string) => string) | undefined;
    custom: ReadonlyMap<string, CustomFieldDefinition>;
    missingCustom: ReadonlySet<string>;
    caller: StudioCaller;
    scope: EmployeeScope;
    subjectEmployeeId: string | undefined;
    applyAxisFilter: boolean;
  }): ResolvedFormDescriptor {
    const bindings = FIELD_BINDINGS[args.target];
    const bySection = new Map<string, ResolvedFormSection>();
    const sectionOrder: ResolvedFormSection[] = [];
    for (const section of [...args.sections].sort(
      (a, b) => a.position - b.position,
    )) {
      const out: ResolvedFormSection = {
        key: section.key,
        title: section.title,
        position: section.position,
        collapsible: section.collapsible ?? false,
        ...(section.visibility == null
          ? {}
          : { visibility: section.visibility as ConditionOrLiteralBoolean }),
        fields: [],
      };
      const issue = versionIssue(
        "form",
        section.schemaVersion ?? SCHEMA_VERSIONS.form,
      );
      if (issue !== undefined) Object.assign(out, mark(issue));
      bySection.set(section.key, out);
      sectionOrder.push(out);
    }

    const boundBuiltins = new Set(
      args.fields
        .filter((f) => f.bindingKind === "builtin")
        .map((f) => f.bindingRef),
    );
    const allFields = [...args.fields];
    // §2.3/§7.3 — a definition is an arrangement layer, not a replacement
    // form: canonical builtin placements materialize for bindings the def
    // never named. The arrangement layer also owns the key namespace: a
    // configured field that claims an unbound builtin's canonical key wins
    // it — materializing the builtin under the taken key would duplicate
    // the key and collapse the rule/value maps keyed on it.
    const claimedKeys = new Set(args.fields.map((f) => f.key));
    for (const section of DEFAULT_FORMS[args.target].sections) {
      for (const field of section.fields) {
        if (boundBuiltins.has(field.bindingRef) || claimedKeys.has(field.key))
          continue;
        allFields.push({
          sectionKey: section.key,
          key: field.key,
          position: field.position + 1000,
          bindingKind: "builtin",
          bindingRef: field.bindingRef,
          overrides: { label: field.label },
          canonicalDefault: true,
        });
      }
      if (!bySection.has(section.key)) {
        const out: ResolvedFormSection = {
          key: section.key,
          title: section.title,
          position: section.position + 1000,
          collapsible: false,
          fields: [],
        };
        bySection.set(section.key, out);
        sectionOrder.push(out);
      }
    }

    const omittedFieldKeys = new Set<string>();
    for (const field of allFields) {
      const sectionKey =
        field.sectionKey ??
        args.sections.find(
          (s) => (s as { id?: string }).id === field.formSectionId,
        )?.key;
      const section =
        sectionKey === undefined ? undefined : bySection.get(sectionKey);
      if (section === undefined) continue;
      const overrides = objectOrEmpty(field.overrides);
      const binding =
        field.bindingKind === "builtin" &&
        Object.hasOwn(bindings, field.bindingRef)
          ? bindings[field.bindingRef as keyof typeof bindings]
          : undefined;
      const custom =
        field.bindingKind === "custom"
          ? args.custom.get(field.bindingRef)
          : undefined;
      let type: FieldType | undefined;
      let group: string | undefined;
      let writable = true;
      let access: FieldAccess | undefined;
      let config: unknown;
      let unresolvedReason: string | undefined;
      if (field.bindingKind === "builtin") {
        if (binding === undefined) unresolvedReason = "unknown-binding";
        else {
          type = binding.valueType;
          group = "group" in binding ? binding.group : undefined;
          writable = binding.writable;
        }
      } else {
        if (custom === undefined) {
          unresolvedReason = "unknown-field";
        } else {
          /* Even a dangling custom binding keeps using the atom's metadata
           * for audience filtering when the row still exists (notably a
           * deactivated atom): deactivation makes the binding unresolved,
           * never more visible. */
          type = custom.type;
          group = custom.fieldGroup ?? undefined;
          config = custom.config;
          access = accessFromConfig(custom.config) ?? DEFAULT_FIELD_ACCESS;
          if (args.missingCustom.has(field.bindingRef))
            unresolvedReason = "unknown-field";
        }
      }
      /* §9.2 — axes are the field's INTRINSIC audience: arrangement may
       * narrow, never widen. The write-time tighten-only check freezes
       * into the published row, but the field def's config can tighten
       * afterwards (revocation). Compose at resolve time: an override
       * applies only while it remains a narrowing of the CURRENT config
       * access; once the intrinsic gate tightens past it, the intrinsic
       * gate wins — revocation can never be defeated by a frozen
       * published override. Builtins carry no intrinsic axis, so their
       * override is the only gate. */
      const overrideAccess = overrides["access"] as FieldAccess | undefined;
      if (overrideAccess !== undefined) {
        if (custom === undefined) {
          access = overrideAccess;
        } else {
          const intrinsic =
            accessFromConfig(custom.config) ?? DEFAULT_FIELD_ACCESS;
          access =
            accessAxisIsSubset(overrideAccess.read, intrinsic.read) &&
            accessAxisIsSubset(overrideAccess.write, intrinsic.write)
              ? overrideAccess
              : intrinsic;
        }
      }
      const childIssue = versionIssue(
        "form",
        field.schemaVersion ?? SCHEMA_VERSIONS.form,
      );
      if (childIssue !== undefined) unresolvedReason = childIssue;

      const visibleToCaller = (() => {
        if (!args.applyAxisFilter) return true;
        // A custom atom that cannot be decoded at all carries no access
        // rules to enforce; a filtered descriptor fails closed rather
        // than trusting arrangement overrides or exposing the binding.
        if (field.bindingKind === "custom" && custom === undefined)
          return false;
        if (
          access !== undefined &&
          !this.axisHolds(
            access.read,
            args.caller,
            args.scope,
            args.subjectEmployeeId,
          )
        )
          return false;
        if (
          group !== undefined &&
          !(field.bindingKind === "custom"
            ? this.customGroupReadHolds(
                group,
                args.scope,
                args.subjectEmployeeId,
              )
            : this.groupReadHolds(group, args.scope, args.subjectEmployeeId))
        )
          return false;
        return true;
      })();
      if (!visibleToCaller) {
        omittedFieldKeys.add(field.key);
        continue;
      }

      const required = overrides["required"] === true;
      const validation = { ...objectOrEmpty(overrides["validation"]) };
      if (required) validation["required"] = true;
      const out: ResolvedFormField = {
        key: field.key,
        position: field.position,
        bindingKind: field.bindingKind,
        bindingRef: field.bindingRef,
        ...(field.bindingKind === "custom"
          ? { valueKey: field.bindingRef }
          : {}),
        ...(type === undefined ? {} : { type }),
        label:
          typeof overrides["label"] === "string"
            ? field.canonicalDefault === true &&
              args.labelResolver !== undefined
              ? args.labelResolver(field.bindingRef, overrides["label"])
              : overrides["label"]
            : (custom?.label ?? field.bindingRef),
        ...(typeof overrides["helpText"] === "string" ||
        custom?.helpText != null
          ? {
              helpText:
                (overrides["helpText"] as string | undefined) ??
                custom?.helpText ??
                undefined,
            }
          : {}),
        ...(typeof overrides["placeholder"] === "string"
          ? { placeholder: overrides["placeholder"] as string }
          : {}),
        ...(Object.hasOwn(overrides, "default")
          ? { default: overrides["default"] }
          : {}),
        required,
        readOnly:
          binding?.writable === false
            ? true
            : ((overrides["readOnly"] as
                ConditionOrLiteralBoolean | undefined) ?? false),
        ...(overrides["visibility"] === undefined
          ? {}
          : {
              visibility: overrides["visibility"] as ConditionOrLiteralBoolean,
            }),
        validation,
        ...(access === undefined ? {} : { access }),
        ...(group === undefined ? {} : { group }),
        writable,
        ...(config === undefined ? {} : { config }),
        ...(typeof config === "object" &&
        config !== null &&
        Array.isArray((config as Record<string, unknown>)["options"])
          ? {
              options: (config as { options: { key: string; label: string }[] })
                .options,
            }
          : {}),
      };
      if (unresolvedReason !== undefined) {
        Object.assign(out, mark(unresolvedReason));
        // Renderers skip unresolved bindings and reads omit their values, so
        // they are unavailable as rule inputs even when the mark itself is
        // visible to this caller.
        omittedFieldKeys.add(field.key);
      }
      section.fields.push(out);
    }
    for (const section of sectionOrder)
      section.fields.sort((a, b) => a.position - b.position);

    /* A filtered descriptor must never carry a rule whose input fields were
     * themselves filtered away: the client cannot evaluate such a rule,
     * while the write gate evaluates it against the full server-side record.
     * Drop dependent fields/sections fail-closed through the same pruning
     * closure the write gate consumes. */
    if (args.applyAxisFilter && omittedFieldKeys.size > 0) {
      const pruning = pruneRuleDependents(sectionOrder, omittedFieldKeys);
      for (
        let sectionIndex = sectionOrder.length - 1;
        sectionIndex >= 0;
        sectionIndex--
      ) {
        const section = sectionOrder[sectionIndex]!;
        if (pruning.prunedSectionKeys.has(section.key)) {
          sectionOrder.splice(sectionIndex, 1);
          continue;
        }
        section.fields = section.fields.filter(
          (field) => !pruning.prunedFieldKeys.has(field.key),
        );
      }
    }

    return {
      kind: "form",
      target: args.target,
      surfaceAxis: args.surfaceAxis,
      source: args.source,
      schemaVersion: args.definition?.schemaVersion ?? SCHEMA_VERSIONS.form,
      ...(args.definition === undefined
        ? {}
        : {
            definition: {
              id: args.definition.id,
              key: args.definition.key,
              version: args.definition.version,
            },
          }),
      sections: sectionOrder.sort((a, b) => a.position - b.position),
    };
  }

  private async loadFormDescriptor(
    tx: BusinessTx,
    target: FormTarget,
    surfaceAxis: string,
    caller: StudioCaller,
    applyAxisFilter: boolean,
  ): Promise<{
    descriptor: ResolvedFormDescriptor;
    scope: EmployeeScope;
    subjectEmployeeId?: string | undefined;
  }> {
    const scope = await this.scopeResolver.resolve(tx, caller.principal);
    const subjectEmployeeId = this.subjectFor(surfaceAxis, caller, scope);
    const labelsSetting = await this.repo.getTenantSetting(
      tx,
      STUDIO_LABELS_SETTING_KEY,
    );
    const tenantLabels: TenantLabelOverrides = parseTenantLabelOverrides(
      labelsSetting?.value,
    );
    const locale = caller.locale ?? "en";
    const labelResolver = (bindingRef: string, fallback: string): string => {
      const key = labelKeyForBinding(bindingRef);
      return (
        resolveLabel(key, { locale, tenantOverrides: tenantLabels })?.value ??
        fallback
      );
    };
    const row = await this.repo.findPublishedFormDefinition(tx, target);
    if (row === undefined) {
      const descriptor = this.compileFormRows({
        target,
        surfaceAxis,
        source: "builtin",
        sections: DEFAULT_FORMS[target].sections.map((s) => ({
          key: s.key,
          title: s.title,
          position: s.position,
        })),
        fields: DEFAULT_FORMS[target].sections.flatMap((s) =>
          s.fields.map((f) => ({
            sectionKey: s.key,
            key: f.key,
            position: f.position,
            bindingKind: "builtin" as const,
            bindingRef: f.bindingRef,
            overrides: { label: f.label },
            canonicalDefault: true,
          })),
        ),
        custom: new Map(),
        missingCustom: new Set(),
        labelResolver,
        caller,
        scope,
        subjectEmployeeId,
        applyAxisFilter,
      });
      return { descriptor, scope, subjectEmployeeId };
    }

    const parent = await this.decodeParent("form", row);
    if (parent.issue !== undefined) {
      return {
        descriptor: {
          kind: "form",
          target,
          surfaceAxis,
          source: "definition",
          schemaVersion: row.schemaVersion,
          definition: { id: row.id, key: row.key, version: row.version },
          sections: [],
          ...mark(parent.issue),
        },
        scope,
        subjectEmployeeId,
      };
    }
    const sections = await this.repo.listFormSections(tx, row.id);
    const fields = await this.repo.listFormFieldsBySectionIds(
      tx,
      sections.map((s) => s.id),
    );
    const customKeys = [
      ...new Set(
        fields
          .filter((f) => f.bindingKind === "custom")
          .map((f) => f.bindingRef),
      ),
    ];
    const customRows = await this.repo.listCustomFieldDefinitionsByKeys(
      tx,
      target,
      customKeys,
    );
    const custom = new Map<string, CustomFieldDefinition>();
    const missingCustom = new Set(customKeys);
    for (const atom of customRows) {
      // §7.2/§6.3 — a deactivated/archived/purged atom is a dangling ref at
      // resolve: the binding stays on the form and marks unresolved, values
      // already stored degrade per §4.2's persistence posture. The atom is
      // still decoded when its row exists so its access/group metadata keeps
      // filtering the dangling binding — deactivation must never widen the
      // audience that can see the binding's key, label, or overrides.
      const dangling =
        atom.active !== true ||
        atom.deletedAt !== null ||
        atom.purgedAt !== null;
      if (!dangling) missingCustom.delete(atom.key);
      const versioned = {
        tenantId: atom.tenantId,
        id: atom.id,
        key: atom.key,
        target: atom.target,
        type: atom.type,
        label: atom.label,
        helpText: atom.helpText,
        fieldGroup: atom.fieldGroup,
        config: atom.config,
        active: atom.active,
        schemaVersion: atom.schemaVersion,
        createdAt: atom.createdAt.toISOString(),
        updatedAt: atom.updatedAt.toISOString(),
        createdBy: atom.createdBy,
        deletedAt: iso(atom.deletedAt),
        purgedAt: iso(atom.purgedAt),
      };
      const issue = versionIssue("field", atom.schemaVersion);
      if (issue !== undefined) continue;
      try {
        custom.set(
          atom.key,
          decodeDef(
            "field",
            atom.schemaVersion,
            versioned,
          ) as CustomFieldDefinition,
        );
      } catch {
        // A drifted atom stays absent from the live map; the binding marks unknown-field.
      }
    }
    for (const atom of customRows) {
      if (!custom.has(atom.key)) missingCustom.add(atom.key);
    }
    const descriptor = this.compileFormRows({
      target,
      surfaceAxis,
      source: "definition",
      definition: {
        id: row.id,
        key: row.key,
        version: row.version,
        schemaVersion: row.schemaVersion,
      },
      sections: sections.map(
        (s) =>
          ({
            id: s.id,
            key: s.key,
            title: s.title,
            position: s.position,
            collapsible: s.collapsible,
            visibility: s.visibility,
            schemaVersion: s.schemaVersion,
          }) as never,
      ),
      fields: fields.map((f) => ({
        formSectionId: f.formSectionId,
        key: f.key,
        position: f.position,
        bindingKind: f.bindingKind as "builtin" | "custom",
        bindingRef: f.bindingRef,
        overrides: f.overrides,
        schemaVersion: f.schemaVersion,
      })),
      custom,
      missingCustom,
      labelResolver,
      caller,
      scope,
      subjectEmployeeId,
      applyAxisFilter,
    });
    return { descriptor, scope, subjectEmployeeId };
  }

  /** §4.3 — resolved descriptors carry `{id, displayName}` pairs so
   *  renderers never re-fetch. The cache stores the per-axis skeleton only;
   *  the pairs are per-record state, resolved fresh inside the requesting
   *  tx on every call and applied to a COPY — the cached skeleton never
   *  mutates. Stored refs resolve with no liveness filter: archived rows
   *  keep their display names as history (§4.3's persistence posture); a
   *  purged or absent row leaves the pair off and the renderer falls back
   *  to the raw value. */
  private async embellishFormReferences(
    tx: BusinessTx,
    skeleton: ResolvedFormDescriptor,
    subjectEmployeeId: string | undefined,
  ): Promise<ResolvedFormDescriptor> {
    if (subjectEmployeeId === undefined) return skeleton;
    const candidates: { bindingRef: string; type: string }[] = [];
    for (const section of skeleton.sections) {
      for (const field of section.fields) {
        if (
          field.bindingKind === "custom" &&
          field.type !== undefined &&
          REFERENCE_TYPES.has(field.type)
        )
          candidates.push({ bindingRef: field.bindingRef, type: field.type });
      }
    }
    if (candidates.length === 0) return skeleton;
    const employee = await this.repo.findEmployeeById(tx, subjectEmployeeId);
    if (employee === undefined) return skeleton;
    const blob =
      typeof employee.customFields === "object" &&
      employee.customFields !== null
        ? (employee.customFields as Record<string, unknown>)
        : {};
    const resolved = new Map<string, ResolvedReference>();
    for (const candidate of candidates) {
      if (resolved.has(candidate.bindingRef)) continue;
      const value = blob[candidate.bindingRef];
      if (typeof value !== "string" || !UUID_SHAPE.test(value)) continue;
      const reference = await this.resolveReference(tx, candidate.type, value);
      if (reference !== undefined)
        resolved.set(candidate.bindingRef, reference);
    }
    if (resolved.size === 0) return skeleton;
    return {
      ...skeleton,
      sections: skeleton.sections.map((section) => ({
        ...section,
        fields: section.fields.map((field) => {
          if (field.bindingKind !== "custom") return field;
          const reference = resolved.get(field.bindingRef);
          return reference === undefined ? field : { ...field, reference };
        }),
      })),
    };
  }

  async resolveForm(
    target: FormTarget,
    surfaceAxis: StudioSurfaceAxis,
    caller: StudioCaller,
    tx?: BusinessTx,
  ): Promise<ResolvedFormDescriptor> {
    const tenantId = caller.principal.tenantId;
    return this.cacheReadThrough(
      tx,
      tenantId,
      ["form", target, surfaceAxis, canonicalAxisHash(caller)],
      async (trx) => {
        const loaded = await this.loadFormDescriptor(
          trx,
          target,
          surfaceAxis,
          caller,
          true,
        );
        return {
          descriptor: loaded.descriptor,
          subjectEmployeeId: loaded.subjectEmployeeId,
        };
      },
      async (trx, skeleton) =>
        this.embellishFormReferences(
          trx,
          skeleton.descriptor,
          skeleton.subjectEmployeeId,
        ),
    );
  }

  /** Compiles the code nav UNFILTERED — gate metadata rides each item so
   *  the post-merge filter pass can apply it. Filtering before the tenant
   *  merge would corrupt key-matching both ways: a tenant override for a
   *  code item the caller cannot see would miss its match and surface as a
   *  "new" link (escaping the code-owned gate entirely), and a tenant gate
   *  could suppress a relabel for a code item the caller CAN see. §2.4's
   *  ownership split only holds when identity-matching precedes gating. */
  private compileBuiltinMenu(): ResolvedMenuGroup[] {
    const compile = (
      item: BuiltinNavItem,
      position: number,
    ): ResolvedMenuItem => {
      const route =
        item.routeId === undefined
          ? undefined
          : NAV_ROUTE_REGISTRY.find((r) => r.routeId === item.routeId);
      const permission =
        item.permission ??
        (route !== undefined && "permission" in route
          ? route.permission
          : undefined);
      const module =
        item.module ??
        (route !== undefined && "module" in route ? route.module : undefined);
      const children = (item.children ?? []).map(compile);
      return {
        key: item.key,
        label: item.label,
        ...(item.icon === undefined ? {} : { icon: item.icon }),
        position,
        ...(item.routeId === undefined ? {} : { routeId: item.routeId }),
        ...(route?.path === undefined ? {} : { path: route.path }),
        ...(permission === undefined ? {} : { requiredPermission: permission }),
        ...(module === undefined ? {} : { requiredModule: module }),
        ...(item.badge === undefined ? {} : { badge: item.badge }),
        source: "builtin",
        children,
      };
    };
    return BUILTIN_NAV.map((group) => ({
      key: group.key,
      title: group.title,
      items: group.items.map(compile),
    }));
  }

  /** Born-filtered (§7.4): items whose effective gates exclude the caller
   *  are absent from the descriptor entirely — never marked, never post-hoc
   *  hidden. Runs AFTER the tenant merge so key-matched overrides inherit
   *  the code item's gates (tenant-specified gates on an override are
   *  inert — §2.4 keeps re-gating impossible) while genuinely new tenant
   *  items gate on their own rows. Emptied groups drop out entirely. */
  private filterMenuGroups(
    groups: readonly ResolvedMenuGroup[],
    caller: StudioCaller,
  ): ResolvedMenuGroup[] {
    const modules = this.modules(caller);
    const filterItem = (
      item: ResolvedMenuItem,
    ): ResolvedMenuItem | undefined => {
      if (
        item.requiredPermission !== undefined &&
        !caller.principal.permissions.has(item.requiredPermission)
      )
        return undefined;
      if (
        item.requiredModule !== undefined &&
        modules[item.requiredModule] !== true
      )
        return undefined;
      const children = item.children
        .map(filterItem)
        .filter((v): v is ResolvedMenuItem => v !== undefined);
      /* Route-less containers with no surviving children are empty
       * chrome and drop; a route-less TENANT leaf drops too — it has no
       * destination and no children, so there is nothing to render (the
       * disabled unshipped affordance is the builtin convention and only
       * applies to code items — tenant children always carry a route).
       * An UNRESOLVED row is exempt: an unknown route compiles to no
       * routeId, but the row is a diagnostic, not empty chrome — the
       * caller must still see why it does not navigate. */
      if (
        item.routeId === undefined &&
        item.unresolved !== true &&
        children.length === 0 &&
        (item.children.length > 0 || item.source === "definition")
      ) {
        return undefined;
      }
      return { ...item, children };
    };
    return groups
      .map((group) => ({
        ...group,
        items: group.items
          .map(filterItem)
          .filter((v): v is ResolvedMenuItem => v !== undefined),
      }))
      .filter((group) => group.items.length > 0);
  }

  private compileTenantMenuItems(
    rows: {
      id: string;
      key: string;
      label: string;
      icon: string | null;
      position: number;
      parentItemId: string | null;
      routeId: string | null;
      badge: unknown;
      requiredPermission: string | null;
      requiredModule: string | null;
      schemaVersion: number;
    }[],
  ): ResolvedMenuItem[] {
    const byParent = new Map<string | null, typeof rows>();
    for (const row of rows) {
      const parent = row.parentItemId ?? null;
      byParent.set(parent, [...(byParent.get(parent) ?? []), row]);
    }
    const compile = (
      row: (typeof rows)[number],
      depth: number,
    ): ResolvedMenuItem => {
      const route =
        row.routeId === null
          ? undefined
          : NAV_ROUTE_REGISTRY.find((r) => r.routeId === row.routeId);
      const permission =
        row.requiredPermission ??
        (route !== undefined && "permission" in route
          ? route.permission
          : undefined);
      const module =
        row.requiredModule ??
        (route !== undefined && "module" in route ? route.module : undefined);
      const children =
        depth < 2
          ? (byParent.get(row.id) ?? [])
              .sort((a, b) => a.position - b.position)
              .map((child) => compile(child, depth + 1))
          : [];
      const out: ResolvedMenuItem = {
        key: row.key,
        label: row.label,
        ...(row.icon == null ? {} : { icon: row.icon }),
        position: row.position,
        ...(route === undefined
          ? {}
          : { routeId: row.routeId as string, path: route.path }),
        ...(permission === undefined ? {} : { requiredPermission: permission }),
        ...(module === undefined ? {} : { requiredModule: module }),
        ...(row.badge == null ? {} : { badge: row.badge }),
        source: "definition",
        children,
      };
      const issue =
        versionIssue("menu", row.schemaVersion) ??
        (row.routeId !== null && route === undefined
          ? "unknown-route"
          : undefined);
      if (issue !== undefined) Object.assign(out, mark(issue));
      return out;
    };
    const roots = (byParent.get(null) ?? []).sort(
      (a, b) => a.position - b.position,
    );
    return roots.map((row) => compile(row, 1));
  }

  async resolveMenu(
    target: string,
    caller: StudioCaller,
    tx?: BusinessTx,
  ): Promise<ResolvedMenuDescriptor> {
    const tenantId = caller.principal.tenantId;
    return this.cacheReadThrough(
      tx,
      tenantId,
      ["menu", target, "-", canonicalAxisHash(caller)],
      async (trx) => {
        const row = await this.repo.findPublishedMenuDefinition(trx);
        const groups = this.compileBuiltinMenu();
        if (row === undefined) {
          return {
            kind: "menu",
            target,
            source: "builtin",
            schemaVersion: SCHEMA_VERSIONS.menu,
            groups: this.filterMenuGroups(groups, caller),
          };
        }
        const parent = await this.decodeParent("menu", row);
        if (parent.issue !== undefined) {
          return {
            kind: "menu",
            target,
            source: "definition",
            schemaVersion: row.schemaVersion,
            definition: { id: row.id, key: row.key, version: row.version },
            groups: this.filterMenuGroups(groups, caller),
            ...mark(parent.issue),
          };
        }
        const rows = await this.repo.listMenuItems(trx, row.id);
        const tenantItems = this.compileTenantMenuItems(rows);
        // §2.4 — tenant items merge OVER the code nav: a key matching a
        // code item overrides its display props in place (route + gates
        // stay code-owned — config can never remove or re-gate a code
        // item); keys the code nav never shipped append in the tenant
        // layer's own group. The match runs over the UNFILTERED code nav —
        // gating happens in the filter pass after the merge, so a caller's
        // gates can neither smuggle an override in as a "new" link nor
        // suppress a relabel.
        const remainder: ResolvedMenuItem[] = [];
        const findByKey = (
          items: ResolvedMenuItem[],
          key: string,
        ): ResolvedMenuItem | undefined => {
          for (const row of items) {
            if (row.key === key) return row;
            const nested = findByKey(row.children, key);
            if (nested !== undefined) return nested;
          }
          return undefined;
        };
        const sortTree = (items: ResolvedMenuItem[]): void => {
          items.sort((a, b) => a.position - b.position);
          for (const row of items) sortTree(row.children);
        };
        for (const item of tenantItems) {
          let existing: ResolvedMenuItem | undefined;
          for (const group of groups) {
            existing = findByKey(group.items, item.key);
            if (existing !== undefined) break;
          }
          if (existing !== undefined) {
            existing.label = item.label;
            existing.position = item.position;
            if (item.icon !== undefined) existing.icon = item.icon;
            if (item.badge !== undefined) existing.badge = item.badge;
            existing.children = [...existing.children, ...item.children];
          } else {
            remainder.push(item);
          }
        }
        for (const group of groups) sortTree(group.items);
        if (remainder.length > 0) {
          groups.push({
            key: "configured",
            title: "CONFIGURED",
            items: remainder,
          });
        }
        return {
          kind: "menu",
          target,
          source: "definition",
          schemaVersion: row.schemaVersion,
          definition: { id: row.id, key: row.key, version: row.version },
          groups: this.filterMenuGroups(groups, caller),
        };
      },
    );
  }

  async resolveDashboard(
    key: string,
    caller: StudioCaller,
    tx?: BusinessTx,
  ): Promise<ResolvedDashboardDescriptor> {
    const tenantId = caller.principal.tenantId;
    return this.cacheReadThrough(
      tx,
      tenantId,
      ["dashboard", key, "-", canonicalAxisHash(caller)],
      async (trx) => {
        const row = await this.repo.findPublishedDashboardDefinition(trx, key);
        if (row === undefined) {
          return {
            kind: "dashboard",
            key,
            source: "builtin",
            schemaVersion: SCHEMA_VERSIONS.dashboard,
            widgets: [],
          };
        }
        const parent = await this.decodeParent("dashboard", row);
        if (parent.issue !== undefined) {
          return {
            kind: "dashboard",
            key,
            source: "definition",
            schemaVersion: row.schemaVersion,
            definition: { id: row.id, key: row.key, version: row.version },
            widgets: [],
            ...mark(parent.issue),
          };
        }
        const modules = this.modules(caller);
        const widgets: ResolvedDashboardWidget[] = [];
        for (const widget of await this.repo.listDashboardWidgets(
          trx,
          row.id,
        )) {
          const registered = Object.hasOwn(WIDGET_REGISTRY, widget.componentId)
            ? WIDGET_REGISTRY[
                widget.componentId as keyof typeof WIDGET_REGISTRY
              ]
            : undefined;
          const permission = widget.requiredPermission ?? undefined;
          const module =
            widget.requiredModule ??
            (registered !== undefined && "requiredModule" in registered
              ? (registered as { requiredModule?: string }).requiredModule
              : undefined) ??
            undefined;
          if (
            permission !== undefined &&
            !caller.principal.permissions.has(permission)
          )
            continue;
          if (module !== undefined && modules[module] !== true) continue;
          let issue = versionIssue("dashboard", widget.schemaVersion);
          if (issue === undefined && registered === undefined)
            issue = "unknown-component";
          if (
            issue === undefined &&
            registered !== undefined &&
            widget.dataConfig != null &&
            !registered.propSchema.safeParse(widget.dataConfig).success
          ) {
            issue = "bad-value-type";
          }
          widgets.push({
            key: widget.key,
            componentId: widget.componentId,
            ...(widget.title == null ? {} : { title: widget.title }),
            ...(registered?.title === undefined
              ? {}
              : { registryTitle: registered.title }),
            position: widget.position,
            ...(widget.dataConfig == null
              ? {}
              : { dataConfig: widget.dataConfig }),
            ...(registered?.defaultSize === undefined
              ? {}
              : { defaultSize: registered.defaultSize }),
            ...(permission === undefined
              ? {}
              : { requiredPermission: permission }),
            ...(module === undefined ? {} : { requiredModule: module }),
            ...(issue === undefined ? {} : mark(issue)),
          });
        }
        return {
          kind: "dashboard",
          key,
          source: "definition",
          schemaVersion: row.schemaVersion,
          definition: { id: row.id, key: row.key, version: row.version },
          widgets,
        };
      },
    );
  }

  async resolveTheme(
    caller: StudioCaller,
    tx?: BusinessTx,
  ): Promise<ResolvedThemeDescriptor> {
    const tenantId = caller.principal.tenantId;
    return this.cacheReadThrough(
      tx,
      tenantId,
      ["theme", "active", "-", canonicalAxisHash(caller)],
      async (trx) => {
        const builtin: ResolvedThemeDescriptor = {
          kind: "theme",
          source: "builtin",
          key: "default",
          scheme: "default",
          modeDefault: "system",
          tokens: {},
        };
        const setting = await this.repo.getTenantSetting(
          trx,
          "studio.activeTheme",
        );
        const selected =
          typeof setting?.value === "string" ? setting.value : undefined;
        if (selected === undefined) return builtin;
        const row = await this.repo.findPublishedThemeDefinitionByKey(
          trx,
          selected,
        );
        if (row === undefined)
          return { ...builtin, ...mark("dangling-setting") };
        const parent = await this.decodeParent("theme", row, {
          scheme: row.scheme,
          modeDefault: row.modeDefault,
        });
        if (parent.issue !== undefined)
          return { ...builtin, ...mark(parent.issue) };
        const tokens: Record<string, string> = {};
        for (const token of await this.repo.listThemeTokens(trx, row.id))
          tokens[token.token] = token.value;
        return {
          kind: "theme",
          source: "definition",
          key: row.key,
          scheme: row.scheme,
          modeDefault: row.modeDefault as "light" | "dark" | "system",
          tokens,
          definition: { id: row.id, key: row.key, version: row.version },
        };
      },
    );
  }

  async resolveLayout(
    caller: StudioCaller,
    tx?: BusinessTx,
  ): Promise<ResolvedLayoutDescriptor> {
    const tenantId = caller.principal.tenantId;
    return this.cacheReadThrough(
      tx,
      tenantId,
      ["layout", "active", "-", canonicalAxisHash(caller)],
      async (trx) => {
        const setting = await this.repo.getTenantSetting(trx, "studio.layout");
        const value =
          typeof setting?.value === "string" ? setting.value : undefined;
        if (
          value !== undefined &&
          (LAYOUTS as readonly string[]).includes(value)
        ) {
          return {
            kind: "layout",
            source: "definition",
            layout: value as (typeof LAYOUTS)[number],
          };
        }
        return {
          kind: "layout",
          source: "builtin",
          layout: "left-sidebar",
          ...(value === undefined ? {} : mark("dangling-setting")),
        };
      },
    );
  }

  private async hostRecord(
    tx: BusinessTx,
    descriptor: ResolvedFormDescriptor,
    employee: Record<string, unknown>,
    employment: unknown,
    addresses: unknown[],
    mergedCustom: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    const values: Record<string, unknown> = {};
    const host = {
      ...employee,
      employments: employment ?? {},
      addresses: {
        home:
          addresses.find((a) => (a as { type?: string }).type === "home") ?? {},
      },
    };
    for (const section of descriptor.sections) {
      for (const field of section.fields) {
        if (field.bindingKind === "custom")
          values[field.key] = mergedCustom[field.bindingRef];
        else {
          const binding =
            FIELD_BINDINGS[descriptor.target][
              field.bindingRef as keyof typeof FIELD_BINDINGS.employee
            ];
          values[field.key] =
            binding === undefined ? undefined : pathGet(host, binding.column);
        }
      }
    }
    return values;
  }

  private async businessDateForEmployee(
    tx: BusinessTx,
    employeeId: string,
  ): Promise<string> {
    const zones = await this.repo.findEmployeeTimezone(tx, employeeId);
    const zone = (() => {
      const work = zones?.workSchedule;
      const legal = zones?.legalEntity;
      if (work != null && isTimeZone(work)) return toTimeZone(work);
      if (legal != null && isTimeZone(legal)) return toTimeZone(legal);
      return toTimeZone("UTC");
    })() as TimeZone;
    return todayIn(zone, new Date());
  }

  async validateValues(
    tx: BusinessTx,
    input: ValidateValuesInput,
  ): Promise<ValidateValuesResult> {
    const loaded = await this.loadFormDescriptor(
      tx,
      input.target,
      input.surfaceAxis,
      {
        ...input.caller,
        subjectEmployeeId: input.employeeId,
      },
      false,
    );
    const descriptor = loaded.descriptor;
    if (
      descriptor.unresolved === true &&
      descriptor.reason === SCHEMA_VERSION_UNSUPPORTED
    ) {
      throw studioSchemaVersionUnsupported("form", descriptor.schemaVersion);
    }
    const employee = await this.repo.findEmployeeById(
      tx,
      input.employeeId,
      true,
    );
    if (employee === undefined) throw studioHostNotFound("Employee");
    const employment = await this.repo.findActiveEmployment(
      tx,
      input.employeeId,
    );
    const addresses = await this.repo.listAddressesByEmployee(
      tx,
      input.employeeId,
    );
    const mergedCustom = mergeCustomFieldValues(
      employee.customFields,
      input.values,
    );
    const record = await this.hostRecord(
      tx,
      descriptor,
      {
        ...(employee as Record<string, unknown>),
        ...(input.hostPatch ?? {}),
      } as never,
      employment,
      addresses,
      mergedCustom,
    );

    const allFields = descriptor.sections.flatMap((section) =>
      section.fields.map((field) => ({ section, field })),
    );
    const fieldTypes = Object.fromEntries(
      allFields
        .filter(({ field }) => field.type !== undefined)
        .map(({ field }) => [field.key, field.type!]),
    );
    const rules = Object.fromEntries(
      allFields.map(({ field }) => [
        field.key,
        { visibility: field.visibility, readOnly: field.readOnly },
      ]),
    );
    let evaluated: ReturnType<typeof evaluateFieldRules>;
    try {
      evaluated = evaluateFieldRules(rules, record, { fieldTypes });
    } catch (error) {
      throw studioValidationFailed([
        {
          path: "form",
          code: "bad-operator",
          message:
            error instanceof Error
              ? error.message
              : "condition evaluation failed",
        },
      ]);
    }
    const businessDate = await this.businessDateForEmployee(
      tx,
      input.employeeId,
    );
    const byValueKey = new Map<
      string,
      { section: ResolvedFormSection; field: ResolvedFormField }
    >();
    for (const pair of allFields) {
      if (
        pair.field.bindingKind === "custom" &&
        !byValueKey.has(pair.field.bindingRef)
      )
        byValueKey.set(pair.field.bindingRef, pair);
    }
    const ruleInputAvailable = (dependency: ResolvedFormField): boolean => {
      if (dependency.type === undefined || dependency.unresolved === true)
        return false;
      if (
        dependency.bindingKind === "custom" &&
        dependency.access === undefined
      )
        return false;
      if (
        dependency.access !== undefined &&
        !this.axisHolds(
          dependency.access.read,
          input.caller,
          loaded.scope,
          input.employeeId,
        )
      )
        return false;
      if (
        dependency.group !== undefined &&
        !(dependency.bindingKind === "custom"
          ? this.customGroupReadHolds(
              dependency.group,
              loaded.scope,
              input.employeeId,
            )
          : this.groupReadHolds(
              dependency.group,
              loaded.scope,
              input.employeeId,
            ))
      )
        return false;
      return true;
    };
    const unavailableRuleInputKeys = new Set(
      allFields
        .filter(({ field }) => !ruleInputAvailable(field))
        .map(({ field }) => field.key),
    );
    const rulePruning = pruneRuleDependents(
      descriptor.sections,
      unavailableRuleInputKeys,
    );

    const issues: StudioValidationIssue[] = [];
    const references: Record<string, ResolvedReference> = {};
    for (const [valueKey, value] of Object.entries(input.values)) {
      const pair = byValueKey.get(valueKey);
      if (pair === undefined) {
        issues.push({
          path: `customFields.${valueKey}`,
          code: "unbound-field",
          message: "the field is not bound on the resolved form",
        });
        continue;
      }
      const { section, field } = pair;
      if (field.unresolved === true) {
        issues.push({
          path: `customFields.${valueKey}`,
          code: field.reason ?? "unknown-field",
          message: "the bound field definition is unresolved",
        });
        continue;
      }
      const subjectEmployeeId = input.employeeId;
      const access = field.access ?? DEFAULT_FIELD_ACCESS;
      /* The self surface is deliberately narrower than the caller's raw
       * privilege set: config-engine §11 admits `self`-writable UNGROUPED
       * fields only. Admin roles or scoped group grants held by the same
       * principal must not turn the ESS route into an approval-less admin/
       * grouped write path. */
      const writeAxisDenied =
        input.surfaceAxis === "self"
          ? access.write !== "self"
          : !this.axisHolds(
              access.write,
              input.caller,
              loaded.scope,
              subjectEmployeeId,
            );
      if (writeAxisDenied) {
        issues.push({
          path: `customFields.${valueKey}`,
          code: "group-denied",
          message: "the caller's write axis does not reach this field",
        });
        continue;
      }
      const groupWriteDenied =
        field.group !== undefined &&
        (input.surfaceAxis === "self" ||
          !this.groupWriteHolds(field.group, loaded.scope, subjectEmployeeId));
      if (groupWriteDenied) {
        issues.push({
          path: `customFields.${valueKey}`,
          code: "group-denied",
          message: `missing ${field.group}:write`,
        });
        continue;
      }
      /* Mirror the filtered descriptor's pruning closure on the write gate,
       * interleaved with §4.2's evaluation order: visibility first in all
       * forms — the fail-closed dependency check, then the server-side
       * evaluation — before any read-only rejection. The write target is
       * classified directly against the fixpoint, independent of form
       * ordering, and the checks apply even when the target is itself an
       * unavailable input (a write-only field): its own rules still fail
       * closed rather than being evaluated against protected values.
       * Evaluating visibility here is oracle-free because reaching the
       * evaluation means every visibility input is caller-readable. */
      const prunedHidden =
        rulePruning.prunedSectionKeys.has(section.key) ||
        conditionUsesOmittedField(
          field.visibility,
          rulePruning.unavailableFieldKeys,
        );
      if (prunedHidden) {
        issues.push({
          path: `customFields.${valueKey}`,
          code: "hidden-field",
          message:
            "the visibility rule depends on a field the caller cannot read",
        });
        continue;
      }
      let sectionVisible = true;
      if (section.visibility !== undefined) {
        /* The candidate record merges proposed values BEFORE their per-key
         * type validation (§4.2's ordering), so a type-poisoned submission
         * can make an ordered section comparison throw. That is an expected
         * evaluation failure, not a server fault: convert it to a per-field
         * denial so the rest of the patch still reports its own issues
         * instead of the whole write crashing to a 500. The rejection is
         * fail-closed (visibility was never proven) and oracle-free (the
         * error is about the candidate record's type consistency, never
         * about protected values). */
        try {
          sectionVisible =
            typeof section.visibility === "boolean"
              ? section.visibility
              : evaluateCondition(section.visibility, record, { fieldTypes });
        } catch (error) {
          if (!(error instanceof StudioEvaluationError)) throw error;
          issues.push({
            path: `customFields.${valueKey}`,
            code: error.code,
            message: error.message,
          });
          continue;
        }
      }
      const visible =
        (evaluated.visibility[field.key] ?? true) && sectionVisible;
      if (!visible) {
        issues.push({
          path: `customFields.${valueKey}`,
          code: "hidden-field",
          message:
            "the field is hidden by the server-side condition evaluation",
        });
        continue;
      }
      if (
        conditionUsesOmittedField(
          field.readOnly,
          rulePruning.unavailableFieldKeys,
        )
      ) {
        issues.push({
          path: `customFields.${valueKey}`,
          code: "read-only-field",
          message:
            "the read-only rule depends on a field the caller cannot read",
        });
        continue;
      }
      const readOnly =
        field.writable === false
          ? true
          : (evaluated.readOnly[field.key] ?? false);
      if (readOnly) {
        issues.push({
          path: `customFields.${valueKey}`,
          code: "read-only-field",
          message: "the field is read-only on the resolved form",
        });
        continue;
      }

      let file:
        Awaited<ReturnType<StudioRepository["findFileObjectById"]>> | undefined;
      if (
        (field.type === "file" || field.type === "image") &&
        value !== null &&
        typeof value === "string"
      ) {
        if (!UUID_SHAPE.test(value)) {
          issues.push({
            path: `customFields.${valueKey}`,
            code: "bad-value-type",
            message: "file reference is not a well-formed file_objects id",
          });
          continue;
        }
        file = await this.repo.findFileObjectById(tx, value);
        if (
          file === undefined ||
          file.uploadedBy !== input.caller.principal.userId
        ) {
          issues.push({
            path: `customFields.${valueKey}`,
            code: "bad-value-type",
            message: "file reference does not name a file the writer uploaded",
          });
          continue;
        }
      }
      const violations = evaluateConstraints(
        field.type!,
        value,
        field.validation,
        {
          businessDate,
          ...(file === undefined
            ? {}
            : {
                file: {
                  sizeBytes: file.sizeBytes,
                  mimeType: file.mimeDetected ?? file.mimeDeclared ?? "",
                },
              }),
        },
        field.config ?? {},
      );
      if (violations.length > 0) {
        for (const violation of violations) {
          issues.push({
            path: `customFields.${valueKey}`,
            code: violation.code,
            message: violation.message,
          });
        }
        continue;
      }

      if (
        ["employee-ref", "department-ref", "location-ref"].includes(
          field.type ?? "",
        ) &&
        value !== null
      ) {
        if (typeof value === "string" && !UUID_SHAPE.test(value)) {
          issues.push({
            path: `customFields.${valueKey}`,
            code: "bad-value-type",
            message: "reference value is not a well-formed id",
          });
          continue;
        }
        const live =
          typeof value === "string"
            ? await this.resolveReference(tx, field.type!, value)
            : undefined;
        let liveRowValid = live !== undefined;
        if (liveRowValid && field.type === "employee-ref") {
          const row = await this.repo.findEmployeeById(tx, value as string);
          liveRowValid =
            row !== undefined &&
            row.deletedAt === null &&
            row.purgedAt === null &&
            row.status !== "separated";
        } else if (liveRowValid && field.type === "department-ref") {
          const row = await this.repo.findDepartmentById(tx, value as string);
          liveRowValid =
            row !== undefined &&
            row.deletedAt === null &&
            row.purgedAt === null &&
            row.active === true;
        } else if (liveRowValid && field.type === "location-ref") {
          const row = await this.repo.findLocationById(tx, value as string);
          liveRowValid =
            row !== undefined &&
            row.deletedAt === null &&
            row.purgedAt === null &&
            row.active === true;
        }
        if (!liveRowValid) {
          issues.push({
            path: `customFields.${valueKey}`,
            code: "bad-value-type",
            message: "reference does not name a live row",
          });
          continue;
        }
        references[valueKey] = live!;
      }
      if (
        (field.type === "file" || field.type === "image") &&
        file !== undefined
      ) {
        references[valueKey] = { id: file.id, displayName: file.originalName };
      }
    }
    if (issues.length > 0) throw studioValidationFailed(issues);
    return {
      values: { ...input.values },
      mergedCustomFields: mergedCustom,
      references,
    };
  }
}
