import type { Meta, StoryObj } from "@storybook/react-vite";
import { Mail, MoreHorizontal } from "lucide-react";
import { useRef, useState, type ReactNode } from "react";
import { Avatar } from "./avatar";
import { Button } from "./button";
import { Input } from "./input";
import {
  RecordSheet,
  useRecordSheetController,
  type RecordSheetEditorArgs,
  type RecordSheetSaveResult,
  type RecordSheetSection,
  type RecordSheetValues,
} from "./record-sheet";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "./select";
import { Toaster } from "./sonner";

const meta = {
  title: "UI/RecordSheet",
  component: RecordSheet,
  tags: ["autodocs"],
  /* Storybook's type requires component args even when every story supplies
   * a stateful render function. These inert empty-projection defaults exist
   * only for docs typing; the stories below own real controlled state. */
  args: {
    open: true,
    onOpenChange: () => undefined,
    controller: {
      requestLeave: (leave: () => void) => leave(),
      beginSave: () => undefined,
      completeSave: (result, attempt) => {
        void result;
        void attempt;
      },
    },
    recordKey: "storybook-empty",
    eyebrow: "RECORD",
    description: "Storybook type fixture",
    identity: {
      leading: null,
      name: "Story fixture",
      subtitle: "Controlled fixture",
      status: "Active",
    },
    canEdit: false,
    baseline: {},
    draft: {},
    onBaselineChange: () => undefined,
    onDraftChange: () => undefined,
    onSave: () => Promise.resolve({ status: "conflict" as const }),
    successToast: { title: "Saved" },
    unexpectedSaveError: { title: "Save failed" },
    labels: {
      close: "Close",
      edit: "Edit",
      cancel: "Cancel",
      save: "Save",
      saving: "Saving…",
    },
    sections: [],
  },
} satisfies Meta<typeof RecordSheet>;

export default meta;
type Story = StoryObj<typeof meta>;

const LABELS = {
  close: "Close employee profile",
  edit: "Edit",
  cancel: "Cancel",
  save: "Save changes",
  saving: "Saving…",
};

const INITIAL_VALUES: RecordSheetValues = {
  firstName: "Aanya",
  workEmail: "aanya.rao@northstar.example",
  department: "People Operations",
};

const wait = (ms: number) =>
  new Promise<void>((resolve) => {
    window.setTimeout(resolve, ms);
  });

function textEditor(args: RecordSheetEditorArgs) {
  return (
    <Input
      id={args.id}
      value={args.value}
      disabled={args.disabled}
      onChange={(event) => args.onChange(event.target.value)}
      className="h-8 w-56 text-right text-[13px]"
    />
  );
}

function departmentEditor(args: RecordSheetEditorArgs) {
  return (
    <Select
      value={args.value}
      disabled={args.disabled}
      onValueChange={args.onChange}
    >
      <SelectTrigger id={args.id} className="h-8 w-56 text-[13px]">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {["People Operations", "Engineering", "Finance"].map((department) => (
          <SelectItem key={department} value={department}>
            {department}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

function profileSections(values: RecordSheetValues): RecordSheetSection[] {
  return [
    {
      key: "personal",
      label: "Personal information",
      fields: [
        { key: "employeeNumber", label: "Employee number", value: "E-1042" },
        {
          key: "firstName",
          label: "First name",
          value: values.firstName,
          editor: textEditor,
        },
        {
          key: "workEmail",
          label: "Work email",
          value: values.workEmail,
          editor: textEditor,
        },
      ],
    },
    {
      key: "employment",
      label: "Employment",
      fields: [
        {
          key: "department",
          label: "Department",
          value: values.department,
          editor: departmentEditor,
        },
        { key: "hireDate", label: "Hire date", value: "14 Feb 2023" },
      ],
    },
  ];
}

function identity(leadingName = "Aanya Rao") {
  return {
    leading: (
      <Avatar
        initials={leadingName
          .split(" ")
          .map((word) => word[0])
          .join("")}
        size="lg"
        className="size-16 text-lg"
      />
    ),
    name: leadingName,
    subtitle: "People operations partner · Colombo",
    status: "Active",
  };
}

function SheetHarness({
  onSave,
  canEdit = true,
  actions,
  useTabs = false,
}: {
  onSave: (draft: RecordSheetValues) => Promise<RecordSheetSaveResult>;
  canEdit?: boolean | undefined;
  actions?: ReactNode | undefined;
  useTabs?: boolean | undefined;
}) {
  const controller = useRecordSheetController();
  const [open, setOpen] = useState(true);
  const [baseline, setBaseline] = useState<RecordSheetValues>({
    ...INITIAL_VALUES,
  });
  const [draft, setDraft] = useState<RecordSheetValues>({ ...INITIAL_VALUES });
  const sections = profileSections(baseline);
  const shared = {
    open,
    onOpenChange: setOpen,
    controller,
    recordKey: "e-1042",
    eyebrow: "EMPLOYEE PROFILE",
    description: "Employee profile for Aanya Rao",
    identity: identity(),
    canEdit,
    baseline,
    draft,
    onBaselineChange: setBaseline,
    onDraftChange: setDraft,
    onSave,
    successToast: {
      title: "Profile updated",
      description: "Aanya Rao's details were saved.",
    },
    unexpectedSaveError: {
      title: "The profile could not be saved",
      description: "Try again in a moment.",
    },
    labels: LABELS,
  } as const;

  return (
    <>
      <Toaster />
      {!open && (
        <Button variant="secondary" onClick={() => setOpen(true)}>
          Reopen employee profile
        </Button>
      )}
      {useTabs ? (
        <RecordSheet
          {...shared}
          actions={actions}
          tabs={[
            {
              key: "profile",
              label: "Profile",
              sections,
              content: (
                <div className="rounded-lg border border-border bg-muted px-3.5 py-3 text-xs text-muted-foreground">
                  Supplementary read-only context for this fictional employee.
                </div>
              ),
            },
            {
              key: "compensation",
              label: "Compensation",
              content: (
                <div className="flex flex-col items-center gap-2 py-10 text-center">
                  <b className="text-sm font-semibold">
                    Compensation information
                  </b>
                  <span className="max-w-xs text-xs text-muted-foreground">
                    Fictional compensation records for Aanya Rao appear here.
                  </span>
                </div>
              ),
            },
            {
              key: "documents",
              label: "Documents",
              content: (
                <div className="flex flex-col items-center gap-2 py-10 text-center">
                  <b className="text-sm font-semibold">Documents</b>
                  <span className="max-w-xs text-xs text-muted-foreground">
                    No fictional documents are attached to this record.
                  </span>
                </div>
              ),
            },
          ]}
        />
      ) : (
        <RecordSheet {...shared} actions={actions} sections={sections} />
      )}
    </>
  );
}

const saveSuccessfully = async (
  draft: RecordSheetValues,
): Promise<RecordSheetSaveResult> => {
  await wait(1400);
  return { status: "saved", baseline: { ...draft } };
};

function SaveFailureDemo() {
  const attempts = useRef(0);
  return (
    <SheetHarness
      onSave={async (draft) => {
        attempts.current += 1;
        if (attempts.current === 1) {
          await wait(700);
          return {
            status: "error",
            error: {
              title: "The profile could not be saved",
              description:
                "The draft is unchanged. Correct the fictional validation problem and retry.",
              items: ["Work email must use the northstar.example domain."],
            },
          };
        }
        await wait(1400);
        return { status: "saved", baseline: { ...draft } };
      }}
    />
  );
}

const RECORDS = {
  "e-1042": {
    name: "Aanya Rao",
    initials: "AR",
    values: INITIAL_VALUES,
  },
  "e-1088": {
    name: "Diego Silva",
    initials: "DS",
    values: {
      firstName: "Diego",
      workEmail: "diego.silva@northstar.example",
      department: "Engineering",
    },
  },
} as const;
type DemoRecordKey = keyof typeof RECORDS;

function InteractiveUnsavedGuardDemo() {
  const controller = useRecordSheetController();
  const [open, setOpen] = useState(true);
  const [recordKey, setRecordKey] = useState<DemoRecordKey>("e-1042");
  const [savedValues, setSavedValues] = useState<
    Record<DemoRecordKey, RecordSheetValues>
  >({
    "e-1042": { ...RECORDS["e-1042"].values },
    "e-1088": { ...RECORDS["e-1088"].values },
  });
  const record = RECORDS[recordKey];
  const baseline = savedValues[recordKey];
  const [draft, setDraft] = useState<RecordSheetValues>({ ...baseline });
  const otherKey: DemoRecordKey = recordKey === "e-1042" ? "e-1088" : "e-1042";
  const otherRecord = RECORDS[otherKey];

  const selectRecord = (next: DemoRecordKey) => {
    setRecordKey(next);
    setDraft({ ...savedValues[next] });
  };

  const sections = profileSections(baseline);
  return (
    <>
      <Toaster />
      {!open && (
        <Button variant="secondary" onClick={() => setOpen(true)}>
          Reopen {record.name}
        </Button>
      )}
      <RecordSheet
        open={open}
        onOpenChange={setOpen}
        controller={controller}
        recordKey={recordKey}
        eyebrow="EMPLOYEE PROFILE"
        description={`Employee profile for ${record.name}`}
        identity={{
          leading: (
            <Avatar
              initials={record.initials}
              size="lg"
              className="size-16 text-lg"
            />
          ),
          name: record.name,
          subtitle: "Fictional Northstar Demo employee",
          status: "Active",
        }}
        canEdit
        baseline={baseline}
        draft={draft}
        onBaselineChange={(next) =>
          setSavedValues((current) => ({ ...current, [recordKey]: next }))
        }
        onDraftChange={setDraft}
        onSave={saveSuccessfully}
        successToast={{
          title: "Profile updated",
          description: `${record.name}'s details were saved.`,
        }}
        unexpectedSaveError={{
          title: "The profile could not be saved",
          description: "Try again in a moment.",
        }}
        labels={LABELS}
        tabs={[
          {
            key: "profile",
            label: "Profile",
            sections,
            content: (
              <div className="rounded-lg border border-border bg-muted px-3.5 py-3">
                <b className="text-xs font-semibold">
                  Consumer navigation lane
                </b>
                <p className="mt-1 text-xs text-muted-foreground">
                  This story harness routes a record switch through the
                  controller. Edit a field, then use it to test Discard and Keep
                  editing.
                </p>
                <Button
                  variant="secondary"
                  size="sm"
                  className="mt-3"
                  onClick={() =>
                    controller.requestLeave(() => selectRecord(otherKey))
                  }
                >
                  Open {otherRecord.name}
                </Button>
              </div>
            ),
          },
          {
            key: "time",
            label: "Time off",
            content: (
              <div className="flex flex-col items-center gap-2 py-10 text-center">
                <b className="text-sm font-semibold">Time off</b>
                <span className="max-w-xs text-xs text-muted-foreground">
                  Fictional leave balances for {record.name} appear here.
                </span>
              </div>
            ),
          },
        ]}
      />
    </>
  );
}

export const ReadMode: Story = {
  render: () => <SheetHarness onSave={saveSuccessfully} />,
};

/** Editable rows flip in place while fixed facts remain read-only. The play
 *  step only puts the controlled harness into the state this story documents. */
export const EditMode: Story = {
  render: () => <SheetHarness onSave={saveSuccessfully} />,
  play: ({ canvasElement }) => {
    const editButton = Array.from(
      canvasElement.ownerDocument.querySelectorAll("button"),
    ).find((button) => button.textContent?.trim() === "Edit");
    editButton?.click();
  },
};

/** The first-class tab lane. Switching tabs is clean here; combine it with
 *  editing in the interactive guard story to see the deferred path. */
export const Tabs: Story = {
  render: () => <SheetHarness onSave={saveSuccessfully} useTabs />,
};

/** Controller-mediated record switching, close/Esc/overlay/tab leave lanes,
 *  Discard and Keep editing all share the one unsaved-changes dialog. */
export const InteractiveUnsavedGuard: Story = {
  render: () => <InteractiveUnsavedGuardDemo />,
};

/** Save is deliberately slow so the pending freeze is visible; success
 *  adopts the returned baseline and emits the caller-supplied toast. */
export const SaveSuccess: Story = {
  render: () => <SheetHarness onSave={saveSuccessfully} />,
};

/** The first save returns a localized failure. The draft survives; clicking
 *  Save again clears the banner immediately and the retry eventually succeeds. */
export const SaveFailure: Story = {
  render: () => <SaveFailureDemo />,
};

/** A conflict is neither read mode nor an ordinary failure: edit mode and
 *  the controlled draft remain, with no error banner and no toast. In the
 *  concurrent-record composition `wrapRecordSheetSave` correlates the retry at
 *  the persistence boundary; other externally driven retries must carry the
 *  opaque token returned by `controller.beginSave()` back into
 *  `controller.completeSave(result, attempt)`. */
export const ConflictOutcome: Story = {
  render: () => (
    <SheetHarness
      onSave={async () => {
        await wait(700);
        return { status: "conflict" };
      }}
    />
  ),
};

export const CustomActions: Story = {
  render: () => (
    <SheetHarness
      onSave={saveSuccessfully}
      actions={
        <>
          <Button variant="secondary" className="h-9">
            <Mail size={16} aria-hidden="true" /> Message
          </Button>
          <Button
            variant="secondary"
            className="h-9 px-2.5"
            aria-label="More actions for Aanya Rao"
          >
            <MoreHorizontal size={17} aria-hidden="true" />
          </Button>
        </>
      }
    />
  ),
};

export const ReadOnlyRecord: Story = {
  render: () => <SheetHarness onSave={saveSuccessfully} canEdit={false} />,
};
