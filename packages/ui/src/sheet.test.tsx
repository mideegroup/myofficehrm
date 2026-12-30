import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import {
  Sheet,
  SheetCloseButton,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "./sheet";

function SheetHarness({
  expandHref,
  expandLabel = "Open full page",
  expandDisabled,
  onExpand,
}: {
  expandHref?: string | undefined;
  expandLabel?: string | undefined;
  expandDisabled?: boolean | undefined;
  onExpand?: (() => void) | undefined;
}) {
  const [open, setOpen] = useState(true);
  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetContent
        expandHref={expandHref}
        expandLabel={expandLabel}
        expandDisabled={expandDisabled}
        onExpand={() => {
          onExpand?.();
          setOpen(false);
        }}
      >
        <SheetHeader>
          <SheetTitle>REQUEST</SheetTitle>
          <SheetCloseButton />
        </SheetHeader>
        <SheetDescription>Record details.</SheetDescription>
      </SheetContent>
    </Sheet>
  );
}

describe("Sheet expansion", () => {
  it("renders the linked expand control immediately before close", () => {
    render(<SheetHarness expandHref="/leave/requests/request-1" />);

    const expand = screen.getByRole("link", { name: "Open full page" });
    const close = screen.getByRole("button", { name: "Close" });

    expect(expand.getAttribute("href")).toBe("/leave/requests/request-1");
    expect(expand.nextElementSibling).toBe(close);
  });

  it("calls onExpand and closes the sheet for action-only expansion", async () => {
    const onExpand = vi.fn();
    const user = userEvent.setup();
    render(<SheetHarness onExpand={onExpand} />);

    await user.click(screen.getByRole("button", { name: "Open full page" }));

    expect(onExpand).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("lets modified clicks use the native href", () => {
    const onExpand = vi.fn();
    render(
      <SheetHarness
        expandHref="/leave/requests/request-1"
        onExpand={onExpand}
      />,
    );

    fireEvent.click(screen.getByRole("link", { name: "Open full page" }), {
      button: 0,
      ctrlKey: true,
    });

    expect(onExpand).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog")).toBeTruthy();
  });

  it("disables every expand path while mutations are frozen", () => {
    const onExpand = vi.fn();
    render(
      <SheetHarness
        expandHref="/leave/requests/request-1"
        expandDisabled
        onExpand={onExpand}
      />,
    );

    const expand = screen.getByRole("button", { name: "Open full page" });
    expect(expand).toHaveProperty("disabled", true);
    fireEvent.click(expand);
    expect(onExpand).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog")).toBeTruthy();
  });
});
