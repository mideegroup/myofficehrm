// @vitest-environment jsdom

import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import "../../testing/dom-polyfills";
import { essLeaveApi } from "../../services/ess-leave";
import type { LeaveRequestDto } from "../../types/leave";
import {
  RequestDetailExtras,
  requestAmount,
  useRequestDetail,
} from "./request-detail-page";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("../../services/ess-leave", () => ({
  essLeaveApi: {
    getRequest: vi.fn(),
    submitRequest: vi.fn(),
    cancelRequest: vi.fn(),
    updateDraft: vi.fn(),
    issueAttachmentDownload: vi.fn(),
  },
}));

const getRequestMock = vi.mocked(essLeaveApi.getRequest);
const submitRequestMock = vi.mocked(essLeaveApi.submitRequest);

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

type DetailApi = ReturnType<typeof useRequestDetail>;
let detailApi: DetailApi | null = null;

function DetailHarness({
  requestId,
  onRequestChanged,
}: {
  requestId: string | undefined;
  onRequestChanged?: (request: LeaveRequestDto) => void;
}) {
  const detail = useRequestDetail({
    requestId,
    balances: [],
    onRequestChanged,
  });
  detailApi = detail;
  return <div data-testid="reason">{detail.request?.reason}</div>;
}

describe("requestAmount", () => {
  it("explains that a draft amount is computed on submit", () => {
    expect(requestAmount(request("request-draft", "draft amount"))).toBe(
      "Computed on submit",
    );

    const hourlyDraft = {
      ...request("request-hourly-draft", "hourly draft"),
      unit: "hour" as const,
      hours: 2.5,
    };
    expect(requestAmount(hourlyDraft)).toBe("Computed on submit");
  });
});

describe("useRequestDetail", () => {
  beforeEach(() => {
    detailApi = null;
    getRequestMock.mockReset();
    submitRequestMock.mockReset();
  });

  it("keeps the newly loaded request when an older mutation finishes", async () => {
    const requestA = request("request-a", "request A");
    const requestB = request("request-b", "request B");
    const submittedA = request("request-a", "request A", "submitted");
    const details = new Map([
      ["request-a", requestA],
      ["request-b", requestB],
    ]);
    getRequestMock.mockImplementation((id) =>
      Promise.resolve(details.get(id)!),
    );
    let resolveSubmit: ((request: LeaveRequestDto) => void) | undefined;
    submitRequestMock.mockImplementation(
      () =>
        new Promise<LeaveRequestDto>((resolve) => {
          resolveSubmit = resolve;
        }),
    );
    const onRequestChanged = vi.fn();
    const { rerender } = render(
      <DetailHarness
        requestId="request-a"
        onRequestChanged={onRequestChanged}
      />,
    );

    expect(await screen.findByText("request A")).toBeTruthy();
    await act(async () => {
      void detailApi?.doSubmit();
    });
    await waitFor(() =>
      expect(submitRequestMock).toHaveBeenCalledWith("request-a"),
    );

    rerender(
      <DetailHarness
        requestId="request-b"
        onRequestChanged={onRequestChanged}
      />,
    );
    expect(await screen.findByText("request B")).toBeTruthy();

    details.set("request-a", submittedA);
    await act(async () => {
      resolveSubmit?.(submittedA);
      await Promise.resolve();
    });

    expect(screen.getByText("request B")).toBeTruthy();
    await waitFor(() =>
      expect(onRequestChanged).toHaveBeenCalledWith(submittedA),
    );
  });
});

describe("RequestDetailExtras", () => {
  afterEach(() => {
    cleanup();
  });

  const extrasProps = {
    actionError: undefined,
    onDownloadAttachment: () => undefined,
  };

  it("shows the routing lane while the approval task is pending", () => {
    const pending = {
      ...request("request-submitted", "pending decision", "submitted"),
      task: { id: "task-1", status: "pending", assigneeEmployeeId: null },
    };
    render(<RequestDetailExtras request={pending} {...extrasProps} />);

    expect(
      screen.getByText("Awaiting decision — unassigned pool."),
    ).toBeTruthy();
  });

  it("hides the routing lane once the task is decided", () => {
    const decided = {
      ...request("request-approved", "decided", "approved"),
      task: { id: "task-1", status: "approved", assigneeEmployeeId: null },
    };
    render(<RequestDetailExtras request={decided} {...extrasProps} />);

    expect(screen.queryByText(/Awaiting decision/)).toBeNull();
  });
});
