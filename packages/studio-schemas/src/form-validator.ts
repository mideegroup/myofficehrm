import {
  collectConditionLeaves,
  validateConditionLiteral,
  type ConditionOrLiteralBoolean,
} from "./conditions.js";
import {
  isConditionOpAllowedForType,
  validateConfiguredValueRules,
  validateConstraintsForType,
  topologicalConditionOrder,
  ConditionCycleError,
} from "./evaluator.js";
import { fieldValueSchemas, type FieldType } from "./field-types.js";
import type {
  CustomFieldDefinition,
  FormDefinition,
  FormField,
  FormSection,
} from "./definitions.js";
import { FIELD_BINDINGS } from "./registries.js";

export type FormValidationIssue = {
  code: string;
  message: string;
  path: readonly (string | number)[];
};

export type FormValidationInput = {
  definition: FormDefinition;
  sections: readonly FormSection[];
  fields: readonly FormField[];
  customFieldDefinitions?: readonly CustomFieldDefinition[] | undefined;
};

function issue(
  code: string,
  message: string,
  path: readonly (string | number)[],
): FormValidationIssue {
  return { code, message, path };
}

function conditionLeaves(
  rule: ConditionOrLiteralBoolean | undefined,
): ReturnType<typeof collectConditionLeaves> {
  return typeof rule === "object" && rule !== null
    ? collectConditionLeaves(rule)
    : [];
}

const GRAMMAR_ERROR_CODES: ReadonlySet<string> = new Set([
  "unknown-component",
  "unknown-route",
  "unknown-binding",
  "unknown-field",
  "option-unknown",
  "condition-cycle",
  "depth-limit",
  "leaf-limit",
  "bad-operator",
  "bad-value-type",
  "icon-unknown",
  "scheme-unknown",
  "layout-unknown",
  "token-unknown",
  "token-not-permitted",
  "axis-unknown",
  "permission-unknown",
  "module-unknown",
  "hidden-field",
  "read-only-field",
  "unbound-field",
  "group-denied",
]);

export function validateFormDefinition(
  input: FormValidationInput,
): FormValidationIssue[] {
  const issues: FormValidationIssue[] = [];
  const sectionsById = new Map(
    input.sections.map((section) => [section.id, section]),
  );
  const fieldsByKey = new Map<string, FormField>();
  const fieldTypes = new Map<string, FieldType>();
  const customByKey = new Map(
    (input.customFieldDefinitions ?? []).map((definition) => [
      definition.key,
      definition,
    ]),
  );
  const builtinBindings = FIELD_BINDINGS[input.definition.key];

  for (const field of input.fields) {
    if (!sectionsById.has(field.formSectionId)) {
      issues.push(
        issue("unknown-section", "field belongs to no section in this form", [
          "fields",
          field.key,
        ]),
      );
      continue;
    }
    if (fieldsByKey.has(field.key)) {
      issues.push(
        issue("duplicate-field-key", `duplicate form field key ${field.key}`, [
          "fields",
          field.key,
        ]),
      );
      continue;
    }
    fieldsByKey.set(field.key, field);
    if (field.bindingKind === "builtin") {
      const binding = Object.hasOwn(builtinBindings, field.bindingRef)
        ? builtinBindings[field.bindingRef as keyof typeof builtinBindings]
        : undefined;
      if (binding === undefined) {
        issues.push(
          issue(
            "unknown-registry-member",
            `unknown builtin binding ${field.bindingRef}`,
            ["fields", field.key, "bindingRef"],
          ),
        );
      } else {
        fieldTypes.set(field.key, binding.valueType);
        if (binding.writable === false && field.overrides.required === true) {
          issues.push(
            issue(
              "binding-not-writable",
              "a non-writable binding cannot be made required",
              ["fields", field.key, "overrides", "required"],
            ),
          );
        }
        if (binding.writable === false && field.overrides.readOnly === false) {
          issues.push(
            issue(
              "override-loosens",
              "a non-writable binding cannot be made writable",
              ["fields", field.key, "overrides", "readOnly"],
            ),
          );
        }
      }
    } else {
      const custom = customByKey.get(field.bindingRef);
      if (custom === undefined) {
        issues.push(
          issue(
            "unknown-registry-member",
            `unknown custom field ${field.bindingRef}`,
            ["fields", field.key, "bindingRef"],
          ),
        );
      } else if (
        custom.target !== input.definition.key ||
        custom.active === false ||
        custom.deletedAt != null ||
        custom.purgedAt != null
      ) {
        issues.push(
          issue(
            "binding-unavailable",
            `custom field ${field.bindingRef} is not live for this target`,
            ["fields", field.key, "bindingRef"],
          ),
        );
      } else {
        if (
          field.customFieldDefinitionId != null &&
          custom.id !== field.customFieldDefinitionId
        ) {
          issues.push(
            issue(
              "binding-mismatch",
              `customFieldDefinitionId does not match the ${field.bindingRef} definition row`,
              ["fields", field.key, "customFieldDefinitionId"],
            ),
          );
        }
        fieldTypes.set(field.key, custom.type);
      }
    }
  }

  for (const section of input.sections) {
    const sectionFieldKeys = new Set(
      input.fields
        .filter((field) => field.formSectionId === section.id)
        .map((field) => field.key),
    );
    for (const leaf of conditionLeaves(section.visibility ?? undefined)) {
      if (!sectionFieldKeys.has(leaf.field)) {
        issues.push(
          issue(
            "unknown-condition-field",
            `section visibility references field ${leaf.field} outside the section`,
            ["sections", section.key, "visibility"],
          ),
        );
        continue;
      }
      const dependencyType = fieldTypes.get(leaf.field);
      if (dependencyType === undefined) continue;
      if (!isConditionOpAllowedForType(dependencyType, leaf.op)) {
        issues.push(
          issue(
            "bad-operator",
            `operator ${leaf.op} is not valid for ${dependencyType}`,
            ["sections", section.key, "visibility"],
          ),
        );
        continue;
      }
      const literalIssue = validateConditionLiteral(dependencyType, leaf);
      if (literalIssue !== undefined) {
        issues.push(
          issue("bad-value-type", literalIssue, [
            "sections",
            section.key,
            "visibility",
          ]),
        );
      }
    }
  }

  for (const field of input.fields) {
    const section = sectionsById.get(field.formSectionId);
    if (section === undefined) continue;
    const siblingKeys = new Set(
      input.fields
        .filter(
          (candidate) =>
            candidate.formSectionId === field.formSectionId &&
            candidate.key !== field.key,
        )
        .map((candidate) => candidate.key),
    );
    for (const [ruleName, rule] of [
      ["visibility", field.overrides.visibility],
      ["readOnly", field.overrides.readOnly],
    ] as const) {
      for (const leaf of conditionLeaves(rule)) {
        if (!siblingKeys.has(leaf.field)) {
          issues.push(
            issue(
              "unknown-condition-field",
              `${ruleName} references non-sibling field ${leaf.field}`,
              ["fields", field.key, "overrides", ruleName],
            ),
          );
          continue;
        }
        const dependencyType = fieldTypes.get(leaf.field);
        if (dependencyType === undefined) continue;
        if (!isConditionOpAllowedForType(dependencyType, leaf.op)) {
          issues.push(
            issue(
              "bad-operator",
              `operator ${leaf.op} is not valid for ${dependencyType}`,
              ["fields", field.key, "overrides", ruleName],
            ),
          );
          continue;
        }
        const literalIssue = validateConditionLiteral(dependencyType, leaf);
        if (literalIssue !== undefined) {
          issues.push(
            issue("bad-value-type", literalIssue, [
              "fields",
              field.key,
              "overrides",
              ruleName,
            ]),
          );
        }
      }
    }
    const type = fieldTypes.get(field.key);
    if (type !== undefined && field.overrides.default !== undefined) {
      if (!fieldValueSchemas[type].safeParse(field.overrides.default).success) {
        issues.push(
          issue("bad-value-type", `default does not conform to ${type}`, [
            "fields",
            field.key,
            "overrides",
            "default",
          ]),
        );
      } else {
        const custom =
          field.bindingKind === "custom"
            ? customByKey.get(field.bindingRef)
            : undefined;
        if (custom?.config !== undefined) {
          for (const configIssue of validateConfiguredValueRules(
            type,
            field.overrides.default,
            custom.config,
          )) {
            const code = GRAMMAR_ERROR_CODES.has(configIssue.code)
              ? configIssue.code
              : "bad-value-type";
            issues.push(
              issue(code, `default: ${configIssue.message}`, [
                "fields",
                field.key,
                "overrides",
                "default",
              ]),
            );
          }
        }
      }
    }
    if (type !== undefined && field.overrides.validation !== undefined) {
      const custom =
        field.bindingKind === "custom"
          ? customByKey.get(field.bindingRef)
          : undefined;
      const config = custom?.config ?? {};
      for (const constraintIssue of validateConstraintsForType(
        type,
        field.overrides.validation,
        config,
      )) {
        issues.push(
          issue(constraintIssue.code, constraintIssue.message, [
            "fields",
            field.key,
            "overrides",
            "validation",
            ...constraintIssue.path,
          ]),
        );
      }
    }
  }

  const rules = Object.fromEntries(
    input.fields.map((field) => [
      field.key,
      {
        visibility: field.overrides.visibility,
        readOnly: field.overrides.readOnly,
      },
    ]),
  );
  try {
    topologicalConditionOrder(rules);
  } catch (error) {
    if (error instanceof ConditionCycleError) {
      issues.push(issue("condition-cycle", error.message, ["fields"]));
    } else {
      throw error;
    }
  }

  return issues;
}
