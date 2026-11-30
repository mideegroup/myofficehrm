import type { DashboardDefinition, DashboardWidget } from "./definitions.js";
import type { FormValidationIssue } from "./form-validator.js";

export type DashboardValidationInput = {
  definition: DashboardDefinition;
  widgets: readonly DashboardWidget[];
  knownPermissions?: readonly string[] | undefined;
};

function issue(
  code: string,
  message: string,
  path: readonly (string | number)[],
): FormValidationIssue {
  return { code, message, path };
}

export function validateDashboardDefinition(
  input: DashboardValidationInput,
): FormValidationIssue[] {
  const issues: FormValidationIssue[] = [];
  const widgets = input.widgets.filter(
    (widget) => widget.dashboardDefinitionId === input.definition.id,
  );
  const permissions =
    input.knownPermissions === undefined
      ? undefined
      : new Set(input.knownPermissions);
  const byKey = new Set<string>();
  for (const widget of widgets) {
    if (byKey.has(widget.key)) {
      issues.push(
        issue("duplicate-widget-key", `duplicate widget key ${widget.key}`, [
          "widgets",
          widget.key,
        ]),
      );
    }
    byKey.add(widget.key);
    if (
      permissions !== undefined &&
      widget.requiredPermission != null &&
      !permissions.has(widget.requiredPermission)
    ) {
      issues.push(
        issue(
          "permission-unknown",
          `unknown permission key ${widget.requiredPermission}`,
          ["widgets", widget.key, "requiredPermission"],
        ),
      );
    }
  }
  return issues;
}
