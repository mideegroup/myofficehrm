import { describe, expect, it } from "vitest";

import type { EssLeaveBalanceEntry, LeaveRequestDto } from "../../types/leave";
import {
  collectLeaveTypeFilterOptions,
  filterLeaveRequests,
  overlapsCalendarYear,
  prioritizeEntitledBalances,
} from "./leave-page-utils";

function balance(id: string, entitled = 0): EssLeaveBalanceEntry {
  return {
    type: {
      id,
      code: id.toUpperCase(),
      name: `${id} leave`,
      color: null,
      unit: "day",
      requiresAttachment: false,
      allowHalfDay: true,
    },
    period: "2026-01-01",
    entitled,
    adjusted: 0,
    taken: 0,
    pending: 0,
    available: entitled,
  };
}

function request(
  id: string,
  leaveTypeId: string,
  startDate: string,
  endDate: string,
): LeaveRequestDto {
  return {
    id,
    employeeId: "employee-1",
    leaveTypeId,
    startDate,
    endDate,
    startHalf: null,
    endHalf: null,
    unit: "day",
    hours: null,
    amount: 1,
    reason: null,
    status: "approved",
    period: "2026-01-01",
    attachmentFileObjectId: null,
    workflowInstanceId: null,
    decidedBy: null,
    decidedAt: null,
    createdBy: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
}

describe("overlapsCalendarYear", () => {
  it.each([
    ["2026-01-01", "2026-01-01", true],
    ["2025-12-30", "2026-01-02", true],
    ["2026-12-31", "2027-01-02", true],
    ["2025-01-01", "2025-12-31", false],
    ["2027-01-01", "2027-01-02", false],
  ])("%s through %s overlaps 2026: %s", (startDate, endDate, expected) => {
    expect(overlapsCalendarYear(startDate, endDate, 2026)).toBe(expected);
  });
});

describe("filterLeaveRequests", () => {
  const rows = [
    request("r1", "annual", "2026-02-01", "2026-02-02"),
    request("r2", "sick", "2025-12-31", "2026-01-01"),
    request("r3", "annual", "2025-02-01", "2025-02-02"),
  ];

  it("filters locally by overlapping calendar year", () => {
    expect(
      filterLeaveRequests(rows, { year: 2026, leaveTypeId: null }).map(
        (row) => row.id,
      ),
    ).toEqual(["r1", "r2"]);
  });

  it("combines year and leave-type filters", () => {
    expect(
      filterLeaveRequests(rows, { year: 2026, leaveTypeId: "sick" }).map(
        (row) => row.id,
      ),
    ).toEqual(["r2"]);
  });

  it("null filters keep every loaded row", () => {
    expect(
      filterLeaveRequests(rows, { year: null, leaveTypeId: null }),
    ).toHaveLength(3);
  });
});

describe("prioritizeEntitledBalances", () => {
  it("keeps the API order when the desktop cap is not exceeded", () => {
    const entries = [balance("zero", 0), balance("entitled", 4)];
    expect(
      prioritizeEntitledBalances(entries).map((entry) => entry.type.id),
    ).toEqual(["zero", "entitled"]);
  });

  it("stably moves entitled balances ahead of zero-entitled balances over the desktop cap", () => {
    const entries = [
      balance("zero-a", 0),
      balance("entitled-a", 4),
      balance("zero-b", 0),
      balance("zero-c", 0),
      balance("zero-d", 0),
      balance("entitled-b", 2),
      balance("zero-e", 0),
      balance("zero-f", 0),
      balance("zero-g", 0),
    ];
    expect(
      prioritizeEntitledBalances(entries).map((entry) => entry.type.id),
    ).toEqual([
      "entitled-a",
      "entitled-b",
      "zero-a",
      "zero-b",
      "zero-c",
      "zero-d",
      "zero-e",
      "zero-f",
      "zero-g",
    ]);
  });
});

describe("collectLeaveTypeFilterOptions", () => {
  it("deduplicates balance types and request-only type ids", () => {
    const options = collectLeaveTypeFilterOptions(
      [balance("annual", 4)],
      [
        request("r1", "annual", "2026-01-01", "2026-01-01"),
        request("r2", "archived-type-id", "2026-01-01", "2026-01-01"),
      ],
    );

    expect(options.map((option) => option.id)).toEqual([
      "annual",
      "archived-type-id",
    ]);
    expect(options[0]?.label).toBe("annual leave");
    expect(options[1]?.label).toBe("archived");
  });

  it("keeps a selected request-only id visible when it is not currently loaded", () => {
    expect(
      collectLeaveTypeFilterOptions([], [], "archived").map(
        (option) => option.id,
      ),
    ).toEqual(["archived"]);
  });
});
