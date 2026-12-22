// @vitest-environment jsdom

import type { RowversionedView } from "@myofficehrm/contracts";
import {
  Input,
  RecordSheet,
  useRecordSheetController,
  wrapRecordSheetSave,
  type RecordSheetEditorArgs,
  type RecordSheetSaveError,
  type RecordSheetSection,
  type RecordSheetValues,
} from "@myofficehrm/ui";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  ApiError,
  ConcurrentModificationApiError,
  isConcurrentModificationApiError,
} from "../services/api";
import { useConcurrentRecord } from "./use-concurrent-record";

afterEach(() => {
  cleanup();
});

/* Radix dialog/floating implementations expect browser APIs jsdom does not
 * implement. These are test-only no-op polyfills, matching the package UI
 * lane's browser surface rather than emulating layout. */
class ResizeObserverMock {
  observe() {
    return undefined;
  }
  unobserve() {
    return undefined;
  }
  disconnect() {
    return undefined;
  }
}

if (window.ResizeObserver === undefined) {
  Object.defineProperty(window, "ResizeObserver", {
    configurable: true,
    writable: true,
    value: ResizeObserverMock,
  });
}

if (window.matchMedia === undefined) {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value: (query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: () => undefined,
      removeListener: () => undefined,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      dispatchEvent: () => false,
    }),
  });
}

if (Element.prototype.scrollIntoView === undefined) {
  Object.defineProperty(Element.prototype, "scrollIntoView", {
    configurable: true,
    writable: true,
    value: () => undefined,
  });
}

if (Element.prototype.hasPointerCapture === undefined) {
  Object.defineProperty(Element.prototype, "hasPointerCapture", {
    configurable: true,
    writable: true,
    value: () => false,
  });
}

if (Element.prototype.setPointerCapture === undefined) {
  Object.defineProperty(Element.prototype, "setPointerCapture", {
    configurable: true,
    writable: true,
    value: () => undefined,
  });
}

if (Element.prototype.releasePointerCapture === undefined) {
  Object.defineProperty(Element.prototype, "releasePointerCapture", {
    configurable: true,
    writable: true,
    value: () => undefined,
  });
}

interface EmployeeRecord extends RowversionedView {
  id: string;
  rowversion: number;
  name: string;
  email: string;
  jobTitle: string;
}

interface EmployeeApi {
  load: () => Promise<EmployeeRecord>;
  update: (
    draft: EmployeeRecord,
    expectedRowversion: number,
  ) => Promise<EmployeeRecord>;
}

const INITIAL: EmployeeRecord = {
  id: "e-1042",
  rowversion: 3,
  name: "Aanya Rao",
  email: "aanya.rao@northstar.example",
  jobTitle: "People Partner",
  updatedBy: null,
};

const UNEXPECTED_SAVE_ERROR: RecordSheetSaveError = {
  title: "The employee could not be saved",
  description: "Try again in a moment.",
};

const LABELS = {
  close: "Close employee profile",
  edit: "Edit",
  cancel: "Cancel",
  save: "Save changes",
  saving: "Saving…",
};

function projectEditable(record: EmployeeRecord): RecordSheetValues {
  return {
    name: record.name,
    email: record.email,
  };
}

function mergeEditable(
  record: EmployeeRecord,
  values: RecordSheetValues,
): EmployeeRecord {
  return {
    ...record,
    name: values["name"] ?? record.name,
    email: values["email"] ?? record.email,
  };
}

function conflict409(
  current: EmployeeRecord,
): ConcurrentModificationApiError<EmployeeRecord> {
  return new ConcurrentModificationApiError({
    code: "EMPLOYEE_CONCURRENT_MODIFICATION",
    message: "The employee changed underneath the edit.",
    status: 409,
    requestId: "req-conflict",
    current,
  });
}

function unexpectedApiError(): ApiError {
  return new ApiError({
    code: "VALIDATION_FAILED",
    message: "Validation failed.",
    status: 422,
    requestId: "req-error",
  });
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function textEditor(args: RecordSheetEditorArgs) {
  return (
    <Input
      id={args.id}
      value={args.value}
      disabled={args.disabled}
      onChange={(event) => args.onChange(event.target.value)}
    />
  );
}

function compositionError(error: unknown) {
  if (isConcurrentModificationApiError(error) && error.current !== undefined) {
    return { status: "conflict" as const };
  }
  return { status: "error" as const, error: UNEXPECTED_SAVE_ERROR };
}

/** The proof-only composition host. It owns no record copy: the hook owns the
 * rowversioned record and its baseline rebase, the sheet owns interaction
 * state, and the editable string projection is derived on every render. The
 * adapter surface is exactly the documented projection/merge mapping plus the
 * package-owned persistence tracker around the hook's save seam; no parallel
 * baseline state or production apps/web change exists here. */
function ConcurrentRecordSheetHarness({ api }: { api: EmployeeApi }) {
  const sheetController = useRecordSheetController();
  const trackedSave = wrapRecordSheetSave(sheetController, {
    save: api.update,
    projectSaved: projectEditable,
    classifyError: compositionError,
  });
  const record = useConcurrentRecord<EmployeeRecord>({
    load: () => api.load(),
    save: trackedSave,
  });
  const [open, setOpen] = useState(true);

  if (record.baseline === undefined || record.draft === undefined) {
    return <div>Loading employee…</div>;
  }

  const baseline = projectEditable(record.baseline);
  const draft = projectEditable(record.draft);
  const sections: readonly RecordSheetSection[] = [
    {
      key: "profile",
      label: "Profile",
      fields: [
        {
          key: "name",
          label: "Name",
          value: baseline["name"],
          editor: textEditor,
        },
        {
          key: "email",
          label: "Work email",
          value: baseline["email"],
          editor: textEditor,
        },
        {
          key: "jobTitle",
          label: "Job title",
          value: record.baseline.jobTitle,
        },
      ],
    },
  ];

  return (
    <>
      <RecordSheet
        open={open}
        onOpenChange={setOpen}
        controller={sheetController}
        recordKey={record.baseline.id}
        eyebrow="EMPLOYEE"
        description="Employee record composition fixture"
        identity={{
          leading: null,
          name: record.baseline.name,
          subtitle: "E-1042 · People Operations",
          status: "Active",
        }}
        canEdit
        baseline={baseline}
        draft={draft}
        persistenceOwnerRebasesBaseline
        onDraftChange={(next) => {
          record.setDraft((current) => mergeEditable(current, next));
        }}
        onSave={async (values) => {
          record.setDraft((current) => mergeEditable(current, values));
          const outcome = await record.save();
          if (outcome.status === "saved") {
            return {
              status: "saved",
              baseline: projectEditable(outcome.record),
            };
          }
          if (outcome.status === "conflict") return { status: "conflict" };
          return { status: "error", error: UNEXPECTED_SAVE_ERROR };
        }}
        successToast={{
          title: "Employee saved",
          description: "The employee profile is up to date.",
        }}
        unexpectedSaveError={UNEXPECTED_SAVE_ERROR}
        labels={LABELS}
        sections={sections}
      />
      {record.conflictDialog}
    </>
  );
}

function updateMock() {
  return vi.fn<
    (
      draft: EmployeeRecord,
      expectedRowversion: number,
    ) => Promise<EmployeeRecord>
  >();
}

function makeApi(
  updateImplementation?: (
    draft: EmployeeRecord,
    expectedRowversion: number,
  ) => Promise<EmployeeRecord>,
) {
  const update = updateMock();
  if (updateImplementation !== undefined) {
    update.mockImplementation(updateImplementation);
  }
  return {
    load: vi.fn(() => Promise.resolve(INITIAL)),
    update,
  };
}

async function renderLoadedHarness(api: EmployeeApi) {
  render(<ConcurrentRecordSheetHarness api={api} />);
  await screen.findByRole("dialog", { name: "EMPLOYEE" });
  await waitFor(() => {
    expect(api.load).toHaveBeenCalledTimes(1);
  });
}

async function enterEdit(nextName = "Nimmi Rao") {
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: LABELS.edit }));
  const input = screen.getByRole("textbox", { name: "Name" });
  await user.clear(input);
  await user.type(input, nextName);
  return { user, input: input as HTMLInputElement };
}

function conflictDialog() {
  return screen.queryByRole("dialog", {
    name: "This record changed while you were editing",
  });
}

function unsavedGuard() {
  return screen.queryByRole("dialog", { name: "You have unsaved changes" });
}

function expectTextPresent(text: string) {
  expect(screen.getAllByText(text).length).toBeGreaterThan(0);
}

describe("useConcurrentRecord + RecordSheet proof-only composition", () => {
  it("composes read, edit, dirty guard interaction and a clean saved settlement", async () => {
    const api = makeApi((draft, expectedRowversion) =>
      Promise.resolve({ ...draft, rowversion: expectedRowversion + 1 }),
    );
    await renderLoadedHarness(api);
    expectTextPresent("Aanya Rao");
    expectTextPresent("People Partner");

    const { user, input } = await enterEdit();
    expect(input.value).toBe("Nimmi Rao");

    await user.click(screen.getByRole("button", { name: LABELS.close }));
    expect(
      await screen.findByRole("dialog", { name: "You have unsaved changes" }),
    ).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Keep editing" }));
    await waitFor(() => {
      expect(unsavedGuard()).toBeNull();
    });
    expect(
      (screen.getByRole("textbox", { name: "Name" }) as HTMLInputElement).value,
    ).toBe("Nimmi Rao");

    await user.click(screen.getByRole("button", { name: LABELS.save }));

    await waitFor(() => {
      expect(api.update).toHaveBeenCalledTimes(1);
    });
    expect(api.update).toHaveBeenCalledWith(
      { ...INITIAL, name: "Nimmi Rao" },
      3,
    );
    await waitFor(() => {
      expect(screen.getByRole("button", { name: LABELS.edit })).toBeTruthy();
    });
    expect(screen.queryByRole("textbox", { name: "Name" })).toBeNull();
    expectTextPresent("Nimmi Rao");
    expect(conflictDialog()).toBeNull();
  });

  it("composes the error tri-state outcome without losing the draft", async () => {
    const failure = unexpectedApiError();
    const api = makeApi();
    api.update.mockRejectedValue(failure);
    await renderLoadedHarness(api);
    const { user } = await enterEdit();

    await user.click(screen.getByRole("button", { name: LABELS.save }));

    expect(
      await screen.findByText("The employee could not be saved"),
    ).toBeTruthy();
    const input = screen.getByRole("textbox", {
      name: "Name",
    }) as HTMLInputElement;
    expect(input.disabled).toBe(false);
    expect(input.value).toBe("Nimmi Rao");
    expect(api.update).toHaveBeenCalledTimes(1);
  });

  it("advances through a conflict and Cancel reverts to the server-advanced baseline", async () => {
    const current: EmployeeRecord = {
      ...INITIAL,
      rowversion: 7,
      name: "Server Name",
      updatedBy: { id: "u-2", name: "Dana" },
    };
    const api = makeApi();
    api.update.mockRejectedValueOnce(conflict409(current));
    await renderLoadedHarness(api);
    const { user } = await enterEdit("Mine Name");

    await user.click(screen.getByRole("button", { name: LABELS.save }));

    expect(
      await screen.findByRole("dialog", {
        name: "This record changed while you were editing",
      }),
    ).toBeTruthy();
    expect(
      screen.getByText("Dana saved changes after you opened it."),
    ).toBeTruthy();

    await user.keyboard("{Escape}");
    await waitFor(() => {
      expect(conflictDialog()).toBeNull();
    });
    expect(
      (screen.getByRole("textbox", { name: "Name" }) as HTMLInputElement).value,
    ).toBe("Mine Name");

    await user.click(screen.getByRole("button", { name: LABELS.cancel }));

    await waitFor(() => {
      expect(screen.queryByRole("textbox", { name: "Name" })).toBeNull();
    });
    expectTextPresent("Server Name");
    expect(screen.queryByText("Mine Name")).toBeNull();
    expect(screen.queryByText("Aanya Rao")).toBeNull();
  });

  it("tracks the real keep-mine retry, freezes sheet lanes before settlement and settles success", async () => {
    const current: EmployeeRecord = {
      ...INITIAL,
      rowversion: 7,
      name: "Server Name",
      updatedBy: { id: "u-2", name: "Dana" },
    };
    const retry = deferred<EmployeeRecord>();
    const api = makeApi();
    api.update
      .mockRejectedValueOnce(conflict409(current))
      .mockImplementationOnce(() => retry.promise);
    await renderLoadedHarness(api);
    const { user } = await enterEdit("Mine Name");
    await user.click(screen.getByRole("button", { name: LABELS.save }));
    expect(
      await screen.findByRole("dialog", {
        name: "This record changed while you were editing",
      }),
    ).toBeTruthy();

    await user.click(
      screen.getByRole("button", { name: "Keep mine and save" }),
    );

    await waitFor(() => {
      expect(api.update).toHaveBeenCalledTimes(2);
    });
    expect(api.update).toHaveBeenLastCalledWith(
      { ...current, name: "Mine Name" },
      7,
    );
    await waitFor(() => {
      expect(
        (screen.getByRole("textbox", { name: "Name" }) as HTMLInputElement)
          .disabled,
      ).toBe(true);
    });
    expect(
      (screen.getByRole("button", { name: LABELS.cancel }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    expect(
      (screen.getByRole("button", { name: LABELS.saving }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    expect(
      (screen.getByRole("button", { name: LABELS.close }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);

    await user.keyboard("{Escape}");
    expect(unsavedGuard()).toBeNull();

    const retryDraft = api.update.mock.calls[1]?.[0];
    expect(retryDraft).toBeDefined();
    retry.resolve({ ...(retryDraft as EmployeeRecord), rowversion: 8 });

    await waitFor(() => {
      expect(screen.getByRole("button", { name: LABELS.edit })).toBeTruthy();
    });
    expect(screen.queryByRole("textbox", { name: "Name" })).toBeNull();
    expectTextPresent("Mine Name");
    expect(conflictDialog()).toBeNull();
    expect(api.update).toHaveBeenCalledTimes(2);
  });

  it("settles a real keep-mine retry error in the sheet without freezing or losing the merged draft", async () => {
    const current: EmployeeRecord = {
      ...INITIAL,
      rowversion: 7,
      name: "Server Name",
    };
    const retry = deferred<EmployeeRecord>();
    const api = makeApi();
    api.update
      .mockRejectedValueOnce(conflict409(current))
      .mockImplementationOnce(() => retry.promise);
    await renderLoadedHarness(api);
    const { user } = await enterEdit("Mine Name");
    await user.click(screen.getByRole("button", { name: LABELS.save }));
    await screen.findByRole("dialog", {
      name: "This record changed while you were editing",
    });
    await user.click(
      screen.getByRole("button", { name: "Keep mine and save" }),
    );
    await waitFor(() => {
      expect(
        (screen.getByRole("textbox", { name: "Name" }) as HTMLInputElement)
          .disabled,
      ).toBe(true);
    });

    retry.reject(unexpectedApiError());

    expect(
      await screen.findByText("The employee could not be saved"),
    ).toBeTruthy();
    const input = screen.getByRole("textbox", {
      name: "Name",
    }) as HTMLInputElement;
    expect(input.disabled).toBe(false);
    expect(input.value).toBe("Mine Name");
    expect(conflictDialog()).toBeNull();
  });

  it("settles a second real keep-mine conflict against the newer baseline and reopens the shared modal", async () => {
    const first: EmployeeRecord = {
      ...INITIAL,
      rowversion: 7,
      name: "Server Name",
    };
    const second: EmployeeRecord = {
      ...first,
      rowversion: 9,
      email: "newer.server@northstar.example",
    };
    const retry = deferred<EmployeeRecord>();
    const api = makeApi();
    api.update
      .mockRejectedValueOnce(conflict409(first))
      .mockImplementationOnce(() => retry.promise);
    await renderLoadedHarness(api);
    const { user } = await enterEdit("Mine Name");
    await user.click(screen.getByRole("button", { name: LABELS.save }));
    await screen.findByRole("dialog", {
      name: "This record changed while you were editing",
    });
    await user.click(
      screen.getByRole("button", { name: "Keep mine and save" }),
    );
    await waitFor(() => {
      expect(api.update).toHaveBeenCalledTimes(2);
    });

    retry.reject(conflict409(second));

    expect(
      await screen.findByRole("dialog", {
        name: "This record changed while you were editing",
      }),
    ).toBeTruthy();
    expect(api.update).toHaveBeenLastCalledWith(
      { ...first, name: "Mine Name" },
      7,
    );
    await user.keyboard("{Escape}");
    await waitFor(() => {
      expect(conflictDialog()).toBeNull();
    });
    expect(
      (screen.getByRole("textbox", { name: "Work email" }) as HTMLInputElement)
        .value,
    ).toBe("newer.server@northstar.example");
    expect(
      (screen.getByRole("textbox", { name: "Name" }) as HTMLInputElement).value,
    ).toBe("Mine Name");
  });
});
