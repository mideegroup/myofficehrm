import {
  Alert,
  Button,
  Card,
  CardContent,
  CardHeader,
  ConfirmDialog,
  EmptyState,
  PageIntro,
  Skeleton,
  StatusPill,
  cn,
  type StatusTone,
} from "@myofficehrm/ui";
import { ArrowLeft, CalendarOff, Download, Paperclip } from "lucide-react";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useParams } from "react-router";

import { useGuardedNavigate } from "../../hooks/use-guarded-navigate";
import { formatBizRange, formatInstant, t } from "../../i18n";
import { friendlyErrorWithCode } from "../../lib/api-error";
import { todayBiz } from "../../lib/business-dates";
import { ApiError } from "../../services/api";
import { essLeaveApi } from "../../services/ess-leave";
import type { EssLeaveBalanceEntry, LeaveRequestDto } from "../../types/leave";
import {
  AttachmentStatusBadge,
  LeaveTypeChip,
  RequestStatusPill,
  amountLabel,
} from "./components";

const TASK_TONES: Record<string, StatusTone> = {
  pending: "warning",
  approved: "success",
  rejected: "danger",
  cancelled: "neutral",
};

type DetailType = {
  name: string;
  code: string;
  color: string | null;
};

type ActionError = {
  message: string;
  code?: string;
};

/** A labeled definition-list row — the detail page's recurring cell. */
function Row({
  label,
  children,
  className,
}: {
  label: string;
  children: ReactNode;
  className?: string | undefined;
}) {
  return (
    <div className={cn("min-w-0", className)}>
      <dt className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
        {label}
      </dt>
      <dd className="mt-1 break-words text-sm font-medium">{children}</dd>
    </div>
  );
}

export function requestAmount(request: LeaveRequestDto): string {
  return request.status === "draft"
    ? t("leave.detail.field.amountDraft")
    : request.unit === "hour" && request.hours !== null
      ? `${request.hours} ${t("leave.units.hour", { count: request.hours })}`
      : amountLabel(request.amount, request.unit);
}

export function halfDayLabel(request: LeaveRequestDto): string | null {
  const labels = [
    request.startHalf === true ? t("leave.form.half.start") : null,
    request.endHalf === true ? t("leave.form.half.end") : null,
  ].filter(Boolean);
  return labels.length === 0 ? null : labels.join(" · ");
}

export function requestEditable(request: LeaveRequestDto): boolean {
  return request.status === "draft";
}

export function requestCancellable(request: LeaveRequestDto): boolean {
  // §8.1's cancel spine covers approved too — self-cancel of a decided
  // request is the §12.2 "decided work undone" notification case. The
  // self path is window-bounded server-side (`endDate < businessToday`
  // → `LEAVE_REQUEST_STATE_INVALID`); mirror it so the button never
  // offers a cancel the server must refuse.
  return (
    request.status === "draft" ||
    request.status === "submitted" ||
    (request.status === "approved" && request.endDate >= todayBiz())
  );
}

export function useRequestDetail({
  requestId,
  balances,
  onRequestChanged,
  onCancelled,
}: {
  requestId: string | undefined;
  /** Sheet callers already hold `/leave`'s balance list and pass it in,
   *  avoiding a second balances read. The standalone page omits it and
   *  keeps the existing detail+balances pair. */
  balances?: EssLeaveBalanceEntry[] | null | undefined;
  onRequestChanged?: ((request: LeaveRequestDto) => void) | undefined;
  onCancelled?: ((request: LeaveRequestDto) => void) | undefined;
}) {
  const providedBalances = balances !== undefined;
  const generation = useRef(0);

  const [request, setRequest] = useState<LeaveRequestDto | null>(null);
  const [loadedType, setLoadedType] = useState<DetailType | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [actionError, setActionError] = useState<ActionError>();
  const [acting, setActing] = useState<"submit" | "cancel" | null>(null);
  const [confirm, setConfirm] = useState<"cancel" | "submit" | null>(null);

  const load = useCallback(async () => {
    // Closing or switching records invalidates any earlier load/mutation,
    // even though there is nothing new to fetch for `undefined`.
    const current = ++generation.current;
    if (requestId === undefined) return;
    setError(null);
    try {
      if (providedBalances) {
        const next = await essLeaveApi.getRequest(requestId);
        if (generation.current !== current) return;
        setRequest(next);
      } else {
        const [next, balancePage] = await Promise.all([
          essLeaveApi.getRequest(requestId),
          essLeaveApi.balances(),
        ]);
        if (generation.current !== current) return;
        setRequest(next);
        const match = balancePage.items.find(
          (entry) => entry.type.id === next.leaveTypeId,
        );
        setLoadedType(
          match === undefined
            ? null
            : {
                name: match.type.name,
                code: match.type.code,
                color: match.type.color,
              },
        );
      }
    } catch (e) {
      if (generation.current === current) setError(e);
    }
  }, [providedBalances, requestId]);

  useEffect(() => {
    setRequest(null);
    setLoadedType(null);
    setError(null);
    setActionError(undefined);
    setActing(null);
    setConfirm(null);
    void load();
  }, [load]);

  const type = useMemo<DetailType | null>(() => {
    if (!providedBalances) return loadedType;
    if (request === null || balances == null) return null;
    const match = balances.find(
      (entry) => entry.type.id === request.leaveTypeId,
    );
    return match === undefined
      ? null
      : {
          name: match.type.name,
          code: match.type.code,
          color: match.type.color,
        };
  }, [balances, loadedType, providedBalances, request]);

  /** Mutations return the base DTO, while GET carries the detail-only
   *  `task`/`attachment` projections. Always land on the canonical read so
   *  a later save cannot mistake an absent descriptor for a cleared file.
   *  The list still receives stale completions, but they never overwrite a
   *  different request currently being viewed. */
  const mutateDetail = async (
    mutate: (id: string) => Promise<LeaveRequestDto>,
  ): Promise<LeaveRequestDto | null> => {
    if (request === null || request.id !== requestId) return null;
    const current = generation.current;
    const requestIdAtStart = request.id;
    try {
      await mutate(requestIdAtStart);
      const detail = await essLeaveApi.getRequest(requestIdAtStart);
      if (generation.current === current) {
        setRequest(detail);
        onRequestChanged?.(detail);
        return detail;
      }
      onRequestChanged?.(detail);
      return null;
    } catch (e) {
      if (generation.current !== current) return null;
      throw e;
    }
  };

  const saveDraft = async (
    patch: Parameters<typeof essLeaveApi.updateDraft>[1],
  ) => mutateDetail((id) => essLeaveApi.updateDraft(id, patch));

  const doSubmit = async () => {
    if (request === null || request.id !== requestId) return;
    const current = generation.current;
    setActing("submit");
    setActionError(undefined);
    try {
      if (
        (await mutateDetail((id) => essLeaveApi.submitRequest(id))) !== null
      ) {
        setConfirm(null);
      }
    } catch (e) {
      setActionError(friendlyErrorWithCode(e));
      setConfirm(null);
    } finally {
      if (generation.current === current) setActing(null);
    }
  };

  const doCancel = async () => {
    if (request === null || request.id !== requestId) return;
    const current = generation.current;
    setActing("cancel");
    setActionError(undefined);
    try {
      const detail = await mutateDetail((id) => essLeaveApi.cancelRequest(id));
      if (detail !== null) {
        setConfirm(null);
        onCancelled?.(detail);
      }
    } catch (e) {
      setActionError(friendlyErrorWithCode(e));
      setConfirm(null);
    } finally {
      if (generation.current === current) setActing(null);
    }
  };

  const downloadAttachment = async () => {
    if (request === null) return;
    try {
      const { url } = await essLeaveApi.issueAttachmentDownload(request.id);
      window.open(url, "_blank", "noopener,noreferrer");
    } catch (e) {
      setActionError(friendlyErrorWithCode(e));
    }
  };

  return {
    request,
    setRequest,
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
  };
}

export function RequestDetailExtras({
  request,
  actionError,
  onDownloadAttachment,
  compact = false,
  showAttachment = true,
}: {
  request: LeaveRequestDto;
  actionError: ActionError | undefined;
  onDownloadAttachment: () => void;
  compact?: boolean | undefined;
  /** The in-sheet edit form owns attachment replacement while editing —
   *  hide the read row then so the file isn't presented twice. */
  showAttachment?: boolean | undefined;
}) {
  const spacing = compact ? "mt-3" : "mt-5";
  return (
    <>
      {request.task !== undefined && request.task.status === "pending" && (
        <div
          className={cn(
            spacing,
            "flex flex-wrap items-center gap-3 rounded-lg border border-border bg-muted px-3.5 py-2.5",
          )}
        >
          <StatusPill
            status={t(`leave.status.${request.task.status}`)}
            tone={TASK_TONES[request.task.status] ?? "info"}
          />
          <span className="text-xs text-muted-foreground">
            {request.task.assigneeEmployeeId === null
              ? t("leave.detail.task.pendingPool")
              : t("leave.detail.task.pendingAssignee")}
          </span>
        </div>
      )}

      {showAttachment && request.attachment !== undefined && (
        <div
          className={cn(
            spacing,
            "flex flex-wrap items-center gap-3 rounded-lg border border-border px-3.5 py-2.5",
          )}
        >
          <Paperclip
            size={15}
            className="shrink-0 text-muted-foreground"
            aria-hidden="true"
          />
          <span className="min-w-0 flex-1 truncate text-[13px] font-semibold">
            {request.attachment.originalName}
          </span>
          <AttachmentStatusBadge status={request.attachment.status} />
          {/* `scanning` keeps the affordance — issuance re-drives the
              scan server-side (`driveFileScan`), so this IS the
              retry for a stuck scan; only `quarantined` is terminal. */}
          {request.attachment.status !== "quarantined" && (
            <Button
              variant="secondary"
              size="sm"
              onClick={onDownloadAttachment}
            >
              <Download size={13} aria-hidden="true" />
              {t("leave.detail.attachment.download")}
            </Button>
          )}
        </div>
      )}

      {actionError && (
        <Alert tone="danger" className={spacing}>
          {actionError.message}
          {actionError.code && (
            <span className="ml-1.5 font-mono text-[10px]">
              {actionError.code}
            </span>
          )}
        </Alert>
      )}
    </>
  );
}

export function RequestDetailActions({
  request,
  acting,
  className,
  onEdit,
  onSubmitIntent,
  onCancelIntent,
  showEdit = true,
}: {
  request: LeaveRequestDto;
  acting: "submit" | "cancel" | null;
  className?: string | undefined;
  onEdit: () => void;
  onSubmitIntent: () => void;
  onCancelIntent: () => void;
  /** The record sheet's Edit lives in the centered summary block —
   *  footer actions stay lifecycle-only there. */
  showEdit?: boolean | undefined;
}) {
  const editable = requestEditable(request);
  const cancellable = requestCancellable(request);
  if (!editable && !cancellable) return null;

  return (
    <div
      className={cn("flex flex-wrap items-center justify-end gap-2", className)}
    >
      {cancellable && (
        <Button
          variant="secondary"
          disabled={acting !== null}
          onClick={onCancelIntent}
        >
          {acting === "cancel"
            ? t("leave.detail.cancelling")
            : t("leave.detail.cancel")}
        </Button>
      )}
      {editable && showEdit && (
        <Button variant="secondary" disabled={acting !== null} onClick={onEdit}>
          {t("leave.detail.edit")}
        </Button>
      )}
      {editable && (
        <Button
          variant="primary"
          disabled={acting !== null}
          onClick={onSubmitIntent}
        >
          {acting === "submit"
            ? t("leave.detail.submitting")
            : t("leave.detail.submit")}
        </Button>
      )}
    </div>
  );
}

export function RequestDetailDialogs({
  confirm,
  setConfirm,
  onCancel,
  onSubmit,
}: {
  confirm: "cancel" | "submit" | null;
  setConfirm: (confirm: "cancel" | "submit" | null) => void;
  onCancel: () => void;
  onSubmit: () => void;
}) {
  return (
    <>
      <ConfirmDialog
        open={confirm === "cancel"}
        onOpenChange={(open) => setConfirm(open ? "cancel" : null)}
        title={t("leave.detail.cancelDialog.title")}
        description={t("leave.detail.cancelDialog.description")}
        confirmLabel={t("leave.detail.cancelDialog.confirm")}
        destructive
        onConfirm={onCancel}
      />
      <ConfirmDialog
        open={confirm === "submit"}
        onOpenChange={(open) => setConfirm(open ? "submit" : null)}
        title={t("leave.detail.submitDialog.title")}
        description={t("leave.detail.submitDialog.description")}
        confirmLabel={t("leave.detail.submitDialog.confirm")}
        destructive={false}
        onConfirm={onSubmit}
      />
    </>
  );
}

/**
 * `/leave/requests/:id` — the request's read state plus the lifecycle
 * actions the owner can take (leave.md §8.1): draft → edit/submit/
 * cancel; submitted → cancel while pending. The frozen `amount` the
 * server stamped at submit is the truth — no client recompute.
 */
export function RequestDetailPage() {
  const { id } = useParams<{ id: string }>();
  const guardedNav = useGuardedNavigate();
  const {
    request,
    type,
    error,
    actionError,
    acting,
    confirm,
    setConfirm,
    doSubmit,
    doCancel,
    downloadAttachment,
  } = useRequestDetail({
    requestId: id,
    onCancelled: () => guardedNav("/leave"),
  });

  if (error !== null) {
    const { message, code } = friendlyErrorWithCode(error);
    const notFound = error instanceof ApiError && error.status === 404;
    return (
      <div className="space-y-6">
        <PageIntro eyebrow={t("leave.eyebrow")} title={t("leave.title")} />
        <Card>
          <EmptyState
            icon={CalendarOff}
            title={notFound ? t("leave.detail.notFound.title") : message}
            description={
              notFound ? t("leave.detail.notFound.description") : code
            }
            action={
              <Button
                variant="secondary"
                size="sm"
                onClick={() => guardedNav("/leave")}
              >
                {t("leave.detail.back")}
              </Button>
            }
          />
        </Card>
      </div>
    );
  }

  if (request === null) {
    return (
      <div className="space-y-6">
        <Skeleton className="h-8 w-64" />
        <Skeleton className="h-64 w-full max-w-3xl" />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div>
        <button
          type="button"
          onClick={() => guardedNav("/leave")}
          className="mb-3 inline-flex items-center gap-1.5 rounded-sm text-xs font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
        >
          <ArrowLeft size={13} aria-hidden="true" />
          {t("leave.detail.back")}
        </button>
        <PageIntro
          eyebrow={t("leave.eyebrow")}
          title={
            type !== null
              ? `${type.name} · ${formatBizRange(request.startDate, request.endDate)}`
              : formatBizRange(request.startDate, request.endDate)
          }
          action={<RequestStatusPill status={request.status} />}
        />
      </div>

      <Card className="max-w-3xl">
        <CardHeader>
          <span className="text-xs font-semibold uppercase tracking-[0.1em] text-muted-foreground">
            {t("leave.detail.section")}
          </span>
        </CardHeader>
        <CardContent>
          <dl className="grid gap-5 sm:grid-cols-2">
            <Row label={t("leave.requests.col.type")}>
              <LeaveTypeChip
                color={type?.color ?? null}
                label={type?.name ?? request.leaveTypeId.slice(0, 8)}
              />
            </Row>
            <Row label={t("leave.requests.col.dates")}>
              {formatBizRange(request.startDate, request.endDate)}
              {halfDayLabel(request) !== null && (
                <span className="ml-2 text-xs text-muted-foreground">
                  {halfDayLabel(request)}
                </span>
              )}
            </Row>
            {request.unit === "hour" && request.hours !== null && (
              <Row label={t("leave.detail.field.hours")}>
                {amountLabel(request.hours, "hour")}
              </Row>
            )}
            <Row label={t("leave.requests.col.amount")}>
              {requestAmount(request)}
            </Row>
            <Row label={t("leave.detail.field.status")}>
              <RequestStatusPill status={request.status} />
            </Row>
            <Row label={t("leave.detail.field.created")}>
              {formatInstant(request.createdAt)}
            </Row>
            {request.decidedAt !== null && (
              <Row label={t("leave.detail.field.decidedAt")}>
                {formatInstant(request.decidedAt)}
              </Row>
            )}
            <Row
              label={t("leave.requests.col.reason")}
              className="sm:col-span-2"
            >
              <span className="break-words whitespace-pre-wrap">
                {request.reason ?? t("common.notApplicable")}
              </span>
            </Row>
          </dl>

          <RequestDetailExtras
            request={request}
            actionError={actionError}
            onDownloadAttachment={() => void downloadAttachment()}
          />

          <RequestDetailActions
            request={request}
            acting={acting}
            className="mt-6 border-t border-border pt-5"
            onEdit={() => guardedNav(`/leave/requests/${request.id}/edit`)}
            onSubmitIntent={() => setConfirm("submit")}
            onCancelIntent={() => setConfirm("cancel")}
          />
        </CardContent>
      </Card>

      <RequestDetailDialogs
        confirm={confirm}
        setConfirm={setConfirm}
        onCancel={() => void doCancel()}
        onSubmit={() => void doSubmit()}
      />
    </div>
  );
}
