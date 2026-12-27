// @vitest-environment jsdom

import type { RecordLock } from "@myofficehrm/contracts";
import {
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ShellSessionProvider } from "../../hooks/use-shell";
import type { ShellSession } from "../../hooks/use-shell-session";
import { ApiError } from "../../services/api";
import { recordLocksApi } from "../../services/record-locks";
import "../../testing/dom-polyfills";
import { LockedRecordsPage } from "./locked-records-page";

const lock = (id: string, recordType: string, name: string): RecordLock => ({
  id,
  recordType,
  recordId: `record-${id}`,
  holder: { id: `u-${id}`, name },
  lockedAt: "2026-03-04T09:30:00.000Z",
});
const FIRST = lock("1", "module.thing", "Dana");
/** Left behind by a module that is no longer installed. */
const ORPHAN = lock("2", "retired.module-record", "Kim");

const list = vi.spyOn(recordLocksApi, "list");
const forceUnlock = vi.spyOn(recordLocksApi, "forceUnlock");

beforeEach(() => {
  list
    .mockReset()
    .mockResolvedValue({ items: [FIRST, ORPHAN], nextCursor: null });
  forceUnlock.mockReset().mockResolvedValue(undefined);
});
afterEach(cleanup);

function open(permissions = ["record-locks:read", "record-locks:unlock"]) {
  const session = {
    me: null,
    nav: { permissions: new Set(permissions), features: {}, modules: {} },
  } as unknown as ShellSession;
  render(
    <ShellSessionProvider session={session}>
      <LockedRecordsPage />
    </ShellSessionProvider>,
  );
  return userEvent.setup();
}
const row = async (name: string) =>
  (await screen.findByText(name)).closest("tr")!;

describe("Locked Records page", () => {
  it("lists type, record, holder and time, including a lock whose module is gone", async () => {
    open();
    const cells = within(await row("Kim"))
      .getAllByRole("cell")
      .map((cell) => cell.textContent);
    expect(cells.slice(0, 3)).toEqual([
      "retired.module-record",
      "record-2",
      "Kim",
    ]);
    expect(cells[3]).toContain("Mar 4, 2026");
  });

  it("unlocks after a confirmation that names the consequence, then reloads", async () => {
    const user = open();
    await user.click(
      within(await row("Kim")).getByRole("button", { name: "Lock actions" }),
    );
    await user.click(await screen.findByRole("menuitem", { name: "Unlock" }));
    const confirm = await screen.findByRole("dialog", {
      name: "Unlock this record?",
    });
    expect(confirm.textContent).toContain("Kim is not told");
    expect(forceUnlock).not.toHaveBeenCalled();

    list.mockResolvedValue({ items: [FIRST], nextCursor: null });
    await user.click(within(confirm).getByRole("button", { name: "Unlock" }));
    await waitFor(() => expect(screen.queryByText("Kim")).toBeNull());
    expect(forceUnlock).toHaveBeenCalledWith("2");
    expect(await screen.findByText("Dana")).toBeTruthy();
  });

  it("offers no Unlock without the permission", async () => {
    open(["record-locks:read"]);
    await row("Dana");
    expect(screen.queryByRole("button", { name: "Lock actions" })).toBeNull();
  });

  it("searches on the server and loads further pages", async () => {
    list.mockImplementation(({ cursor } = {}) =>
      Promise.resolve(
        cursor === undefined
          ? { items: [FIRST], nextCursor: "next" }
          : { items: [ORPHAN], nextCursor: null },
      ),
    );
    const user = open();
    await row("Dana");
    await user.click(screen.getByRole("button", { name: "Load more" }));
    await row("Kim");
    expect(screen.queryByRole("button", { name: "Load more" })).toBeNull();

    await user.type(screen.getByLabelText("Search locked records"), "dan");
    await waitFor(() => expect(list).toHaveBeenLastCalledWith({ q: "dan" }));
    await waitFor(() => expect(screen.queryByText("Kim")).toBeNull());
  });

  it("shows an empty state and a retryable load failure", async () => {
    list.mockRejectedValueOnce(
      new ApiError({ code: "NETWORK_ERROR", message: "offline", status: 0 }),
    );
    list.mockResolvedValue({ items: [], nextCursor: null });
    const user = open();
    await user.click(await screen.findByRole("button", { name: "Try again" }));
    expect(await screen.findByText("No locked records")).toBeTruthy();
  });
});
