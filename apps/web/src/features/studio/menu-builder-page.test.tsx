// @vitest-environment jsdom

import type { RecordLock } from "@myofficehrm/contracts";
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

import { ShellSessionProvider } from "../../hooks/use-shell";
import type { ShellSession } from "../../hooks/use-shell-session";
import { ApiError, ConcurrentModificationApiError } from "../../services/api";
import { recordLocksApi } from "../../services/record-locks";
import { studioApi } from "../../services/studio";
import "../../testing/dom-polyfills";
import { GuardedRouter } from "../../testing/guarded-router";
import type { StudioMenuDefinition } from "../../types/studio";
import { MenuBuilderPage } from "./menu-builder-page";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

/** The Menu Builder's edit session (config-engine §7.5) against an
 *  in-memory server: one record lock per menu, one shared editing copy. */

const LOCK = { recordType: "studio.menu", recordId: "live" };
const THEIR_LOCK: RecordLock = {
  id: "lock-1",
  ...LOCK,
  holder: { id: "u-2", name: "Dana" },
  lockedAt: "2026-03-04T09:30:00.000Z",
};

type Menu = StudioMenuDefinition;
let menus: Map<string, Menu>;

const menu = (id: string, over: Partial<Menu>): Menu =>
  ({
    id,
    kind: "menu",
    key: id,
    name: id,
    version: 1,
    status: "published",
    rowversion: 1,
    updatedBy: null,
    deletedAt: null,
    purgedAt: null,
    canonicalId: id,
    isWorkspace: false,
    baseVersion: null,
    workspaceId: null,
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
    items: ["Alpha", "Beta"].map((label, index) => ({
      id: `${id}-${label}`,
      key: `custom-menu-${label.toLowerCase()}`,
      label,
      icon: null,
      position: index + 1,
      parentItemId: null,
      routeId: "dashboard",
      badge: null,
      requiredPermission: null,
      requiredModule: null,
    })),
    ...over,
  }) as unknown as Menu;

const openCopy = (rowversion = 1, of = "live", over: Partial<Menu> = {}) => {
  const canonical = { ...menus.get(of)!, workspaceId: "copy", ...over };
  menus.set(of, canonical);
  const copy = menu("copy", {
    name: canonical.name,
    status: canonical.status,
    canonicalId: of,
    isWorkspace: true,
    baseVersion: 1,
    rowversion,
    ...over,
  });
  menus.set("copy", copy);
  return copy;
};

const get = vi.spyOn(studioApi, "getMenu");
const checkout = vi.spyOn(studioApi, "editMenu");
const patch = vi.spyOn(studioApi, "patchMenu");
const publish = vi.spyOn(studioApi, "publishMenu");
const discard = vi.spyOn(studioApi, "cancelMenuEdit");
const create = vi.spyOn(studioApi, "createMenu");
vi.spyOn(studioApi, "validateMenu").mockResolvedValue({ valid: true });
const take = vi.spyOn(recordLocksApi, "take");
const release = vi.spyOn(recordLocksApi, "release");
const forceUnlock = vi.spyOn(recordLocksApi, "forceUnlock");
vi.spyOn(studioApi, "listMenus").mockImplementation(
  async () => ({ items: [...menus.values()], nextCursor: null }) as never,
);
vi.spyOn(studioApi, "registry").mockResolvedValue({
  navRoutes: [{ routeId: "dashboard", path: "/" }],
  iconSet: [],
} as never);

beforeEach(() => {
  menus = new Map([
    ["live", menu("live", { name: "Live menu" })],
    ["other", menu("other", { name: "Other menu", status: "suspended" })],
  ]);
  get.mockReset().mockImplementation(async (id) => menus.get(id)!);
  checkout.mockReset().mockImplementation(async (id) => openCopy(1, id));
  patch.mockReset().mockImplementation(async (id, body) => {
    const saved = {
      ...menus.get(id)!,
      rowversion: menus.get(id)!.rowversion + 1,
      items: (body.items as { key: string }[]).map((item) => ({
        ...menus.get(id)!.items.find((row) => row.key === item.key)!,
        ...item,
      })),
    } as Menu;
    menus.set(id, saved);
    return saved;
  });
  const close = async () => {
    menus.delete("copy");
    const live = menu("live", { name: "Live menu", rowversion: 9 });
    menus.set("live", live);
    return live;
  };
  publish.mockReset().mockImplementation(close);
  discard.mockReset().mockImplementation(close);
  create.mockReset().mockImplementation(async ({ name }) => {
    const created = menu("fresh", { name, status: "draft" });
    menus.set("fresh", created);
    return created;
  });
  take.mockReset().mockResolvedValue(THEIR_LOCK);
  release.mockReset().mockResolvedValue(undefined);
  forceUnlock.mockReset().mockResolvedValue(undefined);
});
afterEach(cleanup);

const ALL = ["studio:read", "studio:write", "studio:publish"];

async function open(permissions = ALL, heading = "Live menu") {
  const user = userEvent.setup();
  const session = {
    me: { user: { id: "u-1" } },
    nav: { permissions: new Set(permissions), features: {}, modules: {} },
    refreshMenu: () => undefined,
  } as unknown as ShellSession;
  const view = render(
    <ShellSessionProvider session={session}>
      <MenuBuilderPage />
    </ShellSessionProvider>,
    { wrapper: GuardedRouter },
  );
  await screen.findByRole("heading", { name: heading });
  return { user, view };
}

const openRowMenu = async (
  user: ReturnType<typeof userEvent.setup>,
  row: string,
) => {
  const cells = within(screen.getByRole("table")).getByText(row);
  await user.click(
    within(cells.closest("tr")!).getByRole("button", { name: "Row actions" }),
  );
  return (await screen.findAllByRole("menuitem")).map(
    (item) => item.textContent,
  );
};
const rowAction = async (
  user: ReturnType<typeof userEvent.setup>,
  row: string,
  action: string,
) => {
  await openRowMenu(user, row);
  await user.click(screen.getByRole("menuitem", { name: action }));
};

const button = (name: string | RegExp) => screen.findByRole("button", { name });
const press = async (user: ReturnType<typeof userEvent.setup>, name: string) =>
  user.click(await button(name));
const confirm = async (
  user: ReturnType<typeof userEvent.setup>,
  title: string,
  name: string,
) =>
  user.click(
    within(await screen.findByRole("dialog", { name: title })).getByRole(
      "button",
      { name },
    ),
  );
/** Swaps the two items — the smallest edit there is. */
const reorder = () =>
  fireEvent.click(screen.getAllByRole("button", { name: "Move down" })[0]!);
const labels = () =>
  screen.getAllByText(/^(Alpha|Beta)$/).map((node) => node.textContent);
const locked = () =>
  new ApiError({
    code: "RECORD_LOCKED",
    message: "Another user is editing this record",
    status: 409,
    details: { lock: THEIR_LOCK },
  });

describe("editing a menu", () => {
  it("opens read-only; Edit takes the menu's lock, then opens its editing copy", async () => {
    const { user } = await open();
    expect(screen.queryByRole("button", { name: "Move down" })).toBeNull();
    expect(take).not.toHaveBeenCalled();

    await press(user, "Edit");
    await button("Add top-level item");
    expect(take).toHaveBeenCalledWith(LOCK);
    expect(checkout).toHaveBeenCalledWith("live");
    expect(take.mock.invocationCallOrder[0]).toBeLessThan(
      checkout.mock.invocationCallOrder[0]!,
    );
  });

  it("continues a copy someone else opened, from its latest version", async () => {
    openCopy(5);
    const { user } = await open();
    await press(user, "Edit");
    await button("Add top-level item");
    expect(checkout).not.toHaveBeenCalled();

    reorder();
    await press(user, "Save");
    await waitFor(() => expect(patch).toHaveBeenCalledTimes(1));
    expect(patch.mock.calls[0]![0]).toBe("copy");
    expect(patch.mock.calls[0]![1].expectedRowversion).toBe(5);
  });

  it("Save releases the lock and keeps the editing copy", async () => {
    const { user } = await open();
    await press(user, "Edit");
    await button("Add top-level item");
    reorder();
    await press(user, "Save");

    await button("Edit");
    expect(release).toHaveBeenCalledTimes(1);
    expect(release).toHaveBeenCalledWith(LOCK);
    expect(menus.has("copy")).toBe(true);
    expect(discard).not.toHaveBeenCalled();
    expect(labels()).toEqual(["Beta", "Alpha"]);
  });

  it("Cancel drops the edits, releases the lock and keeps the editing copy", async () => {
    const { user } = await open();
    await press(user, "Edit");
    await button("Add top-level item");
    reorder();
    expect(labels()).toEqual(["Beta", "Alpha"]);
    await press(user, "Cancel");

    await button("Edit");
    expect(labels()).toEqual(["Alpha", "Beta"]);
    expect(release).toHaveBeenCalledTimes(1);
    expect(patch).not.toHaveBeenCalled();
    expect(discard).not.toHaveBeenCalled();
  });

  it("leaving the page releases the lock and keeps the editing copy", async () => {
    const { user, view } = await open();
    await press(user, "Edit");
    await button("Add top-level item");
    view.unmount();
    await waitFor(() => expect(release).toHaveBeenCalledWith(LOCK));
    expect(discard).not.toHaveBeenCalled();
  });

  it("asks before another menu replaces unsaved edits, then releases the first lock", async () => {
    const { user } = await open();
    await press(user, "Edit");
    await button("Add top-level item");
    reorder();

    await user.click(screen.getByText("Other menu"));
    await confirm(user, "You have unsaved changes", "Keep editing");
    expect(release).not.toHaveBeenCalled();
    expect(labels()).toEqual(["Beta", "Alpha"]);

    await user.click(screen.getByText("Other menu"));
    await confirm(user, "You have unsaved changes", "Discard");
    await screen.findByRole("heading", { name: "Other menu" });
    await waitFor(() => expect(release).toHaveBeenCalledTimes(1));
    expect(release).toHaveBeenCalledWith(LOCK);
  });

  it("a row action keeps its meaning when unsaved edits are discarded for it", async () => {
    const { user } = await open();
    await press(user, "Edit");
    await button("Add top-level item");
    reorder();

    await rowAction(user, "Other menu", "Edit");
    await confirm(user, "You have unsaved changes", "Discard");
    await screen.findByRole("heading", { name: "Other menu" });
    await button("Add top-level item");
    expect(take).toHaveBeenLastCalledWith({ ...LOCK, recordId: "other" });
  });

  it("JSON not applied yet is saved against the version it was typed on", async () => {
    openCopy(5);
    const { user } = await open();
    await press(user, "Edit");
    await button("Add top-level item");
    await press(user, "View JSON");
    const editor = screen.getByRole<HTMLTextAreaElement>("textbox");
    const typed = editor.value.replace("Alpha", "Alpha renamed");
    fireEvent.change(editor, { target: { value: typed } });

    /* An import adds an item to the copy; the row is then loaded again. */
    const copy = menus.get("copy")!;
    menus.set("copy", {
      ...copy,
      rowversion: 6,
      items: [
        ...copy.items,
        { ...copy.items[0]!, id: "i", key: "custom-menu-new", position: 3 },
      ],
    });
    get.mockClear();
    await user.click(screen.getByText("Editing copy — Live menu"));
    await waitFor(() => expect(get).toHaveBeenCalledWith("copy"));
    expect(
      (await screen.findByRole<HTMLTextAreaElement>("textbox")).value,
    ).toBe(typed);

    await press(user, "Apply to tree");
    await press(user, "Save");
    await waitFor(() => expect(patch).toHaveBeenCalledTimes(1));
    expect(patch.mock.calls[0]![1].expectedRowversion).toBe(5);
  });

  it("gives the lock back when the menu cannot be opened", async () => {
    const { user } = await open();
    checkout.mockRejectedValue(new Error("offline"));
    await press(user, "Edit");
    await waitFor(() => expect(release).toHaveBeenCalledTimes(1));
    expect(await button("Edit")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Move down" })).toBeNull();
  });

  it("opens a new menu for editing straight away", async () => {
    const { user } = await open();
    await press(user, "Add menu");
    await user.type(screen.getByLabelText(/Menu name/), "Fresh menu");
    await user.click(
      within(screen.getByRole("dialog")).getByRole("button", {
        name: "Add menu",
      }),
    );
    await button("Add top-level item");
    expect(take).toHaveBeenCalledWith({ ...LOCK, recordId: "fresh" });
    expect(checkout).not.toHaveBeenCalled();
  });

  it("offers no Edit without studio:write", async () => {
    openCopy();
    await open(["studio:read", "studio:publish"]);
    expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Discard editing copy" }),
    ).toBeNull();
  });
});

describe("when someone else holds the lock", () => {
  beforeEach(() => {
    openCopy();
    take.mockRejectedValueOnce(locked());
  });

  it("names them, stays read-only, and offers no Unlock without the permission", async () => {
    const { user } = await open();
    await press(user, "Edit");
    const dialog = await screen.findByRole("dialog", {
      name: "Someone else is editing this record",
    });
    expect(dialog.textContent).toContain("Dana");
    expect(within(dialog).queryByRole("button", { name: "Unlock" })).toBeNull();
    expect(checkout).not.toHaveBeenCalled();
  });

  it("an administrator unlocks it and continues the same editing copy", async () => {
    const { user } = await open([...ALL, "record-locks:unlock"]);
    await press(user, "Edit");
    await press(user, "Unlock");
    await confirm(user, "Unlock this record?", "Unlock");

    await button("Add top-level item");
    expect(forceUnlock).toHaveBeenCalledWith("lock-1");
    expect(checkout).not.toHaveBeenCalled();
    expect(discard).not.toHaveBeenCalled();
    expect(patch).not.toHaveBeenCalled();
  });

  it.each([
    ["Publish", "Publish this draft?", "Publish"],
    [
      "Discard editing copy",
      "Discard this editing copy?",
      "Discard editing copy",
    ],
  ])(
    "%s does not take the copy away from them",
    async (action, title, label) => {
      const { user } = await open();
      await user.click(screen.getByText("Editing copy — Live menu"));
      await press(user, action);
      await confirm(user, title, label);
      await screen.findByRole("dialog", {
        name: "Someone else is editing this record",
      });
      expect(publish).not.toHaveBeenCalled();
      expect(discard).not.toHaveBeenCalled();
    },
  );
});

describe("renaming items on the Custom Menu Name tab", () => {
  /** The tenant's only menu: a draft, so a rename would publish it. */
  beforeEach(() => {
    menus = new Map([
      ["live", menu("live", { name: "Live menu", status: "draft" })],
    ]);
  });
  const rename = async (user: ReturnType<typeof userEvent.setup>) => {
    await user.click(screen.getByRole("tab", { name: "Custom Menu Name" }));
    await user.click(
      (await screen.findAllByRole("button", { name: "Edit name" }))[0]!,
    );
    await user.keyboard("Renamed{Enter}");
  };

  it("leaves a draft someone else is editing alone, and says who", async () => {
    const { user } = await open();
    take.mockRejectedValueOnce(locked());
    await rename(user);
    const dialog = await screen.findByRole("dialog", {
      name: "Someone else is editing this record",
    });
    expect(dialog.textContent).toContain("Dana");
    expect(patch).not.toHaveBeenCalled();
    expect(publish).not.toHaveBeenCalled();
  });

  it("holds the lock while it saves and publishes", async () => {
    const { user } = await open();
    await rename(user);
    await waitFor(() => expect(publish).toHaveBeenCalledWith("live", 2));
    await waitFor(() => expect(release).toHaveBeenCalledWith(LOCK));
    expect(take).toHaveBeenCalledWith(LOCK);
  });

  it("is read-only while the same user edits that draft in the builder", async () => {
    const { user } = await open();
    await press(user, "Edit");
    await button("Add top-level item");
    await user.click(screen.getByRole("tab", { name: "Custom Menu Name" }));
    await screen.findByText(/You are editing this menu/);
    expect(screen.queryByRole("button", { name: "Edit name" })).toBeNull();
  });
});

describe("publishing and discarding", () => {
  it("Save & publish publishes exactly the version it saved, then releases the lock", async () => {
    const { user } = await open();
    await press(user, "Edit");
    await button("Add top-level item");
    reorder();
    await press(user, "Save & publish");
    await confirm(user, "Publish this draft?", "Publish");

    await waitFor(() => expect(publish).toHaveBeenCalledWith("copy", 2));
    await button("Edit");
    /* Taken again for the publish, but released once: by the session. */
    expect(take).toHaveBeenCalledTimes(2);
    expect(release).toHaveBeenCalledTimes(1);
  });

  it("keeps the menu selected until a confirmed publish has settled", async () => {
    const { user } = await open();
    await press(user, "Edit");
    await button("Add top-level item");
    reorder();
    let lockTaken: (lock: RecordLock) => void = () => {};
    take.mockImplementationOnce(
      () => new Promise<RecordLock>((resolve) => (lockTaken = resolve)),
    );
    await press(user, "Save & publish");
    await confirm(user, "Publish this draft?", "Publish");

    /* `inert` stops these clicks in a browser; jsdom does not. */
    await rowAction(user, "Other menu", "Edit");
    await user.click(screen.getByText("Other menu"));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByText("Other menu").closest("[inert]")).not.toBeNull();

    lockTaken(THEIR_LOCK);
    await waitFor(() => expect(publish).toHaveBeenCalledWith("copy", 2));
    expect(patch).toHaveBeenCalledTimes(1);
    expect(patch.mock.calls[0]![0]).toBe("copy");
    expect(take).not.toHaveBeenCalledWith({ ...LOCK, recordId: "other" });
    await waitFor(() =>
      expect(screen.getByText("Other menu").closest("[inert]")).toBeNull(),
    );
  });

  it("a copy that changed since it was loaded is shown, not published", async () => {
    openCopy(3);
    const { user } = await open();
    await user.click(screen.getByText("Editing copy — Live menu"));
    await button("Discard editing copy");
    const current = { ...menus.get("copy")!, rowversion: 4 };
    current.items = [...current.items].reverse().map((item, index) => ({
      ...item,
      position: index + 1,
    }));
    publish.mockRejectedValueOnce(
      new ConcurrentModificationApiError({
        code: "STUDIO_MENU_CONCURRENT_MODIFICATION",
        message: "stale",
        status: 409,
        current,
      }),
    );
    menus.set("copy", current);

    await press(user, "Publish");
    await confirm(user, "Publish this draft?", "Publish");
    await confirm(
      user,
      "This record changed before your action",
      "Review latest version",
    );
    expect(publish).toHaveBeenCalledTimes(1);
    expect(publish).toHaveBeenCalledWith("copy", 3);
    expect(labels()).toEqual(["Beta", "Alpha"]);

    await press(user, "Publish");
    await confirm(user, "Publish this draft?", "Publish");
    await waitFor(() => expect(publish).toHaveBeenLastCalledWith("copy", 4));
  });

  it.each(["Review and publish", "Review and discard"])(
    "the grid's %s only shows the content it would affect",
    async (action) => {
      openCopy(3);
      const { user } = await open();
      await rowAction(user, "Editing copy — Live menu", action);
      await button("Discard editing copy");
      await waitFor(() =>
        expect(document.activeElement).toBe(
          screen.getByRole("region", { name: "Menu content" }),
        ),
      );
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(publish).not.toHaveBeenCalled();
      expect(discard).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["Publish", "Publish this draft?", "Publish"],
    [
      "Discard editing copy",
      "Discard this editing copy?",
      "Discard editing copy",
    ],
  ])(
    "%s after a force-unlock does not take the copy from the new editor",
    async (action, title, label) => {
      const { user } = await open();
      await press(user, "Edit");
      await button("Add top-level item");
      /* An administrator unlocked it, and Dana is editing now. */
      take.mockRejectedValueOnce(locked());
      await press(user, action);
      await confirm(user, title, label);
      await screen.findByRole("dialog", {
        name: "Someone else is editing this record",
      });
      expect(publish).not.toHaveBeenCalled();
      expect(discard).not.toHaveBeenCalled();
    },
  );

  it("a suspended menu is republished from its content", async () => {
    const { user } = await open();
    await rowAction(user, "Other menu", "Review and republish");
    await screen.findByRole("heading", { name: "Other menu" });
    await press(user, "Republish");
    await confirm(user, "Publish this draft?", "Publish");
    await waitFor(() => expect(publish).toHaveBeenCalledWith("other", 1));
  });

  it("an archived menu's imported copy can be discarded, and only that", async () => {
    openCopy(3, "live", {
      status: "suspended",
      deletedAt: "2026-02-01T00:00:00Z",
    });
    const { user } = await open(ALL, "Other menu");
    await user.click(screen.getByRole("combobox", { name: "View" }));
    await user.click(await screen.findByRole("option", { name: "Archived" }));
    await screen.findByText("Editing copy — Live menu");
    expect(await openRowMenu(user, "Editing copy — Live menu")).toEqual([
      "View",
      "Review and discard",
    ]);
    await user.click(
      screen.getByRole("menuitem", { name: "Review and discard" }),
    );
    await press(user, "Discard editing copy");
    await confirm(user, "Discard this editing copy?", "Discard editing copy");
    await waitFor(() =>
      expect(discard).toHaveBeenCalledWith("copy", 3, "archived"),
    );
    /* The server refuses to lock an archived menu. */
    expect(take).not.toHaveBeenCalled();
  });

  it("an archived menu restored meanwhile is reviewed again, then discarded under its lock", async () => {
    openCopy(3, "live", {
      status: "suspended",
      deletedAt: "2026-02-01T00:00:00Z",
    });
    const { user } = await open(ALL, "Other menu");
    await user.click(screen.getByRole("combobox", { name: "View" }));
    await user.click(await screen.findByRole("option", { name: "Archived" }));
    await rowAction(
      user,
      await screen
        .findByText("Editing copy — Live menu")
        .then((node) => node.textContent!),
      "Review and discard",
    );
    await press(user, "Discard editing copy");

    /* Dana restores the menu and edits the copy: same version, new lock. */
    openCopy(3, "live", { status: "suspended", deletedAt: null });
    discard.mockRejectedValueOnce(
      new ApiError({
        code: "STUDIO_DEF_STATE_INVALID",
        message: "Studio definition cannot cancel editing as archived",
        status: 409,
      }),
    );
    await confirm(user, "Discard this editing copy?", "Discard editing copy");
    await screen.findByText(/This menu was restored while/);
    expect(menus.has("copy")).toBe(true);

    /* The live menu is on screen now, so discarding it asks for the lock. */
    take.mockRejectedValueOnce(locked());
    await press(user, "Discard editing copy");
    await confirm(user, "Discard this editing copy?", "Discard editing copy");
    await screen.findByRole("dialog", {
      name: "Someone else is editing this record",
    });
    expect(discard).toHaveBeenCalledTimes(1);
  });

  it("Discard sends the version on screen and returns to the live menu", async () => {
    openCopy(3);
    const { user } = await open();
    await user.click(screen.getByText("Editing copy — Live menu"));
    await press(user, "Discard editing copy");
    await confirm(user, "Discard this editing copy?", "Discard editing copy");
    await waitFor(() => expect(discard).toHaveBeenCalledWith("copy", 3));
    await waitFor(() =>
      expect(screen.queryByText("Editing copy — Live menu")).toBeNull(),
    );
    expect(release).toHaveBeenCalledWith(LOCK);
  });

  it("someone who may publish but not edit publishes without the lock", async () => {
    openCopy(3);
    const { user } = await open(["studio:read", "studio:publish"]);
    await user.click(screen.getByText("Editing copy — Live menu"));
    await press(user, "Publish");
    await confirm(user, "Publish this draft?", "Publish");
    await waitFor(() => expect(publish).toHaveBeenCalledWith("copy", 3));
    expect(take).not.toHaveBeenCalled();
  });
});
