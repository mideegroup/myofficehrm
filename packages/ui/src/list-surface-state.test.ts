import { describe, expect, it, vi } from "vitest";
import {
  completeListSurfaceReasonAction,
  decideListSurfaceRowAction,
  nextListSort,
  type ListSurfaceRowAction,
} from "./list-surface-state";

interface Row {
  id: string;
  name: string;
}

const ROW: Row = { id: "e-1042", name: "Aanya Rao" };

describe("nextListSort", () => {
  it("first click on a new/unsorted column returns ascending", () => {
    expect(nextListSort(undefined, "name")).toEqual({
      key: "name",
      dir: "asc",
    });
    expect(
      nextListSort({ key: "employeeNumber", dir: "desc" }, "name"),
    ).toEqual({ key: "name", dir: "asc" });
  });

  it("active asc toggles desc and active desc toggles asc", () => {
    expect(nextListSort({ key: "name", dir: "asc" }, "name")).toEqual({
      key: "name",
      dir: "desc",
    });
    expect(nextListSort({ key: "name", dir: "desc" }, "name")).toEqual({
      key: "name",
      dir: "asc",
    });
  });
});

describe("list surface row-action decisions", () => {
  it("an unconfirmed row action is an immediate-execute decision", () => {
    const onSelect = vi.fn();
    const action: ListSurfaceRowAction<Row> = {
      key: "open",
      label: "Open profile",
      onSelect,
    };

    expect(decideListSurfaceRowAction(ROW, action)).toEqual({
      kind: "execute",
      row: ROW,
      action,
    });
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("confirm metadata produces a pending-dialog decision and does not execute", () => {
    const onSelect = vi.fn();
    const action: ListSurfaceRowAction<Row> = {
      key: "archive",
      label: "Archive employee",
      destructive: true,
      confirmation: {
        kind: "confirm",
        title: "Archive Aanya Rao?",
        description: "Aanya Rao will no longer appear in active lists.",
        confirmLabel: "Archive",
        cancelLabel: "Keep active",
      },
      onSelect,
    };

    const decision = decideListSurfaceRowAction(ROW, action);

    expect(decision.kind).toBe("confirm");
    expect(decision.row).toBe(ROW);
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("reason metadata produces a pending-dialog decision and does not execute", () => {
    const onSelect = vi.fn();
    const action: ListSurfaceRowAction<Row> = {
      key: "purge",
      label: "Purge employee data",
      destructive: true,
      confirmation: {
        kind: "reason",
        title: "Purge Aanya Rao?",
        reasonLabel: "Reason",
        confirmLabel: "Purge",
        cancelLabel: "Cancel",
      },
      onSelect,
    };

    const decision = decideListSurfaceRowAction(ROW, action);

    expect(decision.kind).toBe("reason");
    expect(decision.row).toBe(ROW);
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("reason confirmation passes exactly the trimmed reason supplied to the completion helper", () => {
    const action: ListSurfaceRowAction<Row> = {
      key: "reject",
      label: "Reject request",
      destructive: true,
      confirmation: {
        kind: "reason",
        title: "Reject Aanya Rao's request?",
        reasonLabel: "Reason",
        confirmLabel: "Reject",
        cancelLabel: "Cancel",
      },
      onSelect: () => undefined,
    };
    const decision = decideListSurfaceRowAction(ROW, action);
    if (decision.kind !== "reason") {
      throw new Error("expected a reason decision");
    }

    const completed = completeListSurfaceReasonAction(
      decision,
      "  Policy requires manager approval.  ",
    );

    expect(completed.context).toEqual({
      reason: "Policy requires manager approval.",
    });
    expect(completed.row).toBe(ROW);
    expect(completed.action).toBe(action);
  });
});
