// @vitest-environment jsdom

/** Router integration for the sheet's unsaved-changes guard: real data
 *  router, real navigation — the exact regression in the review finding
 *  (browser Back silently discarding dirty sheet edits). Nothing
 *  router-bound is mocked here on purpose. */

import {
  act,
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import "../../testing/dom-polyfills";
import { NavigationGuardHost } from "../../components/app/navigation-guard-host";
import { essLeaveApi } from "../../services/ess-leave";
import type { EssLeaveBalanceEntry, LeaveRequestDto } from "../../types/leave";
import { LeavePage } from "./leave-page";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("../../services/ess-leave", () => ({
  essLeaveApi: {
    balances: vi.fn(),
    listRequests: vi.fn(),
    getRequest: vi.fn(),
    updateDraft: vi.fn(),
    submitRequest: vi.fn(),
    cancelRequest: vi.fn(),
  },
}));

const balancesMock = vi.mocked(essLeaveApi.balances);
const listRequestsMock = vi.mocked(essLeaveApi.listRequests);
const getRequestMock = vi.mocked(essLeaveApi.getRequest);

function balance(id: string, name: string): EssLeaveBalanceEntry {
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
    entitled: 10,
    adjusted: 0,
    taken: 2,
    pending: 1,
    available: 7,
  };
}

function draft(): LeaveRequestDto {
  const year = new Date().getFullYear();
  return {
    id: "request-draft",
    employeeId: "employee-1",
    leaveTypeId: "annual",
    startDate: `${year}-11-01`,
    endDate: `${year}-11-02`,
    startHalf: null,
    endHalf: null,
    unit: "day",
    hours: null,
    amount: null,
    reason: "guarded draft",
    status: "draft",
    period: `${year}-01-01`,
    attachmentFileObjectId: null,
    workflowInstanceId: null,
    decidedBy: null,
    decidedAt: null,
    createdBy: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
}

function dataRouter() {
  return createMemoryRouter(
    [
      {
        element: <NavigationGuardHost />,
        children: [
          { path: "/", element: <output data-testid="home">home</output> },
          { path: "/leave", element: <LeavePage /> },
        ],
      },
    ],
    { initialEntries: ["/", "/leave"], initialIndex: 1 },
  );
}

describe("LeavePage sheet dirty guard against browser Back", () => {
  beforeEach(() => {
    const row = draft();
    balancesMock.mockReset().mockResolvedValue({
      items: [balance("annual", "Annual leave"), balance("sick", "Sick leave")],
    });
    listRequestsMock.mockReset().mockResolvedValue({
      items: [row],
      nextCursor: null,
    });
    getRequestMock.mockReset().mockResolvedValue(row);
  });

  afterEach(() => {
    cleanup();
  });

  it("confirms browser Back before discarding sheet edits", async () => {
    const router = dataRouter();
    const user = userEvent.setup();
    render(<RouterProvider router={router} />);

    await user.click(await screen.findByText("guarded draft"));
    const sheet = await screen.findByRole("dialog", {
      name: "Leave request",
    });
    await user.click(
      await within(sheet).findByRole("button", { name: "Edit" }),
    );
    await user.type(
      within(sheet).getByPlaceholderText("A short note for your approver…"),
      " edited",
    );

    // Browser Back — a same-document POP no click handler can consult.
    await act(async () => {
      await router.navigate(-1);
    });

    // The dashboard route must NOT have mounted: the sheet stands with
    // the canonical dialog instead.
    expect(screen.queryByTestId("home")).toBeNull();
    const confirm = await screen.findByRole("dialog", {
      name: "You have unsaved changes",
    });
    expect(
      within(sheet).getByPlaceholderText("A short note for your approver…"),
    ).toBeTruthy();

    // Keep editing cancels the exit and the edits survive.
    await user.click(
      within(confirm).getByRole("button", { name: "Keep editing" }),
    );
    expect(
      (
        within(sheet).getByPlaceholderText(
          "A short note for your approver…",
        ) as HTMLTextAreaElement
      ).value,
    ).toContain("edited");

    // A second Back is intercepted again; Discard completes it.
    await act(async () => {
      await router.navigate(-1);
    });
    const confirmAgain = await screen.findByRole("dialog", {
      name: "You have unsaved changes",
    });
    await user.click(
      within(confirmAgain).getByRole("button", { name: "Discard" }),
    );
    await waitFor(() => expect(screen.getByTestId("home")).toBeTruthy());
    expect(router.state.location.pathname).toBe("/");
  });
});
