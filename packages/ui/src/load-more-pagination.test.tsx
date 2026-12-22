import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { LoadMorePagination } from "./load-more-pagination";

describe("LoadMorePagination", () => {
  it("renders nothing when the null cursor means the sequence is exhausted", () => {
    const { container } = render(
      <LoadMorePagination nextCursor={null} onLoadMore={() => undefined} />,
    );

    expect(container.firstChild).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("hands the exact opaque cursor back without decoding or rewriting it", async () => {
    const user = userEvent.setup();
    const onLoadMore = vi.fn();
    const cursor = "opaque-cursor:v1/eyJvZmZzZXQiOjQwfQ==~%7B%5D";
    render(<LoadMorePagination nextCursor={cursor} onLoadMore={onLoadMore} />);

    await user.click(screen.getByRole("button", { name: "Load more" }));

    expect(onLoadMore).toHaveBeenCalledTimes(1);
    expect(onLoadMore).toHaveBeenCalledWith(cursor);
  });

  it("shows the loading label and disables the lane while loading", async () => {
    const user = userEvent.setup();
    const onLoadMore = vi.fn();
    render(
      <LoadMorePagination
        nextCursor="next-page"
        loading
        onLoadMore={onLoadMore}
      />,
    );

    const button = screen.getByRole("button", {
      name: "Loading…",
    }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    await user.click(button);
    expect(onLoadMore).not.toHaveBeenCalled();
  });
});
