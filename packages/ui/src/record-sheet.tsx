import { Pencil } from "lucide-react";
import {
  useEffect,
  useId,
  useMemo,
  useReducer,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Alert } from "./alert";
import { Button } from "./button";
import { cn } from "./lib/utils";
import type { StatusTone } from "./lib/status";
import {
  createRecordSheetMachine,
  type RecordSheetMachine,
  type RecordSheetSaveAttempt,
  type RecordSheetSaveError,
  type RecordSheetSaveResult,
  type RecordSheetValues,
} from "./record-sheet-state";
import {
  Sheet,
  SheetCloseButton,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "./sheet";
import { toast } from "./sonner";
import { StatusPill } from "./status-pill";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "./tabs";
import { UnsavedChangesDialog } from "./unsaved-changes-dialog";

export type {
  RecordSheetSaveAttempt,
  RecordSheetSaveError,
  RecordSheetSaveResult,
  RecordSheetValues,
} from "./record-sheet-state";

export interface RecordSheetController {
  /** Defers any leave through this sheet instance’s dirty guard. */
  requestLeave: (leave: () => void) => void;
  /** Marks the start of an externally driven conflict-resolution retry.
   *  Call it immediately before starting that persistence attempt, while the
   *  sheet is editing the conflict and no other save is pending. While the
   *  retry is unsettled the sheet freezes the same save/cancel/close/tab/
   *  leave/input lanes as its built-in Save lane. The returned opaque token
   *  identifies exactly this attempt; undefined means no attempt was
   *  accepted. Pair every accepted begin with exactly one terminal
   *  `completeSave` carrying the same token. */
  beginSave: () => RecordSheetSaveAttempt | undefined;
  /** Reports the terminal result of the conflict-resolution retry identified
   *  by `attempt`. `saved` means the persistence attempt succeeded and
   *  carries the server's authoritative projection; never synthesize it for
   *  a local take-theirs adoption, which is not a save and must not emit the
   *  success effect. Completions without the exact active attempt token, or
   *  after close/reset/dispose, are ignored. Malformed envelopes settle once
   *  through the sheet's caller-supplied unexpected-save-error lane without
   *  decoding or presenting raw transport data. */
  completeSave: (
    result: RecordSheetSaveResult,
    attempt: RecordSheetSaveAttempt,
  ) => void;
}

interface RegisteredRecordSheet {
  requestLeave: (leave: () => void) => void;
  beginSave: () => RecordSheetSaveAttempt | undefined;
  completeSave: (
    result: RecordSheetSaveResult,
    attempt: RecordSheetSaveAttempt,
  ) => void;
}

interface ControllerCell {
  sheet: RegisteredRecordSheet | null;
}

const controllerCell = Symbol("RecordSheetController.cell");
type InternalRecordSheetController = RecordSheetController & {
  [controllerCell]: ControllerCell;
};

/** One stable guard/controller seam for one mounted RecordSheet instance.
 *  Consumers route record switches and shell navigation through
 *  `requestLeave`; with no mounted sheet the leave proceeds immediately. */
export function useRecordSheetController(): RecordSheetController {
  return useMemo(() => {
    const cell: ControllerCell = { sheet: null };
    const controller: InternalRecordSheetController = {
      requestLeave: (leave) => {
        const sheet = cell.sheet;
        if (sheet === null) {
          leave();
          return;
        }
        sheet.requestLeave(leave);
      },
      beginSave: () => cell.sheet?.beginSave(),
      completeSave: (result, attempt) => {
        cell.sheet?.completeSave(result, attempt);
      },
      [controllerCell]: cell,
    };
    return controller;
  }, []);
}

/** Non-save settlements an external persistence attempt can report through
 *  the sheet. The saved variant is constructed by the tracking wrapper after
 *  projecting the server-acknowledged record. */
export type RecordSheetSaveFailure =
  { status: "conflict" } | { status: "error"; error: RecordSheetSaveError };

export interface WrapRecordSheetSaveOptions<TRecord, TArgs extends unknown[]> {
  /** The persistence callback whose every invocation is one network attempt. */
  save: (...args: TArgs) => Promise<TRecord>;
  /** Exact editable projection of a server-acknowledged record. */
  projectSaved: (record: TRecord) => RecordSheetValues;
  /** Consumer/API-owned classification. Raw transport values must never be
   *  presented directly; ordinary failures return caller-owned localized copy. */
  classifyError: (error: unknown) => RecordSheetSaveFailure;
}

/** Wrap a persistence callback so retries that bypass RecordSheet's built-in
 *  Save button still use the exact-token begin/complete lifecycle. This is the
 *  composition seam for concurrent-record machinery: put the wrapper around
 *  the `save` function passed to that machinery. The built-in sheet save also
 *  flows through it, but `beginSave` refuses because that lane is already
 *  pending; an externally driven retry (for example keep-mine) is not pending
 *  in the sheet yet, so exactly that attempt is accepted and tracked. The
 *  wrapped callback still returns/throws the original persistence shape for
 *  the concurrent-record controller. */
export function wrapRecordSheetSave<TRecord, TArgs extends unknown[]>(
  controller: RecordSheetController,
  options: WrapRecordSheetSaveOptions<TRecord, TArgs>,
): (...args: TArgs) => Promise<TRecord> {
  return async (...args) => {
    const attempt = controller.beginSave();
    try {
      const record = await options.save(...args);
      if (attempt !== undefined) {
        controller.completeSave(
          { status: "saved", baseline: options.projectSaved(record) },
          attempt,
        );
      }
      return record;
    } catch (error) {
      if (attempt !== undefined) {
        controller.completeSave(options.classifyError(error), attempt);
      }
      throw error;
    }
  };
}

function registerRecordSheet(
  controller: RecordSheetController,
  sheet: RegisteredRecordSheet,
): () => void {
  const cell = (controller as InternalRecordSheetController)[controllerCell];
  if (cell === undefined) {
    throw new Error(
      "RecordSheet controller must be created by useRecordSheetController",
    );
  }
  if (cell.sheet !== null && cell.sheet !== sheet) {
    throw new Error("One RecordSheet controller serves one sheet instance");
  }
  cell.sheet = sheet;
  return () => {
    if (cell.sheet === sheet) cell.sheet = null;
  };
}

export interface RecordSheetEditorArgs {
  id: string;
  label: string;
  value: string;
  disabled: boolean;
  onChange: (value: string) => void;
}

export interface RecordSheetField {
  key: string;
  label: string;
  /** Read-mode display; consumers normally derive it from baseline[key]. */
  value: ReactNode;
  /** Presence makes this row editable; absence means fixed/read-only. */
  editor?: ((args: RecordSheetEditorArgs) => ReactNode) | undefined;
}

export interface RecordSheetSection {
  key: string;
  label: string;
  fields: readonly RecordSheetField[];
}

export type RecordSheetTab =
  | {
      key: string;
      label: string;
      sections: readonly RecordSheetSection[];
      content?: ReactNode | undefined;
    }
  | {
      key: string;
      label: string;
      content: ReactNode;
      sections?: undefined;
    };

interface RecordSheetCommonProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  controller: RecordSheetController;
  /** Identity of the currently mounted record; changes reset local state. */
  recordKey: string | number;

  eyebrow: string;
  /** Accessibility description rendered through SheetDescription. */
  description: string;
  identity: {
    leading: ReactNode;
    name: string;
    subtitle: string;
    status: string;
    statusTone?: StatusTone | undefined;
  };
  /** Extra read-mode actions; the built-in Edit action is separate. */
  actions?: ReactNode | undefined;
  canEdit: boolean;

  /** Complete controlled projections of the tracked editable keys. */
  baseline: RecordSheetValues;
  draft: RecordSheetValues;
  /** Required in every composition: editor input and cancel write through it. */
  onDraftChange: (next: RecordSheetValues) => void;

  onSave: (draft: RecordSheetValues) => Promise<RecordSheetSaveResult>;
  successToast: {
    title: string;
    description?: string | undefined;
  };
  /** Used only if save settlement rejects or returns a malformed authoritative
   *  projection contrary to contract; raw thrown values are never decoded. */
  unexpectedSaveError: {
    title: string;
    description?: string | undefined;
    items?: readonly string[] | undefined;
  };

  labels: {
    close: string;
    edit: string;
    cancel: string;
    save: string;
    saving: string;
  };
  className?: string | undefined;
}

/** Baseline adoption is explicit so omitting the writeback callback can never
 *  be accidental. Ordinary controlled-state owners leave the flag unset and
 *  provide `onBaselineChange`. A persistence owner such as the concurrent-record
 *  controller, which rebases baseline/draft as part of save/conflict settlement,
 *  declares that ownership instead; the sheet still validates the returned
 *  projection but does not write it back a second time. */
export type RecordSheetBaselineOwnershipProps =
  | {
      persistenceOwnerRebasesBaseline?: false | undefined;
      onBaselineChange: (next: RecordSheetValues) => void;
    }
  | {
      persistenceOwnerRebasesBaseline: true;
      onBaselineChange?: undefined;
    };

export type RecordSheetBaseProps = RecordSheetCommonProps &
  RecordSheetBaselineOwnershipProps;

export type RecordSheetProps = RecordSheetBaseProps &
  (
    | { sections: readonly RecordSheetSection[]; tabs?: undefined }
    | { tabs: readonly RecordSheetTab[]; sections?: undefined }
  );

/** Canonical record detail/edit sheet: read-by-default identity and detail
 *  rows, controlled edit-in-place, tri-state save settlement, and the shared
 *  unsaved-changes guard. Business mapping, authorization and persistence
 *  stay consumer-owned. */
export function RecordSheet(props: RecordSheetProps) {
  /* A record switch is a genuine remount: edit state, the active tab and any
   *  deferred leave can never leak across records in either direction. */
  return (
    <RecordSheetForRecord
      key={`${typeof props.recordKey}:${String(props.recordKey)}`}
      {...props}
    />
  );
}

function RecordSheetForRecord(props: RecordSheetProps) {
  const {
    open,
    onOpenChange,
    controller,
    eyebrow,
    description,
    identity,
    actions,
    canEdit,
    baseline,
    draft,
    onBaselineChange,
    onDraftChange,
    persistenceOwnerRebasesBaseline,
    onSave,
    successToast,
    unexpectedSaveError,
    labels,
    className,
  } = props;
  const tabs = props.tabs;
  const sections = props.sections;
  const firstTabKey = tabs?.[0]?.key;
  const [activeTab, setActiveTab] = useState<string | undefined>(firstTabKey);
  const [, forceRender] = useReducer((version: number) => version + 1, 0);

  const editableKeys: string[] = [];
  const editableSections =
    sections ??
    tabs?.flatMap((tab) => (tab.sections === undefined ? [] : tab.sections)) ??
    [];
  for (const section of editableSections) {
    for (const field of section.fields) {
      if (field.editor !== undefined) editableKeys.push(field.key);
    }
  }

  const latest = useRef({
    baseline,
    draft,
    editableKeys,
    onBaselineChange,
    onDraftChange,
    persistenceOwnerRebasesBaseline,
    onOpenChange,
    onSave,
    successToast,
    unexpectedSaveError,
  });
  latest.current = {
    baseline,
    draft,
    editableKeys,
    onBaselineChange,
    onDraftChange,
    persistenceOwnerRebasesBaseline,
    onOpenChange,
    onSave,
    successToast,
    unexpectedSaveError,
  };

  const [machine] = useState<RecordSheetMachine>(() =>
    createRecordSheetMachine({
      getEditableKeys: () => latest.current.editableKeys,
      getBaseline: () => latest.current.baseline,
      getDraft: () => latest.current.draft,
      onBaselineChange: (next) => latest.current.onBaselineChange?.(next),
      onDraftChange: (next) => latest.current.onDraftChange(next),
      getAdoptSavedBaseline: () =>
        latest.current.persistenceOwnerRebasesBaseline !== true,
      onSave: (nextDraft) => latest.current.onSave(nextDraft),
      getUnexpectedSaveError: () => latest.current.unexpectedSaveError,
      onSaved: () => {
        const copy = latest.current.successToast;
        toast.success(copy.title, { description: copy.description });
      },
    }),
  );

  useEffect(() => machine.subscribe(forceRender), [machine]);

  useEffect(() => {
    const registered = {
      requestLeave: (leave: () => void) => {
        machine.requestLeave(leave);
      },
      beginSave: () => machine.beginSave(),
      completeSave: (
        result: RecordSheetSaveResult,
        attempt: RecordSheetSaveAttempt,
      ) => {
        machine.completeSave(result, attempt);
      },
    };
    return registerRecordSheet(controller, registered);
  }, [controller, machine]);

  useEffect(() => {
    /* StrictMode intentionally cleans up and re-runs effects while retaining
     * useState. Deactivation is reversible for that remount; on a true final
     * unmount the machine simply never reactivates, so in-flight settlements
     * remain unable to mutate controlled state or toast. Terminal dispose()
     * stays reserved for explicit machine-owner teardown. */
    machine.activate();
    return () => {
      machine.deactivate();
    };
  }, [machine]);

  useEffect(() => {
    if (!open) {
      machine.reset();
      setActiveTab(firstTabKey);
    }
  }, [firstTabKey, machine, open]);

  useEffect(() => {
    if (
      tabs !== undefined &&
      (activeTab === undefined || !tabs.some((tab) => tab.key === activeTab))
    ) {
      setActiveTab(firstTabKey);
    }
  }, [activeTab, firstTabKey, tabs]);

  const state = machine.getState();

  useEffect(() => {
    if (!state.dirty) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = true;
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [state.dirty]);

  const idBase = useId().replace(/[^A-Za-z0-9_-]/g, "-");
  const controlId = (scope: string, sectionIndex: number, fieldIndex: number) =>
    `${idBase}-${scope}-${sectionIndex}-${fieldIndex}`.replace(
      /[^A-Za-z0-9_-]/g,
      "-",
    );

  const renderSections = (
    renderableSections: readonly {
      key: string;
      label: string;
      fields: readonly {
        key: string;
        label: string;
        value: ReactNode;
        editor?:
          | ((args: {
              id: string;
              label: string;
              value: string;
              disabled: boolean;
              onChange: (value: string) => void;
            }) => ReactNode)
          | undefined;
      }[];
    }[],
    scope: string,
  ) =>
    renderableSections.map((section, sectionIndex) => (
      <section key={section.key} className={sectionIndex === 0 ? "" : "mt-6"}>
        <h3 className="text-[10px] font-bold uppercase tracking-[0.12em] text-muted-foreground">
          {section.label}
        </h3>
        <div className="mt-3 space-y-2.5">
          {section.fields.map((field, fieldIndex) => {
            const editable = state.editing && field.editor !== undefined;
            const inputId = controlId(scope, sectionIndex, fieldIndex);
            return (
              <div
                key={field.key}
                className="flex min-h-11 items-center justify-between gap-4 rounded-lg border border-border px-3.5 py-2.5"
              >
                {editable ? (
                  <label
                    htmlFor={inputId}
                    className="min-w-0 shrink-0 text-xs text-muted-foreground"
                  >
                    {field.label}
                  </label>
                ) : (
                  <span className="min-w-0 shrink-0 text-xs text-muted-foreground">
                    {field.label}
                  </span>
                )}
                {editable && field.editor !== undefined ? (
                  <div className="min-w-0 flex justify-end">
                    {field.editor({
                      id: inputId,
                      label: field.label,
                      value: draft[field.key] ?? "",
                      disabled: state.savePending,
                      onChange: (value) =>
                        machine.changeField(field.key, value),
                    })}
                  </div>
                ) : (
                  <b className="min-w-0 text-right text-[13px] font-semibold">
                    {field.value}
                  </b>
                )}
              </div>
            );
          })}
        </div>
      </section>
    ));

  const requestSheetClose = () => {
    machine.requestLeave(() => latest.current.onOpenChange(false));
  };

  const bodySections = sections === undefined ? undefined : sections;
  const selectedTab = tabs?.find((tab) => tab.key === activeTab);
  const selectedTabHasEditableFields =
    tabs === undefined ||
    (selectedTab?.sections?.some((section) =>
      section.fields.some((field) => field.editor !== undefined),
    ) ??
      false);

  return (
    <>
      <Sheet
        open={open}
        onOpenChange={(nextOpen) => {
          if (nextOpen) {
            onOpenChange(true);
            return;
          }
          requestSheetClose();
        }}
      >
        <SheetContent className={cn("w-[min(540px,100%)]", className)}>
          <SheetHeader>
            <SheetTitle>{eyebrow}</SheetTitle>
            <SheetDescription>{description}</SheetDescription>
            <SheetCloseButton
              aria-label={labels.close}
              disabled={state.savePending}
            />
          </SheetHeader>

          <div className="flex shrink-0 flex-col items-center border-b border-border px-5 py-6 text-center">
            {identity.leading}
            <h2 className="mt-3 text-lg font-semibold tracking-tight">
              {identity.name}
            </h2>
            <p className="mt-0.5 text-sm text-muted-foreground">
              {identity.subtitle}
            </p>
            <span className="mt-2.5">
              <StatusPill status={identity.status} tone={identity.statusTone} />
            </span>
            {!state.editing &&
              ((canEdit && selectedTabHasEditableFields) ||
                actions !== undefined) && (
                <div className="mt-4 flex flex-wrap justify-center gap-2">
                  {canEdit && selectedTabHasEditableFields && (
                    <Button
                      variant="secondary"
                      className="h-9"
                      onClick={() => machine.startEdit()}
                    >
                      <Pencil size={15} aria-hidden="true" /> {labels.edit}
                    </Button>
                  )}
                  {actions}
                </div>
              )}
          </div>

          {tabs === undefined ? (
            <div tabIndex={0} className="min-h-0 flex-1 overflow-y-auto p-5">
              {bodySections === undefined
                ? null
                : renderSections(bodySections, "sections")}
            </div>
          ) : (
            <Tabs
              value={activeTab ?? ""}
              onValueChange={(next) => {
                if (next === activeTab) return;
                machine.requestLeave(() => setActiveTab(next), {
                  exitEdit: true,
                });
              }}
              className="flex min-h-0 flex-1 flex-col"
            >
              <TabsList className="flex shrink-0 gap-5 overflow-x-auto rounded-none border-b border-border bg-transparent px-5 py-0">
                {tabs.map((tab) => (
                  <TabsTrigger
                    key={tab.key}
                    value={tab.key}
                    disabled={state.savePending}
                    className="h-10 whitespace-nowrap rounded-none border-b-2 border-transparent bg-transparent px-0 text-[13px] font-medium text-muted-foreground shadow-none hover:text-foreground data-[state=active]:border-accent data-[state=active]:bg-transparent data-[state=active]:font-bold data-[state=active]:text-accent data-[state=active]:shadow-none"
                  >
                    {tab.label}
                  </TabsTrigger>
                ))}
              </TabsList>
              <div tabIndex={0} className="min-h-0 flex-1 overflow-y-auto p-5">
                {tabs.map((tab) => (
                  <TabsContent key={tab.key} value={tab.key} className="mt-0">
                    {tab.sections === undefined
                      ? null
                      : renderSections(tab.sections, tab.key)}
                    {tab.content !== undefined && (
                      <div
                        className={cn(
                          tab.sections === undefined ? undefined : "mt-4",
                        )}
                      >
                        {tab.content}
                      </div>
                    )}
                  </TabsContent>
                ))}
              </div>
            </Tabs>
          )}

          {state.editing && state.saveError !== undefined && (
            <div className="shrink-0 px-5 pt-3.5">
              <Alert
                tone="danger"
                title={state.saveError.title}
                items={state.saveError.items}
              >
                {state.saveError.description}
              </Alert>
            </div>
          )}

          {state.editing && (
            <div className="flex shrink-0 items-center justify-end gap-2.5 border-t border-border px-5 py-3.5">
              <Button
                variant="ghost"
                disabled={state.savePending}
                onClick={() => machine.cancelEdit()}
              >
                {labels.cancel}
              </Button>
              <Button
                variant="accent"
                className="font-bold"
                disabled={state.savePending}
                onClick={() => void machine.save()}
              >
                {state.savePending ? labels.saving : labels.save}
              </Button>
            </div>
          )}
        </SheetContent>
      </Sheet>

      <UnsavedChangesDialog
        open={state.leavePending}
        onCancel={() => machine.keepEditing()}
        onDiscard={() => machine.discardPendingLeave()}
      />
    </>
  );
}
