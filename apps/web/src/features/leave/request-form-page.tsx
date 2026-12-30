import {
  Alert,
  Button,
  Card,
  CardContent,
  Checkbox,
  DatePicker,
  Field,
  FileUpload,
  Input,
  PageIntro,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Skeleton,
  Textarea,
} from "@myofficehrm/ui";
import { Paperclip } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate, useParams } from "react-router";

import { useGuardedNavigate } from "../../hooks/use-guarded-navigate";
import { useUnsavedChangesGuard } from "../../hooks/use-unsaved-changes-guard";
import { t } from "../../i18n";
import { friendlyErrorWithCode, fieldErrors } from "../../lib/api-error";
import { bizDateFromPicker, pickerDateFromBiz } from "../../lib/business-dates";
import { essLeaveApi } from "../../services/ess-leave";
import type {
  EssLeaveTypeDescriptor,
  LeaveRequestDto,
} from "../../types/leave";
import { AttachmentStatusBadge } from "./components";

/** One staged attachment — the FileObject descriptor the form binds. */
export interface StagedAttachment {
  fileObjectId: string;
  originalName: string;
  status: string;
}

export interface FormState {
  leaveTypeId: string;
  startDate: string;
  endDate: string;
  /** Hour-unit requests carry a single business date. */
  date: string;
  hours: string;
  startHalf: boolean;
  endHalf: boolean;
  reason: string;
  attachment: StagedAttachment | null;
}

const EMPTY: FormState = {
  leaveTypeId: "",
  startDate: "",
  endDate: "",
  date: "",
  hours: "",
  startHalf: false,
  endHalf: false,
  reason: "",
  attachment: null,
};

/** A request's stored fields → the form's edit state. */
export function stateFromRequest(r: LeaveRequestDto): FormState {
  return {
    leaveTypeId: r.leaveTypeId,
    startDate: r.startDate,
    endDate: r.endDate,
    date: r.startDate,
    hours: r.hours === null ? "" : String(r.hours),
    startHalf: r.startHalf === true,
    endHalf: r.endHalf === true,
    reason: r.reason ?? "",
    attachment:
      r.attachment === undefined
        ? null
        : {
            fileObjectId: r.attachment.fileObjectId,
            originalName: r.attachment.originalName,
            status: r.attachment.status,
          },
  };
}

/** The day-range state parked while an hourly type is active. Without
 *  it the round trip day → hour → day collapses a multi-day range onto
 *  the seeded single date even when the employee never touched the
 *  hourly date — silently shortening the leave on save. */
export interface LeaveDayRangeStash {
  startDate: string;
  endDate: string;
  startHalf: boolean;
  endHalf: boolean;
  /** The hourly date the to-hour transition seeded — the range is only
   *  restored while this survives unedited; an edited hourly date is a
   *  deliberate re-anchoring and wins instead. */
  seededDate: string;
}

/** Unit-switch date/half-day transition shared by both editors (the
 *  full-page form and the detail sheet must not drift). Pure: the
 *  component owns the stash in a ref across renders and clears it
 *  whenever the form reseeds from the server. */
export function leaveTypeUnitSwitch(
  current: FormState,
  direction: "to-hour" | "to-day",
  stash: LeaveDayRangeStash | null,
): { form: FormState; stash: LeaveDayRangeStash | null } {
  if (direction === "to-hour") {
    return {
      form: {
        ...current,
        date: current.startDate,
        startHalf: false,
        endHalf: false,
      },
      stash: {
        startDate: current.startDate,
        endDate: current.endDate,
        startHalf: current.startHalf,
        endHalf: current.endHalf,
        seededDate: current.startDate,
      },
    };
  }
  if (stash !== null && current.date === stash.seededDate) {
    return {
      form: {
        ...current,
        startDate: stash.startDate,
        endDate: stash.endDate,
        startHalf: stash.startHalf,
        endHalf: stash.endHalf,
      },
      stash: null,
    };
  }
  // No stash (a genuinely hourly record switching to days) or an edited
  // hourly date — the single date is all the employee ever expressed.
  return {
    form: {
      ...current,
      startDate: current.date,
      endDate: current.date,
      startHalf: false,
      endHalf: false,
    },
    stash: null,
  };
}

/** The `/leave` sheet's expansion handoff — the whole edit session
 *  (unsaved fields, the clean baseline `initial` dirty detection
 *  compares against, and the visible validation errors) travelling in
 *  router location state so expanding mid-edit continues the session
 *  on the full-page form instead of discarding it. */
export interface LeaveRequestEditHandoff {
  kind: "leave-request-edit-handoff";
  requestId: string;
  form: FormState;
  initial: FormState;
  errors: Record<string, string>;
  /** The parked day range when the sheet is mid unit-switch — the
   *  session continues on the full page, so the round-trip restoration
   *  must survive the expansion too. */
  dayRangeStash?: LeaveDayRangeStash | null;
}

/** Shape-checks are deliberately shallow — the producer is the in-app
 *  sheet — but a missing/mismatched payload must fall back to the
 *  canonical draft state, never crash or clone nonsense. */
export function leaveEditHandoffFromState(
  state: unknown,
  requestId: string | undefined,
): LeaveRequestEditHandoff | null {
  if (typeof state !== "object" || state === null) return null;
  const candidate = state as Partial<LeaveRequestEditHandoff>;
  if (candidate.kind !== "leave-request-edit-handoff") return null;
  if (typeof candidate.requestId !== "string") return null;
  if (candidate.requestId !== requestId) return null;
  if (typeof candidate.form !== "object" || candidate.form === null) {
    return null;
  }
  if (typeof candidate.initial !== "object" || candidate.initial === null) {
    return null;
  }
  // A malformed stash never poisons the handoff — worst case the round
  // trip falls back to collapsing, exactly like a session without one.
  const stash = candidate.dayRangeStash;
  const validStash =
    typeof stash === "object" &&
    stash !== null &&
    typeof stash.startDate === "string" &&
    typeof stash.endDate === "string" &&
    typeof stash.seededDate === "string"
      ? stash
      : null;
  return {
    kind: "leave-request-edit-handoff",
    requestId: candidate.requestId,
    form: candidate.form,
    initial: candidate.initial,
    errors:
      typeof candidate.errors === "object" && candidate.errors !== null
        ? candidate.errors
        : {},
    dayRangeStash: validStash,
  };
}

/**
 * `/leave/new` + `/leave/requests/:id/edit` — the descriptor-driven
 * request form (P3-T9; leave.md §8.1's draft/submit pair). EVERY
 * unit/shape decision reads the balances enumeration's type block —
 * `unit` picks day-range vs hour-single-date fields, `allowHalfDay`
 * renders the edge halves, `requiresAttachment` marks the upload
 * required at submit; a hardcoded field set breaks on the first
 * hour-unit type.
 *
 * The chargeable amount is deliberately NOT estimated client-side —
 * §5.2's computation needs the work schedule + holiday calendar the
 * client can't see; faking precision is worse than showing nothing.
 * The server's frozen `amount` renders on the detail page after
 * submit (decision recorded for the card's evidence).
 */
export function RequestFormPage({ edit = false }: { edit?: boolean }) {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const location = useLocation();
  const guardedNav = useGuardedNavigate();
  /** The sheet's expansion handoff is a mount-time input: captured once
   *  so the consume-and-clear navigation below can't re-read it, and so
   *  a re-render never re-applies it over the user's newer edits. */
  const handoffRef = useRef<LeaveRequestEditHandoff | null>(null);
  const handoffCaptured = useRef(false);
  if (!handoffCaptured.current) {
    handoffCaptured.current = true;
    handoffRef.current = leaveEditHandoffFromState(location.state, id);
  }

  const [descriptors, setDescriptors] = useState<Map<
    string,
    EssLeaveTypeDescriptor
  > | null>(null);
  const [availableByType, setAvailableByType] = useState<Map<string, number>>(
    new Map(),
  );
  const [request, setRequest] = useState<LeaveRequestDto | null>(null);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [form, setForm] = useState<FormState>(EMPTY);
  const [initial, setInitial] = useState<FormState>(EMPTY);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [topError, setTopError] = useState<{
    message: string;
    code?: string;
  }>();
  const [submitting, setSubmitting] = useState<"draft" | "submitted" | null>(
    null,
  );
  const [uploading, setUploading] = useState(false);
  const [files, setFiles] = useState<File[]>([]);
  /** Replace-in-progress keeps the saved attachment in form state —
   *  cancelling the picker must never detach it on save; only the
   *  explicit Remove action or a successful upload changes the value. */
  const [replacingAttachment, setReplacingAttachment] = useState(false);
  const uploadGeneration = useRef(0);
  /** The parked day range while an hourly type is active — see
   *  `leaveTypeUnitSwitch`. The ref starts null per editing session
   *  (or carries the sheet's stash in through the expansion handoff);
   *  saves/creates navigate away, so no mounted reseed can go stale. */
  const dayRangeStash = useRef<LeaveDayRangeStash | null>(null);
  /** One key per logical create — retries replay, never double-mint
   *  (F-LEAVE-3); regenerated after each successful mutation. */
  const idempotencyKey = useRef(crypto.randomUUID());

  const dirty = JSON.stringify(form) !== JSON.stringify(initial);
  const guardDialog = useUnsavedChangesGuard(dirty);

  const type = form.leaveTypeId
    ? descriptors?.get(form.leaveTypeId)
    : undefined;
  const isHour = type?.unit === "hour";

  // ── Load: descriptors from balances; the draft itself when editing ──
  useEffect(() => {
    let mounted = true;
    Promise.all([
      essLeaveApi.balances(),
      edit && id !== undefined
        ? essLeaveApi.getRequest(id)
        : Promise.resolve(null),
    ])
      .then(([b, r]) => {
        if (!mounted) return;
        const map = new Map(b.items.map((e) => [e.type.id, e.type] as const));
        setAvailableByType(
          new Map(b.items.map((e) => [e.type.id, e.available] as const)),
        );
        if (r !== null) {
          // The draft's type may have left eligibility since — keep it
          // selectable with a synthesized descriptor so the draft
          // still renders truthfully.
          if (!map.has(r.leaveTypeId)) {
            map.set(r.leaveTypeId, {
              id: r.leaveTypeId,
              code: r.leaveTypeId.slice(0, 8),
              name: r.leaveTypeId.slice(0, 8),
              color: null,
              unit: r.unit,
              requiresAttachment: false,
              allowHalfDay: r.startHalf !== null || r.endHalf !== null,
            });
          }
          if (r.status !== "draft") {
            // A non-draft is immutable — bounce to the detail view. A
            // handoff dies here too: the record is no longer editable,
            // so its unsaved state is correctly abandoned.
            guardedNav(`/leave/requests/${r.id}`);
            return;
          }
          setRequest(r);
          const handoff = handoffRef.current;
          if (handoff !== null) {
            handoffRef.current = null;
            setForm(handoff.form);
            setInitial(handoff.initial);
            setErrors(handoff.errors);
            dayRangeStash.current = handoff.dayRangeStash ?? null;
            // Consume-and-clear: the payload must not survive in the
            // history entry — a later reload or Back re-entry would
            // otherwise re-apply state the user may have saved or
            // discarded since.
            navigate(".", { replace: true, state: null });
          } else {
            const s = stateFromRequest(r);
            setForm(s);
            setInitial(s);
          }
        }
        setDescriptors(map);
      })
      .catch((e) => {
        if (mounted) setLoadError(e);
      });
    return () => {
      mounted = false;
    };
    // `guardedNav` is stable-by-mount; the effect keys on the route
    // params only — a re-render must never re-read the draft.
  }, [edit, id]);

  const set = <K extends keyof FormState>(key: K, value: FormState[K]) => {
    setForm((f) => ({ ...f, [key]: value }));
    setErrors((e) => {
      const next = { ...e };
      delete next[key];
      return next;
    });
  };

  const changeLeaveType = (leaveTypeId: string) => {
    const nextType = descriptors?.get(leaveTypeId);
    const toHour = nextType?.unit === "hour" && type?.unit !== "hour";
    const toDay = nextType?.unit !== "hour" && type?.unit === "hour";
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
    setErrors((e) => {
      const next = { ...e };
      delete next.leaveTypeId;
      delete next.date;
      delete next.startDate;
      delete next.endDate;
      return next;
    });
  };

  /** The shared field set — create + PATCH both carry it, but the
   *  shapes differ on `hours`: create's shape is `optional` (absent
   *  on a day request), PATCH's is `nullish` and the `null` is
   *  REQUIRED to clear a stored charge on an hour→day switch (the
   *  updateDraftRequestBody contract). */
  const sharedFields = (f: FormState) => ({
    leaveTypeId: f.leaveTypeId,
    startDate: isHour ? f.date : f.startDate,
    endDate: isHour ? f.date : f.endDate,
    ...(type?.allowHalfDay && !isHour
      ? { startHalf: f.startHalf, endHalf: f.endHalf }
      : {}),
    reason: f.reason.trim() === "" ? null : f.reason.trim(),
    attachmentFileObjectId: f.attachment?.fileObjectId ?? null,
  });

  const createBody = (f: FormState) => ({
    ...sharedFields(f),
    ...(isHour
      ? { hours: Number(f.hours), unit: "hour" as const }
      : { unit: "day" as const }),
  });

  const patchBody = (f: FormState) => ({
    ...sharedFields(f),
    // PATCH preserves omitted fields — a stored half-day flag would
    // survive a switch to a no-half/hour type (whose controls hide) and
    // trip LEAVE_HALF_DAY_NOT_ALLOWED on the merged shape. Send the
    // explicit clear so the hidden state can't ride the type change.
    ...(!type?.allowHalfDay || isHour
      ? { startHalf: false, endHalf: false }
      : {}),
    ...(isHour
      ? { hours: Number(f.hours), unit: "hour" as const }
      : { hours: null, unit: "day" as const }),
  });

  const validate = (submit: boolean): boolean => {
    const next: Record<string, string> = {};
    if (form.leaveTypeId === "") next.leaveTypeId = t("common.required");
    if (isHour) {
      if (form.date === "") next.date = t("common.required");
      const h = Number(form.hours);
      if (form.hours === "" || !(h > 0) || h > 24) {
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
    if (submit && form.reason.trim() === "") {
      next.reason = t("leave.form.error.reasonRequired");
    }
    if (submit && type?.requiresAttachment === true && !form.attachment) {
      next.attachment = t("leave.form.error.attachmentRequired");
    }
    setErrors(next);
    return Object.keys(next).length === 0;
  };

  const onSubmit = async (submit: boolean) => {
    setTopError(undefined);
    if (!validate(submit)) return;
    setSubmitting(submit ? "submitted" : "draft");
    try {
      if (edit && request !== null) {
        const updated = await essLeaveApi.updateDraft(
          request.id,
          patchBody(form),
        );
        setRequest(updated);
        if (submit) {
          const submitted = await essLeaveApi.submitRequest(updated.id);
          // Persisted — a guardedNav would consult the still-dirty
          // flag (state commits after this call) and intercept the
          // redirect with a phantom "unsaved" prompt.
          navigate(`/leave/requests/${submitted.id}`);
        } else {
          const s = stateFromRequest(updated);
          setForm(s);
          setInitial(s);
          navigate(`/leave/requests/${updated.id}`);
        }
      } else {
        const created = await essLeaveApi.createRequest(
          { ...createBody(form), status: submit ? "submitted" : "draft" },
          idempotencyKey.current,
        );
        idempotencyKey.current = crypto.randomUUID();
        // Same reasoning as the submit leg — the row is persisted;
        // bypass the still-dirty guard for the redirect itself.
        navigate(`/leave/requests/${created.id}`);
      }
    } catch (e) {
      const fields = fieldErrors(e, {
        attachmentFileObjectId: "attachment",
      });
      if (Object.keys(fields).length > 0) {
        setErrors((prev) => ({ ...prev, ...fields }));
      } else {
        setTopError(friendlyErrorWithCode(e));
      }
      // The key stays pinned across the retry — same logical submit.
    } finally {
      setSubmitting(null);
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
    setErrors((e) => {
      const next = { ...e };
      delete next.attachment;
      return next;
    });
    try {
      const fo = await essLeaveApi.uploadAttachment(incoming[0]!);
      if (generation !== uploadGeneration.current) return;
      set("attachment", {
        fileObjectId: fo.id,
        originalName: fo.originalName,
        status: fo.status,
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
      setErrors((prev) => ({
        ...prev,
        attachment: code ? `${message} (${code})` : message,
      }));
    } finally {
      if (generation === uploadGeneration.current) setUploading(false);
    }
  };

  const descriptorList = useMemo(
    () => [...(descriptors?.values() ?? [])],
    [descriptors],
  );

  if (loadError !== null) {
    const { message, code } = friendlyErrorWithCode(loadError);
    return (
      <div className="space-y-6">
        <PageIntro eyebrow={t("leave.eyebrow")} title={t("leave.title")} />
        <Card>
          <CardContent className="py-10 text-center">
            <p className="text-sm font-medium">{message}</p>
            {code && (
              <p className="mt-1 font-mono text-[11px] text-muted-foreground">
                {code}
              </p>
            )}
            <Button
              variant="secondary"
              size="sm"
              className="mt-4"
              onClick={() => guardedNav("/leave")}
            >
              {t("common.back")}
            </Button>
          </CardContent>
        </Card>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <PageIntro
        eyebrow={t("leave.eyebrow")}
        title={edit ? t("leave.form.title.edit") : t("leave.form.title.new")}
        description={t("leave.form.description")}
      />

      {descriptors === null ? (
        <Card className="space-y-4 p-6">
          <Skeleton className="h-9 w-72" />
          <Skeleton className="h-9 w-52" />
          <Skeleton className="h-24 w-full" />
        </Card>
      ) : (
        <Card className="max-w-3xl p-6">
          <div className="grid gap-5">
            {descriptorList.length === 0 && !edit && (
              <p role="alert" className="text-xs font-medium text-destructive">
                {t("leave.form.error.noEligibleTypes")}
              </p>
            )}

            <Field
              label={t("leave.form.field.leaveType")}
              htmlFor="leave-type"
              required
              error={errors["leaveTypeId"]}
            >
              <Select value={form.leaveTypeId} onValueChange={changeLeaveType}>
                <SelectTrigger
                  id="leave-type"
                  aria-invalid={errors["leaveTypeId"] !== undefined}
                >
                  <SelectValue
                    placeholder={t("leave.form.field.leaveType.placeholder")}
                  />
                </SelectTrigger>
                <SelectContent>
                  {descriptorList.map((d) => (
                    <SelectItem key={d.id} value={d.id}>
                      {d.name} ·{" "}
                      {d.unit === "hour"
                        ? t("leave.units.hour", { count: 2 })
                        : t("leave.units.day", { count: 2 })}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {form.leaveTypeId !== "" &&
                availableByType.has(form.leaveTypeId) && (
                  <p className="mt-1.5 text-xs text-muted-foreground">
                    {t("leave.form.balanceHint", {
                      available: availableByType.get(form.leaveTypeId)!,
                      unit: t(`leave.units.${isHour ? "hour" : "day"}`, {
                        count: availableByType.get(form.leaveTypeId)!,
                      }),
                    })}
                  </p>
                )}
            </Field>

            {type === undefined ? (
              <p className="text-sm text-muted-foreground">
                {t("leave.form.pickType")}
              </p>
            ) : isHour ? (
              <div className="grid gap-5 sm:grid-cols-2">
                <Field
                  label={t("leave.form.field.date")}
                  htmlFor="date"
                  required
                  error={errors["date"] ?? errors["startDate"]}
                >
                  <DatePicker
                    id="date"
                    value={form.date ? pickerDateFromBiz(form.date) : undefined}
                    onChange={(d) => set("date", d ? bizDateFromPicker(d) : "")}
                    aria-invalid={
                      (errors["date"] ?? errors["startDate"]) !== undefined
                    }
                  />
                </Field>
                <Field
                  label={t("leave.form.field.hours")}
                  htmlFor="hours"
                  required
                  description={t("leave.form.field.hours.hint")}
                  error={errors["hours"]}
                >
                  <Input
                    id="hours"
                    type="number"
                    min={0.25}
                    max={24}
                    step={0.25}
                    value={form.hours}
                    onChange={(e) => set("hours", e.target.value)}
                    aria-invalid={errors["hours"] !== undefined}
                  />
                </Field>
              </div>
            ) : (
              <div className="grid gap-5">
                <div className="grid gap-5 sm:grid-cols-2">
                  <Field
                    label={t("leave.form.field.startDate")}
                    htmlFor="startDate"
                    required
                    error={errors["startDate"]}
                  >
                    <DatePicker
                      id="startDate"
                      value={
                        form.startDate
                          ? pickerDateFromBiz(form.startDate)
                          : undefined
                      }
                      onChange={(d) =>
                        set("startDate", d ? bizDateFromPicker(d) : "")
                      }
                      aria-invalid={errors["startDate"] !== undefined}
                    />
                  </Field>
                  <Field
                    label={t("leave.form.field.endDate")}
                    htmlFor="endDate"
                    required
                    error={errors["endDate"]}
                  >
                    <DatePicker
                      id="endDate"
                      value={
                        form.endDate
                          ? pickerDateFromBiz(form.endDate)
                          : undefined
                      }
                      onChange={(d) =>
                        set("endDate", d ? bizDateFromPicker(d) : "")
                      }
                      aria-invalid={errors["endDate"] !== undefined}
                    />
                  </Field>
                </div>
                {type.allowHalfDay && (
                  <div className="flex flex-wrap gap-6">
                    <label className="flex items-center gap-2 text-sm">
                      <Checkbox
                        checked={form.startHalf}
                        onCheckedChange={(v) => set("startHalf", v === true)}
                      />
                      {t("leave.form.half.start")}
                    </label>
                    <label className="flex items-center gap-2 text-sm">
                      <Checkbox
                        checked={form.endHalf}
                        onCheckedChange={(v) => set("endHalf", v === true)}
                      />
                      {t("leave.form.half.end")}
                    </label>
                  </div>
                )}
              </div>
            )}

            {type !== undefined && (
              <>
                <Field
                  label={t("leave.form.field.reason")}
                  htmlFor="reason"
                  description={t("leave.form.field.reason.requiredForSubmit")}
                  error={errors["reason"]}
                >
                  <Textarea
                    id="reason"
                    rows={3}
                    maxLength={2000}
                    placeholder={t("leave.form.field.reason.placeholder")}
                    value={form.reason}
                    onChange={(e) => set("reason", e.target.value)}
                    aria-invalid={errors["reason"] !== undefined}
                  />
                </Field>

                <Field
                  label={t("leave.form.field.attachment")}
                  required={type.requiresAttachment}
                  description={
                    type.requiresAttachment
                      ? t("leave.form.field.attachment.required")
                      : t("leave.form.field.attachment.hint")
                  }
                  error={errors["attachment"]}
                >
                  {form.attachment === null || replacingAttachment ? (
                    <div className="grid gap-2">
                      <FileUpload
                        files={files}
                        onFilesChange={onFilesChange}
                        multiple={false}
                        hint={
                          uploading
                            ? t("leave.form.attachment.uploading")
                            : undefined
                        }
                      />
                      {replacingAttachment && form.attachment !== null ? (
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
                      <AttachmentStatusBadge status={form.attachment.status} />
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

                <p className="text-xs text-muted-foreground">
                  {t("leave.form.chargeableNote")}
                </p>
              </>
            )}

            {topError && (
              <Alert tone="danger">
                {topError.message}
                {topError.code && (
                  <span className="ml-1.5 font-mono text-[10px] text-muted-foreground">
                    {topError.code}
                  </span>
                )}
              </Alert>
            )}

            <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border pt-5">
              <Button
                variant="secondary"
                disabled={submitting !== null || uploading}
                onClick={() => onSubmit(false)}
              >
                {submitting === "draft"
                  ? t("leave.form.saving")
                  : t("leave.form.saveDraft")}
              </Button>
              <Button
                variant="primary"
                disabled={
                  submitting !== null ||
                  uploading ||
                  (descriptorList.length === 0 && !edit)
                }
                onClick={() => onSubmit(true)}
              >
                {submitting === "submitted"
                  ? t("leave.form.submitting")
                  : t("leave.form.submit")}
              </Button>
            </div>
          </div>
        </Card>
      )}

      {guardDialog}
    </div>
  );
}
