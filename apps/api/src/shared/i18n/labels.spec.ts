import { describe, expect, it } from "vitest";

import {
  DEFAULT_LABEL_BUNDLE,
  parseTenantLabelOverrides,
  resolveLabel,
} from "./labels.js";
import { noneAddressLookupProvider } from "../employee/address-lookup-provider.js";

describe("localized label resolution chain", () => {
  const key = "employee.address.city";
  const localeResources = {
    "en-LK": { [key]: "Suburb" },
  };

  it("lets a tenant override win over the locale resource", () => {
    expect(
      resolveLabel(key, {
        locale: "en-LK",
        tenantOverrides: { "en-LK": { [key]: "Town" } },
        localeResources,
      }),
    ).toEqual({ value: "Town", source: "tenant" });
  });

  it("lets the locale resource win over the default bundle", () => {
    expect(resolveLabel(key, { locale: "en-LK", localeResources })).toEqual({
      value: "Suburb",
      source: "locale",
    });
  });

  it("falls through to the default bundle when both higher layers miss", () => {
    expect(resolveLabel(key, { locale: "en-LK" })).toEqual({
      value: DEFAULT_LABEL_BUNDLE[key],
      source: "default",
    });
  });

  it("parses only well-formed tenant override maps", () => {
    expect(
      parseTenantLabelOverrides({
        en: { [key]: "City / town", bad: 42 },
        broken: ["not-a-resource"],
      }),
    ).toEqual({ en: { [key]: "City / town" } });
  });
});

describe("none AddressLookupProvider", () => {
  it("is the real manual-entry implementation, not a throwing stub", async () => {
    await expect(
      noneAddressLookupProvider.lookup({ text: "10 Main" }),
    ).resolves.toEqual({ mode: "manual", suggestions: [] });
  });
});
