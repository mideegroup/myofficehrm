import {
  Button,
  Card,
  EmptyState,
  Field,
  PageIntro,
  Skeleton,
  StatusPill,
  Textarea,
} from "@myofficehrm/ui";
import { CheckCheck, Download, Inbox, Paperclip } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

import { formatBizRange, t } from "../../i18n";
import { friendlyErrorWithCode } from "../../lib/api-error";
import { essLeaveApi } from "../../services/ess-leave";
import type { ApprovalItem, LeaveRequestSubject } from "../../types/leave";
import {
  AttachmentStatusBadge,
  LeaveTypeChip,
  amountLabel,
} from "./components";

/** §7.1's leave subject projection — a non-leave subject is rendered
 *  only when its block isn't a `LeaveRequestSubject` shape. */
function isLeaveSubject(
  subject: ApprovalItem["subject"],
): subject is LeaveRequestSubject {
  return (
    typeof subject === "object" &&
    subject !== null &&
    "leaveType" in subject &&
    "startDate" in subject
  );
}

/** One decideable row — the subject block verbatim + the inline
 *  decision form. The `open` state lifts to the page so exactly one
 *  decision form is live at a time (two parallel reject-forms would
 *  pin two idempotency keys for the same actor). */
function ApprovalCard({
  item,
  deciding,
  onToggleDecide,
  onDecided,
}: {
  item: ApprovalItem;
  deciding: "approved" | "rejected" | null;
  onToggleDecide: (d: "approved" | "rejected" | null) => void;
  onDecided: () => void;
}) {
  const subject = isLeaveSubject(item.subject) ? item.subject : null;
  const parked = item.task.assigneeEmployeeId === null;
  const [comment, setComment] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ message: string; code?: string }>();
  /** One idempotency key per decision session — retries replay, a
   *  re-open mints fresh (a new logical decision). */
  const keyRef = useRef(crypto.randomUUID());
  const downloading = useRef(false);

  const decide = async () => {
    if (deciding === null) return;
    if (deciding === "rejected" && comment.trim() === "") {
      setError({ message: t("approvals.decide.comment.requiredToReject") });
      return;
    }
    setBusy(true);
    setError(undefined);
    try {
      await essLeaveApi.decideApproval(
        item.task.id,
        {
          decision: deciding,
          ...(comment.trim() === "" ? {} : { comment: comment.trim() }),
        },
        keyRef.current,
      );
      keyRef.current = crypto.randomUUID();
      onDecided();
    } catch (e) {
      setError(friendlyErrorWithCode(e));
    } finally {
      setBusy(false);
    }
  };

  const download = async () => {
    if (subject === null || downloading.current) return;
    downloading.current = true;
    setError(undefined);
    try {
      const { url } = await essLeaveApi.issueAttachmentDownload(subject.id);
      window.open(url, "_blank", "noopener,noreferrer");
    } catch (e) {
      setError(friendlyErrorWithCode(e));
    } finally {
      downloading.current = false;
    }
  };

  return (
    <Card className="p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2.5">
            <span className="text-sm font-semibold">
              {subject?.employee.name ?? t("common.unknownEmployee")}
            </span>
            {parked && <StatusPill status={t("approvals.pool")} tone="info" />}
          </div>
          {subject !== null && (
            <LeaveTypeChip
              color={subject.leaveType.color}
              label={subject.leaveType.name ?? subject.leaveType.code ?? ""}
              className="mt-1 text-xs text-muted-foreground"
            />
          )}
        </div>
        {subject !== null && (
          <div className="text-right">
            <p className="text-sm font-medium">
              {formatBizRange(subject.startDate, subject.endDate)}
            </p>
            <p className="text-xs text-muted-foreground">
              {amountLabel(subject.amount, subject.unit)}
            </p>
          </div>
        )}
      </div>

      {subject === null ? (
        <p className="mt-3 text-sm text-muted-foreground">
          {t("approvals.subject.unsupported", {
            type: item.subjectType,
          })}
        </p>
      ) : (
        <>
          {subject.reason !== null && (
            <p className="mt-3 whitespace-pre-wrap text-sm text-muted-foreground">
              {subject.reason}
            </p>
          )}
          {subject.attachmentStatus !== null && (
            <div className="mt-3 flex flex-wrap items-center gap-3 rounded-lg border border-border px-3.5 py-2.5">
              <Paperclip
                size={15}
                className="shrink-0 text-muted-foreground"
                aria-hidden="true"
              />
              <span className="flex-1 text-[13px] font-semibold">
                {t("leave.detail.field.attachment")}
              </span>
              <AttachmentStatusBadge status={subject.attachmentStatus} />
              {/* Same retry posture as the employee detail — issuance
                  re-drives a stuck scan; `quarantined` is the terminal
                  state the server 409s on. */}
              {subject.attachmentStatus !== "quarantined" && (
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => void download()}
                >
                  <Download size={13} aria-hidden="true" />
                  {t("leave.detail.attachment.download")}
                </Button>
              )}
            </div>
          )}
        </>
      )}

      {error && (
        <p role="alert" className="mt-3 text-xs font-medium text-destructive">
          {error.message}
          {error.code && (
            <span className="ml-1.5 font-mono text-[10px] text-muted-foreground">
              {error.code}
            </span>
          )}
        </p>
      )}

      {deciding === null ? (
        <div className="mt-4 flex gap-2 border-t border-border pt-4">
          <Button
            variant="primary"
            size="sm"
            disabled={subject === null}
            onClick={() => {
              keyRef.current = crypto.randomUUID();
              setComment("");
              setError(undefined);
              onToggleDecide("approved");
            }}
          >
            {t("approvals.decide.approve")}
          </Button>
          <Button
            variant="secondary"
            size="sm"
            disabled={subject === null}
            onClick={() => {
              keyRef.current = crypto.randomUUID();
              setComment("");
              setError(undefined);
              onToggleDecide("rejected");
            }}
          >
            {t("approvals.decide.reject")}
          </Button>
        </div>
      ) : (
        <div className="mt-4 space-y-3 border-t border-border pt-4">
          <Field
            label={t("approvals.decide.comment")}
            htmlFor={`comment-${item.task.id}`}
            required={deciding === "rejected"}
            description={
              deciding === "rejected"
                ? t("approvals.decide.comment.requiredToReject")
                : undefined
            }
          >
            <Textarea
              id={`comment-${item.task.id}`}
              rows={2}
              maxLength={2000}
              value={comment}
              onChange={(e) => setComment(e.target.value)}
              placeholder={t("approvals.decide.comment.placeholder")}
            />
          </Field>
          <div className="flex items-center justify-end gap-2">
            <Button
              variant="secondary"
              size="sm"
              disabled={busy}
              onClick={() => onToggleDecide(null)}
            >
              {t("common.cancel")}
            </Button>
            <Button
              variant={deciding === "rejected" ? "destructive" : "primary"}
              size="sm"
              disabled={busy}
              onClick={() => void decide()}
            >
              {busy
                ? deciding === "approved"
                  ? t("approvals.decide.approving")
                  : t("approvals.decide.rejecting")
                : deciding === "approved"
                  ? t("approvals.decide.approve")
                  : t("approvals.decide.reject")}
            </Button>
          </div>
        </div>
      )}
    </Card>
  );
}

/**
 * `/approvals` — the decideable set (`/bff/v1/approvals` already
 * scope-intersects assignee ∪ delegate ∪ `leave:approve`-bound pool).
 * Parked rows (`assigneeEmployeeId === null`) carry the Pool pill —
 * the bound's decideable-anyway posture (leave.md §7.3). `subject` is
 * the server's verbatim projection — rendered as-shipped, never
 * re-shaped client-side.
 */
export function ApprovalsPage() {
  const [items, setItems] = useState<ApprovalItem[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [openTask, setOpenTask] = useState<string | null>(null);
  const [openDecision, setOpenDecision] = useState<
    "approved" | "rejected" | null
  >(null);

  const load = useCallback(() => {
    setError(null);
    essLeaveApi
      .listApprovals()
      .then((r) => setItems(r.items))
      .catch(setError);
  }, []);

  useEffect(load, [load]);

  return (
    <div className="space-y-6">
      <PageIntro
        eyebrow={t("approvals.eyebrow")}
        title={t("approvals.title")}
        description={t("approvals.description")}
      />

      {error !== null ? (
        <Card>
          <EmptyState
            icon={Inbox}
            title={friendlyErrorWithCode(error).message}
            description={friendlyErrorWithCode(error).code}
            action={
              <Button variant="secondary" size="sm" onClick={load}>
                {t("common.retry")}
              </Button>
            }
          />
        </Card>
      ) : items === null ? (
        <div className="space-y-4">
          <Skeleton className="h-36" />
          <Skeleton className="h-36" />
        </div>
      ) : items.length === 0 ? (
        <Card>
          <EmptyState
            icon={CheckCheck}
            title={t("approvals.empty.title")}
            description={t("approvals.empty.description")}
          />
        </Card>
      ) : (
        <div className="grid gap-4">
          {items.map((item) => (
            <ApprovalCard
              key={item.task.id}
              item={item}
              deciding={openTask === item.task.id ? openDecision : null}
              onToggleDecide={(d) => {
                setOpenTask(d === null ? null : item.task.id);
                setOpenDecision(d);
              }}
              onDecided={load}
            />
          ))}
        </div>
      )}
    </div>
  );
}
