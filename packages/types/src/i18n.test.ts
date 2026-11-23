import { describe, expect, it } from "vitest";

import { toLocalDate, toTimeZone } from "./business-date";
import {
  createTranslator,
  directionOf,
  formatCurrency,
  formatDate,
  formatLocalDate,
  formatNumber,
  type TranslationDictionary,
} from "./i18n";
import { money, toCurrencyCode } from "./money";

const NY = toTimeZone("America/New_York");
const COLOMBO = toTimeZone("Asia/Colombo");

describe("formatCurrency", () => {
  it("honours the ISO-4217 minor-unit table (JPY renders 0dp)", () => {
    expect(formatCurrency(money(123n, toCurrencyCode("JPY")), "en")).toBe(
      "¥123",
    );
    expect(formatCurrency(money(12345n, toCurrencyCode("USD")), "en")).toBe(
      "$123.45",
    );
    expect(formatCurrency(money(12345n, toCurrencyCode("BHD")), "en")).toBe(
      "BHD 12.345",
    );
  });

  it("formats bigint-sourced amounts without float error", () => {
    // 9,007,199,254,740,993 — beyond Number.MAX_SAFE_INTEGER
    const m = money(900719925474099300n, toCurrencyCode("USD"));
    expect(formatCurrency(m, "en")).toBe("$9,007,199,254,740,993.00");
  });
});

describe("formatDate / formatLocalDate / formatNumber", () => {
  it("renders an instant through the required owner zone", () => {
    const at = new Date("2024-03-15T01:00:00.000Z");
    const opts = { dateStyle: "medium" } as const;
    expect(formatDate(at, "en-GB", { ...opts, timeZone: NY })).toBe(
      "14 Mar 2024",
    );
    expect(formatDate(at, "en-GB", { ...opts, timeZone: COLOMBO })).toBe(
      "15 Mar 2024",
    );
  });

  it("renders a LocalDate as a calendar label (UTC-pinned)", () => {
    expect(
      formatLocalDate(toLocalDate("2024-03-15"), "en-GB", {
        dateStyle: "medium",
      }),
    ).toBe("15 Mar 2024");
  });

  it("formats numbers locale-aware", () => {
    expect(formatNumber(1234567.5, "de-DE")).toBe("1.234.567,5");
    expect(formatNumber(1234567.5, "en")).toBe("1,234,567.5");
    expect(formatNumber(12345678901234567890n, "en")).toBe(
      "12,345,678,901,234,567,890",
    );
  });
});

describe("directionOf", () => {
  it("detects RTL base languages", () => {
    expect(directionOf("ar")).toBe("rtl");
    expect(directionOf("ar-SA")).toBe("rtl");
    expect(directionOf("he")).toBe("rtl");
    expect(directionOf("fa")).toBe("rtl");
  });

  it("detects LTR locales", () => {
    expect(directionOf("en")).toBe("ltr");
    expect(directionOf("en-US")).toBe("ltr");
    expect(directionOf("si-LK")).toBe("ltr");
  });

  it("lets an explicit script subtag win over the base language", () => {
    expect(directionOf("ar-Latn")).toBe("ltr");
    expect(directionOf("en-Arab")).toBe("rtl");
  });
});

describe("createTranslator", () => {
  const dict: TranslationDictionary = {
    "employee.greeting": "Hello, {{name}}!",
    "inbox.count": {
      one: "{{count}} message",
      other: "{{count}} messages",
    },
    "missing.param": "Value: {{value}}",
  };
  const t = createTranslator(dict, "en");

  it("interpolates {{params}}", () => {
    expect(t("employee.greeting", { name: "Ama" })).toBe("Hello, Ama!");
  });

  it("selects plural forms via Intl.PluralRules", () => {
    expect(t("inbox.count", { count: 1 })).toBe("1 message");
    expect(t("inbox.count", { count: 5 })).toBe("5 messages");
    expect(t("inbox.count", { count: 0 })).toBe("0 messages");
  });

  it("formats interpolated numbers locale-aware", () => {
    expect(t("inbox.count", { count: 1234 })).toBe("1,234 messages");
  });

  it("returns the key for a missing entry and leaves missing params literal", () => {
    expect(t("no.such.key")).toBe("no.such.key");
    expect(t("missing.param", {})).toBe("Value: {{value}}");
  });

  it("throws when a pluralized key gets no count", () => {
    expect(() => t("inbox.count")).toThrow(TypeError);
  });

  it("drives full CLDR plural categories on a fixture (ar: zero/one/two/few/many/other)", () => {
    const ar = createTranslator(
      {
        cat: {
          zero: "zero-form",
          one: "one-form",
          two: "two-form",
          few: "few-form",
          many: "many-form",
          other: "other-form",
        },
      },
      "ar",
    );
    expect(ar("cat", { count: 0 })).toBe("zero-form");
    expect(ar("cat", { count: 1 })).toBe("one-form");
    expect(ar("cat", { count: 2 })).toBe("two-form");
    expect(ar("cat", { count: 3 })).toBe("few-form");
    expect(ar("cat", { count: 11 })).toBe("many-form");
    expect(ar("cat", { count: 100 })).toBe("other-form");
  });

  it("falls back to `other` when the selected form is absent", () => {
    const partial = createTranslator(
      { items: { one: "one item", other: "{{count}} items" } },
      "ar",
    );
    expect(partial("items", { count: 0 })).toBe("0 items"); // ar zero → other
  });
});
