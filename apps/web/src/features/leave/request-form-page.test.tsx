// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Route, Routes, useLocation } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import "../../testing/dom-polyfills";
import { useGuardedNavigate } from "../../hooks/use-guarded-navigate";
import { guardedLeave } from "../../lib/navigation-guard";
import { essLeaveApi } from "../../services/ess-leave";
import { GuardedRouter } from "../../testing/guarded-router";
import type { EssLeaveBalanceEntry, LeaveRequestDto } from "../../types/leave";
import {
  leaveTypeUnitSwitch,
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
const uploadAttachmentMock = vi.mocked(essLeaveApi.uploadAttachment);

function fileInput(): HTMLInputElement {
  const input = document.querySelector<HTMLInputElement>('input[type="file"]');
  if (input === null) throw new Error("file input missing");
  return input;
}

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
  dayRangeStash: LeaveRequestEditHandoff["dayRangeStash"] = null,
): LeaveRequestEditHandoff {
  return {
    kind: "leave-request-edit-handoff",
    requestId,
    form,
    initial,
    errors,
    dayRangeStash,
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
    <GuardedRouter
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
    </GuardedRouter>,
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

describe("leaveTypeUnitSwitch", () => {
  it("parks the day range and half days when switching to hourly", () => {
    const current = formState({
      startDate: "2026-11-02",
      endDate: "2026-11-04",
      startHalf: true,
      endHalf: false,
    });
    const { form, stash } = leaveTypeUnitSwitch(current, "to-hour", null);

    expect(form.date).toBe("2026-11-02");
    expect(form.startHalf).toBe(false);
    expect(form.endHalf).toBe(false);
    expect(stash).toEqual({
      startDate: "2026-11-02",
      endDate: "2026-11-04",
      startHalf: true,
      endHalf: false,
      seededDate: "2026-11-02",
    });
  });

  it("restores the untouched range and half days on the way back", () => {
    const original = formState({
      startDate: "2026-11-02",
      endDate: "2026-11-04",
      startHalf: true,
      endHalf: true,
    });
    const parked = leaveTypeUnitSwitch(original, "to-hour", null);
    const restored = leaveTypeUnitSwitch(parked.form, "to-day", parked.stash);

    // The full round trip is invisible — dirty detection sees no change.
    for (const key of [
      "startDate",
      "endDate",
      "startHalf",
      "endHalf",
    ] as const) {
      expect(restored.form[key]).toBe(original[key]);
    }
    expect(restored.stash).toBeNull();
  });

  it("lets an edited hourly date win over the parked range", () => {
    const original = formState({
      startDate: "2026-11-02",
      endDate: "2026-11-04",
    });
    const parked = leaveTypeUnitSwitch(original, "to-hour", null);
    const edited = { ...parked.form, date: "2026-11-10" };
    const back = leaveTypeUnitSwitch(edited, "to-day", parked.stash);

    expect(back.form.startDate).toBe("2026-11-10");
    expect(back.form.endDate).toBe("2026-11-10");
    expect(back.form.startHalf).toBe(false);
    expect(back.form.endHalf).toBe(false);
    expect(back.stash).toBeNull();
  });

  it("collapses a genuinely hourly record switching to days", () => {
    // No stash exists — the draft was never a day range in this session.
    const hourly = formState({
      date: "2026-11-05",
      startDate: "2026-11-05",
      endDate: "2026-11-05",
      hours: "4",
    });
    const back = leaveTypeUnitSwitch(hourly, "to-day", null);

    expect(back.form.startDate).toBe("2026-11-05");
    expect(back.form.endDate).toBe("2026-11-05");
  });
});

describe("RequestFormPage attachment replace flow", () => {
  const attached = () => ({
    ...request("request-draft", "stored reason"),
    attachmentFileObjectId: "file-1",
    attachment: {
      fileObjectId: "file-1",
      status: "clean",
      originalName: "note.pdf",
    },
  });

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
    getRequestMock.mockReset().mockResolvedValue(attached());
    updateDraftMock.mockReset().mockResolvedValue(attached());
  });

  afterEach(() => {
    cleanup();
  });

  it("keeps the saved attachment when Replace is abandoned", async () => {
    const user = userEvent.setup();
    renderEdit(null);

    await screen.findByDisplayValue("stored reason");
    await user.click(screen.getByRole("button", { name: "Replace file" }));
    // The picker opens and the employee walks away — no file chosen.
    await user.click(screen.getByRole("button", { name: "Save draft" }));

    await waitFor(() =>
      expect(updateDraftMock).toHaveBeenCalledWith(
        "request-draft",
        expect.objectContaining({ attachmentFileObjectId: "file-1" }),
      ),
    );
  });

  it("returns to the file row unchanged from Keep current file", async () => {
    const user = userEvent.setup();
    renderEdit(null);

    await screen.findByDisplayValue("stored reason");
    await user.click(screen.getByRole("button", { name: "Replace file" }));
    await user.click(screen.getByRole("button", { name: "Keep current file" }));

    expect(await screen.findByText("note.pdf")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Replace file" })).toBeTruthy();
  });

  it("detaches only through the explicit Remove action", async () => {
    const user = userEvent.setup();
    renderEdit(null);

    await screen.findByDisplayValue("stored reason");
    await user.click(screen.getByRole("button", { name: "Remove" }));
    await user.click(screen.getByRole("button", { name: "Save draft" }));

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
    const user = userEvent.setup();
    const fileObject = (id: string) => ({
      id,
      originalName: "certificate.pdf",
      mimeDetected: "application/pdf",
      sizeBytes: 128,
      status: "clean",
      createdAt: "2026-11-01T00:00:00.000Z",
    });
    uploadAttachmentMock
      .mockReset()
      .mockResolvedValueOnce(fileObject("file-2"))
      .mockResolvedValueOnce(fileObject("file-3"));
    renderEdit(null);

    await screen.findByDisplayValue("stored reason");
    await user.click(screen.getByRole("button", { name: "Replace file" }));

    // First replacement — 128 bytes either way, same name.
    const first = new File(["x".repeat(128)], "certificate.pdf");
    fireEvent.change(fileInput(), { target: { files: [first] } });
    await waitFor(() => expect(uploadAttachmentMock).toHaveBeenCalledTimes(1));
    expect(uploadAttachmentMock.mock.calls[0]?.[0]).toBe(first);
    // The descriptor now reflects the first upload.
    expect(await screen.findByText("certificate.pdf")).toBeTruthy();

    // Second replacement — same name, same byte length, distinct object.
    await user.click(screen.getByRole("button", { name: "Replace file" }));
    const second = new File(["y".repeat(128)], "certificate.pdf");
    fireEvent.change(fileInput(), { target: { files: [second] } });

    await waitFor(() => expect(uploadAttachmentMock).toHaveBeenCalledTimes(2));
    // Strict identity — deep equality cannot tell the two files apart.
    expect(uploadAttachmentMock.mock.calls[1]?.[0]).toBe(second);
  });
});

describe("RequestFormPage leave-type round trip", () => {
  function hourly(id: string, name: string): EssLeaveBalanceEntry {
    const base = balance(id, name);
    return { ...base, type: { ...base.type, unit: "hour" } };
  }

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
    balancesMock.mockReset().mockResolvedValue({
      items: [balance("annual", "Annual leave"), hourly("compoff", "Comp off")],
    });
    getRequestMock
      .mockReset()
      .mockResolvedValue(request("request-draft", "stored reason"));
    updateDraftMock
      .mockReset()
      .mockResolvedValue(request("request-draft", "stored reason"));
  });

  afterEach(() => {
    cleanup();
  });

  it("saves the original range after switching to hourly and back", async () => {
    const user = userEvent.setup();
    renderEdit(null);
    await screen.findByDisplayValue("stored reason");

    // The stored draft runs 2026-11-01 → 2026-11-02. Day → hour parks
    // the range; the seeded hourly date is never edited.
    await user.click(screen.getByRole("combobox", { name: "Leave type" }));
    await user.click(await screen.findByRole("option", { name: /Comp off/ }));
    await user.click(screen.getByRole("combobox", { name: "Leave type" }));
    await user.click(
      await screen.findByRole("option", { name: /Annual leave/ }),
    );

    await user.click(screen.getByRole("button", { name: "Save draft" }));

    await waitFor(() =>
      expect(updateDraftMock).toHaveBeenCalledWith(
        "request-draft",
        expect.objectContaining({
          startDate: "2026-11-01",
          endDate: "2026-11-02",
          unit: "day",
          hours: null,
        }),
      ),
    );
  });
});

describe("RequestFormPage handoff round trip", () => {
  function hourly(id: string, name: string): EssLeaveBalanceEntry {
    const base = balance(id, name);
    return { ...base, type: { ...base.type, unit: "hour" } };
  }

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
    balancesMock.mockReset().mockResolvedValue({
      items: [balance("annual", "Annual leave"), hourly("compoff", "Comp off")],
    });
    getRequestMock
      .mockReset()
      .mockResolvedValue(request("request-draft", "stored reason"));
    updateDraftMock
      .mockReset()
      .mockResolvedValue(request("request-draft", "stored reason"));
  });

  afterEach(() => {
    cleanup();
  });

  it("restores the parked range after the session crosses the expansion", async () => {
    // The sheet session: Mon–Wed day draft switched to an hourly type,
    // the hourly date never edited, then expanded mid-edit. The stash
    // must travel with the handoff or the round trip collapses here.
    const hourForm = formState({
      leaveTypeId: "compoff",
      date: "2026-11-01",
      startHalf: false,
      endHalf: false,
    });
    const state = handoff(
      "request-draft",
      hourForm,
      formState({}),
      {},
      {
        startDate: "2026-11-01",
        endDate: "2026-11-02",
        startHalf: false,
        endHalf: false,
        seededDate: "2026-11-01",
      },
    );
    const user = userEvent.setup();
    renderEdit(state);
    // The handoff initializes the editor in the hourly type — wait for
    // it rather than the canonical draft state.
    await waitFor(() =>
      expect(
        screen.getByRole("combobox", { name: "Leave type" }).textContent,
      ).toContain("Comp off"),
    );

    await user.click(screen.getByRole("combobox", { name: "Leave type" }));
    await user.click(
      await screen.findByRole("option", { name: /Annual leave/ }),
    );
    await user.click(screen.getByRole("button", { name: "Save draft" }));

    await waitFor(() =>
      expect(updateDraftMock).toHaveBeenCalledWith(
        "request-draft",
        expect.objectContaining({
          startDate: "2026-11-01",
          endDate: "2026-11-02",
          unit: "day",
          hours: null,
        }),
      ),
    );
  });
});
