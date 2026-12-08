import { NAV_ROUTE_REGISTRY } from "@myofficehrm/studio-schemas";

import { BUILTIN_NAV } from "../shared/studio/studio-engine.service.js";

import {
  builderIssue,
  type BuilderIssue,
} from "./studio-builder-validation.js";

export interface MenuMergeFieldsInput {
  key: string;
  /* Raw import rows are not yet grammar-validated, so these inputs accept
   * unknown values. Only string/null values participate in merge-conflict
   * validation; malformed values are left to the canonical zod grammar. */
  label?: unknown;
  parentKey?: unknown;
  routeId?: unknown;
  requiredPermission?: unknown;
  requiredModule?: unknown;
}

export type NormalizedMenuMergeFields<T extends MenuMergeFieldsInput> = Omit<
  T,
  "routeId" | "requiredPermission" | "requiredModule"
> & {
  routeId: string | null;
  requiredPermission: string | null;
  requiredModule: string | null;
};

export interface BuiltinMenuCodeItem {
  routeId?: string | undefined;
  requiredPermission: string | null;
  requiredModule: string | null;
}

type BuiltinNavItem = (typeof BUILTIN_NAV)[number]["items"][number];

/** Every builtin item key, including nested children. Values are the
 * code-owned route/gate values after route-registry defaults are applied. */
export function builtinMenuCodeItems(): Map<string, BuiltinMenuCodeItem> {
  const codeItems = new Map<string, BuiltinMenuCodeItem>();
  const collect = (items: readonly BuiltinNavItem[]): void => {
    for (const item of items) {
      const route =
        item.routeId === undefined
          ? undefined
          : NAV_ROUTE_REGISTRY.find((r) => r.routeId === item.routeId);
      codeItems.set(item.key, {
        ...(item.routeId === undefined ? {} : { routeId: item.routeId }),
        requiredPermission:
          item.permission ??
          (route !== undefined && "permission" in route
            ? (route.permission ?? null)
            : null),
        requiredModule:
          item.module ??
          (route !== undefined && "module" in route
            ? (route.module ?? null)
            : null),
      });
      collect(item.children ?? []);
    }
  };
  for (const group of BUILTIN_NAV) collect(group.items);
  return codeItems;
}

export function routelessBuiltinMenuKeys(): Set<string> {
  const keys = new Set<string>();
  const collect = (items: readonly BuiltinNavItem[]): void => {
    for (const item of items) {
      if (item.routeId === undefined) keys.add(item.key);
      collect(item.children ?? []);
    }
  };
  for (const group of BUILTIN_NAV) collect(group.items);
  return keys;
}

/** Absolute item depth in the code-owned navigation tree. Group labels are
 * chrome, not menu items: direct group items are depth 1 and their children
 * are depth 2. */
export function builtinMenuItemDepths(): Map<string, number> {
  const depths = new Map<string, number>();
  const collect = (items: readonly BuiltinNavItem[], depth: number): void => {
    for (const item of items) {
      depths.set(item.key, depth);
      collect(item.children ?? [], depth + 1);
    }
  };
  for (const group of BUILTIN_NAV) collect(group.items, 1);
  return depths;
}

/** Normalize display-only overrides while omission is still distinguishable
 * from an explicit null. A matched builtin inherits omitted code-owned route
 * and gate fields; explicit conflicting values are validation errors. New
 * tenant links still require a registry route. Group keys are rejected unless
 * the same key is also a builtin item (payroll is both a group and an item —
 * the item override is valid, the group remains uneditable). */
export function normalizeMenuMergeItems<T extends MenuMergeFieldsInput>(
  input: readonly T[],
  pathFor: (index: number) => string,
): { items: NormalizedMenuMergeFields<T>[]; issues: BuilderIssue[] } {
  const issues: BuilderIssue[] = [];
  const groupKeys = new Set(BUILTIN_NAV.map((group) => group.key));
  const codeItems = builtinMenuCodeItems();
  const codeDepths = builtinMenuItemDepths();
  const rowsByKey = new Map<string, T>();
  for (const item of input) {
    if (!rowsByKey.has(item.key)) rowsByKey.set(item.key, item);
  }
  /* The canonical stored-tree validator only sees the tenant rows. A root
   * tenant row lands at depth 1, whether it appends under the configured
   * group or key-matches a depth-1 builtin container; its child lands at
   * depth 2. That valid depth-2 child is a page/destination leaf in the
   * merged navigation, so it must never become another row's parent. A
   * key-matched builtin child is already at depth 2 for the same reason.
   * Dangling keys deliberately return false here — the canonical validator
   * owns the unknown-parent diagnostic and duplicate noise helps nobody. */
  const parentIsMergedLeaf = (parentKey: string): boolean => {
    const codeDepth = codeDepths.get(parentKey);
    if (codeDepth !== undefined) return codeDepth >= 2;
    const parent = rowsByKey.get(parentKey);
    return (
      parent !== undefined &&
      typeof parent.parentKey === "string" &&
      rowsByKey.has(parent.parentKey)
    );
  };
  const items = input.map((item, index) => {
    const path = pathFor(index);
    for (const field of [
      "routeId",
      "requiredPermission",
      "requiredModule",
    ] as const) {
      const value = item[field];
      if (value !== undefined && typeof value !== "string" && value !== null) {
        issues.push(
          builderIssue(
            `${path}.${field}`,
            "bad-value-type",
            `${field} must be a string or null`,
          ),
        );
      }
    }
    if (
      typeof item.parentKey === "string" &&
      parentIsMergedLeaf(item.parentKey)
    ) {
      const label =
        typeof item.label === "string" ? ` (label \"${item.label}\")` : "";
      issues.push(
        builderIssue(
          `${path}.parentKey`,
          "menu-depth",
          `Menu item \"${item.key}\"${label} cannot be placed under \"${item.parentKey}\": items at that level are pages/destinations and cannot have children`,
        ),
      );
    }
    const code = codeItems.get(item.key);
    if (groupKeys.has(item.key) && code === undefined) {
      issues.push(
        builderIssue(
          `${path}.key`,
          "bad-value-type",
          "Menu group keys are code-owned; tenant items cannot create, rename, or reparent a builtin group",
        ),
      );
    }
    if (code === undefined) {
      /* Route rule: a tenant CHILD is a leaf — it must land on a
       * registry page. A tenant ROOT may omit routeId to act as a pure
       * grouping header (e.g. "Quick Links"); a routeless root with no
       * children is legal to save and drops out at resolve/render as
       * empty chrome, mirroring the unshipped-container rule. */
      const isChild =
        typeof item.parentKey === "string" && item.parentKey !== "";
      if (isChild && (item.routeId === undefined || item.routeId === null)) {
        issues.push(
          builderIssue(
            `${path}.routeId`,
            "bad-value-type",
            "A tenant child menu item requires a NAV_ROUTE_REGISTRY routeId — only top-level items may be routeless group headers",
          ),
        );
      }
      return {
        ...item,
        routeId: typeof item.routeId === "string" ? item.routeId : null,
        requiredPermission:
          typeof item.requiredPermission === "string"
            ? item.requiredPermission
            : null,
        requiredModule:
          typeof item.requiredModule === "string" ? item.requiredModule : null,
      };
    }
    if (typeof item.parentKey === "string") {
      issues.push(
        builderIssue(
          `${path}.parentKey`,
          "bad-value-type",
          "parent is code-owned for a key-matched builtin menu item and cannot be reparented",
        ),
      );
    }
    const expectedRoute = code.routeId ?? null;
    if (
      item.routeId !== undefined &&
      (typeof item.routeId === "string" || item.routeId === null) &&
      item.routeId !== expectedRoute
    ) {
      issues.push(
        builderIssue(
          `${path}.routeId`,
          "bad-value-type",
          "routeId is code-owned for a key-matched builtin menu item and cannot be overridden",
          { expected: expectedRoute },
        ),
      );
    }
    if (
      item.requiredPermission !== undefined &&
      (typeof item.requiredPermission === "string" ||
        item.requiredPermission === null) &&
      item.requiredPermission !== code.requiredPermission
    ) {
      issues.push(
        builderIssue(
          `${path}.requiredPermission`,
          "bad-value-type",
          "requiredPermission is code-owned for a key-matched builtin menu item and cannot be re-gated",
          { expected: code.requiredPermission },
        ),
      );
    }
    if (
      item.requiredModule !== undefined &&
      (typeof item.requiredModule === "string" ||
        item.requiredModule === null) &&
      item.requiredModule !== code.requiredModule
    ) {
      issues.push(
        builderIssue(
          `${path}.requiredModule`,
          "bad-value-type",
          "requiredModule is code-owned for a key-matched builtin menu item and cannot be re-gated",
          { expected: code.requiredModule },
        ),
      );
    }
    return {
      ...item,
      routeId: expectedRoute,
      requiredPermission: code.requiredPermission,
      requiredModule: code.requiredModule,
    };
  });
  return { items, issues };
}
