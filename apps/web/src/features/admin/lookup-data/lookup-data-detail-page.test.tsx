// @vitest-environment jsdom

import type { LookupDataList, LookupDataValue } from "@myofficehrm/contracts";
import {
  act,
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  MemoryRouter,
  Route,
  Routes,
  useNavigate,
  type NavigateFunction,
} from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ShellSessionProvider } from "../../../hooks/use-shell";
import type { ShellSession } from "../../../hooks/use-shell-session";
import {
  ApiError,
  ConcurrentModificationApiError,
} from "../../../services/api";
import { lookupDataApi } from "../../../services/lookup-data";
import "../../../testing/dom-polyfills";
import { LookupDataDetailPage } from "./lookup-data-detail-page";

const NOW = "2026-03-05T10:00:00.000Z";
const LIST_ID = "11111111-1111-4111-8111-111111111111";

function list(overrides: Partial<LookupDataList> = {}): LookupDataList {
  return {
    id: LIST_ID,
    code: "EMPLOYMENT_TYPE",
    name: "Employment Type",
    description: null,
    module: "hr",
    childCode: "EMPLOYMENT_BASIS",
    isBuiltin: false,
    active: true,
    state: "active",
    rowversion: 4,
    createdBy: null,
    createdAt: NOW,
    updatedBy: { id: "u-1", name: "Dana" },
    updatedAt: NOW,
    deletedAt: null,
    ...overrides,
  };
}

function value(overrides: Partial<LookupDataValue> = {}): LookupDataValue {
  return {
    id: "22222222-2222-4222-8222-222222222222",
    listId: LIST_ID,
    label: "Permanent",
    position: 1,
    isSeeded: true,
    active: true,
    state: "active",
    rowversion: 2,
    createdBy: null,
    createdAt: NOW,
    updatedBy: null,
    updatedAt: NOW,
    deletedAt: null,
    ...overrides,
  };
}

const getList = vi.spyOn(lookupDataApi, "list");
const listValues = vi.spyOn(lookupDataApi, "values");
const createValue = vi.spyOn(lookupDataApi, "createValue");
const getValue = vi.spyOn(lookupDataApi, "value");
const patchValue = vi.spyOn(lookupDataApi, "patchValue");
const patchList = vi.spyOn(lookupDataApi, "patchList");
const transitionList = vi.spyOn(lookupDataApi, "transitionList");
const transitionValue = vi.spyOn(lookupDataApi, "transitionValue");

/* A param-only navigation keeps the matched detail route mounted, so the
 *  only way to drive it in a test is the router itself. */
let navigate: NavigateFunction | null = null;
function NavigateCapture() {
  navigate = useNavigate();
  return null;
}

function open(
  permissions = [
    "lookup-data:read",
    "lookup-data:write",
    "lookup-data:archive",
    "lookup-data:restore",
  ],
) {
  const session = {
    me: null,
    nav: { permissions: new Set(permissions), features: {}, modules: {} },
  } as unknown as ShellSession;
  render(
    <ShellSessionProvider session={session}>
      <MemoryRouter initialEntries={[`/admin/lookup-data/${LIST_ID}`]}>
        <NavigateCapture />
        <Routes>
          <Route
            path="/admin/lookup-data/:listId"
            element={<LookupDataDetailPage />}
          />
          <Route
            path="/admin/lookup-data"
            element={<div>lookup list route</div>}
          />
        </Routes>
      </MemoryRouter>
    </ShellSessionProvider>,
  );
  return userEvent.setup();
}

beforeEach(() => {
  navigate = null;
  getList.mockReset().mockResolvedValue(list());
  listValues
    .mockReset()
    .mockResolvedValue({ items: [value()], nextCursor: null, total: 1 });
  createValue.mockReset();
  getValue.mockReset();
  patchValue.mockReset();
  patchList.mockReset();
  transitionList.mockReset();
  transitionValue.mockReset();
});
afterEach(cleanup);

describe("Lookup Data detail administration", () => {
  it("shows immutable code, API-managed child binding, metadata writer, and values without any purge surface", async () => {
    open();
    expect(await screen.findByDisplayValue("Employment Type")).toBeTruthy();
    expect(screen.getByText("EMPLOYMENT_TYPE")).toBeTruthy();
    expect(screen.getByText("EMPLOYMENT_BASIS")).toBeTruthy();
    expect(screen.getByText("Dana")).toBeTruthy();
    expect(await screen.findByText("Permanent")).toBeTruthy();
    expect(screen.getByText("Seeded")).toBeTruthy();
    expect(screen.queryByText(/purge/i)).toBeNull();
    expect(screen.queryByText(/hard delete/i)).toBeNull();
  });

  it("defaults the values table to Active and uses a bounded whole-list active count", async () => {
    open();
    expect(await screen.findByText("Permanent")).toBeTruthy();

    await waitFor(() => {
      expect(
        listValues.mock.calls.some(
          ([, query]) => query?.state === "active" && query.limit === undefined,
        ),
      ).toBe(true);
      expect(listValues).toHaveBeenCalledWith(LIST_ID, {
        state: "active",
        limit: 1,
      });
    });
    expect(screen.queryByText("All states")).toBeNull();
  });

  it("renders a NULL position as an em dash in the values table", async () => {
    listValues.mockImplementation((_listId, query) => {
      if (query?.limit === 1) {
        return Promise.resolve({
          items: [value()],
          nextCursor: null,
          total: 1,
        });
      }
      if (query?.state === "inactive") {
        return Promise.resolve({
          items: [
            value({
              label: "Dormant",
              active: false,
              state: "inactive",
              position: null,
            }),
          ],
          nextCursor: null,
          total: 1,
        });
      }
      return Promise.resolve({
        items: [value()],
        nextCursor: null,
        total: 1,
      });
    });
    const user = open();
    expect(await screen.findByText("Permanent")).toBeTruthy();

    await user.click(screen.getByLabelText("State"));
    await user.click(await screen.findByRole("option", { name: "Inactive" }));

    expect(await screen.findByText("Dormant")).toBeTruthy();
    expect(screen.getByText("—")).toBeTruthy();
  });

  it("hides value creation and mutation actions while the parent list is inactive", async () => {
    getList.mockResolvedValue(
      list({ active: false, state: "inactive", rowversion: 5 }),
    );
    open();
    expect(await screen.findByText("Permanent")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "New value" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Row actions" })).toBeNull();
    expect(screen.getByRole("button", { name: "Activate" })).toBeTruthy();
  });

  it("runs a lifecycle action with the loaded rowversion after confirmation", async () => {
    getList.mockResolvedValue(
      list({ active: false, state: "inactive", rowversion: 5 }),
    );
    transitionList.mockResolvedValue(list({ rowversion: 6 }));
    const user = open();
    await screen.findByText("Permanent");
    await user.click(screen.getByRole("button", { name: "Activate" }));
    const dialog = await screen.findByRole("dialog", {
      name: "Activate lookup list?",
    });
    await user.click(within(dialog).getByRole("button", { name: "Activate" }));
    await waitFor(() =>
      expect(transitionList).toHaveBeenCalledWith(LIST_ID, "activate", 5),
    );
  });

  it("shows the no-merge stale-action review when a value transition conflicts", async () => {
    transitionValue.mockRejectedValue(
      new ConcurrentModificationApiError({
        code: "LOOKUP_DATA_VALUE_CONCURRENT_MODIFICATION",
        message: "modified",
        status: 409,
        current: value({
          label: "Permanently renamed",
          state: "inactive",
          active: false,
          rowversion: 5,
        }),
      }),
    );
    const user = open();
    await screen.findByText("Permanent");
    await user.click(screen.getByRole("button", { name: "Row actions" }));
    await user.click(
      await screen.findByRole("menuitem", { name: "Deactivate" }),
    );

    const dialog = await screen.findByRole("dialog", {
      name: "This record changed before your action",
    });
    expect(within(dialog).getByText("Permanently renamed")).toBeTruthy();
    expect(transitionValue).toHaveBeenCalledWith(
      "22222222-2222-4222-8222-222222222222",
      "deactivate",
      2,
    );
    await user.click(
      within(dialog).getByRole("button", { name: "Review latest version" }),
    );
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", {
          name: "This record changed before your action",
        }),
      ).toBeNull(),
    );
  });

  it("searches values on the server", async () => {
    const user = open();
    await screen.findByText("Permanent");
    await user.type(screen.getByLabelText("Search values"), "perm");
    await waitFor(() =>
      expect(listValues).toHaveBeenLastCalledWith(
        LIST_ID,
        expect.objectContaining({ search: "perm" }),
      ),
    );
  });

  it("uses the whole-list active count for the create suggestion while leaving an untouched suggestion omitted", async () => {
    const fullItems = Array.from({ length: 10 }, (_, index) =>
      value({
        id: `22222222-2222-4222-8222-2222222222${String(index).padStart(2, "0")}`,
        label: index === 1 ? "Position two" : `Position ${index + 1}`,
        position: index + 1,
      }),
    );
    listValues.mockImplementation((_listId, query) =>
      Promise.resolve(
        query?.search === "two"
          ? { items: [fullItems[1]!], nextCursor: null, total: 1 }
          : { items: fullItems, nextCursor: null, total: fullItems.length },
      ),
    );
    createValue.mockResolvedValue(value({ label: "Server positioned" }));
    const user = open();
    await screen.findByText("Position 1");
    await user.type(screen.getByLabelText("Search values"), "two");
    await screen.findByText("Position two");
    await waitFor(() => expect(screen.queryByText("Position 10")).toBeNull());

    await user.click(screen.getByRole("button", { name: "New value" }));
    expect(
      screen.getByLabelText<HTMLInputElement>(/^Display Order/).value,
    ).toBe("11");
    await user.type(screen.getByLabelText(/^Label/), "Server positioned");
    await user.click(screen.getByRole("button", { name: "Create value" }));

    await waitFor(() => expect(createValue).toHaveBeenCalled());
    const body = createValue.mock.calls[0]?.[1];
    expect(body).toMatchObject({ label: "Server positioned", active: true });
    expect(body).not.toHaveProperty("position");
  });

  it("keeps a duplicate-value create draft open while refreshing the table after holder recovery", async () => {
    const holder = {
      id: "44444444-4444-4444-8444-444444444444",
      state: "inactive" as const,
      label: "Duplicate draft",
      rowversion: 12,
    };
    createValue.mockRejectedValue(
      new ApiError({
        code: "LOOKUP_DATA_VALUE_LABEL_IN_USE",
        message: "A value with this label already exists in the list",
        status: 409,
        details: { existingValue: holder },
      }),
    );
    transitionValue.mockResolvedValue(
      value({
        id: holder.id,
        label: holder.label,
        state: "active",
        rowversion: 13,
      }),
    );
    const user = open();
    await screen.findByText("Permanent");
    const initialValueReads = listValues.mock.calls.length;

    await user.click(screen.getByRole("button", { name: "New value" }));
    const label = await screen.findByLabelText(/^Label/);
    await user.type(label, "Duplicate draft");
    await user.click(screen.getByRole("button", { name: "Create value" }));
    await user.click(
      await screen.findByRole("button", { name: "Activate existing value" }),
    );

    await waitFor(() =>
      expect(transitionValue).toHaveBeenCalledWith(holder.id, "activate", 12),
    );
    await waitFor(() =>
      expect(listValues.mock.calls.length).toBeGreaterThan(initialValueReads),
    );
    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: "Activate existing value" }),
      ).toBeNull(),
    );
    expect(screen.getByLabelText<HTMLInputElement>(/^Label/).value).toBe(
      "Duplicate draft",
    );
    expect(screen.getByRole("button", { name: "Create value" })).toBeTruthy();
  });

  it("keeps a colliding rename and position edit open while refreshing the table after holder recovery", async () => {
    const edited = value();
    listValues.mockImplementation((_listId, query) =>
      Promise.resolve({
        items: [value()],
        nextCursor: null,
        total: query?.limit === 1 ? 5 : 1,
      }),
    );
    const holder = {
      id: "55555555-5555-4555-8555-555555555555",
      state: "inactive" as const,
      label: "Duplicate draft",
      rowversion: 12,
    };
    getValue.mockResolvedValue(edited);
    patchValue.mockRejectedValue(
      new ApiError({
        code: "LOOKUP_DATA_VALUE_LABEL_IN_USE",
        message: "A value with this label already exists in the list",
        status: 409,
        details: { existingValue: holder },
      }),
    );
    transitionValue.mockResolvedValue(
      value({
        id: holder.id,
        label: holder.label,
        state: "active",
        rowversion: 13,
      }),
    );
    const user = open();
    await screen.findByText("Permanent");
    const initialValueReads = listValues.mock.calls.length;

    await user.click(screen.getByRole("button", { name: "Row actions" }));
    await user.click(await screen.findByRole("menuitem", { name: "Edit" }));
    const label = await screen.findByLabelText(/^Label/);
    await user.clear(label);
    await user.type(label, "Duplicate draft");
    const position = screen.getByLabelText(/^Display Order/);
    await user.clear(position);
    await user.type(position, "5");
    await user.click(screen.getByRole("button", { name: "Save value" }));
    await user.click(
      await screen.findByRole("button", { name: "Activate existing value" }),
    );

    await waitFor(() =>
      expect(transitionValue).toHaveBeenCalledWith(holder.id, "activate", 12),
    );
    expect(patchValue).toHaveBeenCalledWith(
      edited.id,
      expect.objectContaining({
        label: "Duplicate draft",
        position: 5,
        expectedRowversion: edited.rowversion,
      }),
    );
    await waitFor(() =>
      expect(listValues.mock.calls.length).toBeGreaterThan(initialValueReads),
    );
    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: "Activate existing value" }),
      ).toBeNull(),
    );
    expect(screen.getByLabelText<HTMLInputElement>(/^Label/).value).toBe(
      "Duplicate draft",
    );
    expect(
      screen.getByLabelText<HTMLInputElement>(/^Display Order/).value,
    ).toBe("5");
    expect(screen.getByRole("button", { name: "Save value" })).toBeTruthy();

    /* The draft is still governed by the dirty-close lane: abandonment is an
     * explicit discard, never a side effect of recovering the holder. */
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(await screen.findByText("You have unsaved changes")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Discard" }));
    await waitFor(() => expect(screen.queryByLabelText(/^Label/)).toBeNull());
  });

  it("remounts the editor on a param-only navigation so writes target the newly opened list", async () => {
    const LIST_B_ID = "33333333-3333-4333-8333-333333333333";
    getList.mockImplementation((id: string) =>
      Promise.resolve(
        id === LIST_B_ID
          ? list({
              id: LIST_B_ID,
              code: "EMPLOYMENT_BASIS",
              name: "Employment Basis",
              childCode: null,
              rowversion: 7,
            })
          : list(),
      ),
    );
    patchList.mockResolvedValue(
      list({
        id: LIST_B_ID,
        code: "EMPLOYMENT_BASIS",
        name: "Employment Basis renamed",
        childCode: null,
        rowversion: 8,
      }),
    );
    transitionList.mockResolvedValue(
      list({
        id: LIST_B_ID,
        code: "EMPLOYMENT_BASIS",
        name: "Employment Basis renamed",
        childCode: null,
        active: false,
        state: "inactive",
        rowversion: 9,
      }),
    );
    const user = open();
    expect(await screen.findByDisplayValue("Employment Type")).toBeTruthy();
    expect(getList).toHaveBeenCalledWith(LIST_ID);

    /* The matched detail route never leaves — only `:listId` changes. */
    await act(async () => {
      navigate?.(`/admin/lookup-data/${LIST_B_ID}`);
    });

    /* List B loads in its own editor: no stale-A metadata beside B's values. */
    expect(await screen.findByDisplayValue("Employment Basis")).toBeTruthy();
    expect(screen.queryByDisplayValue("Employment Type")).toBeNull();
    expect(getList).toHaveBeenCalledWith(LIST_B_ID);

    /* A metadata PATCH targets B with B's rowversion — never A with either. */
    const nameInput = screen.getByDisplayValue("Employment Basis");
    await user.clear(nameInput);
    await user.type(nameInput, "Employment Basis renamed");
    await user.click(screen.getByRole("button", { name: "Save list" }));
    await waitFor(() =>
      expect(patchList).toHaveBeenCalledWith(
        LIST_B_ID,
        expect.objectContaining({
          name: "Employment Basis renamed",
          expectedRowversion: 7,
        }),
      ),
    );
    expect(patchList).not.toHaveBeenCalledWith(LIST_ID, expect.anything());

    /* A lifecycle transition targets B with the rowversion B's save left. */
    await user.click(screen.getByRole("button", { name: "Deactivate" }));
    const dialog = await screen.findByRole("dialog", {
      name: "Deactivate lookup list?",
    });
    await user.click(
      within(dialog).getByRole("button", { name: "Deactivate" }),
    );
    await waitFor(() =>
      expect(transitionList).toHaveBeenCalledWith(LIST_B_ID, "deactivate", 8),
    );
    expect(transitionList).not.toHaveBeenCalledWith(
      LIST_ID,
      expect.anything(),
      expect.anything(),
    );
  });

  it("keeps the revert control available when a conflicting save adopts an archived list", async () => {
    /* Another administrator archives the list between the edit and the save:
     *  the 409's `current` is the archived record, the merge keeps the
     *  user's name edit, and dismissing the dialog leaves a dirty draft on a
     *  record the server no longer accepts writes for. */
    patchList.mockRejectedValue(
      new ConcurrentModificationApiError({
        code: "LOOKUP_DATA_LIST_CONCURRENT_MODIFICATION",
        message: "modified",
        status: 409,
        current: list({
          active: false,
          state: "archived",
          rowversion: 9,
        }),
      }),
    );
    transitionList.mockResolvedValue(
      list({ state: "active", active: true, rowversion: 10 }),
    );
    const user = open();
    const nameInput = await screen.findByDisplayValue("Employment Type");
    await user.type(nameInput, " edited");
    await user.click(screen.getByRole("button", { name: "Save list" }));

    expect(
      await screen.findByRole("dialog", {
        name: "This record changed while you were editing",
      }),
    ).toBeTruthy();
    await user.keyboard("{Escape}");
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", {
          name: "This record changed while you were editing",
        }),
      ).toBeNull(),
    );

    /* Archived: Save is gone and the inputs lock, but the draft is still
     *  dirty — Revert must remain or nothing in the page can drop it. */
    expect(screen.queryByRole("button", { name: "Save list" })).toBeNull();
    const revert = screen.getByRole("button", { name: "Revert" });
    expect((revert as HTMLButtonElement).disabled).toBe(false);

    await user.click(revert);
    await waitFor(() =>
      expect(
        (screen.getByRole("button", { name: "Revert" }) as HTMLButtonElement)
          .disabled,
      ).toBe(true),
    );

    /* With the draft dropped, the restore lane is usable again. */
    await user.click(screen.getByRole("button", { name: "Restore" }));
    const confirm = await screen.findByRole("dialog", {
      name: "Restore lookup list?",
    });
    await user.click(within(confirm).getByRole("button", { name: "Restore" }));
    await waitFor(() =>
      expect(transitionList).toHaveBeenCalledWith(LIST_ID, "restore", 9),
    );
  });
});
