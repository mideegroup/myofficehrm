// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ComponentProps } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  createMemoryRouter,
  RouterProvider,
  useLocation,
  type DataRouter,
} from "react-router";

import { NavigationGuardHost } from "../../components/app/navigation-guard-host";
import { ShellSessionProvider } from "../../hooks/use-shell";
import { guardedLeave } from "../../lib/navigation-guard";
import type { ShellSession } from "../../hooks/use-shell-session";
import { studioApi } from "../../services/studio";
import { GuardedRouter } from "../../testing/guarded-router";
import type {
  MenuItemInput,
  MenuItemRow,
  StudioMenuDefinition,
  StudioRegistry,
} from "../../types/studio";
import { MenuHierarchyPanel } from "./menu-hierarchy-panel";
import { builtinPosition } from "./menu-write-path";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("../../services/studio", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../services/studio")>();
  return {
    ...actual,
    studioApi: {
      ...actual.studioApi,
      patchMenu: vi.fn(),
      publishMenu: vi.fn(),
    },
  };
});

/* Radix select/popover expect browser APIs jsdom does not implement. */
vi.stubGlobal(
  "ResizeObserver",
  class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
);
Object.assign(Element.prototype, {
  scrollIntoView: () => undefined,
  hasPointerCapture: () => false,
  setPointerCapture: () => undefined,
  releasePointerCapture: () => undefined,
});

const patchMenu = vi.mocked(studioApi.patchMenu);

const itemRow = (
  key: string,
  label: string,
  position: number,
  parentItemId: string | null = null,
): MenuItemRow => ({
  id: `id-${key}`,
  key,
  label,
  icon: null,
  position,
  parentItemId,
  routeId: parentItemId === null ? null : "dashboard",
  badge: null,
  requiredPermission: null,
  requiredModule: null,
});

const draft = (items: MenuItemRow[]) =>
  ({
    id: "menu-1",
    kind: "menu",
    key: "quick-links",
    name: "quick-links",
    version: 1,
    status: "draft",
    rowversion: 1,
    updatedBy: null,
    deletedAt: null,
    purgedAt: null,
    canonicalId: "menu-1",
    isWorkspace: false,
    baseVersion: null,
    workspaceId: null,
    items,
  }) as StudioMenuDefinition;

const session = {
  me: { user: { id: "user-1" } },
  nav: { permissions: new Set(), features: {}, modules: {} },
} as unknown as ShellSession;

const registry = {
  navRoutes: [{ routeId: "dashboard", path: "/" }],
  iconSet: [],
} as unknown as StudioRegistry;

/** The panel mid-edit: the page holds the record lock for it. */
const panel = (
  items: MenuItemRow[],
  over: Partial<ComponentProps<typeof MenuHierarchyPanel>> = {},
) => (
  <ShellSessionProvider session={session}>
    <MenuHierarchyPanel
      record={draft(items)}
      loading={false}
      rows={[]}
      can={() => true}
      registry={registry}
      permissionOptions={[]}
      editing
      startingEdit={false}
      saving={false}
      onSavingChange={() => undefined}
      onStartEditing={() => undefined}
      onStopEditing={() => undefined}
      withLock={(_, action) => action().then(() => true)}
      onLoaded={() => undefined}
      onChanged={() => undefined}
      {...over}
    />
  </ShellSessionProvider>
);

async function renderPanel(items: MenuItemRow[]) {
  render(panel(items), { wrapper: GuardedRouter });
  // The concurrency controller seeds its baseline asynchronously.
  await act(async () => undefined);
}

const row = (label: string): HTMLElement =>
  screen.getByText(label).closest<HTMLElement>('[role="button"]')!;
const moveButton = (label: string, name: "Move up" | "Move down") =>
  within(row(label)).getByRole("button", { name }) as HTMLButtonElement;

async function savedItems(): Promise<MenuItemInput[]> {
  fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
  await waitFor(() => expect(patchMenu).toHaveBeenCalledTimes(1));
  return patchMenu.mock.calls[0]![1].items as MenuItemInput[];
}

const labelInput = () =>
  document.querySelector<HTMLInputElement>("#menu-item-label")!;
const keyInput = () =>
  document.querySelector<HTMLInputElement>("#menu-item-key")!;
const applyButton = () =>
  screen.getByRole("button", { name: "Save Changes" }) as HTMLButtonElement;

beforeEach(() => {
  patchMenu.mockReset();
  patchMenu.mockResolvedValue(draft([]) as never);
});
afterEach(cleanup);

describe("MenuHierarchyPanel", () => {
  it("saves a new top-level HR item under the reserved prefix", async () => {
    await renderPanel([]);
    fireEvent.click(screen.getByRole("button", { name: "Add top-level item" }));
    fireEvent.change(labelInput(), { target: { value: "HR" } });
    fireEvent.click(applyButton());

    expect((await savedItems()).map((i) => i.key)).toEqual(["custom-menu-hr"]);
  });

  it("refuses a hand-typed key outside the reserved prefix", async () => {
    await renderPanel([]);
    fireEvent.click(screen.getByRole("button", { name: "Add top-level item" }));
    fireEvent.change(labelInput(), { target: { value: "HR" } });
    expect(applyButton().disabled).toBe(false);
    fireEvent.change(keyInput(), { target: { value: "hr" } });
    expect(applyButton().disabled).toBe(true);
    fireEvent.change(keyInput(), { target: { value: "custom-menu-team" } });
    expect(applyButton().disabled).toBe(false);
  });

  it("keeps builtin override and legacy tenant keys verbatim beside a new item", async () => {
    await renderPanel([
      itemRow("hr-menu", "HR-Menu", 1),
      itemRow("people", "Folk", 1),
    ]);
    fireEvent.click(screen.getByRole("button", { name: "Add top-level item" }));
    fireEvent.change(labelInput(), { target: { value: "People" } });
    fireEvent.click(applyButton());

    expect(
      (await savedItems()).map((i) => [i.key, i.position, i.parentKey]),
    ).toEqual([
      ["hr-menu", 1, null],
      ["custom-menu-people", 2, null],
      ["people", 1, null],
    ]);
  });

  it("materializes a missing builtin parent under its own unprefixed key", async () => {
    const user = userEvent.setup();
    await renderPanel([itemRow("hr-menu", "HR-Menu", 1)]);
    await user.click(
      screen.getByRole("button", { name: "Add top-level item" }),
    );
    fireEvent.change(labelInput(), { target: { value: "My Desk" } });
    await user.click(document.querySelector("#menu-item-parent")!);
    await user.click(
      await screen.findByRole("option", { name: "Recruitment (built-in)" }),
    );
    await user.click(document.querySelector("#menu-item-destination")!);
    await user.click(await screen.findByRole("button", { name: /Dashboard/ }));
    await user.click(applyButton());

    expect(
      (await savedItems()).map((i) => [i.key, i.position, i.parentKey]),
    ).toEqual([
      ["hr-menu", 1, null],
      ["recruitment", builtinPosition("recruitment"), null],
      ["custom-menu-my-desk", 1, "recruitment"],
    ]);
  });

  it("disables the moves a builtin neighbour would swallow and saves the rest", async () => {
    await renderPanel([
      itemRow("hr-menu", "HR-Menu", 1),
      itemRow("people", "People", 1),
      itemRow("payroll-custom", "Payroll-Custom-2", 2),
    ]);
    expect(moveButton("Payroll-Custom-2", "Move down").disabled).toBe(true);
    fireEvent.click(moveButton("Payroll-Custom-2", "Move up"));

    expect((await savedItems()).map((i) => [i.key, i.position])).toEqual([
      ["payroll-custom", 1],
      ["hr-menu", 2],
      ["people", 1],
    ]);
  });
});

describe("MenuHierarchyPanel while a publish waits for the lock", () => {
  it("never writes a menu that took the confirmed one's place", async () => {
    const user = userEvent.setup();
    let lockTaken = () => {};
    const withLock: ComponentProps<typeof MenuHierarchyPanel>["withLock"] = (
      _,
      action,
    ) =>
      new Promise((resolve) => {
        lockTaken = () => void action().then(() => resolve(true));
      });
    const items = [itemRow("alpha", "Alpha", 1), itemRow("beta", "Beta", 2)];
    const view = render(panel(items, { withLock }), {
      wrapper: GuardedRouter,
    });
    await act(async () => undefined);
    fireEvent.click(moveButton("Beta", "Move up"));
    await user.click(screen.getByRole("button", { name: "Save & publish" }));
    await user.click(
      within(screen.getByRole("dialog")).getByRole("button", {
        name: "Publish",
      }),
    );

    const other = {
      ...draft([itemRow("pay", "Pay", 1), itemRow("tax", "Tax", 2)]),
      id: "menu-2",
      canonicalId: "menu-2",
      rowversion: 9,
    };
    view.rerender(panel([], { withLock, record: other }));
    await act(async () => undefined);
    fireEvent.click(moveButton("Tax", "Move up"));
    await act(async () => lockTaken());

    expect(patchMenu).not.toHaveBeenCalled();
    expect(vi.mocked(studioApi.publishMenu)).not.toHaveBeenCalled();
    expect(row("Tax")).toBeTruthy();
  });
});

describe("MenuHierarchyPanel unsaved-changes guard composition", () => {
  const dirtySheetViaNewItem = async () => {
    fireEvent.click(screen.getByRole("button", { name: "Add top-level item" }));
    fireEvent.change(labelInput(), { target: { value: "HR" } });
    // The draft is mid-edit — Apply has not run, so the tree underneath
    // is still clean and every unsaved character lives in the sheet.
    await act(async () => undefined);
  };

  it("defers app-level navigation while the item sheet is dirty", async () => {
    const user = userEvent.setup();
    await renderPanel([]);
    await dirtySheetViaNewItem();

    let ran = false;
    await act(async () =>
      guardedLeave(() => {
        ran = true;
      }),
    );

    expect(ran).toBe(false);
    expect(
      await screen.findByRole("dialog", { name: "You have unsaved changes" }),
    ).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Discard" }));
    expect(ran).toBe(true);
  });

  it("still consults the dirty tree when the never-dirtied sheet registration sits on top", async () => {
    // The item sheet is ALWAYS mounted beneath the panel (open or not):
    // its clean state must never hide the dirty hierarchy tree.
    await renderPanel([
      itemRow("alpha", "Alpha", 1),
      itemRow("beta", "Beta", 2),
    ]);
    fireEvent.click(moveButton("Beta", "Move up"));
    await act(async () => undefined);

    let ran = false;
    await act(async () =>
      guardedLeave(() => {
        ran = true;
      }),
    );

    expect(ran).toBe(false);
    expect(
      await screen.findByRole("dialog", { name: "You have unsaved changes" }),
    ).toBeTruthy();
  });

  it("keeps the sheet-close interception: dirty close asks first, Discard closes", async () => {
    const user = userEvent.setup();
    await renderPanel([]);
    await dirtySheetViaNewItem();

    await user.click(screen.getByRole("button", { name: "Close" }));

    // The sheet is still open — the close was deferred into the
    // canonical dialog.
    expect(document.querySelector("#menu-item-label")).not.toBeNull();
    expect(
      await screen.findAllByRole("dialog", {
        name: "You have unsaved changes",
      }),
    ).toHaveLength(1);

    await user.click(screen.getByRole("button", { name: "Discard" }));
    await waitFor(() =>
      expect(document.querySelector("#menu-item-label")).toBeNull(),
    );
  });

  it("a discarded sheet close does not prompt again on the next navigation", async () => {
    // Regression: the item sheet stays mounted after closing and its
    // field state resets only on the next open — without the `open &&`
    // mask, the discard that already closed the sheet left the guard
    // registration dirty, so the very next navigation prompted again
    // for an editor nobody could see.
    const user = userEvent.setup();
    await renderPanel([]);
    await dirtySheetViaNewItem();

    await user.click(screen.getByRole("button", { name: "Close" }));
    expect(
      await screen.findByRole("dialog", { name: "You have unsaved changes" }),
    ).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Discard" }));
    await waitFor(() =>
      expect(document.querySelector("#menu-item-label")).toBeNull(),
    );

    let ran = false;
    await act(async () =>
      guardedLeave(() => {
        ran = true;
      }),
    );
    expect(ran).toBe(true);
    expect(
      screen.queryByRole("dialog", { name: "You have unsaved changes" }),
    ).toBeNull();
  });

  it("a clean sheet closes freely even while the tree underneath is dirty", async () => {
    // close ≠ leave: the sheet holds no edits of its own, and closing
    // it discards nothing — the dirty tree state survives the close,
    // so the local interception must not fire and the platform guard
    // must not mistake a close for a navigation.
    const user = userEvent.setup();
    await renderPanel([
      itemRow("alpha", "Alpha", 1),
      itemRow("beta", "Beta", 2),
    ]);
    fireEvent.click(moveButton("Beta", "Move up"));
    await act(async () => undefined);

    fireEvent.click(screen.getByRole("button", { name: "Add top-level item" }));
    await act(async () => undefined);
    expect(document.querySelector("#menu-item-label")).not.toBeNull();

    await user.click(screen.getByRole("button", { name: "Close" }));

    await waitFor(() =>
      expect(document.querySelector("#menu-item-label")).toBeNull(),
    );
    expect(
      screen.queryByRole("dialog", { name: "You have unsaved changes" }),
    ).toBeNull();
  });

  it("intercepts a dirty browser Back in a data router", async () => {
    const Probe = () => {
      const location = useLocation();
      return <output data-testid="path">{location.pathname}</output>;
    };
    const router: DataRouter = createMemoryRouter(
      [
        {
          element: <NavigationGuardHost />,
          children: [
            { path: "/", element: <output data-testid="home">home</output> },
            {
              path: "/studio/menus",
              element: (
                <>
                  {panel([])}
                  <Probe />
                </>
              ),
            },
          ],
        },
      ],
      { initialEntries: ["/", "/studio/menus"], initialIndex: 1 },
    );
    render(<RouterProvider router={router} />);
    await act(async () => undefined);

    await dirtySheetViaNewItem();

    await act(async () => {
      await router.navigate(-1);
    });

    // The POP is blocked: still on the menus route, and exactly one
    // canonical dialog stands even though both the panel and the
    // item sheet report to the guard.
    expect(screen.getByTestId("path").textContent).toBe("/studio/menus");
    expect(
      await screen.findAllByRole("dialog", {
        name: "You have unsaved changes",
      }),
    ).toHaveLength(1);

    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Discard" }));
    expect(await screen.findByTestId("home")).toBeTruthy();
  });
});
