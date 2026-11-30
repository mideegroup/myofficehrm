import { describe, expect, it } from "vitest";

import {
  analyzeCondition,
  conditionSchema,
  type Condition,
} from "./conditions.js";
import {
  ConditionCycleError,
  evaluateCondition,
  evaluateConstraints,
  evaluateEffectiveVisibility,
  evaluateFieldRules,
  topologicalConditionOrder,
  validateConstraintsForType,
} from "./evaluator.js";

const leaf = { field: "employmentType", op: "eq", value: "permanent" } as const;
const context = {
  fieldTypes: {
    employmentType: "text",
    isRemote: "boolean",
    locationId: "text",
    tags: "multi-select",
    age: "number",
    startDate: "date",
    stamp: "date-time",
  },
} as const;

describe("§5.1 condition grammar", () => {
  it("round-trips the spec combinators and leaf shape", () => {
    const condition = {
      all: [
        { field: "employmentType", op: "in", value: ["permanent", "contract"] },
        {
          any: [
            { field: "isRemote", op: "eq", value: true },
            { field: "locationId", op: "notEmpty" },
          ],
        },
      ],
    };
    expect(conditionSchema.parse(condition)).toEqual(condition);
  });

  it("enforces the depth cap at 3", () => {
    expect(conditionSchema.safeParse({ all: [{ any: [leaf] }] }).success).toBe(
      true,
    );
    expect(
      conditionSchema.safeParse({ not: { all: [{ any: [leaf] }] } }).success,
    ).toBe(false);
  });

  it("enforces the leaf cap at 16", () => {
    const leaves = Array.from({ length: 16 }, (_, index) => ({
      field: `f${index}`,
      op: "notEmpty",
    }));
    expect(conditionSchema.safeParse({ all: leaves }).success).toBe(true);
    expect(
      conditionSchema.safeParse({
        all: [...leaves, { field: "f16", op: "notEmpty" }],
      }).success,
    ).toBe(false);
  });

  it("counts depth and leaves deterministically", () => {
    expect(analyzeCondition({ all: [{ any: [leaf, leaf] }] })).toEqual({
      depth: 3,
      leaves: 2,
    });
  });

  it("requires values except for empty and notEmpty", () => {
    expect(conditionSchema.safeParse({ field: "a", op: "eq" }).success).toBe(
      false,
    );
    expect(
      conditionSchema.safeParse({ field: "a", op: "empty", value: "x" })
        .success,
    ).toBe(false);
    expect(
      conditionSchema.safeParse({ field: "a", op: "notEmpty" }).success,
    ).toBe(true);
  });

  it("requires literal arrays for in and notIn", () => {
    expect(
      conditionSchema.safeParse({ field: "a", op: "in", value: "x" }).success,
    ).toBe(false);
    expect(
      conditionSchema.safeParse({
        field: "a",
        op: "in",
        value: ["x", 1, true, null],
      }).success,
    ).toBe(true);
  });

  it("rejects every §5.4 dynamic or expressive operand shape", () => {
    expect(
      conditionSchema.safeParse({ field: "a", op: "matches", value: "x" })
        .success,
    ).toBe(false);
    expect(
      conditionSchema.safeParse({ field: "manager.department", op: "notEmpty" })
        .success,
    ).toBe(false);
    expect(
      conditionSchema.safeParse({ field: "principal.id", op: "notEmpty" })
        .success,
    ).toBe(false);
    expect(
      conditionSchema.safeParse({ field: "a", op: "eq", value: "today" })
        .success,
    ).toBe(false);
    expect(
      conditionSchema.safeParse({ field: "a", op: "eq", value: "now()" })
        .success,
    ).toBe(false);
    expect(
      conditionSchema.safeParse({
        field: "a",
        op: "eq",
        value: { plus: ["a", 1] },
      }).success,
    ).toBe(false);
    expect(
      conditionSchema.safeParse({
        field: "a",
        op: "eq",
        value: { amountMinor: "1", currencyCode: "USD", fn: "x" },
      }).success,
    ).toBe(false);
  });

  it("rejects scalar operands for ordered comparisons", () => {
    expect(
      conditionSchema.safeParse({ field: "a", op: "lt", value: [1] }).success,
    ).toBe(false);
    expect(
      conditionSchema.safeParse({ field: "a", op: "lt", value: 1 }).success,
    ).toBe(true);
  });
});

describe("evaluateCondition", () => {
  it("evaluates all/any/not and typed equality", () => {
    const condition: Condition = {
      all: [
        { field: "employmentType", op: "eq", value: "permanent" },
        { not: { field: "isRemote", op: "eq", value: false } },
      ],
    };
    expect(
      evaluateCondition(
        condition,
        { employmentType: "permanent", isRemote: true },
        context,
      ),
    ).toBe(true);
    expect(
      evaluateCondition(
        condition,
        { employmentType: "contract", isRemote: true },
        context,
      ),
    ).toBe(false);
  });

  it("implements empty as absent, null, empty string, or empty array", () => {
    for (const value of [undefined, null, "", []]) {
      expect(
        evaluateCondition(
          { field: "employmentType", op: "empty" },
          { employmentType: value },
          context,
        ),
      ).toBe(true);
    }
    expect(
      evaluateCondition(
        { field: "employmentType", op: "empty" },
        { employmentType: "x" },
        context,
      ),
    ).toBe(false);
    expect(
      evaluateCondition(
        { field: "employmentType", op: "notEmpty" },
        { employmentType: "x" },
        context,
      ),
    ).toBe(true);
  });

  it("implements scalar membership and multi-select intersection for in/notIn", () => {
    expect(
      evaluateCondition(
        { field: "employmentType", op: "in", value: ["permanent"] },
        { employmentType: "permanent" },
        context,
      ),
    ).toBe(true);
    expect(
      evaluateCondition(
        { field: "tags", op: "in", value: ["a", "b"] },
        { tags: ["x", "b"] },
        context,
      ),
    ).toBe(true);
    expect(
      evaluateCondition(
        { field: "tags", op: "in", value: ["a"] },
        { tags: ["x"] },
        context,
      ),
    ).toBe(false);
    expect(
      evaluateCondition(
        { field: "tags", op: "notIn", value: ["a"] },
        { tags: ["x"] },
        context,
      ),
    ).toBe(true);
  });

  it("implements ordered comparisons for number, date, and date-time only", () => {
    expect(
      evaluateCondition(
        { field: "age", op: "lt", value: 40 },
        { age: 39 },
        context,
      ),
    ).toBe(true);
    expect(
      evaluateCondition(
        { field: "startDate", op: "gte", value: "2026-01-01" },
        { startDate: "2026-01-01" },
        context,
      ),
    ).toBe(true);
    expect(
      evaluateCondition(
        { field: "stamp", op: "lte", value: "2026-01-01T00:00:00Z" },
        { stamp: "2025-12-31T23:59:59Z" },
        context,
      ),
    ).toBe(true);
    expect(() =>
      evaluateCondition(
        { field: "employmentType", op: "lt", value: "b" },
        { employmentType: "a" },
        context,
      ),
    ).toThrow(/not valid/);
  });

  it("returns false for ordered comparisons on missing or null values", () => {
    expect(
      evaluateCondition({ field: "age", op: "gt", value: 100 }, {}, context),
    ).toBe(false);
    expect(
      evaluateCondition(
        { field: "age", op: "gt", value: 100 },
        { age: null },
        context,
      ),
    ).toBe(false);
    expect(
      evaluateCondition(
        { field: "age", op: "lte", value: 100 },
        { age: "" },
        context,
      ),
    ).toBe(false);
    expect(
      evaluateCondition(
        { field: "startDate", op: "lt", value: "2026-01-01" },
        { startDate: null },
        context,
      ),
    ).toBe(false);
    expect(
      evaluateCondition(
        { field: "startDate", op: "gte", value: "2026-01-01" },
        {},
        context,
      ),
    ).toBe(false);
    expect(() =>
      evaluateCondition(
        { field: "age", op: "gt", value: 100 },
        { age: "abc" },
        context,
      ),
    ).toThrow(/number comparison requires numbers/);
  });

  it("makes eq the only legal boolean comparison", () => {
    expect(
      evaluateCondition(
        { field: "isRemote", op: "eq", value: true },
        { isRemote: true },
        context,
      ),
    ).toBe(true);
    expect(() =>
      evaluateCondition(
        { field: "isRemote", op: "neq", value: true },
        { isRemote: true },
        context,
      ),
    ).toThrow(/not valid/);
    expect(() =>
      evaluateCondition(
        { field: "isRemote", op: "in", value: [true] },
        { isRemote: true },
        context,
      ),
    ).toThrow(/not valid/);
  });

  it("rejects unknown fields instead of guessing", () => {
    expect(() =>
      evaluateCondition({ field: "principal", op: "notEmpty" }, {}, context),
    ).toThrow(/unknown condition field/);
  });
});

describe("evaluateConstraints", () => {
  it("implements boolean required as must-be-true", () => {
    expect(
      evaluateConstraints("boolean", false, { required: true }).map(
        (entry) => entry.code,
      ),
    ).toEqual(["required"]);
    expect(evaluateConstraints("boolean", true, { required: true })).toEqual(
      [],
    );
    expect(evaluateConstraints("boolean", false, {})).toEqual([]);
    expect(
      evaluateConstraints("boolean", "yes", {}).map((entry) => entry.code),
    ).toEqual(["bad-value-type"]);
  });

  it("implements required before type validation for empty values", () => {
    expect(
      evaluateConstraints("text", "", { required: true }).map(
        (entry) => entry.code,
      ),
    ).toEqual(["required"]);
    expect(
      evaluateConstraints("multi-select", [], { required: true }).map(
        (entry) => entry.code,
      ),
    ).toEqual(["required"]);
    expect(evaluateConstraints("text", "", { minLength: 2 })).toEqual([]);
    expect(
      evaluateConstraints("number", "", {}).map((entry) => entry.code),
    ).toEqual(["bad-value-type"]);
    expect(
      evaluateConstraints("select", "permanent", { required: true }),
    ).toEqual([]);
    expect(
      evaluateConstraints("file", "123e4567-e89b-42d3-a456-426614174000", {}),
    ).toEqual([]);
  });

  it("evaluates length, numeric, item, and pattern constraints", () => {
    expect(evaluateConstraints("text", "a", { minLength: 2 })[0]?.code).toBe(
      "minLength",
    );
    expect(evaluateConstraints("text", "abc", { maxLength: 2 })[0]?.code).toBe(
      "maxLength",
    );
    expect(evaluateConstraints("number", 3, { min: 4 })[0]?.code).toBe("min");
    expect(evaluateConstraints("number", 5, { max: 4 })[0]?.code).toBe("max");
    expect(
      evaluateConstraints(
        "multi-select",
        ["a"],
        { minItems: 2 },
        {},
        { options: [{ key: "a", label: "A" }] },
      )[0]?.code,
    ).toBe("minItems");
    expect(
      evaluateConstraints("phone", "+94771234567", { pattern: "^1" })[0]?.code,
    ).toBe("pattern");
  });

  it("evaluates currency constraints on amountMinor as an integer string", () => {
    const value = { amountMinor: "100", currencyCode: "LKR" };
    expect(
      evaluateConstraints("currency", value, { min: "101" })[0]?.code,
    ).toBe("min");
    expect(evaluateConstraints("currency", value, { max: "99" })[0]?.code).toBe(
      "max",
    );
    expect(
      evaluateConstraints("currency", value, { min: "100", max: "100" }),
    ).toEqual([]);
  });

  it("resolves the today keyword only from injected businessDate", () => {
    const constraint = { maxDate: "today" };
    const first = evaluateConstraints("date", "2026-02-01", constraint, {
      businessDate: "2026-01-31",
    });
    const second = evaluateConstraints("date", "2026-02-01", constraint, {
      businessDate: "2026-01-31",
    });
    expect(first).toEqual(second);
    expect(first[0]?.code).toBe("maxDate");
    expect(
      evaluateConstraints("date", "2026-01-31", constraint, {
        businessDate: "2026-01-31",
      }),
    ).toEqual([]);
    expect(() => evaluateConstraints("date", "2026-01-31", constraint)).toThrow(
      /businessDate/,
    );
  });

  it("checks configured options, integer number config, and pinned currency", () => {
    expect(
      evaluateConstraints("number", 1.2, {}, {}, { integer: true })[0]?.code,
    ).toBe("bad-value-type");
    expect(
      evaluateConstraints(
        "currency",
        { amountMinor: "1", currencyCode: "USD" },
        {},
        {},
        { currencyCode: "LKR" },
      )[0]?.code,
    ).toBe("currency-code");
    expect(
      evaluateConstraints(
        "select",
        "missing",
        {},
        {},
        { options: [{ key: "present", label: "Present" }] },
      )[0]?.code,
    ).toBe("option-unknown");
  });

  it("enforces config-level maxLength as the strictest length bound", () => {
    expect(
      evaluateConstraints("text", "abcdef", {}, {}, { maxLength: 5 }).map(
        (entry) => entry.code,
      ),
    ).toEqual(["maxLength"]);
    expect(
      evaluateConstraints("text", "abcde", {}, {}, { maxLength: 5 }),
    ).toEqual([]);
    expect(
      evaluateConstraints(
        "text",
        "abcdef",
        { maxLength: 10 },
        {},
        {
          maxLength: 5,
        },
      )[0]?.code,
    ).toBe("maxLength");
    expect(
      evaluateConstraints(
        "text",
        "abcdef",
        { maxLength: 4 },
        {},
        {
          maxLength: 5,
        },
      )[0]?.code,
    ).toBe("maxLength");
    expect(
      evaluateConstraints("textarea", "abcdef", {}, {}, { maxLength: 5 })[0]
        ?.code,
    ).toBe("maxLength");
  });

  it("rejects length overrides that widen the field config", () => {
    expect(
      validateConstraintsForType("text", { maxLength: 10 }, { maxLength: 5 })[0]
        ?.code,
    ).toBe("bad-operator");
    expect(
      validateConstraintsForType("text", { maxLength: 3 }, { maxLength: 5 }),
    ).toEqual([]);
    expect(
      validateConstraintsForType(
        "textarea",
        { maxLength: 10 },
        { maxLength: 5 },
      )[0]?.code,
    ).toBe("bad-operator");
    expect(validateConstraintsForType("text", { maxLength: 10 }, {})).toEqual(
      [],
    );
    expect(
      validateConstraintsForType("text", { minLength: 10 }, { maxLength: 5 }),
    ).toEqual([
      {
        path: ["minLength"],
        code: "bad-operator",
        message: "minLength exceeds the field config maxLength",
      },
    ]);
    expect(
      validateConstraintsForType(
        "textarea",
        { minLength: 6 },
        { maxLength: 5 },
      )[0]?.code,
    ).toBe("bad-operator");
    expect(
      validateConstraintsForType("text", { minLength: 5 }, { maxLength: 5 }),
    ).toEqual([]);
    expect(validateConstraintsForType("text", { minLength: 10 }, {})).toEqual(
      [],
    );
  });

  it("emits exactly one maxLength violation when both limits are exceeded", () => {
    const violations = evaluateConstraints(
      "text",
      "xxxxxxxxxxxx",
      { maxLength: 10 },
      {},
      { maxLength: 5 },
    );
    expect(violations.map((entry) => entry.code)).toEqual(["maxLength"]);
  });

  it("evaluates file size and MIME facts without widening image MIME", () => {
    const file = { sizeBytes: 2048, mimeType: "application/pdf" };
    expect(
      evaluateConstraints(
        "file",
        "123e4567-e89b-42d3-a456-426614174000",
        { fileMaxBytes: 1024 },
        { file },
      )[0]?.code,
    ).toBe("fileMaxBytes");
    expect(
      evaluateConstraints(
        "file",
        "123e4567-e89b-42d3-a456-426614174000",
        { fileMime: ["application/pdf"] },
        { file },
      ),
    ).toEqual([]);
    expect(
      evaluateConstraints(
        "image",
        "123e4567-e89b-42d3-a456-426614174000",
        {},
        { file: { sizeBytes: 1, mimeType: "application/pdf" } },
      )[0]?.code,
    ).toBe("fileMime");
  });

  it("validates file constraints as narrowing-only against config", () => {
    expect(
      validateConstraintsForType(
        "file",
        { fileMaxBytes: 100 },
        { maxBytes: 200 },
      ),
    ).toEqual([]);
    expect(
      validateConstraintsForType(
        "file",
        { fileMaxBytes: 300 },
        { maxBytes: 200 },
      )[0]?.code,
    ).toBe("bad-operator");
    expect(
      validateConstraintsForType(
        "file",
        { fileMime: ["image/png"] },
        { mimeAllowlist: ["application/pdf"] },
      )[0]?.code,
    ).toBe("bad-operator");
    expect(
      validateConstraintsForType("text", { fileMime: ["application/pdf"] })[0]
        ?.code,
    ).toBe("bad-operator");
  });
});

describe("field-rule evaluation", () => {
  it("orders dependent conditions topologically", () => {
    const order = topologicalConditionOrder({
      a: { visibility: { field: "b", op: "notEmpty" } },
      b: {},
      c: { readOnly: { field: "a", op: "notEmpty" } },
    });
    expect(order.indexOf("b")).toBeLessThan(order.indexOf("a"));
    expect(order.indexOf("a")).toBeLessThan(order.indexOf("c"));
  });

  it("rejects dependency cycles with condition-cycle", () => {
    expect(() =>
      topologicalConditionOrder({
        a: { visibility: { field: "b", op: "notEmpty" } },
        b: { visibility: { field: "a", op: "notEmpty" } },
      }),
    ).toThrow(ConditionCycleError);
  });

  it("evaluates visibility and readOnly as condition-or-literal-bool", () => {
    const result = evaluateFieldRules(
      {
        a: { visibility: true, readOnly: false },
        b: { visibility: { field: "a", op: "notEmpty" }, readOnly: true },
      },
      { a: "x" },
      { fieldTypes: { a: "text", b: "text" } },
    );
    expect(result.visibility).toEqual({ a: true, b: true });
    expect(result.readOnly).toEqual({ a: false, b: true });
  });

  it("combines field visibility with every ancestor section", () => {
    const own = {
      field: "employmentType",
      op: "eq",
      value: "permanent",
    } as const;
    expect(
      evaluateEffectiveVisibility(
        own,
        [true, { field: "isRemote", op: "eq", value: true }],
        { employmentType: "permanent", isRemote: true },
        context,
      ),
    ).toBe(true);
    expect(
      evaluateEffectiveVisibility(
        own,
        [false],
        { employmentType: "permanent", isRemote: true },
        context,
      ),
    ).toBe(false);
  });
});
