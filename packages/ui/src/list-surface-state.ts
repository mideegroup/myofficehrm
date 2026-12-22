import type { LucideIcon } from "lucide-react";
import type { Key, ReactNode } from "react";
import type { SortDir } from "./sortable-head";

export interface ListSurfaceColumn<TRow> {
  key: string;
  label: string;
  /** Presence means sortable. */
  sortKey?: string | undefined;
  renderCell: (row: TRow) => ReactNode;
  /** Skeleton class mirroring the loaded cell shape. */
  skeletonClassName: string;
  cellClassName?: string | undefined;
  headClassName?: string | undefined;
}

export interface ListSurfaceMessage {
  icon: LucideIcon;
  title: string;
  description?: string | undefined;
  action?: ReactNode | undefined;
}

export interface ListSurfaceActiveFilter {
  key: string;
  label: string;
  onRemove: () => void;
}

export type ListSurfaceActionConfirmation =
  | {
      kind: "confirm";
      title: string;
      description?: ReactNode | undefined;
      confirmLabel: string;
      cancelLabel: string;
    }
  | {
      kind: "reason";
      title: string;
      description?: ReactNode | undefined;
      reasonLabel: string;
      reasonPlaceholder?: string | undefined;
      confirmLabel: string;
      cancelLabel: string;
      maxLength?: number | undefined;
    };

interface ListSurfaceRowActionBase<TRow> {
  key: string;
  label: string;
  onSelect: (
    row: TRow,
    context: { reason?: string | undefined },
  ) => void | Promise<void>;
}

export type ListSurfaceRowAction<TRow> =
  | (ListSurfaceRowActionBase<TRow> & {
      destructive: true;
      confirmation: ListSurfaceActionConfirmation;
    })
  | (ListSurfaceRowActionBase<TRow> & {
      destructive?: false | undefined;
      confirmation?: ListSurfaceActionConfirmation | undefined;
    });

export type ListSurfaceState =
  | { kind: "ready" }
  | { kind: "loading" }
  | {
      kind: "error";
      title: string;
      description?: string | undefined;
      retry?: { label: string; onRetry: () => void } | undefined;
    }
  | ({ kind: "permission-denied" } & ListSurfaceMessage);

export interface ListSurfaceProps<TRow> {
  eyebrow: string;
  title: string;
  description?: string | undefined;
  introAction?: ReactNode | undefined;

  search: {
    value: string;
    onChange: (value: string) => void;
    label: string;
    placeholder?: string | undefined;
  };

  filters?:
    | {
        controls: ReactNode;
        activeFilters: readonly ListSurfaceActiveFilter[];
        toggleLabel: string;
        resetLabel: string;
        applyLabel: string;
        onReset: () => void;
        onApply: () => void;
        /** Initial-only; canonical default is true. */
        defaultOpen?: boolean | undefined;
      }
    | undefined;

  viewSwitcher?: ReactNode | undefined;
  tableTitle: string;
  tableSubtitle?: string | undefined;
  /** Total matching records; undefined means unknown and renders no pill. */
  totalCount?: number | undefined;
  tableAction?: ReactNode | undefined;

  columns: readonly ListSurfaceColumn<TRow>[];
  rows: readonly TRow[];
  rowKey: (row: TRow) => Key;
  state: ListSurfaceState;
  emptyState: ListSurfaceMessage;

  sorting?:
    | {
        sort: { key: string; dir: SortDir } | undefined;
        onSortChange: (next: { key: string; dir: SortDir }) => void;
      }
    | undefined;

  onRowClick?: ((row: TRow) => void) | undefined;
  rowActions?:
    ((row: TRow) => readonly ListSurfaceRowAction<TRow>[]) | undefined;
  rowActionsLabel?: string | undefined;
  pagination?: ReactNode | undefined;
  loadingRowCount?: number | undefined;
  className?: string | undefined;
}

export type ListSurfaceConfirmConfirmation = Extract<
  ListSurfaceActionConfirmation,
  { kind: "confirm" }
>;
export type ListSurfaceReasonConfirmation = Extract<
  ListSurfaceActionConfirmation,
  { kind: "reason" }
>;

export type ListSurfaceActionDecision<TRow> =
  | {
      kind: "execute";
      row: TRow;
      action: ListSurfaceRowAction<TRow>;
    }
  | {
      kind: "confirm";
      row: TRow;
      action: ListSurfaceRowAction<TRow>;
      confirmation: ListSurfaceConfirmConfirmation;
    }
  | {
      kind: "reason";
      row: TRow;
      action: ListSurfaceRowAction<TRow>;
      confirmation: ListSurfaceReasonConfirmation;
    };

/** Controlled sort interaction: first contact with a column is ascending;
 *  repeated contact with the active column toggles direction. */
export function nextListSort(
  current: { key: string; dir: SortDir } | undefined,
  key: string,
): { key: string; dir: SortDir } {
  if (current?.key === key) {
    return { key, dir: current.dir === "asc" ? "desc" : "asc" };
  }
  return { key, dir: "asc" };
}

/** Row-menu selection is a decision first: unconfirmed actions execute
 *  immediately, while confirm/reason metadata opens the corresponding
 *  platform dialog and the action remains untouched until completion. */
export function decideListSurfaceRowAction<TRow>(
  row: TRow,
  action: ListSurfaceRowAction<TRow>,
): ListSurfaceActionDecision<TRow> {
  if (action.confirmation === undefined) {
    return { kind: "execute", row, action };
  }
  if (action.confirmation.kind === "confirm") {
    return {
      kind: "confirm",
      row,
      action,
      confirmation: action.confirmation,
    };
  }
  return {
    kind: "reason",
    row,
    action,
    confirmation: action.confirmation,
  };
}

/** Completion seam for a reason dialog — the reason handed to the action is
 *  exactly the supplied text after trimming; empty validation remains the
 *  ReasonDialog primitive's responsibility. */
export function completeListSurfaceReasonAction<TRow>(
  decision: Extract<ListSurfaceActionDecision<TRow>, { kind: "reason" }>,
  reason: string,
): {
  row: TRow;
  action: ListSurfaceRowAction<TRow>;
  context: { reason: string };
} {
  return {
    row: decision.row,
    action: decision.action,
    context: { reason: reason.trim() },
  };
}
