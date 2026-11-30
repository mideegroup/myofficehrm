import {
  collectConditionFields,
  type Condition,
  type ConditionLeaf,
  type ConditionOrLiteralBoolean,
} from "./conditions.js";
import {
  constraintSchemas,
  DEFAULT_FILE_MAX_BYTES,
  fieldConfigSchemas,
  fieldValueSchemas,
  FILE_MIME_TYPES,
  IMAGE_MIME_TYPES,
  type FieldType,
} from "./field-types.js";

export class StudioEvaluationError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "StudioEvaluationError";
  }
}

export class ConditionCycleError extends StudioEvaluationError {
  constructor(readonly cycle: readonly string[]) {
    super(
      "condition-cycle",
      `condition dependency cycle: ${cycle.join(" -> ")}`,
    );
  }
}

export type ConditionEvaluationContext = {
  fieldTypes: Readonly<Record<string, FieldType>>;
};
export type ConstraintEvaluationContext = {
  businessDate?: string;
  file?: { sizeBytes: number; mimeType: string };
};
export type ConstraintViolation = {
  code: string;
  message: string;
};

export function isEmptyValue(value: unknown): boolean {
  return (
    value === undefined ||
    value === null ||
    value === "" ||
    (Array.isArray(value) && value.length === 0)
  );
}

export function jsonEquals(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (Array.isArray(left) || Array.isArray(right)) {
    return (
      Array.isArray(left) &&
      Array.isArray(right) &&
      left.length === right.length &&
      left.every((value, index) => jsonEquals(value, right[index]))
    );
  }
  if (
    typeof left === "object" &&
    left !== null &&
    typeof right === "object" &&
    right !== null
  ) {
    const a = left as Record<string, unknown>;
    const b = right as Record<string, unknown>;
    const aKeys = Object.keys(a);
    const bKeys = Object.keys(b);
    return (
      aKeys.length === bKeys.length &&
      aKeys.every((key) => Object.hasOwn(b, key) && jsonEquals(a[key], b[key]))
    );
  }
  return false;
}

export function isConditionOpAllowedForType(
  type: FieldType,
  op: ConditionLeaf["op"],
): boolean {
  if (op === "empty" || op === "notEmpty") return true;
  if (type === "boolean") return op === "eq";
  if (op === "lt" || op === "lte" || op === "gt" || op === "gte") {
    return type === "number" || type === "date" || type === "date-time";
  }
  return true;
}

function assertLeafType(
  leaf: ConditionLeaf,
  context: ConditionEvaluationContext,
): FieldType {
  const type = Object.hasOwn(context.fieldTypes, leaf.field)
    ? context.fieldTypes[leaf.field]
    : undefined;
  if (type === undefined) {
    throw new StudioEvaluationError(
      "unknown-field",
      `unknown condition field ${leaf.field}`,
    );
  }
  if (!isConditionOpAllowedForType(type, leaf.op)) {
    throw new StudioEvaluationError(
      "bad-operator",
      `${leaf.op} is not valid for ${type}`,
    );
  }
  return type;
}

function compareOrdered(
  type: FieldType,
  actual: unknown,
  expected: unknown,
): number {
  if (type === "number") {
    if (typeof actual !== "number" || typeof expected !== "number") {
      throw new StudioEvaluationError(
        "bad-value-type",
        "number comparison requires numbers",
      );
    }
    return actual < expected ? -1 : actual > expected ? 1 : 0;
  }
  if (type === "date") {
    if (typeof actual !== "string" || typeof expected !== "string") {
      throw new StudioEvaluationError(
        "bad-value-type",
        "date comparison requires ISO dates",
      );
    }
    return actual < expected ? -1 : actual > expected ? 1 : 0;
  }
  if (type === "date-time") {
    if (typeof actual !== "string" || typeof expected !== "string") {
      throw new StudioEvaluationError(
        "bad-value-type",
        "date-time comparison requires ISO strings",
      );
    }
    const a = Date.parse(actual);
    const b = Date.parse(expected);
    if (Number.isNaN(a) || Number.isNaN(b)) {
      throw new StudioEvaluationError(
        "bad-value-type",
        "date-time comparison requires valid instants",
      );
    }
    return a < b ? -1 : a > b ? 1 : 0;
  }
  throw new StudioEvaluationError("bad-operator", `${type} is not ordered`);
}

export function evaluateCondition(
  condition: Condition,
  values: Readonly<Record<string, unknown>>,
  context: ConditionEvaluationContext,
): boolean {
  if ("field" in condition) {
    const type = assertLeafType(condition, context);
    const actual = Object.hasOwn(values, condition.field)
      ? values[condition.field]
      : undefined;
    const expected = condition.value;
    switch (condition.op) {
      case "empty":
        return isEmptyValue(actual);
      case "notEmpty":
        return !isEmptyValue(actual);
      case "eq":
        return jsonEquals(actual, expected);
      case "neq":
        return !jsonEquals(actual, expected);
      case "in":
      case "notIn": {
        if (!Array.isArray(expected)) {
          throw new StudioEvaluationError(
            "bad-value-type",
            `${condition.op} requires an array`,
          );
        }
        const hit =
          type === "multi-select" && Array.isArray(actual)
            ? actual.some((entry) =>
                expected.some((candidate) => jsonEquals(entry, candidate)),
              )
            : expected.some((candidate) => jsonEquals(actual, candidate));
        return condition.op === "in" ? hit : !hit;
      }
      case "lt":
      case "lte":
      case "gt":
      case "gte": {
        if (isEmptyValue(actual)) return false;
        const order = compareOrdered(type, actual, expected);
        return condition.op === "lt"
          ? order < 0
          : condition.op === "lte"
            ? order <= 0
            : condition.op === "gt"
              ? order > 0
              : order >= 0;
      }
    }
  }
  if ("not" in condition)
    return !evaluateCondition(condition.not, values, context);
  if ("all" in condition) {
    return condition.all.every((child) =>
      evaluateCondition(child, values, context),
    );
  }
  return condition.any.some((child) =>
    evaluateCondition(child, values, context),
  );
}

function violation(code: string, message: string): ConstraintViolation {
  return { code, message };
}

function resolveDateBound(bound: string, businessDate?: string): string {
  if (bound !== "today") return bound;
  if (businessDate === undefined) {
    throw new StudioEvaluationError(
      "business-date-required",
      "the today constraint requires an injected businessDate",
    );
  }
  return businessDate;
}

function dateComparable(type: FieldType, value: unknown): string {
  if (typeof value !== "string") {
    throw new StudioEvaluationError(
      "bad-value-type",
      `${type} value must be a string`,
    );
  }
  return type === "date-time" ? value.slice(0, 10) : value;
}

function appendFileCheck(
  violations: ConstraintViolation[],
  context: ConstraintEvaluationContext,
  mimeAllowed: readonly string[] | undefined,
  maxBytes: number | undefined,
): void {
  if (mimeAllowed === undefined && maxBytes === undefined) return;
  if (context.file === undefined) {
    violations.push(
      violation(
        "file-unavailable",
        "file metadata is required to evaluate file constraints",
      ),
    );
    return;
  }
  if (maxBytes !== undefined && context.file.sizeBytes > maxBytes) {
    violations.push(
      violation("fileMaxBytes", `file exceeds ${maxBytes} bytes`),
    );
  }
  if (
    mimeAllowed !== undefined &&
    !mimeAllowed.includes(context.file.mimeType)
  ) {
    violations.push(violation("fileMime", "file MIME type is not permitted"));
  }
}

function configuredValueRuleViolations(
  type: FieldType,
  value: unknown,
  config: Record<string, unknown>,
): ConstraintViolation[] {
  const violations: ConstraintViolation[] = [];
  if (
    type === "number" &&
    config["integer"] === true &&
    typeof value === "number" &&
    !Number.isInteger(value)
  ) {
    violations.push(violation("bad-value-type", "value must be an integer"));
  }
  if (
    type === "currency" &&
    typeof config["currencyCode"] === "string" &&
    typeof value === "object" &&
    value !== null &&
    (value as { currencyCode?: unknown }).currencyCode !==
      config["currencyCode"]
  ) {
    violations.push(
      violation("currency-code", "currency is pinned by the field config"),
    );
  }
  if (type === "select" || type === "radio" || type === "multi-select") {
    if (!Array.isArray(config["options"])) return violations;
    const keys = new Set(
      (config["options"] as unknown[]).map((option) =>
        typeof option === "object" && option !== null
          ? (option as { key?: unknown }).key
          : undefined,
      ),
    );
    const selected =
      type === "multi-select" && Array.isArray(value) ? value : [value];
    if (selected.some((entry) => !keys.has(entry))) {
      violations.push(
        violation(
          "option-unknown",
          "value names an option outside the field config",
        ),
      );
    }
  }
  return violations;
}

function maxLengthViolation(
  stringValue: string,
  configMaxLength: number | undefined,
  constraintMaxLength: number | undefined,
): ConstraintViolation | undefined {
  const effectiveMaxLength =
    constraintMaxLength !== undefined && configMaxLength !== undefined
      ? Math.min(constraintMaxLength, configMaxLength)
      : (constraintMaxLength ?? configMaxLength);
  if (
    effectiveMaxLength !== undefined &&
    stringValue.length > effectiveMaxLength
  ) {
    return violation("maxLength", `value exceeds ${effectiveMaxLength}`);
  }
  return undefined;
}

export function validateConfiguredValueRules(
  type: FieldType,
  value: unknown,
  configInput: unknown,
): ConstraintViolation[] {
  const parsedConfig = fieldConfigSchemas[type].safeParse(configInput);
  if (!parsedConfig.success) {
    return [violation("bad-value-type", `config is invalid for ${type}`)];
  }
  const config = parsedConfig.data as Record<string, unknown>;
  const violations = configuredValueRuleViolations(type, value, config);
  if (typeof value === "string" && typeof config["maxLength"] === "number") {
    const lengthViolation = maxLengthViolation(
      value,
      config["maxLength"],
      undefined,
    );
    if (lengthViolation !== undefined) violations.push(lengthViolation);
  }
  return violations;
}

export function evaluateConstraints(
  type: FieldType,
  value: unknown,
  constraintsInput: unknown = {},
  context: ConstraintEvaluationContext = {},
  configInput?: unknown,
): ConstraintViolation[] {
  const parsedConstraints = constraintSchemas[type].safeParse(constraintsInput);
  if (!parsedConstraints.success) {
    return [violation("bad-operator", `constraints are invalid for ${type}`)];
  }
  const parsedConfig =
    configInput === undefined
      ? undefined
      : fieldConfigSchemas[type].safeParse(configInput);
  if (parsedConfig !== undefined && !parsedConfig.success) {
    return [violation("bad-value-type", `config is invalid for ${type}`)];
  }
  const constraints = parsedConstraints.data as Record<string, unknown>;
  const config =
    parsedConfig !== undefined && parsedConfig.success
      ? (parsedConfig.data as Record<string, unknown>)
      : {};
  const violations: ConstraintViolation[] = [];

  if (type === "boolean") {
    if (value === undefined || value === null) {
      if (constraints["required"] === true) {
        violations.push(
          violation(
            "required",
            "boolean required means the value must be true",
          ),
        );
      }
      return violations;
    }
    if (typeof value !== "boolean") {
      return [violation("bad-value-type", "value does not conform to boolean")];
    }
    if (constraints["required"] === true && value !== true) {
      violations.push(
        violation("required", "boolean required means the value must be true"),
      );
    }
    return violations;
  }
  if (value === undefined || value === null) {
    if (constraints["required"] === true) {
      violations.push(violation("required", "value is required"));
    }
    return violations;
  }
  if (!fieldValueSchemas[type].safeParse(value).success) {
    return [violation("bad-value-type", `value does not conform to ${type}`)];
  }
  if (isEmptyValue(value)) {
    if (constraints["required"] === true) {
      violations.push(violation("required", "value is required"));
    }
    return violations;
  }
  violations.push(...configuredValueRuleViolations(type, value, config));
  const stringValue = typeof value === "string" ? value : undefined;
  if (stringValue !== undefined) {
    if (
      typeof constraints["minLength"] === "number" &&
      stringValue.length < constraints["minLength"]
    ) {
      violations.push(
        violation(
          "minLength",
          `value is shorter than ${constraints["minLength"]}`,
        ),
      );
    }
    const lengthViolation = maxLengthViolation(
      stringValue,
      typeof config["maxLength"] === "number" ? config["maxLength"] : undefined,
      typeof constraints["maxLength"] === "number"
        ? constraints["maxLength"]
        : undefined,
    );
    if (lengthViolation !== undefined) violations.push(lengthViolation);
    if (
      typeof constraints["pattern"] === "string" &&
      !new RegExp(constraints["pattern"]).test(stringValue)
    ) {
      violations.push(
        violation("pattern", "value does not match the configured pattern"),
      );
    }
  }
  if (type === "number" && typeof value === "number") {
    if (typeof constraints["min"] === "number" && value < constraints["min"]) {
      violations.push(violation("min", `value is below ${constraints["min"]}`));
    }
    if (typeof constraints["max"] === "number" && value > constraints["max"]) {
      violations.push(violation("max", `value exceeds ${constraints["max"]}`));
    }
  }
  if (type === "currency" && typeof value === "object" && value !== null) {
    const amount = BigInt((value as { amountMinor: string }).amountMinor);
    if (
      typeof constraints["min"] === "string" &&
      amount < BigInt(constraints["min"])
    ) {
      violations.push(
        violation("min", `amount is below ${constraints["min"]}`),
      );
    }
    if (
      typeof constraints["max"] === "string" &&
      amount > BigInt(constraints["max"])
    ) {
      violations.push(violation("max", `amount exceeds ${constraints["max"]}`));
    }
  }
  if (type === "date" || type === "date-time") {
    const actualDate = dateComparable(type, value);
    if (typeof constraints["minDate"] === "string") {
      const minimum = resolveDateBound(
        constraints["minDate"],
        context.businessDate,
      );
      if (actualDate < minimum)
        violations.push(violation("minDate", `value is before ${minimum}`));
    }
    if (typeof constraints["maxDate"] === "string") {
      const maximum = resolveDateBound(
        constraints["maxDate"],
        context.businessDate,
      );
      if (actualDate > maximum)
        violations.push(violation("maxDate", `value is after ${maximum}`));
    }
  }
  if (Array.isArray(value)) {
    if (
      typeof constraints["minItems"] === "number" &&
      value.length < constraints["minItems"]
    ) {
      violations.push(
        violation("minItems", `fewer than ${constraints["minItems"]} items`),
      );
    }
    if (
      typeof constraints["maxItems"] === "number" &&
      value.length > constraints["maxItems"]
    ) {
      violations.push(
        violation("maxItems", `more than ${constraints["maxItems"]} items`),
      );
    }
  }
  if (type === "file" || type === "image") {
    const configuredMax =
      typeof constraints["fileMaxBytes"] === "number"
        ? constraints["fileMaxBytes"]
        : typeof config["maxBytes"] === "number"
          ? config["maxBytes"]
          : undefined;
    const configuredMime =
      type === "image"
        ? IMAGE_MIME_TYPES
        : Array.isArray(constraints["fileMime"])
          ? (constraints["fileMime"] as string[])
          : Array.isArray(config["mimeAllowlist"])
            ? (config["mimeAllowlist"] as string[])
            : undefined;
    appendFileCheck(violations, context, configuredMime, configuredMax);
  }
  return violations;
}

export type ConstraintValidationIssue = {
  path: readonly (string | number)[];
  code: string;
  message: string;
};

export function validateConstraintsForType(
  type: FieldType,
  constraintsInput: unknown,
  configInput: unknown = {},
): ConstraintValidationIssue[] {
  const parsed = constraintSchemas[type].safeParse(constraintsInput);
  if (!parsed.success) {
    return parsed.error.issues.map((issue) => ({
      path: issue.path.filter(
        (part): part is string | number =>
          typeof part === "string" || typeof part === "number",
      ),
      code: "bad-operator",
      message: issue.message,
    }));
  }
  const parsedConfig = fieldConfigSchemas[type].safeParse(configInput);
  const config = parsedConfig.success
    ? (parsedConfig.data as Record<string, unknown>)
    : {};
  const constraints = parsed.data as Record<string, unknown>;
  const issues: ConstraintValidationIssue[] = [];
  if (
    (type === "text" || type === "textarea") &&
    typeof config["maxLength"] === "number"
  ) {
    const configMaxLength = config["maxLength"];
    if (
      typeof constraints["maxLength"] === "number" &&
      constraints["maxLength"] > configMaxLength
    ) {
      issues.push({
        path: ["maxLength"],
        code: "bad-operator",
        message: "maxLength widens the field config",
      });
    }
    if (
      typeof constraints["minLength"] === "number" &&
      constraints["minLength"] > configMaxLength
    ) {
      issues.push({
        path: ["minLength"],
        code: "bad-operator",
        message: "minLength exceeds the field config maxLength",
      });
    }
  }
  if (type === "file") {
    const configMax =
      typeof config["maxBytes"] === "number"
        ? config["maxBytes"]
        : DEFAULT_FILE_MAX_BYTES;
    if (
      typeof constraints["fileMaxBytes"] === "number" &&
      constraints["fileMaxBytes"] > configMax
    ) {
      issues.push({
        path: ["fileMaxBytes"],
        code: "bad-operator",
        message: "fileMaxBytes widens the field config",
      });
    }
    const baseMime = Array.isArray(config["mimeAllowlist"])
      ? (config["mimeAllowlist"] as string[])
      : [...FILE_MIME_TYPES];
    if (
      Array.isArray(constraints["fileMime"]) &&
      (constraints["fileMime"] as string[]).some(
        (mime) => !baseMime.includes(mime),
      )
    ) {
      issues.push({
        path: ["fileMime"],
        code: "bad-operator",
        message: "fileMime widens the field config",
      });
    }
  }
  if (type === "image") {
    const configMax =
      typeof config["maxBytes"] === "number"
        ? config["maxBytes"]
        : DEFAULT_FILE_MAX_BYTES;
    if (
      typeof constraints["fileMaxBytes"] === "number" &&
      constraints["fileMaxBytes"] > configMax
    ) {
      issues.push({
        path: ["fileMaxBytes"],
        code: "bad-operator",
        message: "fileMaxBytes widens the field config",
      });
    }
  }
  return issues;
}

export type FieldRuleMap = Readonly<
  Record<
    string,
    {
      visibility?: ConditionOrLiteralBoolean | undefined;
      readOnly?: ConditionOrLiteralBoolean | undefined;
    }
  >
>;

function dependenciesOf(rule: ConditionOrLiteralBoolean | undefined): string[] {
  return typeof rule === "object" && rule !== null
    ? collectConditionFields(rule)
    : [];
}

export function topologicalConditionOrder(fields: FieldRuleMap): string[] {
  const keys = Object.keys(fields);
  const keySet = new Set(keys);
  const state = new Map<string, "visiting" | "done">();
  const order: string[] = [];
  const visit = (key: string, stack: string[]): void => {
    if (state.get(key) === "done") return;
    if (state.get(key) === "visiting") {
      const at = stack.indexOf(key);
      throw new ConditionCycleError([...stack.slice(at), key]);
    }
    state.set(key, "visiting");
    const rules = fields[key];
    for (const dependency of [
      ...dependenciesOf(rules?.visibility),
      ...dependenciesOf(rules?.readOnly),
    ]) {
      if (keySet.has(dependency)) visit(dependency, [...stack, key]);
    }
    state.set(key, "done");
    order.push(key);
  };
  for (const key of keys) visit(key, []);
  return order;
}

export function evaluateFieldRules(
  fields: FieldRuleMap,
  values: Readonly<Record<string, unknown>>,
  context: ConditionEvaluationContext,
): {
  order: readonly string[];
  visibility: Record<string, boolean>;
  readOnly: Record<string, boolean>;
} {
  const order = topologicalConditionOrder(fields);
  const visibility: Record<string, boolean> = {};
  const readOnly: Record<string, boolean> = {};
  for (const key of order) {
    const rules = fields[key];
    visibility[key] =
      rules?.visibility === undefined
        ? true
        : typeof rules.visibility === "boolean"
          ? rules.visibility
          : evaluateCondition(rules.visibility, values, context);
    readOnly[key] =
      rules?.readOnly === undefined
        ? false
        : typeof rules.readOnly === "boolean"
          ? rules.readOnly
          : evaluateCondition(rules.readOnly, values, context);
  }
  return { order, visibility, readOnly };
}

export function evaluateEffectiveVisibility(
  own: ConditionOrLiteralBoolean | undefined,
  ancestors: readonly (ConditionOrLiteralBoolean | undefined)[],
  values: Readonly<Record<string, unknown>>,
  context: ConditionEvaluationContext,
): boolean {
  const evaluate = (rule: ConditionOrLiteralBoolean | undefined): boolean =>
    rule === undefined
      ? true
      : typeof rule === "boolean"
        ? rule
        : evaluateCondition(rule, values, context);
  return evaluate(own) && ancestors.every(evaluate);
}
