import "reflect-metadata";

import { randomUUID } from "node:crypto";

import type { SessionId, TenantId, UserId } from "@myofficehrm/types";
import { describe, expect, it } from "vitest";

import { REQUIRED_PERMISSIONS_KEY } from "../../shared/auth/decorators.js";
import type { AuthPrincipal } from "../../shared/auth/principal.js";
import { LookupDataListNotFoundError } from "../../shared/lookup-data/lookup-data.service.js";
import type { RequestWithId } from "../../shared/request-id/request-id.interceptor.js";

import { LookupDataController } from "./lookup-data.controller.js";
import {
  lookupDataListCreateBody,
  lookupDataListListQuery,
  lookupDataListPatchBody,
  lookupDataValueCreateBody,
  lookupDataValuePatchBody,
} from "./lookup-data.dto.js";

const REQUEST_ID = randomUUID();

function req(): RequestWithId {
  return {
    get: () => REQUEST_ID,
    headers: {},
    requestId: REQUEST_ID,
    ip: "127.0.0.1",
  } as unknown as RequestWithId;
}

function principal(): AuthPrincipal {
  return {
    userId: randomUUID() as UserId,
    accountId: randomUUID(),
    tenantSessionId: randomUUID() as SessionId,
    platformSessionId: randomUUID(),
    tenantId: randomUUID() as TenantId,
    user: {
      email: "lookup-controller@example.invalid",
      displayName: "Lookup Controller",
      status: "active",
      emailVerified: true,
      mfaEnabled: false,
      passwordChangeRequired: false,
    },
    permissions: new Set(),
    roles: new Set(),
    scope: { grants: [] },
  };
}

function controller(
  service: Record<string, unknown> = {},
  reader: Record<string, unknown> = {},
): LookupDataController {
  return new LookupDataController(service as never, reader as never);
}

describe("LookupDataController authorization metadata", () => {
  it("runtime picker endpoints are authenticated but carry no lookup-data permission requirement", () => {
    for (const method of ["options", "childOptions"] as const) {
      expect(
        Reflect.getMetadata(
          REQUIRED_PERMISSIONS_KEY,
          LookupDataController.prototype[method],
        ),
      ).toBeUndefined();
    }
  });

  it("administration endpoints carry the exact D27 permission split", () => {
    const expected: Record<string, string[]> = {
      lists: ["lookup-data:read"],
      modules: ["lookup-data:read"],
      list: ["lookup-data:read"],
      createList: ["lookup-data:write"],
      patchList: ["lookup-data:write"],
      activateList: ["lookup-data:write"],
      deactivateList: ["lookup-data:write"],
      archiveList: ["lookup-data:archive"],
      restoreList: ["lookup-data:restore"],
      values: ["lookup-data:read"],
      value: ["lookup-data:read"],
      createValue: ["lookup-data:write"],
      patchValue: ["lookup-data:write"],
      activateValue: ["lookup-data:write"],
      deactivateValue: ["lookup-data:write"],
      archiveValue: ["lookup-data:archive"],
      restoreValue: ["lookup-data:restore"],
    };
    for (const [method, permissions] of Object.entries(expected)) {
      expect(
        Reflect.getMetadata(
          REQUIRED_PERMISSIONS_KEY,
          LookupDataController.prototype[method as keyof LookupDataController],
        ),
      ).toEqual(permissions);
    }
  });
});

describe("LookupDataController wire mapping", () => {
  it("treats module as bounded plain classification text, not a registry or identifier grammar", () => {
    const parsed = lookupDataListCreateBody.parse({
      code: "PLAIN_MODULE",
      name: "Plain module",
      module: "Operations Team",
    });
    expect(parsed.module).toBe("Operations Team");
  });

  it("accepts description-length list searches and rejects only beyond the 1000-character wire bound", () => {
    const sentence = ` ${"description-needle ".repeat(48)}end `;
    expect(sentence.trim().length).toBeGreaterThan(100);
    expect(sentence.trim().length).toBeLessThanOrEqual(1000);
    expect(lookupDataListListQuery.parse({ search: sentence }).search).toBe(
      sentence.trim(),
    );
    expect(
      lookupDataListListQuery.parse({ search: "x".repeat(1000) }).search,
    ).toHaveLength(1000);
    expect(() =>
      lookupDataListListQuery.parse({ search: "x".repeat(1001) }),
    ).toThrow();
  });

  it("keeps immutable codes and lifecycle state out of metadata patch bodies", () => {
    expect(() =>
      lookupDataListPatchBody.parse({
        expectedRowversion: 1,
        code: "CHANGED",
      }),
    ).toThrow();
    expect(() =>
      lookupDataValuePatchBody.parse({
        expectedRowversion: 1,
        active: false,
      }),
    ).toThrow();
  });

  it("accepts only positive int4 value positions on create and patch", () => {
    /* Migration 0094 stores `position` in a PostgreSQL `integer` column —
     *  a value outside int4 must fail wire validation, not the insert. The
     *  dense-rank wire additionally has no zero, negative, fractional, or
     *  null position. */
    for (const position of [1, 2147483647]) {
      expect(
        lookupDataValueCreateBody.parse({ label: "One", position }).position,
      ).toBe(position);
      expect(
        lookupDataValuePatchBody.parse({ expectedRowversion: 1, position })
          .position,
      ).toBe(position);
    }
    for (const position of [
      0,
      -1,
      2147483648,
      -2147483649,
      1.5,
      null,
    ] as const) {
      expect(() =>
        lookupDataValueCreateBody.parse({ label: "One", position }),
      ).toThrow();
      expect(() =>
        lookupDataValuePatchBody.parse({ expectedRowversion: 1, position }),
      ).toThrow();
    }
  });

  it("maps an unknown runtime list to the canon 404", async () => {
    const c = controller(
      {},
      {
        getOptions: async () => {
          throw new LookupDataListNotFoundError("NO_LIST");
        },
      },
    );
    await expect(c.options("NO_LIST", req())).rejects.toMatchObject({
      response: expect.objectContaining({ code: "NOT_FOUND" }),
    });
  });

  it("wraps the tenant module classifications in the canon data envelope", async () => {
    const c = controller({
      listModules: async () => ({ items: ["facilities", "operations"] }),
    });
    await expect(c.modules(req())).resolves.toEqual({
      data: { items: ["facilities", "operations"] },
      requestId: REQUEST_ID,
    });
  });

  it("passes a trimmed idempotency key and parsed create body to the service", async () => {
    let seen: unknown;
    const c = controller({
      createList: async (...args: unknown[]) => {
        seen = args;
        return { item: { id: randomUUID() } };
      },
    });
    const id = randomUUID();
    const result = await c.createList(
      principal(),
      { code: "TITLES", name: "Titles" },
      `  ${id}  `,
      req(),
    );
    expect(result.requestId).toBe(REQUEST_ID);
    const args = seen as unknown[];
    expect(args[0]).toMatchObject({ code: "TITLES", name: "Titles" });
    expect(args[2]).toMatchObject({ requestId: REQUEST_ID, ip: "127.0.0.1" });
    expect(args[3]).toBe(id);
  });

  it("accepts an omitted value-create position for the server append default and still requires lifecycle rowversions", async () => {
    const seen: unknown[] = [];
    const c = controller({
      createValue: async (...args: unknown[]) => {
        seen.push(args);
        return { item: {} };
      },
      transitionList: async () => {
        throw new Error("must not be called");
      },
    });
    const id = randomUUID();
    await expect(
      c.createValue(principal(), id, { label: "One" }, undefined, req()),
    ).resolves.toMatchObject({ requestId: REQUEST_ID });
    expect(seen).toHaveLength(1);
    expect((seen[0] as unknown[])[1]).toEqual({ label: "One" });

    await expect(
      c.createValue(
        principal(),
        "not-a-uuid",
        { label: "One", position: 1 },
        undefined,
        req(),
      ),
    ).rejects.toMatchObject({
      response: expect.objectContaining({ code: "VALIDATION_FAILED" }),
    });
    await expect(
      c.activateList(principal(), id, {}, req()),
    ).rejects.toMatchObject({
      response: expect.objectContaining({ code: "VALIDATION_FAILED" }),
    });
    expect(seen).toHaveLength(1);
  });
});
