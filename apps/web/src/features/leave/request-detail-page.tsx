import {
  Button,
  Card,
  CardContent,
  CardHeader,
  ConfirmDialog,
  EmptyState,
  PageIntro,
  Skeleton,
  StatusPill,
  type StatusTone,
} from "@myofficehrm/ui";
import { ArrowLeft, CalendarOff, Download, Paperclip } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { useParams } from "react-router";

import { useGuardedNavigate } from "../../hooks/use-guarded-navigate";
import { formatBizRange, formatInstant, t } from "../../i18n";
import { friendlyErrorWithCode } from "../../lib/api-error";
import { todayBiz } from "../../lib/business-dates";
import { ApiError } from "../../services/api";
import { essLeaveApi } from "../../services/ess-leave";
import type { LeaveRequestDto } from "../../types/leave";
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

/** A labeled definition-list row — the detail page's recurring cell. */
function Row({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <div>
      <dt className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
        {label}
      </dt>
      <dd className="mt-1 text-sm font-medium">{children}</dd>
    </div>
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

  const [request, setRequest] = useState<LeaveRequestDto | null>(null);
  const [type, setType] = useState<{
    name: string;
    code: string;
    color: string | null;
  } | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [actionError, setActionError] = useState<{
    message: string;
    code?: string;
  }>();
  const [acting, setActing] = useState<"submit" | "cancel" | null>(null);
  const [confirm, setConfirm] = useState<"cancel" | "submit" | null>(null);

  const load = useCallback(async () => {
    if (id === undefined) return;
    setError(null);
    try {
      const [r, balances] = await Promise.all([
        essLeaveApi.getRequest(id),
        essLeaveApi.balances(),
      ]);
      setRequest(r);
      const match = balances.items.find((b) => b.type.id === r.leaveTypeId);
      setType(
        match
          ? {
              name: match.type.name,
              code: match.type.code,
              color: match.type.color,
            }
          : null,
      );
    } catch (e) {
      setError(e);
    }
  }, [id]);

  useEffect(() => {
    void load();
  }, [load]);

  const doSubmit = async () => {
    if (request === null) return;
    setActing("submit");
    setActionError(undefined);
    try {
      const updated = await essLeaveApi.submitRequest(request.id);
      setRequest(updated);
      setConfirm(null);
    } catch (e) {
      setActionError(friendlyErrorWithCode(e));
      setConfirm(null);
    } finally {
      setActing(null);
    }
  };

  const doCancel = async () => {
    if (request === null) return;
    setActing("cancel");
    setActionError(undefined);
    try {
      await essLeaveApi.cancelRequest(request.id);
      setConfirm(null);
      guardedNav("/leave");
    } catch (e) {
      setActionError(friendlyErrorWithCode(e));
      setConfirm(null);
    } finally {
      setActing(null);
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

  const editable = request.status === "draft";
  // §8.1's cancel spine covers approved too — self-cancel of a decided
  // request is the §12.2 "decided work undone" notification case. The
  // self path is window-bounded server-side (`endDate < businessToday`
  // → `LEAVE_REQUEST_STATE_INVALID`); mirror it so the button never
  // offers a cancel the server must refuse.
  const cancellable =
    request.status === "draft" ||
    request.status === "submitted" ||
    (request.status === "approved" && request.endDate >= todayBiz());

  return (
    <div className="space-y-6">
      <div>
        <button
          type="button"
          onClick={() => guardedNav("/leave")}
          className="mb-3 inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground"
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
              {(request.startHalf === true || request.endHalf === true) && (
                <span className="ml-2 text-xs text-muted-foreground">
                  {[
                    request.startHalf === true
                      ? t("leave.form.half.start")
                      : null,
                    request.endHalf === true ? t("leave.form.half.end") : null,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </span>
              )}
            </Row>
            <Row label={t("leave.requests.col.amount")}>
              {request.unit === "hour" && request.hours !== null
                ? `${request.hours} ${t("leave.units.hour", { count: request.hours })}`
                : request.status === "draft"
                  ? t("common.notApplicable")
                  : amountLabel(request.amount, request.unit)}
            </Row>
            <Row label={t("leave.detail.field.status")}>
              <RequestStatusPill status={request.status} />
            </Row>
            <Row label={t("leave.detail.field.created")}>
              {formatInstant(request.createdAt)}
            </Row>
            <Row label={t("leave.requests.col.reason")}>
              <span className="whitespace-pre-wrap">
                {request.reason ?? t("common.notApplicable")}
              </span>
            </Row>
          </dl>

          {request.task !== undefined && (
            <div className="mt-5 flex flex-wrap items-center gap-3 rounded-lg border border-border bg-muted px-3.5 py-2.5">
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

          {request.decidedAt !== null && (
            <dl className="mt-5">
              <Row label={t("leave.detail.field.decidedAt")}>
                {formatInstant(request.decidedAt)}
              </Row>
            </dl>
          )}

          {request.attachment !== undefined && (
            <div className="mt-5 flex flex-wrap items-center gap-3 rounded-lg border border-border px-3.5 py-2.5">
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
                  onClick={() => void downloadAttachment()}
                >
                  <Download size={13} aria-hidden="true" />
                  {t("leave.detail.attachment.download")}
                </Button>
              )}
            </div>
          )}

          {actionError && (
            <div
              role="alert"
              className="mt-5 rounded-lg border border-destructive/30 bg-destructive/10 px-3.5 py-2.5"
            >
              <p className="text-xs font-medium text-destructive">
                {actionError.message}
                {actionError.code && (
                  <span className="ml-1.5 font-mono text-[10px]">
                    {actionError.code}
                  </span>
                )}
              </p>
            </div>
          )}

          {(editable || cancellable) && (
            <div className="mt-6 flex flex-wrap items-center justify-end gap-2 border-t border-border pt-5">
              {cancellable && (
                <Button
                  variant="secondary"
                  disabled={acting !== null}
                  onClick={() => setConfirm("cancel")}
                >
                  {acting === "cancel"
                    ? t("leave.detail.cancelling")
                    : t("leave.detail.cancel")}
                </Button>
              )}
              {editable && (
                <>
                  <Button
                    variant="secondary"
                    disabled={acting !== null}
                    onClick={() =>
                      guardedNav(`/leave/requests/${request.id}/edit`)
                    }
                  >
                    {t("leave.detail.edit")}
                  </Button>
                  <Button
                    variant="primary"
                    disabled={acting !== null}
                    onClick={() => setConfirm("submit")}
                  >
                    {acting === "submit"
                      ? t("leave.detail.submitting")
                      : t("leave.detail.submit")}
                  </Button>
                </>
              )}
            </div>
          )}
        </CardContent>
      </Card>

      <ConfirmDialog
        open={confirm === "cancel"}
        onOpenChange={(open) => setConfirm(open ? "cancel" : null)}
        title={t("leave.detail.cancelDialog.title")}
        description={t("leave.detail.cancelDialog.description")}
        confirmLabel={t("leave.detail.cancelDialog.confirm")}
        destructive
        onConfirm={() => void doCancel()}
      />
      <ConfirmDialog
        open={confirm === "submit"}
        onOpenChange={(open) => setConfirm(open ? "submit" : null)}
        title={t("leave.detail.submitDialog.title")}
        description={t("leave.detail.submitDialog.description")}
        confirmLabel={t("leave.detail.submitDialog.confirm")}
        destructive={false}
        onConfirm={() => void doSubmit()}
      />
    </div>
  );
}
