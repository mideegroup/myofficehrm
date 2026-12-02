import { describe, expect, it } from "vitest";

import type { AddressLookupProvider } from "@myofficehrm/sdk";

import {
  ADDRESS_LOOKUP_PROVIDER_SETTING_KEY,
  AddressLookupProviderRegistry,
  noneAddressLookupProvider,
} from "./address-lookup-provider.js";

describe("AddressLookupProvider seam", () => {
  it("ships an honest manual-entry none implementation", async () => {
    expect(ADDRESS_LOOKUP_PROVIDER_SETTING_KEY).toBe(
      "hrm.addressLookupProvider",
    );
    await expect(
      noneAddressLookupProvider.lookup({ text: "10 Main" }),
    ).resolves.toEqual({ mode: "manual", suggestions: [] });
  });

  it("keeps none built in while allowing an unambiguous future provider registration", () => {
    const registry = new AddressLookupProviderRegistry();
    expect(registry.find("none")).toBe(noneAddressLookupProvider);
    expect(registry.find("dangling")).toBeUndefined();

    const future: AddressLookupProvider = {
      key: "future",
      lookup: () => Promise.resolve({ mode: "assisted", suggestions: [] }),
    };
    registry.register(future);
    expect(registry.find("future")).toBe(future);
    expect(() => registry.register(future)).toThrow(/already registered/);
  });
});
