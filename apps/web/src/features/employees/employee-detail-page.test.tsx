// @vitest-environment jsdom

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

import { ShellSessionProvider } from "../../hooks/use-shell";
import type { ShellSession } from "../../hooks/use-shell-session";
import { ApiError, ConcurrentModificationApiError } from "../../services/api";
import {
  employeesApi,
  type AddressDto,
  type EmployeeDetail,
  type EmploymentDto,
} from "../../services/employees";
import { recordLocksApi } from "../../services/record-locks";
import { studioApi } from "../../services/studio";
import "../../testing/dom-polyfills";
import type { FormDescriptor } from "../../types/studio";
import { EmployeeDetailPage } from "./employee-detail-page";

/** The employee page over the platform editor (`02` §10.1): read-only
 *  until Edit takes the lock, then one save for the employee and its
 *  addresses, merged by form field. */

const builtin = (key: string, bindingRef: string, label: string) => ({
  key,
  label,
  position: 1,
  type: "text",
  bindingKind: "builtin",
  bindingRef,
  required: false,
  readOnly: false,
  writable: true,
});
const custom = (key: string, label: string, extra: object = {}) => ({
  ...builtin(`f-${key}`, key, label),
  bindingKind: "custom",
  valueKey: key,
  ...extra,
});
const section = (key: string, title: string, fields: object[]) => ({
  key,
  title,
  position: 1,
  collapsible: false,
  fields,
});

const DESCRIPTOR = {
  kind: "form",
  target: "employee",
  surfaceAxis: "admin",
  source: "builtin",
  schemaVersion: 1,
  sections: [
    section("profile", "Profile", [
      builtin("first-name", "firstName", "First name"),
      builtin("job-title", "jobTitle", "Job title"),
      custom("tshirt", "T-shirt size", {
        type: "select",
        options: [
          { key: "s", label: "Small" },
          { key: "l", label: "Large" },
          { key: "xl", label: "Extra large" },
        ],
      }),
      custom("badge", "Badge name"),
    ]),
    section("home", "Home address", [
      builtin("home-line1", "addressLine1", "Home line 1"),
      builtin("home-city", "addressCity", "Home city"),
    ]),
    section("mailing", "Mailing address", [
      builtin("mailing-line1", "mailingLine1", "Mailing line 1"),
      builtin("mailing-city", "mailingCity", "Mailing city"),
    ]),
  ],
} as unknown as FormDescriptor;

const HOME: AddressDto = {
  id: "a-1",
  type: "home",
  line1: "1 Lake Road",
  line2: null,
  city: "Colombo",
  state: "LK-11",
  postalCode: "00100",
  country: "LK",
};

const LOADED = {
  id: "e-1",
  employeeNumber: "E-1",
  status: "active",
  userId: null,
  firstName: "Asha",
  middleName: null,
  lastName: "Fernando",
  preferredName: null,
  customFields: { tshirt: "s", badge: "Asha F" },
  addresses: { home: HOME, mailing: null },
  rowversion: 3,
  updatedBy: null,
} as unknown as EmployeeDetail;

const THEIRS: EmployeeDetail = {
  ...LOADED,
  rowversion: 7,
  updatedBy: { id: "u-2", name: "Dana" },
};

const conflict = (current: EmployeeDetail) =>
  new ConcurrentModificationApiError({
    code: "EMPLOYEE_CONCURRENT_MODIFICATION",
    message: "modified",
    status: 409,
    current,
  });

const RECORD = { recordType: "hrm.employee", recordId: "e-1" };
const LOCK = {
  id: "lock-1",
  ...RECORD,
  holder: { id: "u-2", name: "Dana" },
  lockedAt: "2026-03-04T09:30:00.000Z",
};

const patch = vi.spyOn(employeesApi, "patch");
const take = vi.spyOn(recordLocksApi, "take");
const release = vi.spyOn(recordLocksApi, "release");

beforeEach(() => {
  vi.spyOn(studioApi, "resolveForm").mockResolvedValue(DESCRIPTOR as never);
  vi.spyOn(employeesApi, "get").mockResolvedValue(LOADED);
  vi.spyOn(employeesApi, "listEmployments").mockResolvedValue({
    items: [
      { id: "em-1", endDate: null, jobTitle: "Analyst" },
    ] as never as EmploymentDto[],
  });
  patch.mockReset();
  take.mockReset().mockResolvedValue(LOCK);
  release.mockReset().mockResolvedValue(undefined);
});
afterEach(cleanup);

async function openPage(permissions = ["employee:read", "employee:write"]) {
  const user = userEvent.setup();
  const session = {
    me: null,
    nav: { permissions: new Set(permissions), features: {}, modules: {} },
  } as unknown as ShellSession;
  const view = render(
    <ShellSessionProvider session={session}>
      <MemoryRouter initialEntries={["/employees/e-1"]}>
        <Routes>
          <Route path="/employees/:id" element={<EmployeeDetailPage />} />
        </Routes>
      </MemoryRouter>
    </ShellSessionProvider>,
  );
  await screen.findByLabelText("First name");
  return {
    type: async (label: string, value: string) => {
      await user.clear(screen.getByLabelText(label));
      await user.type(screen.getByLabelText(label), value);
    },
    select: (label: string, value: string) =>
      user.selectOptions(screen.getByLabelText(label), value),
    press: (name: string) => user.click(screen.getByRole("button", { name })),
    user,
    view,
  };
}
/** Opens the page and presses Edit. */
async function editPage() {
  const page = await openPage();
  await page.press("Edit");
  await screen.findByRole("button", { name: "Cancel" });
  return page;
}
/** Disabled itself or by the form around it. */
const readOnly = (label: string) =>
  screen.getByLabelText(label).matches(":disabled");
const value = (label: string) =>
  screen.getByLabelText<HTMLInputElement>(label).value;
const dialog = () =>
  screen.findByRole("dialog", {
    name: "This record changed while you were editing",
  });

describe("employee page", () => {
  it("saves the employee and both addresses in one PATCH, sparse, with the loaded version", async () => {
    patch.mockResolvedValue({ ...LOADED, firstName: "Ash", rowversion: 4 });
    const page = await editPage();
    await page.type("First name", "Ash");
    await page.type("Badge name", "Ash");
    await page.type("Home city", "Kandy");
    await page.type("Mailing line 1", "PO Box 7");
    await page.press("Save");

    expect(await screen.findByText("Employee saved.")).toBeTruthy();
    expect(patch).toHaveBeenCalledTimes(1);
    expect(patch).toHaveBeenCalledWith("e-1", {
      expectedRowversion: 3,
      firstName: "Ash",
      customFields: { badge: "Ash" },
      addresses: { home: { city: "Kandy" }, mailing: { line1: "PO Box 7" } },
    });
  });

  it("two users changing different custom fields and address lines get no field conflict", async () => {
    patch
      .mockRejectedValueOnce(
        conflict({
          ...THEIRS,
          customFields: { tshirt: "l", badge: "Asha F" },
          addresses: { home: { ...HOME, line1: "2 Hill Road" }, mailing: null },
        }),
      )
      .mockResolvedValueOnce({ ...THEIRS, rowversion: 8 });
    const page = await editPage();
    await page.type("Badge name", "Ash");
    await page.type("Home city", "Kandy");
    await page.press("Save");

    const open = await dialog();
    expect(within(open).queryByRole("radiogroup")).toBeNull();
    /* The form already shows the merge — and the employment value that is
     * not part of `current`. */
    expect(value("T-shirt size")).toBe("l");
    expect(value("Home line 1")).toBe("2 Hill Road");
    expect(value("Badge name")).toBe("Ash");
    expect(value("Job title")).toBe("Analyst");

    await page.press("Keep mine and save");
    expect(await screen.findByText("Employee saved.")).toBeTruthy();
    expect(patch).toHaveBeenLastCalledWith("e-1", {
      expectedRowversion: 7,
      customFields: { badge: "Ash" },
      addresses: { home: { city: "Kandy" } },
    });
  });

  it("asks about the same field, with its label and option names, and applies the choice to the form", async () => {
    patch.mockRejectedValueOnce(
      conflict({ ...THEIRS, customFields: { tshirt: "l", badge: "Asha F" } }),
    );
    const page = await editPage();
    await page.select("T-shirt size", "xl");
    await page.type("Badge name", "Ash");
    await page.press("Save");

    const choice = within(await dialog()).getByRole("radiogroup", {
      name: "T-shirt size",
    });
    expect(within(choice).getByText("Extra large")).toBeTruthy();
    await page.user.click(within(choice).getByLabelText(/Large$/));
    await page.user.keyboard("{Escape}");

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(value("Badge name")).toBe("Ash");
  });

  it("maps address errors to their fields, keeps every edit, and retries them all", async () => {
    patch
      .mockRejectedValueOnce(
        new ApiError({
          code: "VALIDATION_FAILED",
          message: "Request validation failed",
          status: 422,
          details: [
            { path: "addresses.home.city", message: "city is required" },
            { path: "addresses.mailing.line1", message: "line1 is required" },
          ],
        }),
      )
      .mockResolvedValueOnce({ ...LOADED, rowversion: 4 });
    const page = await editPage();
    await page.type("First name", "Ash");
    await page.type("Mailing city", "Galle");
    await page.press("Save");

    const message = await screen.findByText("line1 is required");
    expect(message.closest("[data-studio-field]")?.textContent).toContain(
      "Mailing line 1",
    );
    expect(
      screen.getByText("city is required").closest("[data-studio-field]")
        ?.textContent,
    ).toContain("Home city");
    expect(value("First name")).toBe("Ash");
    expect(screen.queryByText("Employee saved.")).toBeNull();

    await page.type("Mailing line 1", "PO Box 7");
    await page.press("Save");
    await screen.findByText("Employee saved.");
    expect(patch).toHaveBeenLastCalledWith("e-1", {
      expectedRowversion: 3,
      firstName: "Ash",
      addresses: { mailing: { line1: "PO Box 7", city: "Galle" } },
    });
  });

  it("opens read-only; Edit takes the lock and shows the latest version; saving releases it", async () => {
    const page = await openPage();
    expect(readOnly("First name")).toBe(true);
    expect(take).not.toHaveBeenCalled();

    vi.mocked(employeesApi.get).mockResolvedValue({
      ...THEIRS,
      firstName: "Aisha",
    });
    await page.press("Edit");
    await screen.findByRole("button", { name: "Cancel" });
    expect(take).toHaveBeenCalledWith(RECORD);
    expect(readOnly("First name")).toBe(false);
    expect(value("First name")).toBe("Aisha");

    patch.mockResolvedValue({ ...THEIRS, firstName: "Ash", rowversion: 8 });
    await page.type("First name", "Ash");
    await page.press("Save");
    expect(await screen.findByText("Employee saved.")).toBeTruthy();
    expect(patch).toHaveBeenCalledWith("e-1", {
      expectedRowversion: 7,
      firstName: "Ash",
    });
    expect(release).toHaveBeenCalledTimes(1);
    expect(readOnly("First name")).toBe(true);
    expect(value("First name")).toBe("Ash");
  });

  it("Cancel drops typed edits and a failed save's errors, and releases the lock", async () => {
    patch.mockRejectedValueOnce(
      new ApiError({
        code: "VALIDATION_FAILED",
        message: "Request validation failed",
        status: 422,
        details: [{ path: "addresses.home.city", message: "city is required" }],
      }),
    );
    const page = await editPage();
    await page.type("First name", "Ash");
    await page.press("Cancel");
    expect(value("First name")).toBe("Asha");
    expect(readOnly("First name")).toBe(true);
    expect(release).toHaveBeenCalledTimes(1);
    expect(patch).not.toHaveBeenCalled();

    await page.press("Edit");
    await screen.findByRole("button", { name: "Cancel" });
    await page.type("Badge name", "Ash");
    await page.press("Save");
    await screen.findByText("city is required");
    expect(release).toHaveBeenCalledTimes(1);
    await page.press("Cancel");
    expect(screen.queryByText("city is required")).toBeNull();
    expect(value("Badge name")).toBe("Asha F");
    expect(release).toHaveBeenCalledTimes(2);
  });

  it("stays read-only and names the holder when someone else is editing", async () => {
    take.mockRejectedValue(
      new ApiError({
        code: "RECORD_LOCKED",
        message: "Another user is editing this record",
        status: 409,
        details: { lock: LOCK },
      }),
    );
    const page = await openPage();
    await page.press("Edit");
    const open = await screen.findByRole("dialog", {
      name: "Someone else is editing this record",
    });
    expect(open.textContent).toContain("Dana started editing it");
    expect(readOnly("First name")).toBe(true);
    expect(screen.queryByText(/could not be saved/i)).toBeNull();
  });

  it("releases the lock when the user leaves the page", async () => {
    const page = await editPage();
    page.view.unmount();
    expect(release).toHaveBeenCalledWith(RECORD);
  });

  it("offers no Edit to a user who cannot write employees", async () => {
    await openPage(["employee:read"]);
    expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
    expect(readOnly("First name")).toBe(true);
  });

  it("shows a failure that names no field", async () => {
    patch.mockRejectedValueOnce(
      new ApiError({
        code: "EMPLOYEE_INVALID_TRANSITION",
        message: "Employee cannot update while purged",
        status: 409,
      }),
    );
    const page = await editPage();
    await page.type("First name", "Ash");
    await page.press("Save");
    expect(
      await screen.findByText("Employee cannot update while purged"),
    ).toBeTruthy();
  });

  it("loads without the addresses a reader may not see", async () => {
    const withoutAddresses = { ...LOADED };
    delete withoutAddresses.addresses;
    vi.mocked(employeesApi.get).mockResolvedValue(withoutAddresses);
    await openPage();
    expect(value("Home city")).toBe("");
  });
});
