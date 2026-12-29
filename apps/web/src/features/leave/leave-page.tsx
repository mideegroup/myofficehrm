import {
  Alert,
  Button,
  Card,
  EmptyState,
  PageIntro,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Skeleton,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  cn,
} from "@myofficehrm/ui";
import {
  CalendarOff,
  ChevronDown,
  ChevronUp,
  Inbox,
  Info,
  Plus,
} from "lucide-react";
import { useCallback, useEffect, useId, useMemo, useState } from "react";

import { useGuardedNavigate } from "../../hooks/use-guarded-navigate";
import { formatBizDate, t } from "../../i18n";
import { friendlyErrorWithCode } from "../../lib/api-error";
import { ApiError } from "../../services/api";
import { essLeaveApi } from "../../services/ess-leave";
import type {
  EssLeaveBalanceEntry,
  LeaveRequestDto,
  LeaveRequestStatusFilter,
  Page,
} from "../../types/leave";
import { LEAVE_REQUEST_STATUSES } from "../../types/leave";
import { amountLabel, LeaveTypeChip, RequestStatusPill } from "./components";
import { RequestDetailSheet } from "./request-detail-sheet";
import {
  BALANCE_DESKTOP_CAP,
  BALANCE_MOBILE_CAP,
  collectLeaveTypeFilterOptions,
  filterLeaveRequests,
  prioritizeEntitledBalances,
} from "./leave-page-utils";

const REQUEST_PAGE_SIZE = 25;
const ALL_FILTER = "all";
const REQUEST_TABLE_PADDING_CX = "px-2 md:px-3";

/** Compact `entitled / used / pending` card — `available` carries the
 *  prominent slot and the popover carries the full breakdown. */
function BalanceCard({
  entry,
  className,
}: {
  entry: EssLeaveBalanceEntry;
  className?: string | undefined;
}) {
  const unit = entry.type.unit === "hour" ? "hour" : "day";
  const adjustedLabel =
    entry.adjusted > 0 ? `+${entry.adjusted}` : String(entry.adjusted);
  const cells: { key: string; label: string; value: number }[] = [
    {
      key: "entitled",
      label: t("leave.balances.entitled"),
      value: entry.entitled,
    },
    {
      key: "used",
      label: t("leave.balances.used"),
      value: entry.taken,
    },
    {
      key: "pending",
      label: t("leave.balances.pending"),
      value: entry.pending,
    },
  ];
  const detailCells: { key: string; label: string; value: number | string }[] =
    [
      {
        key: "code",
        label: t("leave.balances.code"),
        value: entry.type.code,
      },
      {
        key: "entitled",
        label: t("leave.balances.entitled"),
        value: entry.entitled,
      },
      {
        key: "adjusted",
        label: t("leave.balances.adjusted"),
        value: adjustedLabel,
      },
      {
        key: "used",
        label: t("leave.balances.used"),
        value: entry.taken,
      },
      {
        key: "pending",
        label: t("leave.balances.pending"),
        value: entry.pending,
      },
      {
        key: "available",
        label: t("leave.balances.available"),
        value: entry.available,
      },
    ];

  return (
    <Card className={cn("p-3", className)}>
      <div className="flex items-start justify-between gap-2">
        <LeaveTypeChip
          color={entry.type.color}
          label={entry.type.name}
          className="min-w-0 flex-1 pt-0.5 text-xs font-semibold"
          multiline
        />
        <Popover>
          <PopoverTrigger asChild>
            <button
              type="button"
              aria-label={t("leave.balances.detailsAria", {
                type: entry.type.name,
              })}
              className="relative grid size-8 shrink-0 place-items-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
            >
              <Info size={14} aria-hidden="true" />
              {entry.adjusted !== 0 && (
                <span
                  aria-hidden="true"
                  className="absolute right-1 top-1 size-1.5 rounded-full bg-accent"
                />
              )}
            </button>
          </PopoverTrigger>
          <PopoverContent align="end" className="w-64 p-3">
            <div className="space-y-3">
              <div className="space-y-0.5">
                <h3 className="text-sm font-semibold">
                  {t("leave.balances.details")}
                </h3>
                <p className="break-words text-xs text-muted-foreground">
                  {entry.type.name}
                </p>
              </div>
              <dl className="space-y-1.5">
                {detailCells.map((cell) => (
                  <div
                    key={cell.key}
                    className="flex items-center justify-between gap-3 text-xs"
                  >
                    <dt className="text-muted-foreground">{cell.label}</dt>
                    <dd className="font-medium tabular-nums">{cell.value}</dd>
                  </div>
                ))}
              </dl>
            </div>
          </PopoverContent>
        </Popover>
      </div>
      <div className="mt-2 flex items-baseline gap-1.5">
        <span className="text-2xl font-semibold tracking-tight tabular-nums lg:text-3xl">
          {entry.available}
        </span>
        <span className="whitespace-nowrap text-xs text-muted-foreground">
          {t(`leave.units.${unit}`, { count: entry.available })}{" "}
          {t("leave.balances.available").toLowerCase()}
        </span>
      </div>
      <dl className="mt-2.5 grid grid-cols-3 gap-0.5 border-t border-border pt-2.5">
        {cells.map((cell) => (
          <div key={cell.key} className="min-w-0 text-center">
            <dt className="truncate text-[10px] font-semibold uppercase tracking-[-0.04em] text-muted-foreground">
              {cell.label}
            </dt>
            <dd className="mt-0.5 text-xs font-medium tabular-nums">
              {cell.value}
            </dd>
          </div>
        ))}
      </dl>
    </Card>
  );
}

function RequestDates({
  startDate,
  endDate,
}: {
  startDate: string;
  endDate: string;
}) {
  const start = formatBizDate(startDate);
  if (startDate === endDate) {
    return <>{start}</>;
  }
  return (
    <>
      <span className="block md:inline">{start}</span>
      <span className="sr-only"> {t("leave.requests.dateRangeTo")} </span>
      <span className="hidden md:inline" aria-hidden="true">
        {" "}
        –{" "}
      </span>
      <span className="block md:inline">
        <span className="md:hidden" aria-hidden="true">
          –{" "}
        </span>
        {formatBizDate(endDate)}
      </span>
    </>
  );
}

function requestAmountLabel(request: LeaveRequestDto): string {
  return request.status === "draft"
    ? t("common.notApplicable")
    : amountLabel(request.amount, request.unit);
}

function RequestsTableSkeleton({ rows = 8 }: { rows?: number }) {
  const cells = [
    "h-4 w-24 md:w-28",
    "h-4 w-24 md:w-40",
    "h-4 w-14",
    "h-4 w-20",
    "h-4 w-32",
  ];
  return (
    <>
      {Array.from({ length: rows }, (_, row) => (
        <TableRow
          key={`request-skeleton-${row}`}
          className="hover:bg-transparent"
        >
          {cells.map((cellClass, index) => (
            <TableCell
              key={cellClass}
              className={cn(
                REQUEST_TABLE_PADDING_CX,
                index === 2 && "max-md:hidden",
                index === 4 && "max-xl:hidden",
              )}
            >
              <Skeleton className={cellClass} />
            </TableCell>
          ))}
        </TableRow>
      ))}
    </>
  );
}

function BalanceGridSkeleton() {
  return (
    <div className="grid grid-cols-2 gap-2.5 xl:grid-cols-4">
      {Array.from({ length: BALANCE_DESKTOP_CAP }, (_, index) => (
        <Skeleton
          key={`balance-skeleton-${index}`}
          className={cn(
            "h-36",
            index >= BALANCE_MOBILE_CAP && "hidden xl:block",
          )}
        />
      ))}
    </div>
  );
}

function LoadErrorAlert({
  title,
  error,
  onRetry,
}: {
  title: string;
  error: unknown;
  onRetry: () => void;
}) {
  const display = friendlyErrorWithCode(error);
  return (
    <Alert tone="danger" title={title}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <span>
          {display.message}
          {display.code === undefined ? "" : ` · ${display.code}`}
        </span>
        <Button type="button" variant="secondary" size="sm" onClick={onRetry}>
          {t("common.retry")}
        </Button>
      </div>
    </Alert>
  );
}

/**
 * `/leave` — the ESS leave home (P3-T9, leave.md §10.2): one card per
 * live ELIGIBLE type (the server zero-materializes, so a type without
 * a balance row still renders and stays requestable), then the own
 * requests table with §8.1 status filters. `/bff/v1` only — the
 * thin-client boundary.
 */
export function LeavePage() {
  const guardedNav = useGuardedNavigate();

  const [balances, setBalances] = useState<EssLeaveBalanceEntry[] | null>(null);
  const [balancesError, setBalancesError] = useState<unknown>(null);
  const [requests, setRequests] = useState<Page<LeaveRequestDto> | null>(null);
  const [requestsError, setRequestsError] = useState<unknown>(null);
  const [status, setStatus] = useState<LeaveRequestStatusFilter | undefined>();
  const [loadingMore, setLoadingMore] = useState(false);
  const [periodFilter, setPeriodFilter] = useState(() =>
    String(new Date().getFullYear()),
  );
  const [leaveTypeFilter, setLeaveTypeFilter] = useState(ALL_FILTER);
  const [showAllBalances, setShowAllBalances] = useState(false);
  const [detailRequestId, setDetailRequestId] = useState<string | null>(null);
  const balancesGridId = useId();

  const loadBalances = useCallback(() => {
    setBalancesError(null);
    essLeaveApi
      .balances()
      .then((r) => setBalances(r.items))
      .catch(setBalancesError);
  }, []);

  const loadRequests = useCallback(
    (cursor?: string) => {
      setRequestsError(null);
      if (cursor !== undefined) setLoadingMore(true);
      essLeaveApi
        .listRequests({
          limit: REQUEST_PAGE_SIZE,
          ...(status === undefined ? {} : { status }),
          ...(cursor === undefined ? {} : { cursor }),
        })
        .then((page) =>
          setRequests((prev) =>
            cursor === undefined || prev === null
              ? page
              : {
                  items: [...prev.items, ...page.items],
                  nextCursor: page.nextCursor,
                },
          ),
        )
        .catch(setRequestsError)
        .finally(() => setLoadingMore(false));
    },
    [status],
  );

  useEffect(loadBalances, [loadBalances]);
  useEffect(() => {
    setRequests(null);
    loadRequests();
  }, [loadRequests]);

  const applyRequestUpdate = useCallback(
    (updated: LeaveRequestDto) => {
      setRequests((prev) => {
        if (prev === null) return prev;
        return {
          ...prev,
          items: prev.items.flatMap((item) => {
            if (item.id !== updated.id) return [item];
            return status !== undefined && updated.status !== status
              ? []
              : [updated];
          }),
        };
      });
      loadBalances();
    },
    [loadBalances, status],
  );

  const notLinked =
    balancesError instanceof ApiError &&
    balancesError.is("EMPLOYEE_NOT_LINKED");

  const currentYear = new Date().getFullYear();
  const periodYears = [currentYear, currentYear - 1, currentYear - 2];
  const orderedBalances = useMemo(
    () => prioritizeEntitledBalances(balances ?? []),
    [balances],
  );
  const leaveTypeOptions = useMemo(
    () =>
      collectLeaveTypeFilterOptions(
        balances ?? [],
        requests?.items ?? [],
        leaveTypeFilter === ALL_FILTER ? null : leaveTypeFilter,
      ),
    [balances, requests, leaveTypeFilter],
  );
  const visibleRequests = useMemo(
    () =>
      filterLeaveRequests(requests?.items ?? [], {
        year: periodFilter === ALL_FILTER ? null : Number(periodFilter),
        leaveTypeId: leaveTypeFilter === ALL_FILTER ? null : leaveTypeFilter,
      }),
    [requests, periodFilter, leaveTypeFilter],
  );
  const loadedRequestCount = requests?.items.length ?? 0;
  const visibleRequestCount = visibleRequests.length;
  const showingRequestsLabel =
    visibleRequestCount === loadedRequestCount
      ? t("leave.requests.showing", { count: visibleRequestCount })
      : t("leave.requests.showingFiltered", {
          count: visibleRequestCount,
          total: loadedRequestCount,
        });

  return (
    <div className="space-y-8">
      <PageIntro
        eyebrow={t("leave.eyebrow")}
        title={t("leave.title")}
        description={t("leave.description")}
        action={
          <Button variant="primary" onClick={() => guardedNav("/leave/new")}>
            <Plus size={16} aria-hidden="true" />
            {t("leave.newRequest")}
          </Button>
        }
      />

      {/* ── Balances — one card per eligible live type ──────────── */}
      <section aria-labelledby="leave-balances">
        <h2
          id="leave-balances"
          className="mb-3 text-xs font-semibold uppercase tracking-[0.1em] text-muted-foreground"
        >
          {t("leave.balances.title")}
        </h2>
        {balancesError !== null ? (
          notLinked ? (
            <Card>
              <EmptyState
                icon={CalendarOff}
                title={t("errors.EMPLOYEE_NOT_LINKED")}
              />
            </Card>
          ) : (
            <LoadErrorAlert
              title={t("leave.balances.error.title")}
              error={balancesError}
              onRetry={loadBalances}
            />
          )
        ) : balances === null ? (
          <BalanceGridSkeleton />
        ) : balances.length === 0 ? (
          <Card>
            <EmptyState
              icon={CalendarOff}
              title={t("leave.balances.empty.title")}
              description={t("leave.balances.empty.description")}
            />
          </Card>
        ) : (
          <>
            <div
              id={balancesGridId}
              className="grid grid-cols-2 gap-2.5 xl:grid-cols-4"
            >
              {orderedBalances.map((entry, index) => (
                <BalanceCard
                  key={entry.type.id}
                  entry={entry}
                  className={
                    showAllBalances
                      ? undefined
                      : index >= BALANCE_DESKTOP_CAP
                        ? "hidden"
                        : index >= BALANCE_MOBILE_CAP
                          ? "hidden xl:block"
                          : undefined
                  }
                />
              ))}
            </div>
            {orderedBalances.length > BALANCE_MOBILE_CAP && (
              <div
                className={cn(
                  "mt-3 flex justify-center",
                  orderedBalances.length <= BALANCE_DESKTOP_CAP && "xl:hidden",
                )}
              >
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  aria-expanded={showAllBalances}
                  aria-controls={balancesGridId}
                  onClick={() => setShowAllBalances((show) => !show)}
                >
                  {showAllBalances ? (
                    <>
                      {t("leave.balances.showLess")}
                      <ChevronUp size={14} aria-hidden="true" />
                    </>
                  ) : (
                    <>
                      <span className="xl:hidden">
                        {t("leave.balances.more", {
                          count: orderedBalances.length - BALANCE_MOBILE_CAP,
                        })}
                      </span>
                      <span className="hidden xl:inline">
                        {t("leave.balances.more", {
                          count: orderedBalances.length - BALANCE_DESKTOP_CAP,
                        })}
                      </span>
                      <ChevronDown size={14} aria-hidden="true" />
                    </>
                  )}
                </Button>
              </div>
            )}
          </>
        )}
      </section>

      {/* ── My requests ─────────────────────────────────────────── */}
      <section aria-labelledby="leave-requests">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <h2
              id="leave-requests"
              className="mr-2 text-xs font-semibold uppercase tracking-[0.1em] text-muted-foreground max-sm:w-full"
            >
              {t("leave.requests.title")}
            </h2>
            <Select value={periodFilter} onValueChange={setPeriodFilter}>
              <SelectTrigger
                aria-label={t("leave.requests.filter.period")}
                className="h-8 w-32 px-2.5 text-xs max-sm:flex-1"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={ALL_FILTER}>
                  {t("leave.requests.filter.period.all")}
                </SelectItem>
                {periodYears.map((year) => (
                  <SelectItem key={year} value={String(year)}>
                    {year}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Select value={leaveTypeFilter} onValueChange={setLeaveTypeFilter}>
              <SelectTrigger
                aria-label={t("leave.requests.filter.type")}
                className="h-8 w-40 px-2.5 text-xs max-sm:flex-1"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={ALL_FILTER}>
                  {t("leave.requests.filter.type.all")}
                </SelectItem>
                {leaveTypeOptions.map((option) => (
                  <SelectItem key={option.id} value={option.id}>
                    <LeaveTypeChip color={option.color} label={option.label} />
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div
            role="group"
            aria-label={t("leave.requests.col.status")}
            className="ml-auto flex flex-wrap justify-end gap-1.5"
          >
            {[undefined, ...LEAVE_REQUEST_STATUSES].map((s) => (
              <button
                key={s ?? "all"}
                type="button"
                aria-pressed={status === s}
                onClick={() => setStatus(s)}
                className={cn(
                  "h-8 rounded-full px-2.5 text-[11px] font-semibold transition-colors focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring",
                  status === s
                    ? "bg-accent text-accent-foreground"
                    : "bg-muted text-muted-foreground hover:bg-muted-hover hover:text-foreground",
                )}
              >
                {s === undefined
                  ? t("leave.requests.filter.all")
                  : t(`leave.status.${s}`)}
              </button>
            ))}
          </div>
        </div>

        <div
          className="overflow-hidden rounded-xl border border-border"
          aria-busy={requests === null && requestsError === null}
        >
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className={REQUEST_TABLE_PADDING_CX}>
                  {t("leave.requests.col.type")}
                </TableHead>
                <TableHead className={REQUEST_TABLE_PADDING_CX}>
                  {t("leave.requests.col.dates")}
                </TableHead>
                <TableHead
                  className={cn(REQUEST_TABLE_PADDING_CX, "max-md:hidden")}
                >
                  {t("leave.requests.col.amount")}
                </TableHead>
                <TableHead className={REQUEST_TABLE_PADDING_CX}>
                  {t("leave.requests.col.status")}
                </TableHead>
                <TableHead
                  className={cn(REQUEST_TABLE_PADDING_CX, "max-xl:hidden")}
                >
                  {t("leave.requests.col.reason")}
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {requests === null && requestsError === null ? (
                <RequestsTableSkeleton rows={8} />
              ) : requestsError !== null ? (
                <TableRow className="hover:bg-transparent">
                  <TableCell colSpan={5} className="p-4">
                    <LoadErrorAlert
                      title={t("leave.requests.error.title")}
                      error={requestsError}
                      onRetry={() => loadRequests()}
                    />
                  </TableCell>
                </TableRow>
              ) : loadedRequestCount === 0 ? (
                <TableRow className="hover:bg-transparent">
                  <TableCell colSpan={5}>
                    <EmptyState
                      icon={Inbox}
                      title={
                        status === undefined
                          ? t("leave.requests.empty.title")
                          : t("leave.requests.emptyFiltered.title", {
                              status: t(`leave.status.${status}`),
                            })
                      }
                      description={
                        status === undefined
                          ? t("leave.requests.empty.description")
                          : t("leave.requests.emptyFiltered.description")
                      }
                    />
                  </TableCell>
                </TableRow>
              ) : visibleRequests.length === 0 ? (
                <TableRow className="hover:bg-transparent">
                  <TableCell colSpan={5}>
                    <EmptyState
                      icon={Inbox}
                      title={t("leave.requests.emptyLoaded.title")}
                      description={
                        requests!.nextCursor === null
                          ? t("leave.requests.emptyLoaded.description")
                          : t("leave.requests.emptyLoaded.descriptionLoadMore")
                      }
                    />
                  </TableCell>
                </TableRow>
              ) : (
                visibleRequests.map((r) => (
                  <TableRow
                    key={r.id}
                    className="cursor-pointer"
                    onClick={() => setDetailRequestId(r.id)}
                  >
                    <TableCell className={REQUEST_TABLE_PADDING_CX}>
                      {/* A real button, not just the row's click handler —
                          keyboard users open the detail sheet via Tab+Enter.
                          `stopPropagation` keeps the row's own onClick from
                          opening it twice. */}
                      <button
                        type="button"
                        className="inline-flex min-h-7 flex-col justify-center rounded-md text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        onClick={(e) => {
                          e.stopPropagation();
                          setDetailRequestId(r.id);
                        }}
                      >
                        <TypeName request={r} balances={balances} />
                        <span className="mt-0.5 pl-5 text-xs font-medium tabular-nums text-muted-foreground md:hidden">
                          {requestAmountLabel(r)}
                        </span>
                      </button>
                    </TableCell>
                    <TableCell
                      className={cn(
                        REQUEST_TABLE_PADDING_CX,
                        "whitespace-nowrap text-muted-foreground",
                      )}
                    >
                      <RequestDates
                        startDate={r.startDate}
                        endDate={r.endDate}
                      />
                      {r.unit === "hour" && r.hours !== null
                        ? ` · ${r.hours} ${t("leave.units.hour", { count: r.hours })}`
                        : ""}
                    </TableCell>
                    <TableCell
                      className={cn(
                        REQUEST_TABLE_PADDING_CX,
                        "whitespace-nowrap tabular-nums max-md:hidden",
                      )}
                    >
                      {requestAmountLabel(r)}
                    </TableCell>
                    <TableCell
                      className={cn(
                        REQUEST_TABLE_PADDING_CX,
                        "whitespace-nowrap",
                      )}
                    >
                      <RequestStatusPill status={r.status} />
                    </TableCell>
                    <TableCell
                      className={cn(
                        REQUEST_TABLE_PADDING_CX,
                        "max-w-64 truncate text-muted-foreground max-xl:hidden",
                      )}
                    >
                      {r.reason ?? t("common.notApplicable")}
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
          {requestsError === null && (
            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border px-4 py-3">
              {requests === null ? (
                <Skeleton className="h-4 w-32" />
              ) : (
                <p
                  className="text-xs tabular-nums text-muted-foreground"
                  aria-live="polite"
                >
                  {showingRequestsLabel}
                </p>
              )}
              {requests?.nextCursor != null && (
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  disabled={loadingMore}
                  onClick={() => loadRequests(requests.nextCursor ?? undefined)}
                >
                  {loadingMore ? t("common.loading") : t("common.loadMore")}
                </Button>
              )}
            </div>
          )}
        </div>
      </section>

      <RequestDetailSheet
        requestId={detailRequestId}
        balances={balances}
        onClose={() => setDetailRequestId(null)}
        onRequestChanged={applyRequestUpdate}
      />
    </div>
  );
}

/** The type's display — balances carry name+colour; a request against
 *  an archived/absent type falls back to its stored id context. */
function TypeName({
  request,
  balances,
}: {
  request: LeaveRequestDto;
  balances: EssLeaveBalanceEntry[] | null;
}) {
  const type = balances?.find((b) => b.type.id === request.leaveTypeId)?.type;
  return (
    <LeaveTypeChip
      color={type?.color ?? null}
      label={type?.name ?? request.leaveTypeId.slice(0, 8)}
      className="max-w-36 text-[13px] font-medium md:max-w-none md:text-sm"
      multiline
    />
  );
}
