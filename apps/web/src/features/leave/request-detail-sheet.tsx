import {
  Alert,
  Button,
  Checkbox,
  DatePicker,
  EmptyState,
  Field,
  FileUpload,
  Input,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Sheet,
  SheetCloseButton,
  SheetContent,
  SheetDescription,
  SheetTitle,
  Skeleton,
  Textarea,
  cn,
} from "@myofficehrm/ui";
import { CalendarOff, Paperclip, Pencil } from "lucide-react";
import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useNavigate } from "react-router";

import { useGuardedNavigate } from "../../hooks/use-guarded-navigate";
import { useUnsavedChangesGuard } from "../../hooks/use-unsaved-changes-guard";
import { formatBizDate, formatBizRange, formatInstant, t } from "../../i18n";
import { friendlyErrorWithCode, fieldErrors } from "../../lib/api-error";
import { bizDateFromPicker, pickerDateFromBiz } from "../../lib/business-dates";
import { guardedLeave } from "../../lib/navigation-guard";
import { ApiError } from "../../services/api";
import { essLeaveApi } from "../../services/ess-leave";
import type {
  EssLeaveBalanceEntry,
  EssLeaveTypeDescriptor,
  LeaveRequestDto,
} from "../../types/leave";
import {
  AttachmentStatusBadge,
  LeaveTypeChip,
  RequestStatusPill,
  amountLabel,
} from "./components";
import {
  RequestDetailActions,
  RequestDetailDialogs,
  RequestDetailExtras,
  halfDayLabel,
  requestAmount,
  requestEditable,
  useRequestDetail,
} from "./request-detail-page";
import {
  leaveTypeUnitSwitch,
  stateFromRequest,
  type FormState,
  type LeaveDayRangeStash,
  type LeaveRequestEditHandoff,
} from "./request-form-page";

/** Prototype field pattern (menu-item-sheet.tsx): a bordered row —
 *  muted label left, bold value in read mode or the input in edit
 *  mode on the right. */
export function RequestSheetRow({
  label,
  display,
  editing,
  control,
  required = false,
  error,
  multiline = false,
}: {
  label: string;
  display: ReactNode;
  editing: boolean;
  control?:
    | ((args: {
        id: string;
        labelId: string;
        describedBy: string | undefined;
      }) => ReactNode)
    | undefined;
  required?: boolean;
  error?: string | undefined;
  /** Long-form read values keep their natural left-to-right measure instead
   *  of squeezing into the sheet's right-aligned fact column. */
  multiline?: boolean | undefined;
}) {
  const idBase = useId().replace(/[^A-Za-z0-9_-]/g, "-");
  const controlId = idBase + "-control";
  const labelId = idBase + "-label";
  const errorId = idBase + "-error";
  const stacked = multiline;

  return (
    <div
      className={cn(
        "flex min-h-11 flex-col gap-2 rounded-lg border border-border px-3.5 py-2.5",
        !stacked && "sm:flex-row sm:items-start sm:justify-between sm:gap-4",
      )}
    >
      {editing ? (
        <label
          id={labelId}
          htmlFor={controlId}
          className={cn(
            "shrink-0 text-xs text-muted-foreground",
            !stacked && "sm:pt-1.5",
          )}
        >
          {label}
          {required ? (
            <span className="ml-0.5 text-destructive" aria-hidden="true">
              *
            </span>
          ) : null}
        </label>
      ) : (
        <span
          id={labelId}
          className={cn(
            "shrink-0 text-xs text-muted-foreground",
            !stacked && "sm:pt-1.5",
          )}
        >
          {label}
        </span>
      )}
      {editing ? (
        <div
          className={cn("min-w-0", stacked ? "w-full" : "sm:w-64 sm:shrink-0")}
        >
          {control?.({
            id: controlId,
            labelId,
            describedBy: error === undefined ? undefined : errorId,
          })}
          {error !== undefined && (
            <p
              id={errorId}
              role="alert"
              className={cn(
                "mt-1 text-xs font-medium text-destructive",
                !stacked && "sm:text-right",
              )}
            >
              {error}
            </p>
          )}
        </div>
      ) : (
        <b
          className={cn(
            "min-w-0 text-[13px] font-semibold",
            stacked ? "leading-5" : "sm:pt-0.5 sm:text-right",
          )}
        >
          {display}
        </b>
      )}
    </div>
  );
}

function SheetDetailSkeleton() {
  return (
    <div className="flex-1 overflow-y-auto p-5">
      <div className="flex flex-col items-center border-b border-border pb-6">
        <Skeleton className="h-6 w-40" />
        <Skeleton className="mt-2 h-4 w-32" />
        <Skeleton className="mt-3 h-6 w-20 rounded-full" />
      </div>
      <div className="mt-5 space-y-2.5">
        {Array.from({ length: 6 }, (_, index) => (
          <Skeleton key={`request-sheet-${index}`} className="h-12 w-full" />
        ))}
      </div>
    </div>
  );
}

/**
 * `/leave`'s record sheet — read-by-default like `menu-item-sheet.tsx`:
 * the summary block owns the Edit affordance, fields flip in place, the
 * sticky footer carries Cancel/Save only while editing, and dirty closes
 * route through `UnsavedChangesDialog`. The expand icon is the only
 * in-sheet path to `/leave/requests/:id`.
 */
export function RequestDetailSheet({
  requestId,
  balances,
  onClose,
  onRequestChanged,
}: {
  requestId: string | null;
  balances: EssLeaveBalanceEntry[] | null;
  onClose: () => void;
  onRequestChanged: (request: LeaveRequestDto) => void;
}) {
  const navigate = useNavigate();
  const guardedNav = useGuardedNavigate();
  const expandHref =
    requestId === null ? undefined : `/leave/requests/${requestId}`;
  const {
    request,
    type,
    error,
    actionError,
    acting,
    confirm,
    setConfirm,
    load,
    saveDraft,
    doSubmit,
    doCancel,
    downloadAttachment,
  } = useRequestDetail({
    requestId: requestId ?? undefined,
    balances,
    onRequestChanged,
    onCancelled: onClose,
  });

  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState<FormState | null>(null);
  const [initial, setInitial] = useState<FormState | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [files, setFiles] = useState<File[]>([]);
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  /** Replace-in-progress keeps the saved attachment in form state —
   *  cancelling the picker must never detach it on save; only the
   *  explicit Remove action or a successful upload changes the value. */
  const [replacingAttachment, setReplacingAttachment] = useState(false);
  const uploadGeneration = useRef(0);
  /** The parked day range while an hourly type is active — see
   *  `leaveTypeUnitSwitch`; reseeding the baseline invalidates it. */
  const dayRangeStash = useRef<LeaveDayRangeStash | null>(null);

  /** The loaded request's type may have left eligibility — synthesize
   *  its descriptor so the edit select can keep the stored value. */
  const descriptors = useMemo(() => {
    const map = new Map<string, EssLeaveTypeDescriptor>(
      (balances ?? []).map((entry) => [entry.type.id, entry.type] as const),
    );
    if (request !== null && !map.has(request.leaveTypeId)) {
      map.set(request.leaveTypeId, {
        id: request.leaveTypeId,
        code: request.leaveTypeId.slice(0, 8),
        name: request.leaveTypeId.slice(0, 8),
        color: null,
        unit: request.unit,
        requiresAttachment: false,
        allowHalfDay: request.startHalf !== null || request.endHalf !== null,
      });
    }
    return map;
  }, [balances, request]);
  const descriptorList = useMemo(
    () => [...descriptors.values()],
    [descriptors],
  );
  const availableByType = useMemo(
    () =>
      new Map(
        (balances ?? []).map((entry) => [entry.type.id, entry.available]),
      ),
    [balances],
  );

  /** Request loads/reloads reseed the clean baseline — the same reset
   *  a mid-edit Cancel performs, so saved values never stay dirty. */
  useEffect(() => {
    const next = request === null ? null : stateFromRequest(request);
    setForm(next);
    setInitial(next);
    setEditing(false);
    setErrors({});
    uploadGeneration.current += 1;
    dayRangeStash.current = null;
    setFiles([]);
    setSaving(false);
    setUploading(false);
    setReplacingAttachment(false);
  }, [request]);

  const selectedType =
    form === null ? undefined : descriptors.get(form.leaveTypeId);
  const isHour = selectedType?.unit === "hour";
  const editingReady = editing && form !== null && initial !== null;
  const halfDaysVisible =
    !isHour &&
    (selectedType?.allowHalfDay === true ||
      request?.startHalf === true ||
      request?.endHalf === true);

  const set = <K extends keyof FormState>(key: K, value: FormState[K]) => {
    setForm((current) =>
      current === null ? current : { ...current, [key]: value },
    );
    setErrors((current) => {
      const next = { ...current };
      delete next[key];
      return next;
    });
  };

  const changeLeaveType = (leaveTypeId: string) => {
    const nextType = descriptors.get(leaveTypeId);
    if (form !== null) {
      const toHour = nextType?.unit === "hour" && selectedType?.unit !== "hour";
      const toDay = nextType?.unit !== "hour" && selectedType?.unit === "hour";
      const next = { ...form, leaveTypeId };
      if (toHour || toDay) {
        const switched = leaveTypeUnitSwitch(
          next,
          toHour ? "to-hour" : "to-day",
          dayRangeStash.current,
        );
        dayRangeStash.current = switched.stash;
        setForm(switched.form);
      } else {
        setForm(next);
      }
    }
    setErrors((current) => {
      const next = { ...current };
      delete next.leaveTypeId;
      delete next.date;
      delete next.startDate;
      delete next.endDate;
      return next;
    });
  };

  const resetEdit = () => {
    uploadGeneration.current += 1;
    dayRangeStash.current = null;
    setForm(initial);
    setErrors({});
    setFiles([]);
    setUploading(false);
    setReplacingAttachment(false);
    setEditing(false);
  };

  const sheetDirty =
    editingReady &&
    (JSON.stringify(form) !== JSON.stringify(initial) || uploading);
  const mutationBusy = saving || uploading || acting !== null;
  const guardDialog = useUnsavedChangesGuard(sheetDirty);

  useEffect(() => {
    if (!sheetDirty) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = true;
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [sheetDirty]);

  /** Closing and app-level navigation share the registered unsaved
   *  guard. Mutation lanes freeze every close/expand path. */
  const requestClose = () => {
    if (!mutationBusy) guardedLeave(onClose);
  };

  const openFullPage = () => {
    if (expandHref === undefined || mutationBusy) return;
    if (
      editingReady &&
      form !== null &&
      initial !== null &&
      requestId !== null
    ) {
      // The full-page form continues this exact edit session — nothing
      // is discarded, so the unsaved-changes guard is bypassed ONLY
      // when the handoff payload exists. Every other expand keeps the
      // guarded path (read mode carries no state at all).
      const handoff: LeaveRequestEditHandoff = {
        kind: "leave-request-edit-handoff",
        requestId,
        form,
        initial,
        errors,
        // The session continues on the full page — a parked day range
        // must travel with it or the round trip collapses there.
        dayRangeStash: dayRangeStash.current,
      };
      onClose();
      navigate(`/leave/requests/${requestId}/edit`, { state: handoff });
      return;
    }
    guardedNav(expandHref, onClose);
  };

  const validate = () => {
    if (form === null) return false;
    const next: Record<string, string> = {};
    if (form.leaveTypeId === "") next.leaveTypeId = t("common.required");
    if (isHour) {
      if (form.date === "") next.date = t("common.required");
      const hours = Number(form.hours);
      if (form.hours === "" || !(hours > 0) || hours > 24) {
        next.hours = t("leave.form.error.hoursRequired");
      }
    } else {
      if (form.startDate === "") next.startDate = t("common.required");
      if (form.endDate === "") next.endDate = t("common.required");
      if (
        form.startDate !== "" &&
        form.endDate !== "" &&
        form.endDate < form.startDate
      ) {
        next.endDate = t("leave.form.error.endBeforeStart");
      }
    }
    setErrors(next);
    return Object.keys(next).length === 0;
  };

  const patchBody = (current: FormState) => ({
    leaveTypeId: current.leaveTypeId,
    startDate: isHour ? current.date : current.startDate,
    endDate: isHour ? current.date : current.endDate,
    ...(selectedType?.allowHalfDay === true && !isHour
      ? { startHalf: current.startHalf, endHalf: current.endHalf }
      : {}),
    ...(!selectedType?.allowHalfDay || isHour
      ? { startHalf: false, endHalf: false }
      : {}),
    reason: current.reason.trim() === "" ? null : current.reason.trim(),
    attachmentFileObjectId: current.attachment?.fileObjectId ?? null,
    ...(isHour
      ? { hours: Number(current.hours), unit: "hour" as const }
      : { hours: null, unit: "day" as const }),
  });

  const save = async () => {
    if (request === null || form === null || !validate()) return;
    setSaving(true);
    try {
      const updated = await saveDraft(patchBody(form));
      if (updated !== null) setEditing(false);
    } catch (e) {
      const fields = fieldErrors(e, {
        attachmentFileObjectId: "attachment",
      });
      if (Object.keys(fields).length > 0) {
        setErrors((current) => ({ ...current, ...fields }));
      } else {
        const { message, code } = friendlyErrorWithCode(e);
        setErrors((current) => ({
          ...current,
          _form: code === undefined ? message : `${message} (${code})`,
        }));
      }
    } finally {
      setSaving(false);
    }
  };

  const onFilesChange = async (incoming: File[]) => {
    const generation = ++uploadGeneration.current;
    setFiles(incoming);
    if (incoming.length === 0) {
      // An empty selection is the picker closing without a choice (or a
      // transient chip clearing) — never a detach. Detaching is the
      // explicit Remove action only.
      setUploading(false);
      return;
    }
    setUploading(true);
    setErrors((current) => {
      const next = { ...current };
      delete next.attachment;
      return next;
    });
    try {
      const uploaded = await essLeaveApi.uploadAttachment(incoming[0]!);
      if (generation !== uploadGeneration.current) return;
      set("attachment", {
        fileObjectId: uploaded.id,
        originalName: uploaded.originalName,
        status: uploaded.status,
      });
      // The selection is spent once the descriptor holds the truth —
      // leaving it in the controlled list makes the picker's
      // name+size dedup keep the OLD File object when a replacement
      // selection matches it, so a corrected same-name same-size file
      // would silently re-upload the previous bytes.
      setFiles([]);
      setReplacingAttachment(false);
    } catch (e) {
      if (generation !== uploadGeneration.current) return;
      setFiles([]);
      const { message, code } = friendlyErrorWithCode(e);
      setErrors((current) => ({
        ...current,
        attachment: code === undefined ? message : `${message} (${code})`,
      }));
    } finally {
      if (generation === uploadGeneration.current) setUploading(false);
    }
  };

  return (
    <>
      <Sheet
        open={requestId !== null}
        onOpenChange={(open) => {
          if (!open) requestClose();
        }}
      >
        {requestId === null ? null : (
          <SheetContent
            className="w-[min(540px,100%)] gap-0 p-0"
            expandHref={expandHref}
            expandLabel={t("common.openFullPage")}
            expandDisabled={mutationBusy}
            onExpand={openFullPage}
            onEscapeKeyDown={(event) => {
              if (mutationBusy) event.preventDefault();
            }}
            onPointerDownOutside={(event) => {
              if (mutationBusy) event.preventDefault();
            }}
            onInteractOutside={(event) => {
              if (mutationBusy) event.preventDefault();
            }}
          >
            <div className="sticky top-0 z-10 flex items-center justify-between gap-3 border-b border-border bg-card px-5 py-4">
              <SheetTitle className="truncate text-base font-semibold normal-case tracking-tight text-foreground">
                {t("leave.detail.sheetTitle")}
              </SheetTitle>
              <SheetCloseButton disabled={mutationBusy} />
            </div>
            <SheetDescription>{t("leave.detail.section")}</SheetDescription>

            {error !== null ? (
              <div className="flex-1 overflow-y-auto p-5">
                <EmptyState
                  icon={CalendarOff}
                  title={
                    error instanceof ApiError && error.status === 404
                      ? t("leave.detail.notFound.title")
                      : friendlyErrorWithCode(error).message
                  }
                  description={
                    error instanceof ApiError && error.status === 404
                      ? t("leave.detail.notFound.description")
                      : friendlyErrorWithCode(error).code
                  }
                  action={
                    <div className="flex items-center gap-2">
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={requestClose}
                      >
                        {t("common.close")}
                      </Button>
                      <Button size="sm" onClick={() => void load()}>
                        {t("common.retry")}
                      </Button>
                    </div>
                  }
                />
              </div>
            ) : request === null ? (
              <SheetDetailSkeleton />
            ) : (
              <>
                <div className="flex flex-col items-center border-b border-border px-5 py-6 text-center">
                  <h3 className="text-lg font-semibold tracking-tight">
                    {type?.name ?? request.leaveTypeId.slice(0, 8)}
                  </h3>
                  <p className="mt-0.5 text-sm text-muted-foreground">
                    {formatBizRange(request.startDate, request.endDate)}
                  </p>
                  <span className="mt-2.5">
                    <RequestStatusPill status={request.status} />
                  </span>
                  {requestEditable(request) && !editingReady ? (
                    <div className="mt-4">
                      <Button
                        variant="secondary"
                        className="h-9"
                        onClick={() => setEditing(true)}
                      >
                        <Pencil size={15} aria-hidden="true" />
                        {t("leave.detail.edit")}
                      </Button>
                    </div>
                  ) : null}
                </div>

                <div tabIndex={0} className="flex-1 overflow-y-auto p-5">
                  <span className="text-[10px] font-bold uppercase tracking-[0.12em] text-muted-foreground">
                    {t("leave.detail.section")}
                  </span>
                  <div className="mt-3 space-y-2.5">
                    <RequestSheetRow
                      label={t("leave.requests.col.type")}
                      display={
                        <LeaveTypeChip
                          color={type?.color ?? null}
                          label={type?.name ?? request.leaveTypeId.slice(0, 8)}
                        />
                      }
                      editing={editingReady}
                      required
                      error={errors["leaveTypeId"]}
                      control={({ id, describedBy }) => (
                        <Select
                          value={form?.leaveTypeId ?? ""}
                          onValueChange={changeLeaveType}
                        >
                          <SelectTrigger
                            id={id}
                            aria-describedby={describedBy}
                            aria-invalid={errors["leaveTypeId"] !== undefined}
                            className="h-8 w-full text-[13px] sm:w-64"
                          >
                            <SelectValue
                              placeholder={t(
                                "leave.form.field.leaveType.placeholder",
                              )}
                            />
                          </SelectTrigger>
                          <SelectContent>
                            {descriptorList.map((descriptor) => (
                              <SelectItem
                                key={descriptor.id}
                                value={descriptor.id}
                              >
                                {descriptor.name} ·{" "}
                                {descriptor.unit === "hour"
                                  ? t("leave.units.hour", { count: 2 })
                                  : t("leave.units.day", { count: 2 })}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      )}
                    />
                    {form !== null &&
                    availableByType.has(form.leaveTypeId) &&
                    editingReady ? (
                      <p className="-mt-1 text-right text-xs text-muted-foreground">
                        {t("leave.form.balanceHint", {
                          available: availableByType.get(form.leaveTypeId)!,
                          unit: t(`leave.units.${isHour ? "hour" : "day"}`, {
                            count: availableByType.get(form.leaveTypeId)!,
                          }),
                        })}
                      </p>
                    ) : null}

                    {isHour ? (
                      <>
                        <RequestSheetRow
                          label={t("leave.form.field.date")}
                          display={formatBizDate(request.startDate)}
                          editing={editingReady}
                          required
                          error={errors["date"] ?? errors["startDate"]}
                          control={({ id, describedBy }) => (
                            <DatePicker
                              id={id}
                              value={
                                form?.date
                                  ? pickerDateFromBiz(form.date)
                                  : undefined
                              }
                              onChange={(date) =>
                                set(
                                  "date",
                                  date === undefined
                                    ? ""
                                    : bizDateFromPicker(date),
                                )
                              }
                              aria-describedby={describedBy}
                              aria-invalid={
                                (errors["date"] ?? errors["startDate"]) !==
                                undefined
                              }
                              className="h-8 w-full text-[13px] sm:w-64"
                            />
                          )}
                        />
                        <RequestSheetRow
                          label={t("leave.form.field.hours")}
                          display={amountLabel(request.hours, "hour")}
                          editing={editingReady}
                          required
                          error={errors["hours"]}
                          control={({ id, describedBy }) => (
                            <Input
                              id={id}
                              type="number"
                              min={0.25}
                              max={24}
                              step={0.25}
                              value={form?.hours ?? ""}
                              onChange={(event) =>
                                set("hours", event.target.value)
                              }
                              aria-describedby={describedBy}
                              aria-invalid={errors["hours"] !== undefined}
                              className="h-8 w-full text-right text-[13px] sm:w-64"
                            />
                          )}
                        />
                      </>
                    ) : (
                      <>
                        <RequestSheetRow
                          label={t("leave.form.field.startDate")}
                          display={formatBizDate(request.startDate)}
                          editing={editingReady}
                          required
                          error={errors["startDate"]}
                          control={({ id, describedBy }) => (
                            <DatePicker
                              id={id}
                              value={
                                form?.startDate
                                  ? pickerDateFromBiz(form.startDate)
                                  : undefined
                              }
                              onChange={(date) =>
                                set(
                                  "startDate",
                                  date === undefined
                                    ? ""
                                    : bizDateFromPicker(date),
                                )
                              }
                              aria-describedby={describedBy}
                              aria-invalid={errors["startDate"] !== undefined}
                              className="h-8 w-full text-[13px] sm:w-64"
                            />
                          )}
                        />
                        <RequestSheetRow
                          label={t("leave.form.field.endDate")}
                          display={formatBizDate(request.endDate)}
                          editing={editingReady}
                          required
                          error={errors["endDate"]}
                          control={({ id, describedBy }) => (
                            <DatePicker
                              id={id}
                              value={
                                form?.endDate
                                  ? pickerDateFromBiz(form.endDate)
                                  : undefined
                              }
                              onChange={(date) =>
                                set(
                                  "endDate",
                                  date === undefined
                                    ? ""
                                    : bizDateFromPicker(date),
                                )
                              }
                              aria-describedby={describedBy}
                              aria-invalid={errors["endDate"] !== undefined}
                              className="h-8 w-full text-[13px] sm:w-64"
                            />
                          )}
                        />
                      </>
                    )}

                    {halfDaysVisible ? (
                      selectedType?.allowHalfDay === true && editingReady ? (
                        <RequestSheetRow
                          label={t("leave.detail.field.halves")}
                          display={
                            halfDayLabel(request) ?? t("common.notApplicable")
                          }
                          editing
                          control={({ labelId, describedBy }) => (
                            <div
                              role="group"
                              aria-labelledby={labelId}
                              aria-describedby={describedBy}
                              className="flex w-full flex-col items-start gap-2 text-left text-[13px] sm:w-64"
                            >
                              <label className="flex items-center gap-2">
                                <Checkbox
                                  checked={form?.startHalf === true}
                                  onCheckedChange={(value) =>
                                    set("startHalf", value === true)
                                  }
                                />
                                {t("leave.detail.field.halves.start")}
                              </label>
                              <label className="flex items-center gap-2">
                                <Checkbox
                                  checked={form?.endHalf === true}
                                  onCheckedChange={(value) =>
                                    set("endHalf", value === true)
                                  }
                                />
                                {t("leave.detail.field.halves.end")}
                              </label>
                            </div>
                          )}
                        />
                      ) : (
                        <RequestSheetRow
                          label={t("leave.detail.field.halves")}
                          display={
                            halfDayLabel(request) ?? t("common.notApplicable")
                          }
                          editing={false}
                        />
                      )
                    ) : null}

                    <RequestSheetRow
                      label={t("leave.requests.col.amount")}
                      display={requestAmount(request)}
                      editing={false}
                    />
                    <RequestSheetRow
                      label={t("leave.detail.field.status")}
                      display={<RequestStatusPill status={request.status} />}
                      editing={false}
                    />
                    <RequestSheetRow
                      label={t("leave.detail.field.created")}
                      display={formatInstant(request.createdAt)}
                      editing={false}
                    />
                    {request.decidedAt !== null && (
                      <RequestSheetRow
                        label={t("leave.detail.field.decidedAt")}
                        display={formatInstant(request.decidedAt)}
                        editing={false}
                      />
                    )}
                    <RequestSheetRow
                      label={t("leave.requests.col.reason")}
                      display={
                        <span className="break-words whitespace-pre-wrap">
                          {request.reason ?? t("common.notApplicable")}
                        </span>
                      }
                      editing={editingReady}
                      multiline
                      error={errors["reason"]}
                      control={({ id, describedBy }) => (
                        <Textarea
                          id={id}
                          rows={3}
                          maxLength={2000}
                          placeholder={t("leave.form.field.reason.placeholder")}
                          value={form?.reason ?? ""}
                          onChange={(event) =>
                            set("reason", event.target.value)
                          }
                          aria-describedby={describedBy}
                          aria-invalid={errors["reason"] !== undefined}
                          className="w-full text-[13px]"
                        />
                      )}
                    />
                  </div>

                  {editingReady && selectedType !== undefined ? (
                    <Field
                      label={t("leave.form.field.attachment")}
                      required={selectedType.requiresAttachment}
                      description={
                        selectedType.requiresAttachment
                          ? t("leave.form.field.attachment.required")
                          : t("leave.form.field.attachment.hint")
                      }
                      error={errors["attachment"]}
                      className="mt-5 border-t border-border pt-5"
                    >
                      {form?.attachment === null ||
                      form?.attachment === undefined ||
                      replacingAttachment ? (
                        <div className="grid gap-2">
                          <FileUpload
                            files={files}
                            onFilesChange={(incoming) =>
                              void onFilesChange(incoming)
                            }
                            multiple={false}
                            hint={
                              uploading
                                ? t("leave.form.attachment.uploading")
                                : undefined
                            }
                          />
                          {replacingAttachment &&
                          form?.attachment !== null &&
                          form?.attachment !== undefined ? (
                            <Button
                              variant="ghost"
                              size="sm"
                              className="justify-self-start"
                              onClick={() => {
                                uploadGeneration.current += 1;
                                setReplacingAttachment(false);
                                setFiles([]);
                                setUploading(false);
                              }}
                            >
                              {t("leave.form.attachment.keepCurrent")}
                            </Button>
                          ) : null}
                        </div>
                      ) : (
                        <div className="flex items-center gap-3 rounded-lg border border-border px-3.5 py-2.5">
                          <Paperclip
                            size={15}
                            className="shrink-0 text-muted-foreground"
                            aria-hidden="true"
                          />
                          <span className="min-w-0 flex-1 truncate text-[13px] font-semibold">
                            {form.attachment.originalName}
                          </span>
                          <AttachmentStatusBadge
                            status={form.attachment.status}
                          />
                          <Button
                            variant="secondary"
                            size="sm"
                            onClick={() => setReplacingAttachment(true)}
                          >
                            {t("leave.form.attachment.change")}
                          </Button>
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => {
                              uploadGeneration.current += 1;
                              set("attachment", null);
                              setFiles([]);
                              setUploading(false);
                            }}
                          >
                            {t("leave.form.attachment.remove")}
                          </Button>
                        </div>
                      )}
                    </Field>
                  ) : null}

                  <RequestDetailExtras
                    request={request}
                    actionError={actionError}
                    onDownloadAttachment={() => void downloadAttachment()}
                    compact
                    showAttachment={!editingReady}
                  />
                </div>

                {errors["_form"] !== undefined && (
                  <div className="shrink-0 px-5 pt-3.5">
                    <Alert tone="danger">{errors["_form"]}</Alert>
                  </div>
                )}

                {editingReady ? (
                  <div className="flex items-center justify-end gap-2.5 border-t border-border px-5 py-3.5">
                    <Button
                      variant="ghost"
                      disabled={mutationBusy}
                      onClick={resetEdit}
                    >
                      {t("common.cancel")}
                    </Button>
                    <Button
                      variant="accent"
                      className="font-bold"
                      disabled={mutationBusy}
                      onClick={() => void save()}
                    >
                      {saving ? t("leave.form.saving") : t("common.save")}
                    </Button>
                  </div>
                ) : (
                  <RequestDetailActions
                    request={request}
                    acting={acting}
                    className="border-t border-border px-5 py-3.5"
                    onEdit={() => setEditing(true)}
                    onSubmitIntent={() => setConfirm("submit")}
                    onCancelIntent={() => setConfirm("cancel")}
                    showEdit={false}
                  />
                )}
              </>
            )}
            <RequestDetailDialogs
              confirm={confirm}
              setConfirm={setConfirm}
              onCancel={() => void doCancel()}
              onSubmit={() => void doSubmit()}
            />
          </SheetContent>
        )}
      </Sheet>
      {guardDialog}
    </>
  );
}
