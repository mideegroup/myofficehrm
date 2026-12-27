import type { UserId } from "@myofficehrm/types";
import { describe, expect, it } from "vitest";

import type { AuthPrincipal } from "../auth/principal.js";
import type { BusinessTx } from "../db/tenant-executor.js";
import type {
  RecordActor,
  RecordTransaction,
  RecordTypeDefinition,
} from "./contract/index.js";
import {
  businessTxOf,
  principalOf,
  toRecordActor,
  withRecordTransaction,
} from "./in-repo.js";
import { RecordTypeRegistry } from "./record-type.registry.js";

describe("record transaction handle", () => {
  const tx = { query: "surface" } as unknown as BusinessTx;

  it("exposes nothing itself and resolves only while the transaction is open", async () => {
    let kept: RecordTransaction | undefined;
    await withRecordTransaction(tx, (transaction) => {
      kept = transaction;
      expect(Object.keys(transaction)).toEqual([]);
      expect(businessTxOf(transaction)).toBe(tx);
      return Promise.resolve();
    });
    expect(() => businessTxOf(kept!)).toThrow("not open");
  });

  it("closes when the callback fails", async () => {
    let kept: RecordTransaction | undefined;
    await expect(
      withRecordTransaction(tx, (transaction) => {
        kept = transaction;
        return Promise.reject(new Error("write failed"));
      }),
    ).rejects.toThrow("write failed");
    expect(() => businessTxOf(kept!)).toThrow("not open");
  });
});

describe("record actor", () => {
  const principal = {
    userId: "u-1" as UserId,
    permissions: new Set(["thing:write"]),
  } as unknown as AuthPrincipal;

  it("carries the user id and permission check; the principal stays behind the helper", () => {
    const actor = toRecordActor(principal);
    expect(Object.keys(actor).sort()).toEqual(["hasPermission", "userId"]);
    expect(actor.hasPermission("thing:write")).toBe(true);
    expect(actor.hasPermission("thing:read")).toBe(false);
    expect(principalOf(actor)).toBe(principal);
  });

  it("refuses an actor that did not come from a principal", () => {
    const actor: RecordActor = {
      userId: "u-1" as UserId,
      hasPermission: () => true,
    };
    expect(() => principalOf(actor)).toThrow("AuthPrincipal");
  });
});

describe("record type registry", () => {
  const definition = (recordType: string, errorPrefix = "THING") =>
    ({ recordType, errorPrefix }) as RecordTypeDefinition<
      { rowversion: number },
      { rowversion: number }
    >;

  it("refuses duplicates, malformed names and unregistered definitions", () => {
    const registry = new RecordTypeRegistry();
    const thing = definition("module.thing");
    registry.register(thing);
    expect(() => registry.assertRegistered(thing)).not.toThrow();
    expect(() => registry.register(definition("module.thing"))).toThrow(
      "registered twice",
    );
    expect(() => registry.assertRegistered(definition("module.thing"))).toThrow(
      "not registered",
    );
    expect(() => registry.register(definition("Thing"))).toThrow("<module>");
    expect(() =>
      registry.register(definition("module.other", "thing-")),
    ).toThrow("error prefix");
  });
});
