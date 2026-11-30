import type { MenuDefinition, MenuItem } from "./definitions.js";
import type { FormValidationIssue } from "./form-validator.js";

export type MenuValidationInput = {
  definition: MenuDefinition;
  items: readonly MenuItem[];
  knownPermissions?: readonly string[] | undefined;
};

function issue(
  code: string,
  message: string,
  path: readonly (string | number)[],
): FormValidationIssue {
  return { code, message, path };
}

export function validateMenuDefinition(
  input: MenuValidationInput,
): FormValidationIssue[] {
  const issues: FormValidationIssue[] = [];
  const items = input.items.filter(
    (item) => item.menuDefinitionId === input.definition.id,
  );
  const byId = new Map(items.map((item) => [item.id, item]));
  const byKey = new Set<string>();
  const permissions =
    input.knownPermissions === undefined
      ? undefined
      : new Set(input.knownPermissions);
  for (const item of items) {
    if (
      permissions !== undefined &&
      item.requiredPermission != null &&
      !permissions.has(item.requiredPermission)
    ) {
      issues.push(
        issue(
          "permission-unknown",
          `unknown permission key ${item.requiredPermission}`,
          ["items", item.key, "requiredPermission"],
        ),
      );
    }
    if (byKey.has(item.key)) {
      issues.push(
        issue("duplicate-menu-key", `duplicate menu item key ${item.key}`, [
          "items",
          item.key,
        ]),
      );
    }
    byKey.add(item.key);
    if (item.parentItemId != null && !byId.has(item.parentItemId)) {
      issues.push(
        issue(
          "unknown-parent",
          "parentItemId must name an item in the same menu version",
          ["items", item.key, "parentItemId"],
        ),
      );
    }
  }
  for (const item of items) {
    const chain = new Set<string>([item.id]);
    let parentId = item.parentItemId ?? null;
    let depth = 1;
    while (parentId !== null) {
      if (chain.has(parentId)) {
        issues.push(
          issue("menu-cycle", `menu parent cycle at ${item.key}`, [
            "items",
            item.key,
            "parentItemId",
          ]),
        );
        break;
      }
      chain.add(parentId);
      depth += 1;
      if (depth > 2) {
        issues.push(
          issue("menu-depth", "menu items are bounded to depth 2", [
            "items",
            item.key,
            "parentItemId",
          ]),
        );
        break;
      }
      parentId = byId.get(parentId)?.parentItemId ?? null;
    }
  }
  return issues;
}
