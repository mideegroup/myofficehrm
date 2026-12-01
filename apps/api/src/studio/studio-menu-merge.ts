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
      if (item.routeId === undefined || item.routeId === null) {
        issues.push(
          builderIssue(
            `${path}.routeId`,
            "bad-value-type",
            "A new tenant menu item requires a NAV_ROUTE_REGISTRY routeId",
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
