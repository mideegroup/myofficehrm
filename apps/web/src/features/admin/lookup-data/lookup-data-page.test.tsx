// @vitest-environment jsdom

import type { LookupDataList } from "@myofficehrm/contracts";
import {
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ShellSessionProvider } from "../../../hooks/use-shell";
import type { ShellSession } from "../../../hooks/use-shell-session";
import { lookupDataApi } from "../../../services/lookup-data";
import "../../../testing/dom-polyfills";
import { LookupDataPage } from "./lookup-data-page";

const NOW = "2026-03-05T10:00:00.000Z";

function list(overrides: Partial<LookupDataList> = {}): LookupDataList {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    code: "SYS_GENDER",
    name: "Gender",
    description: "Gender values",
    module: "hr",
    childCode: null,
    isBuiltin: true,
    active: true,
    state: "active",
    rowversion: 1,
    createdBy: null,
    createdAt: NOW,
    updatedBy: null,
    updatedAt: NOW,
    deletedAt: null,
    ...overrides,
  };
}

const lists = vi.spyOn(lookupDataApi, "lists");
const modules = vi.spyOn(lookupDataApi, "modules");

function open(permissions = ["lookup-data:read", "lookup-data:write"]) {
  const session = {
    me: null,
    nav: { permissions: new Set(permissions), features: {}, modules: {} },
  } as unknown as ShellSession;
  render(
    <ShellSessionProvider session={session}>
      <MemoryRouter initialEntries={["/admin/lookup-data"]}>
        <Routes>
          <Route path="/admin/lookup-data" element={<LookupDataPage />} />
          <Route
            path="/admin/lookup-data/:listId"
            element={<div>lookup detail route</div>}
          />
        </Routes>
      </MemoryRouter>
    </ShellSessionProvider>,
  );
  return userEvent.setup();
}

beforeEach(() => {
  lists.mockReset().mockResolvedValue({
    items: [list()],
    nextCursor: null,
  });
  modules.mockReset().mockResolvedValue({ items: [] });
});
afterEach(cleanup);

describe("Lookup Data list administration", () => {
  it("lists rows with lifecycle/provenance state and opens the detail route", async () => {
    const user = open();
    const row = (await screen.findByText("Gender")).closest("tr")!;
    expect(within(row).getByText("SYS_GENDER")).toBeTruthy();
    expect(within(row).getByText("Active")).toBeTruthy();
    expect(within(row).getByText("Built-in")).toBeTruthy();
    await user.click(row);
    expect(await screen.findByText("lookup detail route")).toBeTruthy();
  });

  it("searches on the server and hides create without write permission", async () => {
    const user = open(["lookup-data:read"]);
    await screen.findByText("Gender");
    expect(screen.queryByRole("button", { name: "New list" })).toBeNull();
    const search = screen.getByLabelText("Search lookup lists");
    expect(search.hasAttribute("maxlength")).toBe(false);
    await user.type(search, "gender");
    await waitFor(() =>
      expect(lists).toHaveBeenLastCalledWith(
        expect.objectContaining({ search: "gender" }),
      ),
    );
  });

  it("applies state/module filters explicitly and reset returns to All", async () => {
    const user = open();
    await screen.findByText("Gender");
    await user.click(screen.getByRole("combobox", { name: /State/i }));
    await user.click(await screen.findByRole("option", { name: "Archived" }));
    await user.click(screen.getByRole("combobox", { name: /Module/i }));
    await user.click(await screen.findByRole("option", { name: "HR" }));
    await user.click(screen.getByRole("button", { name: "Apply filters" }));
    await waitFor(() =>
      expect(lists).toHaveBeenLastCalledWith(
        expect.objectContaining({ state: "archived", module: "hr" }),
      ),
    );
    await user.click(screen.getByRole("button", { name: "Reset" }));
    await waitFor(() =>
      expect(lists).toHaveBeenLastCalledWith(
        expect.objectContaining({ state: undefined, module: undefined }),
      ),
    );
  });

  it("offers tenant module classifications from the vocabulary endpoint, not just built-ins", async () => {
    modules.mockResolvedValue({ items: ["facilities", "operations"] });
    const user = open();
    await screen.findByText("Gender");
    expect(modules).toHaveBeenCalled();

    await user.click(screen.getByRole("combobox", { name: /Module/i }));
    await user.click(await screen.findByRole("option", { name: "facilities" }));
    await user.click(screen.getByRole("button", { name: "Apply filters" }));
    await waitFor(() =>
      expect(lists).toHaveBeenLastCalledWith(
        expect.objectContaining({ module: "facilities" }),
      ),
    );

    await user.click(screen.getByRole("combobox", { name: /Module/i }));
    expect(
      await screen.findByRole("option", { name: "operations" }),
    ).toBeTruthy();
  });

  it("renders the create-list Active switch on and disabled", async () => {
    const user = open();
    await screen.findByText("Gender");
    await user.click(screen.getByRole("button", { name: "New list" }));

    const toggle = await screen.findByRole("switch", { name: "Active" });
    expect((toggle as HTMLButtonElement).disabled).toBe(true);
    expect(toggle.getAttribute("aria-checked")).toBe("true");
  });

  it("asks before closing a dirty create-list sheet", async () => {
    const user = open();
    await screen.findByText("Gender");
    await user.click(screen.getByRole("button", { name: "New list" }));
    await user.type(await screen.findByLabelText(/^Name/), "Employment basis");

    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(await screen.findByText("You have unsaved changes")).toBeTruthy();
    expect(screen.getByLabelText(/^Name/)).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Discard" }));
    await waitFor(() => expect(screen.queryByLabelText(/^Name/)).toBeNull());
  });
});
