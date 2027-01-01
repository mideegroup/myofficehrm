// @vitest-environment jsdom

import type { LookupDataValue } from "@myofficehrm/contracts";
import {
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ShellSessionProvider } from "../../../hooks/use-shell";
import type { ShellSession } from "../../../hooks/use-shell-session";
import {
  ApiError,
  ConcurrentModificationApiError,
} from "../../../services/api";
import { lookupDataApi } from "../../../services/lookup-data";
import "../../../testing/dom-polyfills";
import { ValueEditorSheet } from "./value-editor-sheet";

const createValue = vi.spyOn(lookupDataApi, "createValue");
const transitionValue = vi.spyOn(lookupDataApi, "transitionValue");
const getValue = vi.spyOn(lookupDataApi, "value");
const patchValue = vi.spyOn(lookupDataApi, "patchValue");

const valueDto = (
  overrides: Partial<LookupDataValue> = {},
): LookupDataValue => ({
  id: "22222222-2222-4222-8222-222222222222",
  listId: "11111111-1111-4111-8111-111111111111",
  label: "Full-time",
  position: 2,
  active: true,
  state: "active",
  isSeeded: false,
  rowversion: 3,
  createdAt: "2026-03-01T00:00:00.000Z",
  createdBy: null,
  updatedAt: "2026-03-01T00:00:00.000Z",
  updatedBy: null,
  deletedAt: null,
  ...overrides,
});

const session = (
  permissions = [
    "lookup-data:read",
    "lookup-data:write",
    "lookup-data:restore",
  ],
) =>
  ({
    me: null,
    nav: {
      permissions: new Set(permissions),
      features: {},
      modules: {},
    },
  }) as unknown as ShellSession;

function open(
  onSaved = vi.fn(),
  onClose = vi.fn(),
  permissions?: string[],
  onRecovered = vi.fn(),
) {
  render(
    <ShellSessionProvider session={session(permissions)}>
      <ValueEditorSheet
        listId="11111111-1111-4111-8111-111111111111"
        valueId={null}
        nextPosition={3}
        onClose={onClose}
        onSaved={onSaved}
        onRecovered={onRecovered}
      />
    </ShellSessionProvider>,
  );
  return { user: userEvent.setup(), onSaved, onClose, onRecovered };
}

function openEdit(onSaved = vi.fn(), onClose = vi.fn(), onRecovered = vi.fn()) {
  render(
    <ShellSessionProvider session={session()}>
      <ValueEditorSheet
        listId="11111111-1111-4111-8111-111111111111"
        valueId="22222222-2222-4222-8222-222222222222"
        nextPosition={3}
        onClose={onClose}
        onSaved={onSaved}
        onRecovered={onRecovered}
      />
    </ShellSessionProvider>,
  );
  return { user: userEvent.setup(), onSaved, onClose, onRecovered };
}

beforeEach(() => {
  createValue.mockReset();
  transitionValue.mockReset();
  getValue.mockReset();
  patchValue.mockReset();
});
afterEach(cleanup);

describe("lookup value duplicate-label recovery", () => {
  it("offers explicit restore of the archived holder instead of implicitly creating or restoring", async () => {
    const holder = {
      id: "22222222-2222-4222-8222-222222222222",
      state: "archived" as const,
      label: "Full-time",
      rowversion: 7,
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
      valueDto({
        id: holder.id,
        label: holder.label,
        state: "active",
        rowversion: holder.rowversion + 1,
      }),
    );
    const { user, onSaved, onRecovered } = open();

    await user.type(screen.getByLabelText(/Label/), "Full time");
    await user.clear(screen.getByLabelText(/Position/));
    await user.type(screen.getByLabelText(/Position/), "3");
    await user.click(screen.getByRole("button", { name: "Create value" }));

    expect(createValue).toHaveBeenCalledWith(
      "11111111-1111-4111-8111-111111111111",
      { label: "Full time", position: 3, active: true },
      expect.any(String),
    );
    expect(transitionValue).not.toHaveBeenCalled();
    expect(
      await screen.findByText("That label is already in use"),
    ).toBeTruthy();

    await user.click(
      screen.getByRole("button", { name: "Restore existing value" }),
    );
    await waitFor(() => expect(onRecovered).toHaveBeenCalled());
    expect(onSaved).not.toHaveBeenCalled();
    expect(transitionValue).toHaveBeenCalledWith(holder.id, "restore", 7);
    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: "Restore existing value" }),
      ).toBeNull(),
    );
    expect(screen.getByLabelText<HTMLInputElement>(/Label/).value).toBe(
      "Full time",
    );
    expect(screen.getByRole("button", { name: "Create value" })).toBeTruthy();
  });

  it("offers explicit activation of an inactive holder without implicit mutation", async () => {
    const holder = {
      id: "22222222-2222-4222-8222-222222222222",
      state: "inactive" as const,
      label: "Part-time",
      rowversion: 4,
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
      valueDto({
        id: holder.id,
        label: holder.label,
        state: "active",
        rowversion: holder.rowversion + 1,
      }),
    );
    const { user, onSaved, onRecovered } = open();

    await user.type(screen.getByLabelText(/Label/), "Part time");
    await user.click(screen.getByRole("button", { name: "Create value" }));
    expect(createValue).toHaveBeenCalledWith(
      "11111111-1111-4111-8111-111111111111",
      { label: "Part time", active: true },
      expect.any(String),
    );
    expect(transitionValue).not.toHaveBeenCalled();
    await user.click(
      await screen.findByRole("button", { name: "Activate existing value" }),
    );
    await waitFor(() => expect(onRecovered).toHaveBeenCalled());
    expect(onSaved).not.toHaveBeenCalled();
    expect(transitionValue).toHaveBeenCalledWith(holder.id, "activate", 4);
    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: "Activate existing value" }),
      ).toBeNull(),
    );
    expect(screen.getByLabelText<HTMLInputElement>(/Label/).value).toBe(
      "Part time",
    );
  });

  it("keeps an in-flight edit open after explicitly activating its duplicate holder", async () => {
    const holder = {
      id: "33333333-3333-4333-8333-333333333333",
      state: "inactive" as const,
      label: "Recovered draft",
      rowversion: 9,
    };
    getValue.mockResolvedValue(valueDto());
    patchValue.mockRejectedValue(
      new ApiError({
        code: "LOOKUP_DATA_VALUE_LABEL_IN_USE",
        message: "A value with this label already exists in the list",
        status: 409,
        details: { existingValue: holder },
      }),
    );
    transitionValue.mockResolvedValue(
      valueDto({
        id: holder.id,
        label: holder.label,
        state: "active",
        rowversion: holder.rowversion + 1,
      }),
    );
    const { user, onSaved, onRecovered } = openEdit();

    const label = await screen.findByLabelText(/^Label/);
    await user.clear(label);
    await user.type(label, "Recovered draft");
    const position = screen.getByLabelText(/^Position/);
    await user.clear(position);
    await user.type(position, "5");
    await user.click(screen.getByRole("button", { name: "Save value" }));
    await user.click(
      await screen.findByRole("button", { name: "Activate existing value" }),
    );

    await waitFor(() => expect(onRecovered).toHaveBeenCalled());
    expect(onSaved).not.toHaveBeenCalled();
    expect(transitionValue).toHaveBeenCalledWith(holder.id, "activate", 9);
    expect(screen.getByLabelText<HTMLInputElement>(/^Label/).value).toBe(
      "Recovered draft",
    );
    expect(screen.getByLabelText<HTMLInputElement>(/^Position/).value).toBe(
      "5",
    );
    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: "Activate existing value" }),
      ).toBeNull(),
    );
    expect(screen.getByText(/'Recovered draft' is Active/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Save value" })).toBeTruthy();
  });

  it("withholds duplicate-holder lifecycle affordances without the matching permission", async () => {
    createValue.mockRejectedValue(
      new ApiError({
        code: "LOOKUP_DATA_VALUE_LABEL_IN_USE",
        message: "A value with this label already exists in the list",
        status: 409,
        details: {
          existingValue: {
            id: "22222222-2222-4222-8222-222222222222",
            state: "archived",
            label: "Full-time",
            rowversion: 7,
          },
        },
      }),
    );
    const { user } = open(vi.fn(), vi.fn(), [
      "lookup-data:read",
      "lookup-data:write",
    ]);

    await user.type(screen.getByLabelText(/Label/), "Full time");
    await user.click(screen.getByRole("button", { name: "Create value" }));
    expect(
      await screen.findByText("That label is already in use"),
    ).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Restore existing value" }),
    ).toBeNull();
    expect(transitionValue).not.toHaveBeenCalled();
  });

  it("pins one idempotency key across an ambiguous create retry", async () => {
    createValue
      .mockRejectedValueOnce(
        new ApiError({
          code: "NETWORK_ERROR",
          message: "The api is unreachable — check the connection",
          status: 0,
        }),
      )
      .mockResolvedValueOnce({} as never);
    const { user, onSaved } = open();

    await user.type(screen.getByLabelText(/Label/), "Casual");
    await user.click(screen.getByRole("button", { name: "Create value" }));
    expect(
      await screen.findByText("The change could not be saved"),
    ).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Create value" }));

    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
    expect(createValue).toHaveBeenCalledTimes(2);
    expect(createValue.mock.calls[0]?.[2]).toEqual(expect.any(String));
    expect(createValue.mock.calls[1]?.[2]).toBe(createValue.mock.calls[0]?.[2]);
  });

  it("still surfaces the duplicate failure when holder details are withheld", async () => {
    createValue.mockRejectedValue(
      new ApiError({
        code: "LOOKUP_DATA_VALUE_LABEL_IN_USE",
        message: "A value with this label already exists in the list",
        status: 409,
        details: {},
      }),
    );
    const { user } = open();

    await user.type(screen.getByLabelText(/Label/), "Full time");
    await user.click(screen.getByRole("button", { name: "Create value" }));
    expect(
      await screen.findByText("The change could not be saved"),
    ).toBeTruthy();
    expect(
      screen.getByText("That label is already in use in this list."),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: /existing value/ })).toBeNull();
  });

  it("asks before closing a dirty create sheet and closes after explicit discard", async () => {
    const close = vi.fn();
    const { user } = open(vi.fn(), close);
    await user.type(screen.getByLabelText(/Label/), "Casual");

    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(close).not.toHaveBeenCalled();
    expect(await screen.findByText("You have unsaved changes")).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Keep editing" }));
    expect(screen.getByLabelText(/Label/)).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    await user.click(await screen.findByRole("button", { name: "Discard" }));
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("merges a value-edit conflict and retries with the fresh rowversion", async () => {
    const current = valueDto({
      label: "Their label",
      position: 5,
      rowversion: 7,
    });
    getValue.mockResolvedValue(valueDto());
    patchValue
      .mockRejectedValueOnce(
        new ConcurrentModificationApiError({
          code: "LOOKUP_DATA_VALUE_CONCURRENT_MODIFICATION",
          message: "modified",
          status: 409,
          current,
        }),
      )
      .mockResolvedValueOnce(
        valueDto({ label: "My label", position: 5, rowversion: 8 }),
      );
    const { user, onSaved } = openEdit();
    const label = await screen.findByLabelText(/^Label/);
    await user.clear(label);
    await user.type(label, "My label");

    await user.click(screen.getByRole("button", { name: "Save value" }));
    const dialog = await screen.findByRole("dialog", {
      name: "This record changed while you were editing",
    });
    expect(
      within(dialog).getByRole("radiogroup", { name: "Label" }),
    ).toBeTruthy();
    expect(screen.getByLabelText<HTMLInputElement>(/^Position/).value).toBe(
      "5",
    );

    await user.click(
      screen.getByRole("button", { name: "Keep mine and save" }),
    );
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(patchValue).toHaveBeenNthCalledWith(
      1,
      current.id,
      expect.objectContaining({ expectedRowversion: 3, label: "My label" }),
    );
    expect(patchValue).toHaveBeenNthCalledWith(
      2,
      current.id,
      expect.objectContaining({ expectedRowversion: 7, label: "My label" }),
    );
  });
});
