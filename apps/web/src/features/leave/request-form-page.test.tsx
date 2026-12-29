// @vitest-environment jsdom

import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes, useLocation } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import "../../testing/dom-polyfills";
import { useGuardedNavigate } from "../../hooks/use-guarded-navigate";
import { guardedLeave } from "../../lib/navigation-guard";
import { essLeaveApi } from "../../services/ess-leave";
import type { EssLeaveBalanceEntry, LeaveRequestDto } from "../../types/leave";
import {
  RequestFormPage,
  type FormState,
  type LeaveRequestEditHandoff,
} from "./request-form-page";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("../../hooks/use-guarded-navigate", () => ({
  useGuardedNavigate: vi.fn(),
}));

vi.mock("../../services/ess-leave", () => ({
  essLeaveApi: {
    balances: vi.fn(),
    getRequest: vi.fn(),
    createRequest: vi.fn(),
    updateDraft: vi.fn(),
    submitRequest: vi.fn(),
    uploadAttachment: vi.fn(),
  },
}));

const guardedNavigateMock = vi.fn();
const useGuardedNavigateMock = vi.mocked(useGuardedNavigate);
const balancesMock = vi.mocked(essLeaveApi.balances);
const getRequestMock = vi.mocked(essLeaveApi.getRequest);
const updateDraftMock = vi.mocked(essLeaveApi.updateDraft);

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

function request(
  id: string,
  reason: string,
  status: LeaveRequestDto["status"] = "draft",
): LeaveRequestDto {
  return {
    id,
    employeeId: "employee-1",
    leaveTypeId: "annual",
    startDate: "2026-11-01",
    endDate: "2026-11-02",
    startHalf: null,
    endHalf: null,
    unit: "day",
    hours: null,
    amount: null,
    reason,
    status,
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

function formState(overrides: Partial<FormState>): FormState {
  return {
    leaveTypeId: "annual",
    startDate: "2026-11-01",
    endDate: "2026-11-02",
    date: "2026-11-01",
    hours: "",
    startHalf: false,
    endHalf: false,
    reason: "",
    attachment: null,
    ...overrides,
  };
}

function handoff(
  requestId: string,
  form: FormState,
  initial: FormState,
  errors: Record<string, string> = {},
): LeaveRequestEditHandoff {
  return {
    kind: "leave-request-edit-handoff",
    requestId,
    form,
    initial,
    errors,
  };
}

let probeState: unknown = "unset";
function LocationProbe() {
  const location = useLocation();
  probeState = location.state;
  return null;
}

function renderEdit(routeState: unknown, id = "request-draft") {
  probeState = "unset";
  return render(
    <MemoryRouter
      initialEntries={[
        { pathname: `/leave/requests/${id}/edit`, state: routeState },
      ]}
    >
      <Routes>
        <Route
          path="/leave/requests/:id/edit"
          element={<RequestFormPage edit />}
        />
      </Routes>
      <LocationProbe />
    </MemoryRouter>,
  );
}

const reasonInput = () =>
  screen.getByPlaceholderText("A short note for your approver…");

describe("RequestFormPage edit handoff", () => {
  beforeEach(() => {
    guardedNavigateMock.mockReset();
    useGuardedNavigateMock
      .mockReset()
      .mockReturnValue((to: string, extras?: () => void) => {
        guardedLeave(() => {
          extras?.();
          guardedNavigateMock(to);
        });
      });
    balancesMock
      .mockReset()
      .mockResolvedValue({ items: [balance("annual", "Annual leave")] });
    getRequestMock
      .mockReset()
      .mockResolvedValue(request("request-draft", "stored reason"));
  });

  afterEach(() => {
    cleanup();
  });

  it("continues a valid sheet handoff instead of the canonical draft state", async () => {
    const state = handoff(
      "request-draft",
      formState({ reason: "unsaved edit" }),
      formState({ reason: "stored reason" }),
    );
    renderEdit(state);

    await waitFor(() =>
      expect((reasonInput() as HTMLTextAreaElement).value).toBe("unsaved edit"),
    );
    // The canonical detail GET still ran — the handoff never skips the
    // server's existence/ownership/state check.
    expect(getRequestMock).toHaveBeenCalledWith("request-draft");
    // Consume-and-clear: the payload must not survive in the entry.
    await waitFor(() => expect(probeState).toBeNull());

    // The transferred baseline re-arms the unsaved-changes guard: the
    // form is dirty because the handoff form differs from its initial.
    const leave = vi.fn();
    await act(async () => guardedLeave(leave));
    expect(
      await screen.findByRole("dialog", { name: "You have unsaved changes" }),
    ).toBeTruthy();
    expect(leave).not.toHaveBeenCalled();
  });

  it("restores transferred validation errors with the fields", async () => {
    const state = handoff(
      "request-draft",
      formState({ reason: "unsaved edit", endDate: "" }),
      formState({ reason: "stored reason" }),
      { endDate: "Required" },
    );
    renderEdit(state);

    await waitFor(() =>
      expect((reasonInput() as HTMLTextAreaElement).value).toBe("unsaved edit"),
    );
    expect(await screen.findByText("Required")).toBeTruthy();
  });

  it("ignores a handoff addressed to a different request", async () => {
    const state = handoff(
      "request-other",
      formState({ reason: "foreign edit" }),
      formState({ reason: "foreign baseline" }),
    );
    renderEdit(state);

    await waitFor(() =>
      expect((reasonInput() as HTMLTextAreaElement).value).toBe(
        "stored reason",
      ),
    );
  });

  it("ignores malformed router state", async () => {
    renderEdit({ kind: "something-else", requestId: "request-draft" });

    await waitFor(() =>
      expect((reasonInput() as HTMLTextAreaElement).value).toBe(
        "stored reason",
      ),
    );
  });

  it("bounces a non-draft even when a handoff is present", async () => {
    getRequestMock.mockResolvedValue(
      request("request-draft", "stored reason", "submitted"),
    );
    const state = handoff(
      "request-draft",
      formState({ reason: "unsaved edit" }),
      formState({ reason: "stored reason" }),
    );
    renderEdit(state);

    await waitFor(() =>
      expect(guardedNavigateMock).toHaveBeenCalledWith(
        "/leave/requests/request-draft",
      ),
    );
    // The transferred session never initializes on an immutable record.
    expect(screen.queryByDisplayValue("unsaved edit")).toBeNull();
  });
});

describe("RequestFormPage field wiring and feedback", () => {
  beforeEach(() => {
    guardedNavigateMock.mockReset();
    useGuardedNavigateMock
      .mockReset()
      .mockReturnValue((to: string, extras?: () => void) => {
        guardedLeave(() => {
          extras?.();
          guardedNavigateMock(to);
        });
      });
    balancesMock
      .mockReset()
      .mockResolvedValue({ items: [balance("annual", "Annual leave")] });
    getRequestMock
      .mockReset()
      .mockResolvedValue(request("request-draft", "stored reason"));
    updateDraftMock.mockReset();
  });

  afterEach(() => {
    cleanup();
  });

  it("associates the date labels with their picker triggers", async () => {
    renderEdit(null);

    await waitFor(() =>
      expect((reasonInput() as HTMLTextAreaElement).value).toBe(
        "stored reason",
      ),
    );

    const from = screen.getByLabelText(/^From/);
    expect(from.tagName).toBe("BUTTON");
    expect(from.id).toBe("startDate");
    const to = screen.getByLabelText(/^To/);
    expect(to.tagName).toBe("BUTTON");
    expect(to.id).toBe("endDate");
  });

  it("marks only the invalid pickers after a failed submit", async () => {
    const user = userEvent.setup();
    const state = handoff(
      "request-draft",
      formState({ endDate: "" }),
      formState({ endDate: "" }),
    );
    renderEdit(state);

    await screen.findByRole("button", { name: "Submit request" });
    await user.click(screen.getByRole("button", { name: "Submit request" }));

    await waitFor(() =>
      expect(
        document.getElementById("endDate")?.getAttribute("aria-invalid"),
      ).toBe("true"),
    );
    // The filled start date stays neutral — invalid marking is per-field.
    expect(
      document.getElementById("startDate")?.getAttribute("aria-invalid"),
    ).not.toBe("true");
  });

  it("surfaces save failures in the shared danger banner", async () => {
    const user = userEvent.setup();
    updateDraftMock.mockRejectedValue(new Error("boom"));
    renderEdit(null);

    await waitFor(() =>
      expect((reasonInput() as HTMLTextAreaElement).value).toBe(
        "stored reason",
      ),
    );
    await user.click(screen.getByRole("button", { name: "Save draft" }));

    const line = await screen.findByText(
      "The server is unreachable — check your connection.",
    );
    expect(line.closest('[role="alert"]')).not.toBeNull();
  });
});
