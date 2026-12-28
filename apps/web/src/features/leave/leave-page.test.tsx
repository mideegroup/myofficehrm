// @vitest-environment jsdom

import {
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import "../../testing/dom-polyfills";
import { essLeaveApi } from "../../services/ess-leave";
import type { EssLeaveBalanceEntry, LeaveRequestDto } from "../../types/leave";
import { LeavePage } from "./leave-page";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("../../hooks/use-guarded-navigate", () => ({
  useGuardedNavigate: () => vi.fn(),
}));

vi.mock("../../services/ess-leave", () => ({
  essLeaveApi: {
    balances: vi.fn(),
    listRequests: vi.fn(),
  },
}));

const balancesMock = vi.mocked(essLeaveApi.balances);
const listRequestsMock = vi.mocked(essLeaveApi.listRequests);

function balance(
  id: string,
  name: string,
  entitled = 10,
  adjusted = 0,
): EssLeaveBalanceEntry {
  return {
    type: {
      id,
      code: id.toUpperCase(),
      name,
      color: null,
      unit: "day",
      requiresAttachment: false,
      allowHalfDay: true,
    },
    period: "2026-01-01",
    entitled,
    adjusted,
    taken: 2,
    pending: 1,
    available: entitled + adjusted - 3,
  };
}

function request(
  id: string,
  leaveTypeId: string,
  startDate: string,
  endDate: string,
  reason: string,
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
    reason,
    status: "approved",
    period: `${startDate.slice(0, 4)}-01-01`,
    attachmentFileObjectId: null,
    workflowInstanceId: null,
    decidedBy: null,
    decidedAt: null,
    createdBy: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
}

function defaultRequests(): LeaveRequestDto[] {
  const year = new Date().getFullYear();
  return [
    request(
      "request-current",
      "annual",
      `${year}-02-01`,
      `${year}-02-02`,
      "current row",
    ),
    request(
      "request-crossing",
      "sick",
      `${year - 1}-12-31`,
      `${year}-01-01`,
      "crossing row",
    ),
    request(
      "request-old",
      "annual",
      `${year - 1}-06-01`,
      `${year - 1}-06-02`,
      "old row",
    ),
  ];
}

describe("LeavePage", () => {
  beforeEach(() => {
    balancesMock.mockReset().mockResolvedValue({
      items: [balance("annual", "Annual leave"), balance("sick", "Sick leave")],
    });
    listRequestsMock.mockReset().mockResolvedValue({
      items: defaultRequests(),
      nextCursor: null,
    });
  });

  afterEach(() => {
    cleanup();
  });

  it("filters the loaded requests to the current calendar year by default", async () => {
    render(<LeavePage />);

    expect(await screen.findByText("current row")).toBeTruthy();
    expect(screen.getByText("crossing row")).toBeTruthy();
    expect(screen.queryByText("old row")).toBeNull();
    expect(screen.getByText("Showing 2 requests (3 loaded)")).toBeTruthy();
    expect(listRequestsMock).toHaveBeenCalledTimes(1);
    expect(listRequestsMock).toHaveBeenCalledWith({ limit: 25 });
  });

  it("applies period and leave-type filters locally without more request API calls", async () => {
    const user = userEvent.setup();
    render(<LeavePage />);
    expect(await screen.findByText("current row")).toBeTruthy();

    await user.click(screen.getByRole("combobox", { name: "Period" }));
    await user.click(screen.getByRole("option", { name: "All periods" }));
    expect(screen.getByText("old row")).toBeTruthy();

    await user.click(screen.getByRole("combobox", { name: "Leave type" }));
    await user.click(screen.getByRole("option", { name: "Annual leave" }));

    expect(screen.getByText("current row")).toBeTruthy();
    expect(screen.queryByText("crossing row")).toBeNull();
    expect(screen.queryByText("old row")).toBeTruthy();
    expect(screen.getByText("Showing 2 requests (3 loaded)")).toBeTruthy();
    expect(listRequestsMock).toHaveBeenCalledTimes(1);
  });

  it("opens balance details from the accessible info trigger", async () => {
    balancesMock.mockResolvedValue({
      items: [balance("annual", "Annual leave", 10, 2)],
    });
    const user = userEvent.setup();
    render(<LeavePage />);

    await user.click(
      await screen.findByRole("button", {
        name: "View Annual leave balance details",
      }),
    );

    expect(await screen.findByText("Balance details")).toBeTruthy();
    expect(screen.getByText("Adjusted")).toBeTruthy();
    expect(screen.getByText("+2")).toBeTruthy();
  });

  it("keeps server-side status filtering and cursor pagination behavior", async () => {
    const year = new Date().getFullYear();
    listRequestsMock.mockImplementation((query) =>
      Promise.resolve({
        items:
          query?.cursor === undefined
            ? [
                request(
                  "request-first-page",
                  "annual",
                  `${year}-02-01`,
                  `${year}-02-02`,
                  "first page row",
                ),
              ]
            : [
                request(
                  "request-next-page",
                  "sick",
                  `${year}-03-01`,
                  `${year}-03-02`,
                  "next page row",
                ),
              ],
        nextCursor: query?.cursor === undefined ? "cursor-1" : null,
      }),
    );
    const user = userEvent.setup();
    render(<LeavePage />);
    expect(await screen.findByText("first page row")).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Submitted" }));
    await waitFor(() =>
      expect(listRequestsMock).toHaveBeenLastCalledWith({
        limit: 25,
        status: "submitted",
      }),
    );

    await user.click(await screen.findByRole("button", { name: "Load more" }));
    await waitFor(() =>
      expect(listRequestsMock).toHaveBeenLastCalledWith({
        limit: 25,
        status: "submitted",
        cursor: "cursor-1",
      }),
    );
    expect(await screen.findByText("next page row")).toBeTruthy();
  });

  it("renders request failures as a retryable error banner", async () => {
    listRequestsMock
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce({ items: defaultRequests(), nextCursor: null });
    const user = userEvent.setup();
    render(<LeavePage />);

    const banner = await screen.findByRole("alert");
    expect(within(banner).getByText("Couldn't load requests")).toBeTruthy();

    await user.click(within(banner).getByRole("button", { name: "Try again" }));

    await waitFor(() => expect(listRequestsMock).toHaveBeenCalledTimes(2));
    expect(await screen.findByText("current row")).toBeTruthy();
  });
});
