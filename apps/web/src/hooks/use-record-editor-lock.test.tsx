// @vitest-environment jsdom

import type { RecordLock, RowversionedView } from "@myofficehrm/contracts";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError, ConcurrentModificationApiError } from "../services/api";
import { recordLocksApi } from "../services/record-locks";
import "../testing/dom-polyfills";
import { useRecordEditor } from "./use-record-editor";
import type { ShellSession } from "./use-shell-session";
import { ShellSessionProvider } from "./use-shell";

/** `useRecordEditor` with the optional lock (config-engine §7.5), over a
 *  minimal lockable record. */

interface Thing extends RowversionedView {
  name: string;
}
const LOADED: Thing = { rowversion: 1, name: "Loaded", updatedBy: null };
const LATEST: Thing = { rowversion: 4, name: "Latest", updatedBy: null };
const RECORD = { recordType: "module.thing", recordId: "r-1" };
const THEIR_LOCK: RecordLock = {
  id: "lock-1",
  ...RECORD,
  holder: { id: "u-2", name: "Dana" },
  lockedAt: "2026-03-04T09:30:00.000Z",
};

const load = vi.fn<() => Promise<Thing>>();
const save = vi.fn<(name: string, expected: number) => Promise<Thing>>();
const take = vi.spyOn(recordLocksApi, "take");
const release = vi.spyOn(recordLocksApi, "release");
const forceUnlock = vi.spyOn(recordLocksApi, "forceUnlock");

const locked = () =>
  new ApiError({
    code: "RECORD_LOCKED",
    message: "Another user is editing this record",
    status: 409,
    details: { lock: THEIR_LOCK },
  });

function ThingForm() {
  const editor = useRecordEditor<Thing, { name: string }>({
    load,
    toValues: ({ name }) => ({ name }),
    save: ({ values, expectedRowversion }) =>
      save(values.name, expectedRowversion),
    lock: RECORD,
  });
  if (editor.values === undefined) return <p>Loading</p>;
  return (
    <main>
      {editor.error === undefined ? null : <p role="alert">failed</p>}
      <input
        aria-label="Name"
        disabled={!editor.editing}
        value={editor.values.name}
        onChange={(event) => editor.setValues({ name: event.target.value })}
      />
      {editor.editing ? (
        <>
          <button onClick={() => void editor.save()}>Save</button>
          <button onClick={editor.cancelEditing}>Cancel</button>
        </>
      ) : (
        <button
          disabled={editor.startingEdit}
          onClick={() => void editor.startEditing()}
        >
          Edit
        </button>
      )}
      {editor.dialogs}
    </main>
  );
}

const name = () => screen.getByLabelText<HTMLInputElement>("Name");
const button = (label: string) => screen.findByRole("button", { name: label });

async function open(permissions: string[] = []) {
  const user = userEvent.setup();
  const session = {
    me: null,
    nav: { permissions: new Set(permissions), features: {}, modules: {} },
  } as unknown as ShellSession;
  const view = render(
    <ShellSessionProvider session={session}>
      <ThingForm />
    </ShellSessionProvider>,
  );
  await screen.findByLabelText("Name");
  return {
    user,
    view,
    press: async (l: string) => user.click(await button(l)),
  };
}

beforeEach(() => {
  load.mockReset().mockResolvedValueOnce(LOADED).mockResolvedValue(LATEST);
  save
    .mockReset()
    .mockImplementation((value, expected) =>
      Promise.resolve({ ...LATEST, name: value, rowversion: expected + 1 }),
    );
  take.mockReset().mockResolvedValue(THEIR_LOCK);
  release.mockReset().mockResolvedValue(undefined);
  forceUnlock.mockReset().mockResolvedValue(undefined);
});
afterEach(cleanup);

describe("editing a lockable record", () => {
  it("is read-only until Edit, which takes the lock and then loads the latest version", async () => {
    const page = await open();
    expect(name().disabled).toBe(true);
    expect(take).not.toHaveBeenCalled();

    await page.press("Edit");
    await button("Save");
    expect(take).toHaveBeenCalledWith(RECORD);
    expect(name().disabled).toBe(false);
    expect(name().value).toBe("Latest");

    await page.user.type(name(), "!");
    await page.press("Save");
    await button("Edit");
    expect(save).toHaveBeenCalledWith("Latest!", 4);
    expect(release).toHaveBeenCalledTimes(1);
    expect(name().disabled).toBe(true);
  });

  it("Cancel drops the edits and releases, even when the release fails", async () => {
    release.mockRejectedValue(new Error("offline"));
    const page = await open();
    await page.press("Edit");
    await button("Save");
    await page.user.type(name(), "!");
    await page.press("Cancel");
    await button("Edit");
    expect(name().value).toBe("Latest");
    expect(release).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("keeps the lock through a conflict and releases once the merge is saved", async () => {
    save.mockRejectedValueOnce(
      new ConcurrentModificationApiError({
        code: "THING_CONCURRENT_MODIFICATION",
        message: "modified",
        status: 409,
        current: { ...LATEST, rowversion: 9 },
      }),
    );
    const page = await open();
    await page.press("Edit");
    await button("Save");
    await page.user.type(name(), "!");
    await page.press("Save");
    await screen.findByRole("dialog");
    expect(release).not.toHaveBeenCalled();
    await page.press("Keep mine and save");
    await button("Edit");
    expect(save).toHaveBeenLastCalledWith("Latest!", 9);
    expect(release).toHaveBeenCalledTimes(1);
  });

  it("releases on unmount and when the browser leaves the page", async () => {
    const first = await open();
    await first.press("Edit");
    await button("Save");
    first.view.unmount();
    expect(release).toHaveBeenCalledTimes(1);

    load.mockReset().mockResolvedValue(LATEST);
    const second = await open();
    await second.press("Edit");
    await button("Save");
    fireEvent(window, new Event("pagehide"));
    expect(release).toHaveBeenCalledTimes(2);
    await button("Edit");
  });

  it("releases a lock that arrives after the user has left", async () => {
    let arrive!: (lock: RecordLock) => void;
    take.mockReturnValue(
      new Promise((resolve) => {
        arrive = resolve;
      }),
    );
    const page = await open();
    await page.press("Edit");
    page.view.unmount();
    expect(release).not.toHaveBeenCalled();
    arrive(THEIR_LOCK);
    await waitFor(() => expect(release).toHaveBeenCalledTimes(1));
  });

  it("does not start editing when the latest record cannot be loaded", async () => {
    load
      .mockReset()
      .mockResolvedValueOnce(LOADED)
      .mockRejectedValueOnce(new Error("offline"));
    const page = await open();
    await page.press("Edit");
    await screen.findByRole("alert");
    expect(name().disabled).toBe(true);
    expect(release).toHaveBeenCalledTimes(1);
  });
});

describe("a record someone else is editing", () => {
  const dialog = () =>
    screen.findByRole("dialog", {
      name: "Someone else is editing this record",
    });

  it("names the holder and the start time, stays read-only and offers no Unlock without the permission", async () => {
    take.mockRejectedValue(locked());
    const page = await open();
    await page.press("Edit");
    const open_ = await dialog();
    expect(open_.textContent).toContain(
      "Dana started editing it on Mar 4, 2026",
    );
    expect(within(open_).queryByRole("button", { name: "Unlock" })).toBeNull();

    await page.user.click(
      within(open_).getAllByRole("button", { name: "Close" })[0]!,
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(name().disabled).toBe(true);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(release).not.toHaveBeenCalled();
  });

  it("unlocks only after a confirmation, then carries on into the edit", async () => {
    take.mockRejectedValueOnce(locked());
    const page = await open(["record-locks:unlock"]);
    await page.press("Edit");
    await dialog();
    await page.press("Unlock");
    const confirm = await screen.findByRole("dialog", {
      name: "Unlock this record?",
    });
    expect(confirm.textContent).toContain("Dana is not told");
    expect(forceUnlock).not.toHaveBeenCalled();

    await page.user.click(
      within(confirm).getByRole("button", { name: "Unlock" }),
    );
    await button("Save");
    expect(forceUnlock).toHaveBeenCalledWith("lock-1");
    expect(take).toHaveBeenCalledTimes(2);
    expect(name().value).toBe("Latest");
  });

  it("keeps the dialog open with the reason when the unlock fails", async () => {
    take.mockRejectedValueOnce(locked());
    forceUnlock.mockRejectedValue(
      new ApiError({
        code: "PERMISSION_DENIED",
        message: "Missing required permission",
        status: 403,
      }),
    );
    const page = await open(["record-locks:unlock"]);
    await page.press("Edit");
    await dialog();
    await page.press("Unlock");
    await page.user.click(
      within(
        await screen.findByRole("dialog", { name: "Unlock this record?" }),
      ).getByRole("button", { name: "Unlock" }),
    );
    expect(
      await within(await dialog()).findByText(/don't have permission/),
    ).toBeTruthy();
    expect(name().disabled).toBe(true);
  });
});
