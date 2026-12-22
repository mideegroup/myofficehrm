import { ChevronDown, Filter, MoreHorizontal, Search, X } from "lucide-react";
import { useId, useRef, useState } from "react";
import { Alert } from "./alert";
import { Button } from "./button";
import { ConfirmDialog } from "./confirm-dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "./dropdown-menu";
import { EmptyState } from "./empty-state";
import { cn } from "./lib/utils";
import {
  completeListSurfaceReasonAction,
  decideListSurfaceRowAction,
  nextListSort,
  type ListSurfaceActionDecision,
  type ListSurfaceProps,
  type ListSurfaceRowAction,
} from "./list-surface-state";
import { PageIntro } from "./page-intro";
import { ReasonDialog } from "./reason-dialog";
import { SortableHead } from "./sortable-head";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "./table";
import { TableSkeleton } from "./table-skeleton";

export type {
  ListSurfaceActionConfirmation,
  ListSurfaceActiveFilter,
  ListSurfaceColumn,
  ListSurfaceMessage,
  ListSurfaceProps,
  ListSurfaceRowAction,
  ListSurfaceState,
} from "./list-surface-state";
export {
  completeListSurfaceReasonAction,
  decideListSurfaceRowAction,
  nextListSort,
} from "./list-surface-state";

type PendingListSurfaceAction<TRow> = Extract<
  ListSurfaceActionDecision<TRow>,
  { kind: "confirm" | "reason" }
>;

/* Native controls/labels, editable content and the interactive roles emitted
 * by the platform Radix inventory or used by a custom cell control. The
 * contenteditable entries match the editable values exactly (including the
 * empty-attribute form) while explicit false/inherit remains non-matching; an
 * inherit child inside an editable ancestor is still suppressed through that
 * ancestor. The composite container roles are deliberate: Select renders a
 * combobox trigger, a portalled listbox container and option items; menus use
 * menu/menuitem/menuitemcheckbox/menuitemradio; tabs and radio groups use
 * tablist/radiogroup containers around their interactive items; Popover,
 * Dialog and Sheet surfaces use dialog. Events inside those surfaces belong
 * to the nested control even when a click lands on padding rather than a
 * leaf item. */
const ROW_ACTIVATION_EXCLUDED_SELECTOR = [
  "button",
  "a[href]",
  "input",
  "select",
  "textarea",
  "summary",
  "label",
  "[contenteditable='true' i]",
  "[contenteditable='']",
  "[contenteditable='plaintext-only' i]",
  "[role='button']",
  "[role='link']",
  "[role='checkbox']",
  "[role='combobox']",
  "[role='menuitem']",
  "[role='menuitemcheckbox']",
  "[role='menuitemradio']",
  "[role='option']",
  "[role='radio']",
  "[role='slider']",
  "[role='spinbutton']",
  "[role='switch']",
  "[role='tab']",
  "[role='textbox']",
  "[role='searchbox']",
  "[role='treeitem']",
  "[role='alertdialog']",
  "[role='dialog']",
  "[role='listbox']",
  "[role='menu']",
  "[role='menubar']",
  "[role='radiogroup']",
  "[role='tablist']",
].join(",");

function startsInNestedControl(
  target: EventTarget | null,
  row: Element,
): boolean {
  if (!(target instanceof Element)) return false;
  const nested = target.closest(ROW_ACTIVATION_EXCLUDED_SELECTOR);
  /* Composite/container roles can also be ancestors of the whole surface
   * (a table legitimately rendered inside a Sheet/Dialog). Those outer
   * surfaces are not nested row controls; only the control itself or a
   * surface inside/portalled beneath the row's React subtree suppresses
   * activation. Portalled surfaces do not contain the row in DOM order, so
   * they still satisfy this test. */
  return nested !== null && !nested.contains(row);
}

/** Canonical index-surface scaffold: PageIntro, search/filter toolbar,
 *  collapsible filter panel, table card, complete state inventory and the
 *  consumer-supplied pagination lane. Query semantics, filter application,
 *  totals/cursors and mutations remain consumer-owned. */
export function ListSurface<TRow>({
  eyebrow,
  title,
  description,
  introAction,
  search,
  filters,
  viewSwitcher,
  tableTitle,
  tableSubtitle,
  totalCount,
  tableAction,
  columns,
  rows,
  rowKey,
  state,
  emptyState,
  sorting,
  onRowClick,
  rowActions,
  rowActionsLabel = "Row actions",
  pagination,
  loadingRowCount = 8,
  className,
}: ListSurfaceProps<TRow>) {
  const [filtersOpen, setFiltersOpen] = useState(filters?.defaultOpen ?? true);
  const [pendingAction, setPendingAction] =
    useState<PendingListSurfaceAction<TRow> | null>(null);
  const rowActionTriggerRef = useRef<HTMLButtonElement | null>(null);
  const panelId = `${useId().replace(/[^A-Za-z0-9_-]/g, "-")}-filters`;
  const columnCount = columns.length + (rowActions === undefined ? 0 : 1);
  const permissionDenied = state.kind === "permission-denied";

  const executeAction = (
    row: TRow,
    action: ListSurfaceRowAction<TRow>,
    context: { reason?: string | undefined },
  ) => {
    void action.onSelect(row, context);
  };

  const restoreRowActionFocus = (event: Event) => {
    event.preventDefault();
    const trigger = rowActionTriggerRef.current;
    if (trigger?.isConnected === true) trigger.focus();
  };

  const selectAction = (row: TRow, action: ListSurfaceRowAction<TRow>) => {
    const decision = decideListSurfaceRowAction(row, action);
    if (decision.kind === "execute") {
      executeAction(decision.row, decision.action, {});
      return;
    }
    setPendingAction(decision);
  };

  const tableBody = () => {
    if (state.kind === "loading") {
      return (
        <TableSkeleton
          rows={loadingRowCount}
          cells={[
            ...columns.map((column) => column.skeletonClassName),
            ...(rowActions === undefined ? [] : ["size-6 rounded-md"]),
          ]}
        />
      );
    }
    if (state.kind === "error") {
      return (
        <TableRow className="hover:bg-transparent">
          <TableCell colSpan={columnCount} className="p-4">
            <Alert tone="danger" title={state.title}>
              {state.description !== undefined || state.retry !== undefined ? (
                <>
                  {state.description}
                  {state.retry !== undefined && (
                    <div
                      className={
                        state.description === undefined ? undefined : "mt-2"
                      }
                    >
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={state.retry.onRetry}
                      >
                        {state.retry.label}
                      </Button>
                    </div>
                  )}
                </>
              ) : undefined}
            </Alert>
          </TableCell>
        </TableRow>
      );
    }
    if (rows.length === 0) {
      return (
        <TableRow className="hover:bg-transparent">
          <TableCell colSpan={columnCount}>
            <EmptyState
              icon={emptyState.icon}
              title={emptyState.title}
              description={emptyState.description}
              action={emptyState.action}
            />
          </TableCell>
        </TableRow>
      );
    }
    return rows.map((row) => {
      const actions = rowActions?.(row) ?? [];
      const clickable = onRowClick !== undefined;
      return (
        <TableRow
          key={rowKey(row)}
          tabIndex={clickable ? 0 : undefined}
          onClick={
            clickable
              ? (event) => {
                  /* Keyboard activation of a nested control is a click event
                   * as well as a keydown. Both lanes must stay local to the
                   * control even though plain clicks elsewhere in the row
                   * remain row activation. */
                  if (!startsInNestedControl(event.target, event.currentTarget))
                    onRowClick(row);
                }
              : undefined
          }
          onKeyDown={
            clickable
              ? (event) => {
                  /* Nested controls and portalled row-action menus bubble
                   * through this row in React. Only an Enter that begins on
                   * the row itself — and was not already handled — is row
                   * activation. */
                  if (
                    event.key === "Enter" &&
                    event.target === event.currentTarget &&
                    !event.defaultPrevented
                  ) {
                    event.preventDefault();
                    onRowClick(row);
                  }
                }
              : undefined
          }
          className={cn(
            clickable &&
              "cursor-pointer focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
          )}
        >
          {columns.map((column) => (
            <TableCell key={column.key} className={column.cellClassName}>
              {column.renderCell(row)}
            </TableCell>
          ))}
          {rowActions !== undefined && (
            <TableCell className="w-10 text-right">
              {actions.length > 0 && (
                <DropdownMenu>
                  <DropdownMenuTrigger
                    aria-label={rowActionsLabel}
                    onPointerDown={(event) => {
                      if (event.button === 0 && !event.ctrlKey) {
                        rowActionTriggerRef.current = event.currentTarget;
                      }
                    }}
                    onFocus={(event) => {
                      rowActionTriggerRef.current = event.currentTarget;
                    }}
                    onClick={(event) => {
                      rowActionTriggerRef.current = event.currentTarget;
                      event.stopPropagation();
                    }}
                    onKeyDown={(event) => {
                      rowActionTriggerRef.current = event.currentTarget;
                      event.stopPropagation();
                    }}
                    className="grid size-7 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <MoreHorizontal size={17} aria-hidden="true" />
                  </DropdownMenuTrigger>
                  <DropdownMenuContent
                    align="end"
                    /* Portal events still bubble through the React tree;
                     * keep menu activation from becoming row activation.
                     * Radix handles keyboard selection before this bubbling
                     * boundary, so stopping propagation here does not alter
                     * menu keyboard behavior. */
                    onClick={(event) => event.stopPropagation()}
                    onKeyDown={(event) => event.stopPropagation()}
                  >
                    {actions.map((action) => (
                      <DropdownMenuItem
                        key={action.key}
                        className={cn(
                          action.destructive === true &&
                            "text-destructive focus:bg-destructive/10 focus:text-destructive",
                        )}
                        onSelect={(event) => {
                          event.stopPropagation();
                          selectAction(row, action);
                        }}
                      >
                        {action.label}
                      </DropdownMenuItem>
                    ))}
                  </DropdownMenuContent>
                </DropdownMenu>
              )}
            </TableCell>
          )}
        </TableRow>
      );
    });
  };

  return (
    <div className={className}>
      <PageIntro
        eyebrow={eyebrow}
        title={title}
        description={description}
        action={introAction}
      />

      {permissionDenied ? (
        <EmptyState
          icon={state.icon}
          title={state.title}
          description={state.description}
          action={state.action}
        />
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-2.5">
            <label className="flex h-10 w-full max-w-sm items-center gap-2 rounded-lg border border-input bg-background px-3 text-muted-foreground transition-colors focus-within:outline-hidden focus-within:ring-2 focus-within:ring-ring">
              <Search size={17} aria-hidden="true" />
              <span className="sr-only">{search.label}</span>
              <input
                value={search.value}
                onChange={(event) => search.onChange(event.target.value)}
                placeholder={search.placeholder}
                className="min-w-0 flex-1 bg-transparent text-sm text-foreground outline-none placeholder:text-muted-foreground"
              />
            </label>
            {filters !== undefined && (
              <Button
                type="button"
                variant="secondary"
                className={cn(
                  "h-10",
                  filtersOpen &&
                    "border-accent-30 bg-accent-10 text-foreground",
                )}
                aria-expanded={filtersOpen}
                aria-controls={panelId}
                onClick={() => setFiltersOpen((open) => !open)}
              >
                <Filter
                  size={16}
                  aria-hidden="true"
                  className={cn(filtersOpen && "text-accent")}
                />
                {filters.toggleLabel}
                {filters.activeFilters.length > 0 && (
                  <span className="grid size-[18px] place-items-center rounded-full bg-accent text-[10px] font-bold tabular-nums text-accent-foreground">
                    {filters.activeFilters.length}
                  </span>
                )}
                <ChevronDown
                  size={15}
                  aria-hidden="true"
                  className={cn(
                    "transition-transform",
                    filtersOpen && "rotate-180",
                  )}
                />
              </Button>
            )}
            {viewSwitcher}
          </div>

          {filters !== undefined && filtersOpen && (
            <section
              id={panelId}
              className="mt-3 rounded-xl border border-border bg-card p-4 shadow-sm"
            >
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6">
                {filters.controls}
              </div>
              <div className="mt-3.5 flex flex-wrap items-center justify-between gap-3 border-t border-border pt-3.5">
                <div className="flex flex-wrap gap-1.5">
                  {filters.activeFilters.map((filter) => (
                    <button
                      key={filter.key}
                      type="button"
                      onClick={filter.onRemove}
                      className="flex h-7 items-center gap-1.5 rounded-full border border-accent-30 bg-accent-10 px-2.5 text-[11px] font-semibold text-foreground transition-colors hover:bg-accent-30 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      {filter.label} <X size={12} aria-hidden="true" />
                    </button>
                  ))}
                </div>
                <div className="flex gap-2">
                  <Button
                    type="button"
                    variant="ghost"
                    className="h-9"
                    onClick={filters.onReset}
                  >
                    {filters.resetLabel}
                  </Button>
                  <Button
                    type="button"
                    variant="accent"
                    className="h-9 font-bold"
                    onClick={filters.onApply}
                  >
                    {filters.applyLabel}
                  </Button>
                </div>
              </div>
            </section>
          )}

          <section className="mt-4 overflow-hidden rounded-xl border border-border bg-card shadow-sm">
            <div className="flex items-start justify-between gap-3 border-b border-border p-4">
              <div>
                <h2 className="text-[15px] font-semibold tracking-tight">
                  {tableTitle}
                  {typeof totalCount === "number" && (
                    <span className="ml-1 rounded-full bg-muted px-2 py-0.5 text-[11px] font-bold tabular-nums text-muted-foreground">
                      {totalCount}
                    </span>
                  )}
                </h2>
                {tableSubtitle !== undefined && (
                  <p className="mt-1 text-xs text-muted-foreground">
                    {tableSubtitle}
                  </p>
                )}
              </div>
              {tableAction}
            </div>

            <Table>
              <TableHeader>
                <TableRow className="hover:bg-transparent">
                  {columns.map((column) =>
                    column.sortKey !== undefined && sorting !== undefined ? (
                      <SortableHead
                        key={column.key}
                        label={column.label}
                        sortKey={column.sortKey}
                        sort={sorting.sort}
                        onSort={(key) =>
                          sorting.onSortChange(nextListSort(sorting.sort, key))
                        }
                        className={cn("uppercase", column.headClassName)}
                      />
                    ) : (
                      <TableHead
                        key={column.key}
                        className={cn(
                          "text-[10px] font-bold uppercase tracking-[0.08em]",
                          column.headClassName,
                        )}
                      >
                        {column.label}
                      </TableHead>
                    ),
                  )}
                  {rowActions !== undefined && (
                    <TableHead className="w-10">
                      <span className="sr-only">{rowActionsLabel}</span>
                    </TableHead>
                  )}
                </TableRow>
              </TableHeader>
              <TableBody>{tableBody()}</TableBody>
            </Table>

            {pagination}
          </section>
        </>
      )}

      {pendingAction?.kind === "confirm" && (
        <ConfirmDialog
          open
          onOpenChange={(open) => {
            if (!open) setPendingAction(null);
          }}
          title={pendingAction.confirmation.title}
          description={pendingAction.confirmation.description}
          confirmLabel={pendingAction.confirmation.confirmLabel}
          cancelLabel={pendingAction.confirmation.cancelLabel}
          destructive={pendingAction.action.destructive === true}
          onCloseAutoFocus={restoreRowActionFocus}
          onConfirm={() =>
            executeAction(pendingAction.row, pendingAction.action, {})
          }
        />
      )}
      {pendingAction?.kind === "reason" && (
        <ReasonDialog
          open
          onOpenChange={(open) => {
            if (!open) setPendingAction(null);
          }}
          title={pendingAction.confirmation.title}
          description={pendingAction.confirmation.description}
          reasonLabel={pendingAction.confirmation.reasonLabel}
          reasonPlaceholder={pendingAction.confirmation.reasonPlaceholder}
          confirmLabel={pendingAction.confirmation.confirmLabel}
          cancelLabel={pendingAction.confirmation.cancelLabel}
          maxLength={pendingAction.confirmation.maxLength}
          destructive={pendingAction.action.destructive === true}
          onCloseAutoFocus={restoreRowActionFocus}
          onConfirm={(reason) => {
            const completed = completeListSurfaceReasonAction(
              pendingAction,
              reason,
            );
            executeAction(completed.row, completed.action, completed.context);
          }}
        />
      )}
    </div>
  );
}
