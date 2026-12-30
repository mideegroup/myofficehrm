// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render as renderBare,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import "../../testing/dom-polyfills";
import { useGuardedNavigate } from "../../hooks/use-guarded-navigate";
import { formatBizDate } from "../../i18n";
import { guardedLeave } from "../../lib/navigation-guard";
import { essLeaveApi } from "../../services/ess-leave";
import { GuardedRouter } from "../../testing/guarded-router";
import type { EssLeaveBalanceEntry, LeaveRequestDto } from "../../types/leave";
import { LeavePage } from "./leave-page";

const render = (ui: ReactElement) => renderBare(ui, { wrapper: GuardedRouter });

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("../../hooks/use-guarded-navigate", () => ({
  useGuardedNavigate: vi.fn(),
}));

/** The sheet's edit-session expansion handoff calls the router
 *  directly (a state-carrying transfer is not a guarded leave); every
 *  other navigation in the tree still routes through the mocked
 *  `useGuardedNavigate` above. */
const navigateMock = vi.hoisted(() => vi.fn());
vi.mock("react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react-router")>()),
  useNavigate: () => navigateMock,
}));

vi.mock("../../services/ess-leave", () => ({
  essLeaveApi: {
    balances: vi.fn(),
    listRequests: vi.fn(),
    getRequest: vi.fn(),
    updateDraft: vi.fn(),
    submitRequest: vi.fn(),
    cancelRequest: vi.fn(),
    uploadAttachment: vi.fn(),
  },
}));

const guardedNavigateMock = vi.fn();
const useGuardedNavigateMock = vi.mocked(useGuardedNavigate);
const balancesMock = vi.mocked(essLeaveApi.balances);
const listRequestsMock = vi.mocked(essLeaveApi.listRequests);
const getRequestMock = vi.mocked(essLeaveApi.getRequest);
const updateDraftMock = vi.mocked(essLeaveApi.updateDraft);
const submitRequestMock = vi.mocked(essLeaveApi.submitRequest);
const cancelRequestMock = vi.mocked(essLeaveApi.cancelRequest);
const uploadAttachmentMock = vi.mocked(essLeaveApi.uploadAttachment);

function fileInput(): HTMLInputElement {
  const input = document.querySelector<HTMLInputElement>('input[type="file"]');
  if (input === null) throw new Error("file input missing");
  return input;
}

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
  status: LeaveRequestDto["status"] = "approved",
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
    amount: status === "draft" ? null : 1,
    reason,
    status,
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
    guardedNavigateMock.mockReset();
    navigateMock.mockReset();
    useGuardedNavigateMock
      .mockReset()
      .mockReturnValue((to: string, extras?: () => void) => {
        guardedLeave(() => {
          extras?.();
          guardedNavigateMock(to);
        });
      });
    balancesMock.mockReset().mockResolvedValue({
      items: [balance("annual", "Annual leave"), balance("sick", "Sick leave")],
    });
    listRequestsMock.mockReset().mockResolvedValue({
      items: defaultRequests(),
      nextCursor: null,
    });
    getRequestMock.mockReset().mockResolvedValue(defaultRequests()[0]!);
    updateDraftMock.mockReset();
    submitRequestMock.mockReset();
    cancelRequestMock.mockReset();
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

  it("opens a request in the sheet and expands to its standalone route", async () => {
    const user = userEvent.setup();
    render(<LeavePage />);

    await user.click(await screen.findByText("current row"));

    const sheet = await screen.findByRole("dialog", {
      name: "Leave request",
    });
    expect(getRequestMock).toHaveBeenCalledWith("request-current");
    const expand = within(sheet).getByRole("link", {
      name: "Open full page",
    });
    expect(expand.getAttribute("href")).toBe("/leave/requests/request-current");

    await user.click(expand);

    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "Leave request" }),
      ).toBeNull(),
    );
    expect(guardedNavigateMock).toHaveBeenCalledWith(
      "/leave/requests/request-current",
    );
    expect(navigateMock).not.toHaveBeenCalled();
  });

  it("shows accurate start and end facts in the read sheet", async () => {
    const year = new Date().getFullYear();
    const user = userEvent.setup();
    render(<LeavePage />);

    await user.click(await screen.findByText("current row"));
    const sheet = await screen.findByRole("dialog", {
      name: "Leave request",
    });

    const fromRow = within(sheet).getByText("From").parentElement;
    const endRow = within(sheet).getByText("To").parentElement;
    expect(fromRow?.textContent).toContain(formatBizDate(`${year}-02-01`));
    expect(endRow?.textContent).toContain(formatBizDate(`${year}-02-02`));
    expect(fromRow?.textContent).not.toContain("–");
    expect(fromRow?.textContent).not.toContain("*");
    expect(within(sheet).getByText("Half days")).toBeTruthy();
  });

  it("hides half-day facts when the day type cannot use them", async () => {
    const annualNoHalf = balance("annual", "Annual leave");
    annualNoHalf.type = { ...annualNoHalf.type, allowHalfDay: false };
    balancesMock.mockResolvedValue({ items: [annualNoHalf] });
    const user = userEvent.setup();
    render(<LeavePage />);

    await user.click(await screen.findByText("current row"));
    const sheet = await screen.findByRole("dialog", {
      name: "Leave request",
    });

    expect(within(sheet).queryByText("Half days")).toBeNull();
  });

  it("presents hour-unit requests as date and hours facts", async () => {
    const year = new Date().getFullYear();
    const hourly = balance("hourly", "Hourly leave");
    hourly.type = { ...hourly.type, unit: "hour", allowHalfDay: false };
    const hourRequest = {
      ...request(
        "request-hour",
        "hourly",
        `${year}-03-04`,
        `${year}-03-04`,
        "hour reason",
      ),
      unit: "hour" as const,
      hours: 2.5,
      amount: 2.5,
    };
    balancesMock.mockResolvedValue({ items: [hourly] });
    listRequestsMock.mockResolvedValue({
      items: [hourRequest],
      nextCursor: null,
    });
    getRequestMock.mockResolvedValue(hourRequest);
    const user = userEvent.setup();
    render(<LeavePage />);

    await user.click(await screen.findByText("hour reason"));
    const sheet = await screen.findByRole("dialog", {
      name: "Leave request",
    });

    expect(within(sheet).getByText("Date")).toBeTruthy();
    expect(within(sheet).queryByText("From")).toBeNull();
    const hoursRow = within(sheet).getByText("Hours").parentElement;
    expect(hoursRow?.textContent).toContain("2.5 hours");
    expect(within(sheet).queryByText("Half days")).toBeNull();
  });

  it("edits a draft in the sheet and guards close while unsaved", async () => {
    const year = new Date().getFullYear();
    const draft = request(
      "request-draft",
      "annual",
      `${year}-11-01`,
      `${year}-11-02`,
      "draft reason",
      "draft",
    );
    const updated = { ...draft, reason: "updated reason" };
    listRequestsMock.mockResolvedValue({ items: [draft], nextCursor: null });
    getRequestMock.mockResolvedValueOnce(draft).mockResolvedValueOnce(updated);
    updateDraftMock.mockResolvedValue(updated);
    const user = userEvent.setup();
    render(<LeavePage />);

    await user.click(await screen.findByText("draft reason"));
    const sheet = await screen.findByRole("dialog", {
      name: "Leave request",
    });
    await user.click(
      await within(sheet).findByRole("button", { name: "Edit" }),
    );

    const reason = within(sheet).getByPlaceholderText(
      "A short note for your approver…",
    );
    await user.clear(reason);
    await user.type(reason, "updated reason");

    await user.click(within(sheet).getByRole("button", { name: "Save" }));

    await waitFor(() =>
      expect(updateDraftMock).toHaveBeenCalledWith(
        "request-draft",
        expect.objectContaining({
          leaveTypeId: "annual",
          startDate: `${year}-11-01`,
          endDate: `${year}-11-02`,
          startHalf: false,
          endHalf: false,
          hours: null,
          reason: "updated reason",
          attachmentFileObjectId: null,
          unit: "day",
        }),
      ),
    );
    expect(
      await within(sheet).findByRole("button", { name: "Edit" }),
    ).toBeTruthy();
    await waitFor(() => expect(balancesMock).toHaveBeenCalledTimes(2));
    expect(guardedNavigateMock).not.toHaveBeenCalled();

    await user.click(within(sheet).getByRole("button", { name: "Edit" }));
    await user.type(
      within(sheet).getByPlaceholderText("A short note for your approver…"),
      " again",
    );
    await user.click(within(sheet).getByRole("button", { name: "Close" }));
    const discard = await screen.findByRole("dialog", {
      name: "You have unsaved changes",
    });
    await user.click(within(discard).getByRole("button", { name: "Discard" }));
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "Leave request" }),
      ).toBeNull(),
    );
    expect(guardedNavigateMock).not.toHaveBeenCalled();
  });

  it("transfers an unsaved sheet edit to the full-page edit route on expand", async () => {
    const year = new Date().getFullYear();
    const draft = request(
      "request-draft",
      "annual",
      `${year}-11-01`,
      `${year}-11-02`,
      "draft reason",
      "draft",
    );
    listRequestsMock.mockResolvedValue({ items: [draft], nextCursor: null });
    getRequestMock.mockResolvedValue(draft);
    const user = userEvent.setup();
    render(<LeavePage />);

    await user.click(await screen.findByText("draft reason"));
    const sheet = await screen.findByRole("dialog", {
      name: "Leave request",
    });
    await user.click(
      await within(sheet).findByRole("button", { name: "Edit" }),
    );
    const reason = within(sheet).getByPlaceholderText(
      "A short note for your approver…",
    );
    await user.clear(reason);
    await user.type(reason, "updated reason");

    await user.click(
      within(sheet).getByRole("link", { name: "Open full page" }),
    );

    // No discard confirmation — the edit session travels with the
    // navigation instead of being abandoned.
    expect(
      screen.queryByRole("dialog", { name: "You have unsaved changes" }),
    ).toBeNull();
    expect(guardedNavigateMock).not.toHaveBeenCalled();
    expect(navigateMock).toHaveBeenCalledWith(
      "/leave/requests/request-draft/edit",
      expect.objectContaining({
        state: expect.objectContaining({
          kind: "leave-request-edit-handoff",
          requestId: "request-draft",
          errors: {},
          form: expect.objectContaining({
            leaveTypeId: "annual",
            startDate: `${year}-11-01`,
            endDate: `${year}-11-02`,
            reason: "updated reason",
          }),
          initial: expect.objectContaining({ reason: "draft reason" }),
        }),
      }),
    );
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "Leave request" }),
      ).toBeNull(),
    );
  });

  it("keeps the guarded expansion when the sheet edit state is not ready", async () => {
    const year = new Date().getFullYear();
    const draft = request(
      "request-draft",
      "annual",
      `${year}-11-01`,
      `${year}-11-02`,
      "readable draft",
      "draft",
    );
    listRequestsMock.mockResolvedValue({ items: [draft], nextCursor: null });
    getRequestMock.mockResolvedValue(draft);
    const user = userEvent.setup();
    render(<LeavePage />);

    await user.click(await screen.findByText("readable draft"));
    const sheet = await screen.findByRole("dialog", {
      name: "Leave request",
    });

    // Read mode carries no edit session: expansion stays on the
    // canonical detail route through the guarded-navigate path.
    await user.click(
      within(sheet).getByRole("link", { name: "Open full page" }),
    );
    expect(navigateMock).not.toHaveBeenCalled();
    expect(guardedNavigateMock).toHaveBeenCalledWith(
      "/leave/requests/request-draft",
    );
  });

  it("preserves the canonical attachment across repeated draft saves", async () => {
    const year = new Date().getFullYear();
    const draft = {
      ...request(
        "request-draft",
        "annual",
        `${year}-11-01`,
        `${year}-11-02`,
        "attached draft",
        "draft",
      ),
      attachmentFileObjectId: "file-1",
    };
    const detail = {
      ...draft,
      attachment: {
        fileObjectId: "file-1",
        status: "clean",
        originalName: "note.pdf",
      },
    };
    const updated = { ...draft, reason: "attached draft updated" };
    const refreshed = { ...updated, attachment: detail.attachment };
    listRequestsMock.mockResolvedValue({ items: [draft], nextCursor: null });
    getRequestMock
      .mockResolvedValueOnce(detail)
      .mockResolvedValueOnce(refreshed)
      .mockResolvedValue(refreshed);
    updateDraftMock.mockResolvedValue(updated);
    const user = userEvent.setup();
    render(<LeavePage />);

    await user.click(await screen.findByText("attached draft"));
    const sheet = await screen.findByRole("dialog", {
      name: "Leave request",
    });
    await user.click(
      await within(sheet).findByRole("button", { name: "Edit" }),
    );
    await user.type(
      within(sheet).getByPlaceholderText("A short note for your approver…"),
      " updated",
    );
    await user.click(within(sheet).getByRole("button", { name: "Save" }));

    await waitFor(() =>
      expect(updateDraftMock).toHaveBeenNthCalledWith(
        1,
        "request-draft",
        expect.objectContaining({ attachmentFileObjectId: "file-1" }),
      ),
    );
    expect(await within(sheet).findByText("note.pdf")).toBeTruthy();
    await waitFor(() => expect(getRequestMock).toHaveBeenCalledTimes(2));

    await user.click(within(sheet).getByRole("button", { name: "Edit" }));
    await user.click(within(sheet).getByRole("button", { name: "Save" }));

    await waitFor(() =>
      expect(updateDraftMock).toHaveBeenNthCalledWith(
        2,
        "request-draft",
        expect.objectContaining({ attachmentFileObjectId: "file-1" }),
      ),
    );
    await waitFor(() => expect(getRequestMock).toHaveBeenCalledTimes(3));
  });

  it("registers dirty sheet edits with the app navigation and unload guards", async () => {
    const year = new Date().getFullYear();
    const draft = request(
      "request-draft",
      "annual",
      `${year}-11-01`,
      `${year}-11-02`,
      "guarded draft",
      "draft",
    );
    listRequestsMock.mockResolvedValue({ items: [draft], nextCursor: null });
    getRequestMock.mockResolvedValue(draft);
    const user = userEvent.setup();
    render(<LeavePage />);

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

    const leave = vi.fn();
    await act(async () => guardedLeave(leave));
    const unsaved = await screen.findByRole("dialog", {
      name: "You have unsaved changes",
    });
    expect(leave).not.toHaveBeenCalled();
    await user.click(
      within(unsaved).getByRole("button", { name: "Keep editing" }),
    );

    const unload = new Event("beforeunload", { cancelable: true });
    expect(window.dispatchEvent(unload)).toBe(false);
  });

  it("freezes close controls while a lifecycle mutation is in flight", async () => {
    const year = new Date().getFullYear();
    const draft = request(
      "request-draft",
      "annual",
      `${year}-11-01`,
      `${year}-11-02`,
      "submitting draft",
      "draft",
    );
    const submitted = { ...draft, status: "submitted" as const };
    let resolveSubmit: ((request: LeaveRequestDto) => void) | undefined;
    submitRequestMock.mockImplementation(
      () =>
        new Promise<LeaveRequestDto>((resolve) => {
          resolveSubmit = resolve;
        }),
    );
    listRequestsMock.mockResolvedValue({ items: [draft], nextCursor: null });
    getRequestMock
      .mockResolvedValueOnce(draft)
      .mockResolvedValueOnce(submitted);
    const user = userEvent.setup();
    render(<LeavePage />);

    await user.click(await screen.findByText("submitting draft"));
    const sheet = await screen.findByRole("dialog", {
      name: "Leave request",
    });
    await user.click(
      await within(sheet).findByRole("button", { name: "Submit" }),
    );
    const confirm = await screen.findByRole("dialog", {
      name: "Submit this request?",
    });
    await user.click(
      within(confirm).getByRole("button", { name: "Submit request" }),
    );

    await waitFor(() =>
      expect(submitRequestMock).toHaveBeenCalledWith("request-draft"),
    );
    const close = within(sheet).getByRole("button", { name: "Close" });
    expect(close.hasAttribute("disabled")).toBe(true);
    await user.keyboard("{Escape}");
    expect(screen.getByRole("dialog", { name: "Leave request" })).toBeTruthy();

    await act(async () => resolveSubmit?.(submitted));
    expect(
      (await within(sheet).findAllByText("Submitted")).length,
    ).toBeGreaterThan(0);
    await waitFor(() => expect(getRequestMock).toHaveBeenCalledTimes(2));
    await waitFor(() =>
      expect(
        within(sheet)
          .getByRole("button", { name: "Close" })
          .hasAttribute("disabled"),
      ).toBe(false),
    );
  });

  it("cancels from the sheet while keeping the active filters", async () => {
    const year = new Date().getFullYear();
    const draft = request(
      "request-draft",
      "annual",
      `${year}-11-01`,
      `${year}-11-02`,
      "draft row",
      "draft",
    );
    listRequestsMock.mockImplementation((query) =>
      Promise.resolve({
        items: query?.status === "draft" ? [draft] : [],
        nextCursor: null,
      }),
    );
    const cancelled = { ...draft, status: "cancelled" as const };
    getRequestMock
      .mockResolvedValueOnce(draft)
      .mockResolvedValueOnce(cancelled);
    cancelRequestMock.mockResolvedValue(cancelled);
    const user = userEvent.setup();
    render(<LeavePage />);

    await user.click(screen.getByRole("button", { name: "Draft" }));
    expect(await screen.findByText("draft row")).toBeTruthy();
    await user.click(screen.getByRole("combobox", { name: "Period" }));
    await user.click(screen.getByRole("option", { name: "All periods" }));
    await user.click(screen.getByRole("combobox", { name: "Leave type" }));
    await user.click(screen.getByRole("option", { name: "Annual leave" }));

    await user.click(screen.getByText("draft row"));
    const sheet = await screen.findByRole("dialog", {
      name: "Leave request",
    });
    await user.click(
      await within(sheet).findByRole("button", { name: "Cancel request" }),
    );
    const confirm = await screen.findByRole("dialog", {
      name: "Cancel this request?",
    });
    await user.click(
      within(confirm).getByRole("button", { name: "Cancel request" }),
    );

    await waitFor(() =>
      expect(cancelRequestMock).toHaveBeenCalledWith("request-draft"),
    );
    await waitFor(() => expect(balancesMock).toHaveBeenCalledTimes(2));
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "Leave request" }),
      ).toBeNull(),
    );
    expect(screen.queryByText("draft row")).toBeNull();
    expect(
      screen
        .getByRole("button", { name: "Draft" })
        .getAttribute("aria-pressed"),
    ).toBe("true");
    expect(
      screen.getByRole("combobox", { name: "Period" }).textContent,
    ).toContain("All periods");
    expect(
      screen.getByRole("combobox", { name: "Leave type" }).textContent,
    ).toContain("Annual leave");
    expect(listRequestsMock).toHaveBeenCalledTimes(2);
  });
});

describe("sheet attachment replace flow", () => {
  beforeEach(() => {
    guardedNavigateMock.mockReset();
    navigateMock.mockReset();
    useGuardedNavigateMock
      .mockReset()
      .mockReturnValue((to: string, extras?: () => void) => {
        guardedLeave(() => {
          extras?.();
          guardedNavigateMock(to);
        });
      });
    balancesMock.mockReset().mockResolvedValue({
      items: [balance("annual", "Annual leave"), balance("sick", "Sick leave")],
    });
    listRequestsMock.mockReset();
    getRequestMock.mockReset();
    updateDraftMock.mockReset();
    submitRequestMock.mockReset();
    cancelRequestMock.mockReset();
    uploadAttachmentMock.mockReset();
  });

  afterEach(() => {
    cleanup();
  });

  function attachedDraft(year: number) {
    const draft = {
      ...request(
        "request-draft",
        "annual",
        `${year}-11-01`,
        `${year}-11-02`,
        "attached draft",
        "draft",
      ),
      attachmentFileObjectId: "file-1",
    };
    const detail = {
      ...draft,
      attachment: {
        fileObjectId: "file-1",
        status: "clean",
        originalName: "note.pdf",
      },
    };
    return { draft, detail };
  }

  it("keeps the saved attachment when Replace is abandoned", async () => {
    const year = new Date().getFullYear();
    const { draft, detail } = attachedDraft(year);
    const updated = { ...draft, reason: "attached draft updated" };
    listRequestsMock.mockResolvedValue({ items: [draft], nextCursor: null });
    getRequestMock.mockResolvedValue(detail);
    updateDraftMock.mockResolvedValue(updated);
    const user = userEvent.setup();
    render(<LeavePage />);

    await user.click(await screen.findByText("attached draft"));
    const sheet = await screen.findByRole("dialog", {
      name: "Leave request",
    });
    await user.click(
      await within(sheet).findByRole("button", { name: "Edit" }),
    );
    await user.type(
      within(sheet).getByPlaceholderText("A short note for your approver…"),
      " updated",
    );

    // Replace → the picker opens, the employee walks away without
    // choosing anything. The saved file must survive the save.
    await user.click(
      within(sheet).getByRole("button", { name: "Replace file" }),
    );
    await user.click(within(sheet).getByRole("button", { name: "Save" }));

    await waitFor(() =>
      expect(updateDraftMock).toHaveBeenCalledWith(
        "request-draft",
        expect.objectContaining({ attachmentFileObjectId: "file-1" }),
      ),
    );
  });

  it("returns to the file row unchanged from Keep current file", async () => {
    const year = new Date().getFullYear();
    const { draft, detail } = attachedDraft(year);
    listRequestsMock.mockResolvedValue({ items: [draft], nextCursor: null });
    getRequestMock.mockResolvedValue(detail);
    const user = userEvent.setup();
    render(<LeavePage />);

    await user.click(await screen.findByText("attached draft"));
    const sheet = await screen.findByRole("dialog", {
      name: "Leave request",
    });
    await user.click(
      await within(sheet).findByRole("button", { name: "Edit" }),
    );
    await user.click(
      within(sheet).getByRole("button", { name: "Replace file" }),
    );
    await user.click(
      within(sheet).getByRole("button", { name: "Keep current file" }),
    );

    expect(await within(sheet).findByText("note.pdf")).toBeTruthy();
    expect(
      within(sheet).getByRole("button", { name: "Replace file" }),
    ).toBeTruthy();
  });

  it("detaches only through the explicit Remove action", async () => {
    const year = new Date().getFullYear();
    const { draft, detail } = attachedDraft(year);
    const updated = { ...draft, attachmentFileObjectId: null };
    listRequestsMock.mockResolvedValue({ items: [draft], nextCursor: null });
    getRequestMock.mockResolvedValue(detail);
    updateDraftMock.mockResolvedValue(updated);
    const user = userEvent.setup();
    render(<LeavePage />);

    await user.click(await screen.findByText("attached draft"));
    const sheet = await screen.findByRole("dialog", {
      name: "Leave request",
    });
    await user.click(
      await within(sheet).findByRole("button", { name: "Edit" }),
    );
    await user.click(within(sheet).getByRole("button", { name: "Remove" }));
    await user.click(within(sheet).getByRole("button", { name: "Save" }));

    await waitFor(() =>
      expect(updateDraftMock).toHaveBeenCalledWith(
        "request-draft",
        expect.objectContaining({ attachmentFileObjectId: null }),
      ),
    );
  });

  it("uploads the replacement object when it matches the previous file's name and size", async () => {
    // Regression: a successful upload used to leave the previous File
    // in the controlled picker list. FileUpload dedups by name+size
    // against that list, so re-picking a corrected file of the same
    // name and byte length skipped the NEW object and re-uploaded the
    // PREVIOUS one — the draft then saved the stale bytes.
    const year = new Date().getFullYear();
    const { draft, detail } = attachedDraft(year);
    listRequestsMock.mockResolvedValue({ items: [draft], nextCursor: null });
    getRequestMock.mockResolvedValue(detail);
    const fileObject = (id: string) => ({
      id,
      originalName: "certificate.pdf",
      mimeDetected: "application/pdf",
      sizeBytes: 128,
      status: "clean",
      createdAt: "2026-11-01T00:00:00.000Z",
    });
    uploadAttachmentMock
      .mockResolvedValueOnce(fileObject("file-2"))
      .mockResolvedValueOnce(fileObject("file-3"));
    const user = userEvent.setup();
    render(<LeavePage />);

    await user.click(await screen.findByText("attached draft"));
    const sheet = await screen.findByRole("dialog", {
      name: "Leave request",
    });
    await user.click(
      await within(sheet).findByRole("button", { name: "Edit" }),
    );
    await user.click(
      within(sheet).getByRole("button", { name: "Replace file" }),
    );

    // First replacement — 128 bytes either way, same name.
    const first = new File(["x".repeat(128)], "certificate.pdf");
    fireEvent.change(fileInput(), { target: { files: [first] } });
    await waitFor(() => expect(uploadAttachmentMock).toHaveBeenCalledTimes(1));
    expect(uploadAttachmentMock.mock.calls[0]?.[0]).toBe(first);
    expect(await within(sheet).findByText("certificate.pdf")).toBeTruthy();

    // Second replacement — same name, same byte length, distinct object.
    await user.click(
      within(sheet).getByRole("button", { name: "Replace file" }),
    );
    const second = new File(["y".repeat(128)], "certificate.pdf");
    fireEvent.change(fileInput(), { target: { files: [second] } });

    await waitFor(() => expect(uploadAttachmentMock).toHaveBeenCalledTimes(2));
    // Strict identity — deep equality cannot tell the two files apart.
    expect(uploadAttachmentMock.mock.calls[1]?.[0]).toBe(second);
  });
});

describe("sheet leave-type round trip", () => {
  function hourly(id: string, name: string): EssLeaveBalanceEntry {
    const base = balance(id, name);
    return { ...base, type: { ...base.type, unit: "hour" } };
  }

  beforeEach(() => {
    guardedNavigateMock.mockReset();
    navigateMock.mockReset();
    useGuardedNavigateMock
      .mockReset()
      .mockReturnValue((to: string, extras?: () => void) => {
        guardedLeave(() => {
          extras?.();
          guardedNavigateMock(to);
        });
      });
    balancesMock.mockReset().mockResolvedValue({
      items: [
        balance("annual", "Annual leave"),
        balance("sick", "Sick leave"),
        hourly("compoff", "Comp off"),
      ],
    });
    listRequestsMock.mockReset();
    getRequestMock.mockReset();
    updateDraftMock.mockReset();
    submitRequestMock.mockReset();
    cancelRequestMock.mockReset();
  });

  afterEach(() => {
    cleanup();
  });

  it("saves the original range after switching to hourly and back", async () => {
    const year = new Date().getFullYear();
    const draft = request(
      "request-draft",
      "annual",
      `${year}-11-02`,
      `${year}-11-04`,
      "round trip draft",
      "draft",
    );
    listRequestsMock.mockResolvedValue({ items: [draft], nextCursor: null });
    getRequestMock.mockResolvedValue(draft);
    updateDraftMock.mockResolvedValue(draft);
    const user = userEvent.setup();
    render(<LeavePage />);

    await user.click(await screen.findByText("round trip draft"));
    const sheet = await screen.findByRole("dialog", {
      name: "Leave request",
    });
    await user.click(
      await within(sheet).findByRole("button", { name: "Edit" }),
    );

    // Day → hour: the Monday–Wednesday range parks; the hourly date
    // seeds from Monday and is never touched.
    await user.click(within(sheet).getByRole("combobox", { name: "Type" }));
    await user.click(await screen.findByRole("option", { name: /Comp off/ }));

    // Hour → day: nothing about the hourly date was edited, so the
    // original range must come back exactly.
    await user.click(within(sheet).getByRole("combobox", { name: "Type" }));
    await user.click(
      await screen.findByRole("option", { name: /Annual leave/ }),
    );

    await user.click(within(sheet).getByRole("button", { name: "Save" }));

    await waitFor(() =>
      expect(updateDraftMock).toHaveBeenCalledWith(
        "request-draft",
        expect.objectContaining({
          startDate: `${year}-11-02`,
          endDate: `${year}-11-04`,
          unit: "day",
          hours: null,
        }),
      ),
    );
  });
});

describe("sheet handoff carries the parked day range", () => {
  function hourly(id: string, name: string): EssLeaveBalanceEntry {
    const base = balance(id, name);
    return { ...base, type: { ...base.type, unit: "hour" } };
  }

  beforeEach(() => {
    guardedNavigateMock.mockReset();
    navigateMock.mockReset();
    useGuardedNavigateMock
      .mockReset()
      .mockReturnValue((to: string, extras?: () => void) => {
        guardedLeave(() => {
          extras?.();
          guardedNavigateMock(to);
        });
      });
    balancesMock.mockReset().mockResolvedValue({
      items: [
        balance("annual", "Annual leave"),
        balance("sick", "Sick leave"),
        hourly("compoff", "Comp off"),
      ],
    });
    listRequestsMock.mockReset();
    getRequestMock.mockReset();
    updateDraftMock.mockReset();
    submitRequestMock.mockReset();
    cancelRequestMock.mockReset();
  });

  afterEach(() => {
    cleanup();
  });

  it("expansion mid unit-switch hands the stash to the full page", async () => {
    const year = new Date().getFullYear();
    const draft = request(
      "request-draft",
      "annual",
      `${year}-11-02`,
      `${year}-11-04`,
      "round trip draft",
      "draft",
    );
    listRequestsMock.mockResolvedValue({ items: [draft], nextCursor: null });
    getRequestMock.mockResolvedValue(draft);
    const user = userEvent.setup();
    render(<LeavePage />);

    await user.click(await screen.findByText("round trip draft"));
    const sheet = await screen.findByRole("dialog", {
      name: "Leave request",
    });
    await user.click(
      await within(sheet).findByRole("button", { name: "Edit" }),
    );
    await user.click(within(sheet).getByRole("combobox", { name: "Type" }));
    await user.click(await screen.findByRole("option", { name: /Comp off/ }));

    await user.click(
      within(sheet).getByRole("link", { name: "Open full page" }),
    );

    expect(navigateMock).toHaveBeenCalledWith(
      "/leave/requests/request-draft/edit",
      expect.objectContaining({
        state: expect.objectContaining({
          dayRangeStash: expect.objectContaining({
            startDate: `${year}-11-02`,
            endDate: `${year}-11-04`,
            seededDate: `${year}-11-02`,
          }),
        }),
      }),
    );
  });
});
