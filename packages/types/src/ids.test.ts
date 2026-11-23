import { describe, expect, it } from "vitest";

import {
  newEmployeeId,
  newTenantId,
  newUserId,
  type EmployeeId,
  type TenantId,
  type UserId,
} from "./ids.js";

const UUID_V4_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describe("new*Id", () => {
  it("produces valid UUID v4 strings", () => {
    expect(newTenantId()).toMatch(UUID_V4_RE);
    expect(newUserId()).toMatch(UUID_V4_RE);
    expect(newEmployeeId()).toMatch(UUID_V4_RE);
  });

  it("never repeats", () => {
    expect(newTenantId()).not.toBe(newTenantId());
  });
});

describe("brands", () => {
  it("ids of different brands do not cross-assign (compile-time)", () => {
    const tenant = newTenantId();
    // @ts-expect-error — TenantId is not assignable to UserId
    const asUser: UserId = tenant;
    // @ts-expect-error — TenantId is not assignable to EmployeeId
    const asEmployee: EmployeeId = tenant;
    expect(asUser).toBe(tenant as string);
    expect(asEmployee).toBe(tenant as string);
  });

  it("a plain string is not assignable to a branded id (compile-time)", () => {
    const raw = crypto.randomUUID();
    // @ts-expect-error — plain string is not assignable to TenantId
    const asTenant: TenantId = raw;
    expect(asTenant).toBe(raw);
  });

  it("a branded id still behaves as a string at runtime", () => {
    const id = newTenantId();
    expect(typeof id).toBe("string");
    expect(id.length).toBe(36);
    const asString: string = id; // widening to string is fine
    expect(asString).toBe(id);
  });
});
