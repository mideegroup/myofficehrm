import { StatusPill, type StatusTone, cn } from "@myofficehrm/ui";

import { t } from "../../i18n";
import type { LeaveRequestStatus } from "../../types/leave";

/**
 * Shared leave-render bits — the same status vocabulary renders on the
 * ESS list, the detail page, and the manager surfaces, so the tone +
 * label maps live once here.
 */

const REQUEST_TONES: Record<string, StatusTone> = {
  draft: "neutral",
  submitted: "warning",
  approved: "success",
  rejected: "danger",
  cancelled: "neutral",
};

/** A §8.1 status — tone from the map (unknown states render `info`,
 *  never a crash). */
export function RequestStatusPill({ status }: { status: LeaveRequestStatus }) {
  return (
    <StatusPill
      status={t(`leave.status.${status}`)}
      tone={REQUEST_TONES[status] ?? "info"}
    />
  );
}

/** The type's colour chip — `color` is server data (`#RRGGBB`), so the
 *  swatch is the one sanctioned inline-style surface (spec `17` §7's
 *  data-colour rule — a swatch renders the stored value, not a UI
 *  token). */
export function LeaveTypeChip({
  color,
  label,
  className,
  multiline = false,
}: {
  color: string | null;
  label: string;
  className?: string;
  multiline?: boolean;
}) {
  return (
    <span
      className={cn(
        "inline-flex min-w-0 gap-2",
        multiline ? "items-start" : "items-center",
        className,
      )}
    >
      <i
        aria-hidden="true"
        className={cn(
          "size-2.5 shrink-0 rounded-full border border-border",
          multiline && "mt-0.5",
        )}
        style={color === null ? undefined : { backgroundColor: color }}
      />
      <span
        className={
          multiline ? "line-clamp-2 min-w-0 leading-tight" : "truncate"
        }
      >
        {label}
      </span>
    </span>
  );
}

const ATTACHMENT_TONES: Record<string, StatusTone> = {
  clean: "success",
  scanning: "warning",
  quarantined: "danger",
};

/** `attachmentStatus` is display state, never a gate — quarantined
 *  renders the "unavailable" copy while the request stays decidable
 *  (leave.md §11). */
export function AttachmentStatusBadge({ status }: { status: string }) {
  return (
    <StatusPill
      status={t(`leave.detail.attachment.${status}`)}
      tone={ATTACHMENT_TONES[status] ?? "neutral"}
    />
  );
}

/** `amount`/`hours` + unit rendered with plural-aware unit copy. */
export function amountLabel(amount: number | null, unit: string): string {
  if (amount === null) return t("common.notApplicable");
  const u = unit === "hour" ? "hour" : "day";
  return `${amount} ${t(`leave.units.${u}`, { count: amount })}`;
}
