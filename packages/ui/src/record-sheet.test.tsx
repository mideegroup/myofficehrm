import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  Component,
  StrictMode,
  useEffect,
  useState,
  type ReactNode,
} from "react";
import { describe, expect, it, vi } from "vitest";
import { Input } from "./input";
import {
  RecordSheet,
  useRecordSheetController,
  wrapRecordSheetSave,
  type RecordSheetController,
  type RecordSheetEditorArgs,
  type RecordSheetSaveAttempt,
  type RecordSheetSaveResult,
  type RecordSheetSection,
  type RecordSheetValues,
} from "./record-sheet";
import { recordSheetSaveAttemptBrand } from "./record-sheet-state";

const INITIAL_VALUES: RecordSheetValues = {
  name: "Aanya Rao",
  email: "aanya.rao@northstar.example",
};

const LABELS = {
  close: "Close employee profile",
  edit: "Edit",
  cancel: "Cancel",
  save: "Save changes",
  saving: "Saving…",
};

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

interface StatefulRecordSheetProps {
  controller: RecordSheetController;
  recordKey?: string;
  useTabs?: boolean;
  onBaselineChange?: ((next: RecordSheetValues) => void) | undefined;
  onDraftChange?: ((next: RecordSheetValues) => void) | undefined;
  onOpenChange?: ((open: boolean) => void) | undefined;
  onSave?:
    ((draft: RecordSheetValues) => Promise<RecordSheetSaveResult>) | undefined;
}

function StatefulRecordSheet({
  controller,
  recordKey = "employee-1",
  useTabs = false,
  onBaselineChange,
  onDraftChange,
  onOpenChange,
  onSave,
}: StatefulRecordSheetProps) {
  const [open, setOpen] = useState(true);
  const [baseline, setBaseline] = useState<RecordSheetValues>(() => ({
    ...INITIAL_VALUES,
  }));
  const [draft, setDraft] = useState<RecordSheetValues>(() => ({
    ...INITIAL_VALUES,
  }));
  const sections: readonly RecordSheetSection[] = [
    {
      key: "profile",
      label: "Profile",
      fields: [
        {
          key: "name",
          label: "Name",
          value: baseline.name,
          editor: textEditor,
        },
        {
          key: "email",
          label: "Work email",
          value: baseline.email,
          editor: textEditor,
        },
      ],
    },
  ];
  const common = {
    open,
    onOpenChange: (nextOpen: boolean) => {
      onOpenChange?.(nextOpen);
      setOpen(nextOpen);
    },
    controller,
    recordKey,
    eyebrow: "EMPLOYEE",
    description: "Employee record fixture",
    identity: {
      leading: null,
      name: "Aanya Rao",
      subtitle: "E-1042 · People Operations",
      status: "Active",
    },
    canEdit: true,
    baseline,
    draft,
    onBaselineChange: (next: RecordSheetValues) => {
      onBaselineChange?.(next);
      setBaseline(next);
    },
    onDraftChange: (next: RecordSheetValues) => {
      onDraftChange?.(next);
      setDraft(next);
    },
    onSave: onSave ?? (() => Promise.resolve({ status: "conflict" as const })),
    successToast: {
      title: "Employee saved",
      description: "The employee profile is up to date.",
    },
    unexpectedSaveError: {
      title: "The employee could not be saved",
      description: "Try again in a moment.",
    },
    labels: LABELS,
  };

  if (useTabs) {
    return (
      <RecordSheet
        {...common}
        tabs={[
          { key: "details", label: "Details", sections },
          {
            key: "activity",
            label: "Activity",
            content: <div>Activity lane content</div>,
          },
        ]}
      />
    );
  }
  return <RecordSheet {...common} sections={sections} />;
}

interface FixtureOptions extends Omit<StatefulRecordSheetProps, "controller"> {
  captureController?: ((controller: RecordSheetController) => void) | undefined;
}

function RecordSheetFixture({ captureController, ...props }: FixtureOptions) {
  const controller = useRecordSheetController();
  useEffect(() => {
    captureController?.(controller);
  }, [captureController, controller]);
  return <StatefulRecordSheet {...props} controller={controller} />;
}

function renderWithController(
  options: Omit<FixtureOptions, "captureController"> = {},
) {
  let controller!: RecordSheetController;
  const view = render(
    <RecordSheetFixture
      {...options}
      captureController={(next) => {
        controller = next;
      }}
    />,
  );
  return {
    ...view,
    get controller() {
      return controller;
    },
  };
}

async function enterDirtyEdit() {
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: LABELS.edit }));
  const input = screen.getByLabelText("Name") as HTMLInputElement;
  await user.clear(input);
  await user.type(input, "Nimmi Rao");
  return { user, input };
}

function unsavedGuard() {
  return screen.queryByRole("dialog", { name: "You have unsaved changes" });
}

function requireSaveAttempt(
  attempt: RecordSheetSaveAttempt | undefined,
): RecordSheetSaveAttempt {
  expect(attempt).toBeDefined();
  if (attempt === undefined) {
    throw new Error("expected the controller to accept the external save");
  }
  return attempt;
}

class TestErrorBoundary extends Component<
  { children: ReactNode; onError: (error: Error) => void },
  { hasError: boolean }
> {
  override state = { hasError: false };

  static getDerivedStateFromError() {
    return { hasError: true };
  }

  override componentDidCatch(error: Error) {
    this.props.onError(error);
  }

  override render() {
    return this.state.hasError ? null : this.props.children;
  }
}

function DuplicateEditableKeyFixture({ useTabs }: { useTabs: boolean }) {
  const controller = useRecordSheetController();
  const [open, setOpen] = useState(true);
  const [baseline, setBaseline] = useState<RecordSheetValues>({
    name: INITIAL_VALUES.name ?? "",
  });
  const [draft, setDraft] = useState<RecordSheetValues>({
    name: INITIAL_VALUES.name ?? "",
  });
  const firstSection: RecordSheetSection = {
    key: "identity",
    label: "Identity",
    fields: [
      {
        key: "name",
        label: "Legal name",
        value: baseline.name,
        editor: textEditor,
      },
    ],
  };
  const secondSection: RecordSheetSection = {
    key: "contact",
    label: "Contact",
    fields: [
      {
        key: "name",
        label: "Preferred name",
        value: baseline.name,
        editor: textEditor,
      },
    ],
  };
  const common = {
    open,
    onOpenChange: setOpen,
    controller,
    recordKey: "employee-duplicate-keys",
    eyebrow: "EMPLOYEE",
    description: "Employee duplicate-key fixture",
    identity: {
      leading: null,
      name: "Aanya Rao",
      subtitle: "E-1042 · People Operations",
      status: "Active",
    },
    canEdit: true,
    baseline,
    draft,
    onBaselineChange: setBaseline,
    onDraftChange: setDraft,
    onSave: () => Promise.resolve({ status: "conflict" as const }),
    successToast: { title: "Employee saved" },
    unexpectedSaveError: { title: "The employee could not be saved" },
    labels: LABELS,
  };
  if (useTabs) {
    return (
      <RecordSheet
        {...common}
        tabs={[
          { key: "identity", label: "Identity", sections: [firstSection] },
          { key: "contact", label: "Contact", sections: [secondSection] },
        ]}
      />
    );
  }
  return <RecordSheet {...common} sections={[firstSection, secondSection]} />;
}

async function expectDuplicateEditableKeyRejection(useTabs: boolean) {
  const caught: Error[] = [];
  const consoleError = vi
    .spyOn(console, "error")
    .mockImplementation(() => undefined);
  try {
    render(
      <TestErrorBoundary onError={(error) => caught.push(error)}>
        <DuplicateEditableKeyFixture useTabs={useTabs} />
      </TestErrorBoundary>,
    );

    await waitFor(() => {
      expect(caught.length).toBeGreaterThan(0);
    });
    expect(
      caught.some(
        (error) => error.message === "RecordSheet editable keys must be unique",
      ),
    ).toBe(true);
  } finally {
    consoleError.mockRestore();
  }
}

describe("RecordSheet edit affordance", () => {
  it("shows Edit only while the selected tab exposes editable fields", async () => {
    renderWithController({ useTabs: true });
    const user = userEvent.setup();

    expect(screen.getByRole("button", { name: LABELS.edit })).toBeTruthy();

    await user.click(screen.getByRole("tab", { name: "Activity" }));
    expect(screen.getByText("Activity lane content")).toBeTruthy();
    expect(screen.queryByRole("button", { name: LABELS.edit })).toBeNull();

    await user.click(screen.getByRole("tab", { name: "Details" }));
    expect(screen.getByRole("button", { name: LABELS.edit })).toBeTruthy();
  });
});

describe("RecordSheet controller registration lifetime", () => {
  it("routes controller-mediated leaves through the mounted sheet dirty guard", async () => {
    const view = renderWithController();
    await enterDirtyEdit();

    const leave = vi.fn();
    view.controller.requestLeave(leave);

    expect(leave).not.toHaveBeenCalled();
    await waitFor(() => {
      expect(unsavedGuard()).not.toBeNull();
    });
  });

  it("falls back to immediate leave after the sheet unregisters on unmount", () => {
    const view = renderWithController();
    const { controller } = view;

    view.unmount();
    const leave = vi.fn();
    controller.requestLeave(leave);

    expect(leave).toHaveBeenCalledTimes(1);
  });

  it("does not apply a completion after unregistration/deactivation", async () => {
    const onBaselineChange = vi.fn();
    const view = renderWithController({ onBaselineChange });
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: LABELS.edit }));
    const attempt = requireSaveAttempt(view.controller.beginSave());
    await waitFor(() => {
      expect(screen.getByRole("button", { name: LABELS.saving })).toBeTruthy();
    });

    view.unmount();
    view.controller.completeSave(
      {
        status: "saved",
        baseline: { ...INITIAL_VALUES, name: "Late writer" },
      },
      attempt,
    );

    expect(onBaselineChange).not.toHaveBeenCalled();
  });

  it("an in-flight built-in save settles harmlessly after unmount without mutating or toasting", async () => {
    let resolveSave!: (result: RecordSheetSaveResult) => void;
    const savePromise = new Promise<RecordSheetSaveResult>((resolve) => {
      resolveSave = resolve;
    });
    const onBaselineChange = vi.fn();
    const view = renderWithController({
      onBaselineChange,
      onSave: () => savePromise,
    });
    const { user } = await enterDirtyEdit();
    await user.click(screen.getByRole("button", { name: LABELS.save }));
    expect(screen.getByRole("button", { name: LABELS.saving })).toBeTruthy();

    view.unmount();
    resolveSave({
      status: "saved",
      baseline: { ...INITIAL_VALUES, name: "Nimmi Rao" },
    });
    await new Promise<void>((resolve) => {
      window.setTimeout(resolve, 0);
    });

    expect(onBaselineChange).not.toHaveBeenCalled();
  });

  it("rejects registering a second sheet on one controller", async () => {
    const caught: Error[] = [];
    function DoubleRegistrationFixture() {
      const controller = useRecordSheetController();
      return (
        <>
          <StatefulRecordSheet controller={controller} recordKey="employee-1" />
          <StatefulRecordSheet controller={controller} recordKey="employee-2" />
        </>
      );
    }
    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);

    try {
      render(
        <TestErrorBoundary onError={(error) => caught.push(error)}>
          <DoubleRegistrationFixture />
        </TestErrorBoundary>,
      );

      await waitFor(() => {
        expect(caught.length).toBeGreaterThan(0);
      });
      expect(caught[0]?.message).toBe(
        "One RecordSheet controller serves one sheet instance",
      );
    } finally {
      consoleError.mockRestore();
    }
  });

  it("rejects duplicate editable keys extracted from sections", async () => {
    await expectDuplicateEditableKeyRejection(false);
  });

  it("rejects duplicate editable keys extracted across tabs", async () => {
    await expectDuplicateEditableKeyRejection(true);
  });
});

describe("RecordSheet rendered guards and pending lanes", () => {
  it("registers beforeunload while dirty and removes it when clean and when unmounted", async () => {
    const addEventListener = vi.spyOn(window, "addEventListener");
    const removeEventListener = vi.spyOn(window, "removeEventListener");
    try {
      const view = renderWithController();
      const { user } = await enterDirtyEdit();

      await waitFor(() => {
        expect(
          addEventListener.mock.calls.some(([type]) => type === "beforeunload"),
        ).toBe(true);
      });
      const firstListener = addEventListener.mock.calls.find(
        ([type]) => type === "beforeunload",
      )?.[1];
      expect(firstListener).toBeDefined();

      await user.click(screen.getByRole("button", { name: LABELS.cancel }));
      await waitFor(() => {
        expect(
          removeEventListener.mock.calls.some(
            ([type, listener]) =>
              type === "beforeunload" && listener === firstListener,
          ),
        ).toBe(true);
      });

      await user.click(screen.getByRole("button", { name: LABELS.edit }));
      const input = screen.getByLabelText("Name") as HTMLInputElement;
      await user.type(input, "x");
      await waitFor(() => {
        expect(
          addEventListener.mock.calls.filter(
            ([type]) => type === "beforeunload",
          ),
        ).toHaveLength(2);
      });
      view.unmount();
      expect(
        removeEventListener.mock.calls.filter(
          ([type]) => type === "beforeunload",
        ).length,
      ).toBeGreaterThanOrEqual(2);
    } finally {
      addEventListener.mockRestore();
      removeEventListener.mockRestore();
    }
  });

  it("dirty close uses the shared unsaved dialog; Keep editing preserves and Discard closes once", async () => {
    const onOpenChange = vi.fn();
    renderWithController({ onOpenChange });
    const { user } = await enterDirtyEdit();

    await user.click(screen.getByRole("button", { name: LABELS.close }));
    expect(unsavedGuard()).not.toBeNull();
    expect(onOpenChange).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Keep editing" }));
    await waitFor(() => {
      expect(unsavedGuard()).toBeNull();
    });
    expect(screen.getByRole("dialog", { name: "EMPLOYEE" })).toBeTruthy();
    expect((screen.getByLabelText("Name") as HTMLInputElement).value).toBe(
      "Nimmi Rao",
    );

    await user.click(screen.getByRole("button", { name: LABELS.close }));
    expect(unsavedGuard()).not.toBeNull();
    await user.click(screen.getByRole("button", { name: "Discard" }));

    await waitFor(() => {
      expect(onOpenChange).toHaveBeenCalledTimes(1);
    });
    expect(onOpenChange).toHaveBeenCalledWith(false);
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "EMPLOYEE" })).toBeNull();
    });
  });

  it("Escape on the dirty sheet routes through the same unsaved dialog", async () => {
    renderWithController();
    const { user } = await enterDirtyEdit();

    await user.keyboard("{Escape}");

    expect(
      await screen.findByRole("dialog", {
        name: "You have unsaved changes",
      }),
    ).toBeTruthy();
  });

  it("pointer dismissal on the sheet overlay routes through the same unsaved dialog", async () => {
    renderWithController();
    const { user } = await enterDirtyEdit();
    const overlay = Array.from(document.body.querySelectorAll("div")).find(
      (element) =>
        element.className.includes("fixed") &&
        element.className.includes("inset-0") &&
        element.className.includes("z-40"),
    );
    expect(overlay).toBeDefined();

    await user.click(overlay as HTMLDivElement);

    expect(
      await screen.findByRole("dialog", {
        name: "You have unsaved changes",
      }),
    ).toBeTruthy();
  });

  it("dirty tab switching uses the same dialog; Discard exits edit mode and completes the switch", async () => {
    renderWithController({ useTabs: true });
    const { user } = await enterDirtyEdit();

    await user.click(screen.getByRole("tab", { name: "Activity" }));
    expect(unsavedGuard()).not.toBeNull();
    expect(screen.queryByText("Activity lane content")).toBeNull();

    await user.click(screen.getByRole("button", { name: "Keep editing" }));
    await waitFor(() => {
      expect(unsavedGuard()).toBeNull();
    });
    expect((screen.getByLabelText("Name") as HTMLInputElement).value).toBe(
      "Nimmi Rao",
    );

    await user.click(screen.getByRole("tab", { name: "Activity" }));
    expect(unsavedGuard()).not.toBeNull();
    await user.click(screen.getByRole("button", { name: "Discard" }));

    await waitFor(() => {
      expect(screen.getByText("Activity lane content")).toBeTruthy();
    });
    expect(screen.queryByLabelText("Name")).toBeNull();
  });

  it("controller beginSave freezes the rendered lanes until completeSave settles the external retry", async () => {
    const view = renderWithController({ useTabs: true });
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: LABELS.edit }));

    const attempt = requireSaveAttempt(view.controller.beginSave());

    await waitFor(() => {
      expect((screen.getByLabelText("Name") as HTMLInputElement).disabled).toBe(
        true,
      );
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
    expect(
      (screen.getByRole("tab", { name: "Activity" }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);

    await user.keyboard("{Escape}");
    expect(unsavedGuard()).toBeNull();
    const overlay = Array.from(document.body.querySelectorAll("div")).find(
      (element) =>
        element.className.includes("fixed") &&
        element.className.includes("inset-0") &&
        element.className.includes("z-40"),
    );
    expect(overlay).toBeDefined();
    await user.click(overlay as HTMLDivElement);
    expect(unsavedGuard()).toBeNull();
    expect(screen.getByRole("dialog", { name: "EMPLOYEE" })).toBeTruthy();

    const leave = vi.fn();
    view.controller.requestLeave(leave);
    expect(leave).not.toHaveBeenCalled();
    expect(unsavedGuard()).toBeNull();

    view.controller.completeSave({ status: "conflict" }, attempt);

    await waitFor(() => {
      expect((screen.getByLabelText("Name") as HTMLInputElement).disabled).toBe(
        false,
      );
    });
    expect(
      (screen.getByRole("button", { name: LABELS.save }) as HTMLButtonElement)
        .disabled,
    ).toBe(false);
    expect(
      (screen.getByRole("button", { name: LABELS.close }) as HTMLButtonElement)
        .disabled,
    ).toBe(false);
    expect(
      (screen.getByRole("tab", { name: "Activity" }) as HTMLButtonElement)
        .disabled,
    ).toBe(false);
  });
});

describe("RecordSheet StrictMode lifecycle", () => {
  it("keeps Edit, controlled field mutation and Save working after StrictMode effect remounts", async () => {
    let strictEffectCleanups = 0;
    function StrictEffectProbe() {
      useEffect(() => {
        return () => {
          strictEffectCleanups += 1;
        };
      }, []);
      return null;
    }
    const onBaselineChange = vi.fn();
    const onSave = vi.fn((draft: RecordSheetValues) =>
      Promise.resolve({
        status: "saved" as const,
        baseline: { ...draft },
      }),
    );
    render(
      <StrictMode>
        <StrictEffectProbe />
        <RecordSheetFixture
          onBaselineChange={onBaselineChange}
          onSave={onSave}
        />
      </StrictMode>,
    );
    const user = userEvent.setup();

    await user.click(screen.getByRole("button", { name: LABELS.edit }));
    const input = screen.getByLabelText("Name") as HTMLInputElement;
    await user.clear(input);
    await user.type(input, "Nimmi Rao");
    await user.click(screen.getByRole("button", { name: LABELS.save }));

    const savedBaseline = {
      ...INITIAL_VALUES,
      name: "Nimmi Rao",
    };
    await waitFor(() => {
      expect(onSave).toHaveBeenCalledTimes(1);
    });
    expect(onSave).toHaveBeenCalledWith(savedBaseline);
    await waitFor(() => {
      expect(onBaselineChange).toHaveBeenCalledWith(savedBaseline);
    });
    await waitFor(() => {
      expect(screen.queryByLabelText("Name")).toBeNull();
    });
    expect(screen.getByRole("button", { name: LABELS.edit })).toBeTruthy();
    expect(strictEffectCleanups).toBeGreaterThan(0);
  });
});

describe("wrapRecordSheetSave", () => {
  const attempt: RecordSheetSaveAttempt = {
    [recordSheetSaveAttemptBrand]: true,
  };

  function controllerDouble(
    beginSave: () => RecordSheetSaveAttempt | undefined,
  ) {
    return {
      requestLeave: vi.fn(),
      beginSave: vi.fn(beginSave),
      completeSave: vi.fn(),
    } satisfies RecordSheetController;
  }

  it("begins before persistence and completes success with the exact projected baseline", async () => {
    const events: string[] = [];
    const controller = controllerDouble(() => {
      events.push("begin");
      return attempt;
    });
    controller.completeSave.mockImplementation(() => {
      events.push("complete");
    });
    const wrapped = wrapRecordSheetSave(controller, {
      save: (id: string) => {
        events.push("save");
        return Promise.resolve({ id, name: "Server-normalized" });
      },
      projectSaved: (record) => ({ name: record.name }),
      classifyError: () => ({
        status: "error",
        error: { title: "Save failed" },
      }),
    });

    await expect(wrapped("employee-1")).resolves.toEqual({
      id: "employee-1",
      name: "Server-normalized",
    });

    expect(events).toEqual(["begin", "save", "complete"]);
    expect(controller.completeSave).toHaveBeenCalledWith(
      { status: "saved", baseline: { name: "Server-normalized" } },
      attempt,
    );
  });

  it("completes a classified failure with the exact token and rethrows the original error", async () => {
    const failure = new Error("transport failed");
    const fallback = { title: "Save failed" };
    const controller = controllerDouble(() => attempt);
    const classifyError = vi.fn(() => ({
      status: "error" as const,
      error: fallback,
    }));
    const wrapped = wrapRecordSheetSave(controller, {
      save: () => Promise.reject(failure),
      projectSaved: () => ({ name: "unused" }),
      classifyError,
    });

    await expect(wrapped()).rejects.toBe(failure);

    expect(classifyError).toHaveBeenCalledWith(failure);
    expect(controller.completeSave).toHaveBeenCalledWith(
      { status: "error", error: fallback },
      attempt,
    );
  });

  it("passes the attempt through untracked when the sheet refuses the begin", async () => {
    const controller = controllerDouble(() => undefined);
    const wrapped = wrapRecordSheetSave(controller, {
      save: (value: string) => Promise.resolve(value),
      projectSaved: () => ({ name: "unused" }),
      classifyError: () => ({
        status: "error",
        error: { title: "Save failed" },
      }),
    });

    await expect(wrapped("accepted")).resolves.toBe("accepted");

    expect(controller.beginSave).toHaveBeenCalledTimes(1);
    expect(controller.completeSave).not.toHaveBeenCalled();
  });
});
