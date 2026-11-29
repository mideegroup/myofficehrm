import {
  Button,
  Card,
  EmptyState,
  PageIntro,
  Skeleton,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  TableSkeleton,
  cn,
} from "@myofficehrm/ui";
import { CalendarOff, Inbox, Plus } from "lucide-react";
import { useCallback, useEffect, useState } from "react";

import { useGuardedNavigate } from "../../hooks/use-guarded-navigate";
import { formatBizRange, t } from "../../i18n";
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

const REQUEST_PAGE_SIZE = 25;

/** `entitled / adjusted / taken / pending` breakdown — `available`
 *  carries the prominent slot on the card itself. */
function BalanceCard({ entry }: { entry: EssLeaveBalanceEntry }) {
  const unit = entry.type.unit === "hour" ? "hour" : "day";
  const cells: { key: string; value: number }[] = [
    { key: "entitled", value: entry.entitled },
    { key: "adjusted", value: entry.adjusted },
    { key: "taken", value: entry.taken },
    { key: "pending", value: entry.pending },
  ];
  return (
    <Card className="p-4">
      <div className="flex items-center justify-between gap-2">
        <LeaveTypeChip
          color={entry.type.color}
          label={entry.type.name}
          className="text-sm font-semibold"
        />
        <span className="rounded-md bg-muted px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-muted-foreground">
          {entry.type.code}
        </span>
      </div>
      <div className="mt-3 flex items-baseline gap-1.5">
        <span className="text-3xl font-semibold tracking-tight">
          {entry.available}
        </span>
        <span className="text-sm text-muted-foreground">
          {t(`leave.units.${unit}`, { count: entry.available })}{" "}
          {t("leave.balances.available").toLowerCase()}
        </span>
      </div>
      <dl className="mt-3 grid grid-cols-4 gap-2 border-t border-border pt-3">
        {cells.map((c) => (
          <div key={c.key}>
            <dt className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
              {t(`leave.balances.${c.key}`)}
            </dt>
            <dd className="mt-0.5 text-sm font-medium tabular-nums">
              {c.value}
            </dd>
          </div>
        ))}
      </dl>
    </Card>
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

  const notLinked =
    balancesError instanceof ApiError &&
    balancesError.is("EMPLOYEE_NOT_LINKED");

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
            <Card>
              <EmptyState
                icon={Inbox}
                title={friendlyErrorWithCode(balancesError).message}
                description={friendlyErrorWithCode(balancesError).code}
                action={
                  <Button variant="secondary" size="sm" onClick={loadBalances}>
                    {t("common.retry")}
                  </Button>
                }
              />
            </Card>
          )
        ) : balances === null ? (
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
            <Skeleton className="h-40" />
            <Skeleton className="h-40" />
            <Skeleton className="h-40" />
          </div>
        ) : balances.length === 0 ? (
          <Card>
            <EmptyState
              icon={CalendarOff}
              title={t("leave.balances.empty.title")}
              description={t("leave.balances.empty.description")}
            />
          </Card>
        ) : (
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
            {balances.map((entry) => (
              <BalanceCard key={entry.type.id} entry={entry} />
            ))}
          </div>
        )}
      </section>

      {/* ── My requests ─────────────────────────────────────────── */}
      <section aria-labelledby="leave-requests">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
          <h2
            id="leave-requests"
            className="text-xs font-semibold uppercase tracking-[0.1em] text-muted-foreground"
          >
            {t("leave.requests.title")}
          </h2>
          <div
            role="group"
            aria-label={t("leave.requests.title")}
            className="flex flex-wrap gap-1.5"
          >
            {[undefined, ...LEAVE_REQUEST_STATUSES].map((s) => (
              <button
                key={s ?? "all"}
                type="button"
                aria-pressed={status === s}
                onClick={() => setStatus(s)}
                className={cn(
                  "rounded-full px-3 py-1 text-[11px] font-semibold transition-colors",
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

        <div className="overflow-hidden rounded-xl border border-border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("leave.requests.col.type")}</TableHead>
                <TableHead>{t("leave.requests.col.dates")}</TableHead>
                <TableHead>{t("leave.requests.col.amount")}</TableHead>
                <TableHead>{t("leave.requests.col.status")}</TableHead>
                <TableHead>{t("leave.requests.col.reason")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {requests === null && requestsError === null ? (
                <TableSkeleton
                  rows={5}
                  cells={[
                    "h-4 w-28",
                    "h-4 w-40",
                    "h-4 w-14",
                    "h-4 w-20",
                    "h-4 w-32",
                  ]}
                />
              ) : requestsError !== null ? (
                <TableRow className="hover:bg-transparent">
                  <TableCell colSpan={5}>
                    <EmptyState
                      icon={Inbox}
                      title={friendlyErrorWithCode(requestsError).message}
                      description={friendlyErrorWithCode(requestsError).code}
                      action={
                        <Button
                          variant="secondary"
                          size="sm"
                          onClick={() => loadRequests()}
                        >
                          {t("common.retry")}
                        </Button>
                      }
                    />
                  </TableCell>
                </TableRow>
              ) : requests!.items.length === 0 ? (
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
              ) : (
                requests!.items.map((r) => (
                  <TableRow
                    key={r.id}
                    className="cursor-pointer"
                    onClick={() => guardedNav(`/leave/requests/${r.id}`)}
                  >
                    <TableCell>
                      {/* A real link, not just the row's click handler —
                          keyboard users reach the detail via Tab+Enter and
                          the click still routes through the dirty-form
                          guard (P2-T3). `stopPropagation` keeps the row's
                          own onClick from double-navigating. */}
                      <a
                        href={`/leave/requests/${r.id}`}
                        className="inline-flex rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        onClick={(e) => {
                          e.stopPropagation();
                          if (
                            e.defaultPrevented ||
                            e.button !== 0 ||
                            e.metaKey ||
                            e.ctrlKey ||
                            e.shiftKey ||
                            e.altKey
                          ) {
                            return;
                          }
                          e.preventDefault();
                          guardedNav(`/leave/requests/${r.id}`);
                        }}
                      >
                        <TypeName request={r} balances={balances} />
                      </a>
                    </TableCell>
                    <TableCell className="text-muted-foreground">
                      {formatBizRange(r.startDate, r.endDate)}
                      {r.unit === "hour" && r.hours !== null
                        ? ` · ${r.hours} ${t("leave.units.hour", { count: r.hours })}`
                        : ""}
                    </TableCell>
                    <TableCell className="tabular-nums">
                      {r.status === "draft"
                        ? t("common.notApplicable")
                        : amountLabel(r.amount, r.unit)}
                    </TableCell>
                    <TableCell>
                      <RequestStatusPill status={r.status} />
                    </TableCell>
                    <TableCell className="max-w-64 truncate text-muted-foreground">
                      {r.reason ?? t("common.notApplicable")}
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
          {requests?.nextCursor != null && (
            <div className="flex justify-center border-t border-border px-4 py-3">
              <Button
                variant="secondary"
                size="sm"
                disabled={loadingMore}
                onClick={() => loadRequests(requests.nextCursor ?? undefined)}
              >
                {loadingMore ? t("common.loading") : t("common.loadMore")}
              </Button>
            </div>
          )}
        </div>
      </section>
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
      className="font-medium"
    />
  );
}
