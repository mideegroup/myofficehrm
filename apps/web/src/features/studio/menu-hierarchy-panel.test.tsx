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
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ShellSessionProvider } from "../../hooks/use-shell";
import type { ShellSession } from "../../hooks/use-shell-session";
import { studioApi } from "../../services/studio";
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
    studioApi: { ...actual.studioApi, patchMenu: vi.fn() },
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
    lockedBy: null,
    lockedAt: null,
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

async function renderPanel(items: MenuItemRow[]) {
  render(
    <ShellSessionProvider session={session}>
      <MenuHierarchyPanel
        record={draft(items)}
        loading={false}
        rows={[]}
        can={() => true}
        registry={registry}
        permissionOptions={[]}
        onLoaded={() => undefined}
        onChanged={() => undefined}
      />
    </ShellSessionProvider>,
  );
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
