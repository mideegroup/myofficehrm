import {
  Button,
  Card,
  EmptyState,
  PageIntro,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  TableSkeleton,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  cn,
} from "@myofficehrm/ui";
import { CalendarDays, ChevronLeft, ChevronRight, Users } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";

import { formatBizDate, t } from "../../i18n";
import { friendlyErrorWithCode } from "../../lib/api-error";
import { monthBounds, shiftMonth, todayBiz } from "../../lib/business-dates";
import { essLeaveApi } from "../../services/ess-leave";
import type {
  EssTeamBalanceEntry,
  EssTeamCalendarEntry,
} from "../../types/leave";
import { LeaveTypeChip } from "./components";

/** One approved-leave row — employee + the type chip + each covered
 *  day rendered as a compact chip (read-only availability). */
function CalendarRow({ entry }: { entry: EssTeamCalendarEntry }) {
  return (
    <div className="flex flex-wrap items-start gap-3 px-4 py-3.5">
      <div className="min-w-40 flex-1">
        <p className="truncate text-sm font-semibold">
          {entry.name ?? t("common.unknownEmployee")}
        </p>
        <LeaveTypeChip
          color={entry.leaveType.color}
          label={entry.leaveType.name ?? entry.leaveType.code ?? ""}
          className="mt-0.5 text-xs text-muted-foreground"
        />
      </div>
      <div className="flex max-w-xl flex-wrap gap-1">
        {entry.dates.map((d) => (
          <span
            key={d}
            className="rounded-md bg-muted px-1.5 py-0.5 text-[10px] font-semibold tabular-nums text-muted-foreground"
          >
            {formatBizDate(d, {
              year: undefined,
              day: "numeric",
              month: "short",
            })}
          </span>
        ))}
      </div>
    </div>
  );
}

/** `/team` — the manager's subtree read (team calendar + balances
 *  over the same windowed/balances projections leave.md §10.2 ships;
 *  `/bff/v1/team/*` only). The calendar is deliberately a list — an
 *  honest availability read, not an org-wide scheduler (P3-T9's
 *  non-goal). */
export function TeamPage() {
  const [anchor, setAnchor] = useState(todayBiz);
  const [calendar, setCalendar] = useState<EssTeamCalendarEntry[] | null>(null);
  const [calendarError, setCalendarError] = useState<unknown>(null);
  const [balances, setBalances] = useState<EssTeamBalanceEntry[] | null>(null);
  const [balancesError, setBalancesError] = useState<unknown>(null);

  const window_ = useMemo(() => monthBounds(anchor), [anchor]);
  const monthLabel = useMemo(
    () => formatBizDate(window_.from, { month: "long", year: "numeric" }),
    [window_.from],
  );

  const loadCalendar = useCallback(() => {
    setCalendarError(null);
    essLeaveApi
      .teamCalendar(window_)
      .then((r) => setCalendar(r.items))
      .catch(setCalendarError);
  }, [window_]);

  const loadBalances = useCallback(() => {
    setBalancesError(null);
    essLeaveApi
      .teamBalances()
      .then((r) => setBalances(r.items))
      .catch(setBalancesError);
  }, []);

  useEffect(loadCalendar, [loadCalendar]);
  useEffect(loadBalances, [loadBalances]);

  // Group a subtree's balance rows into per-employee tables — the
  // same shape as the self view, keyed by employee.
  const byEmployee = useMemo(() => {
    const groups = new Map<string, EssTeamBalanceEntry[]>();
    for (const row of balances ?? []) {
      const key = row.employeeId;
      groups.set(key, [...(groups.get(key) ?? []), row]);
    }
    return [...groups.entries()];
  }, [balances]);

  return (
    <div className="space-y-6">
      <PageIntro
        eyebrow={t("team.eyebrow")}
        title={t("team.title")}
        description={t("team.description")}
      />

      <Tabs defaultValue="calendar">
        <TabsList>
          <TabsTrigger value="calendar">{t("team.tabs.calendar")}</TabsTrigger>
          <TabsTrigger value="balances">{t("team.tabs.balances")}</TabsTrigger>
        </TabsList>

        {/* ── Calendar — approved leave in the month window ─────── */}
        <TabsContent value="calendar" className="mt-4 space-y-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-1.5">
              <Button
                variant="secondary"
                size="sm"
                aria-label={t("team.calendar.prev")}
                onClick={() => {
                  setCalendar(null);
                  setAnchor((a) => shiftMonth(a, -1));
                }}
              >
                <ChevronLeft size={15} aria-hidden="true" />
              </Button>
              <b className="min-w-36 text-center text-sm font-semibold">
                {monthLabel}
              </b>
              <Button
                variant="secondary"
                size="sm"
                aria-label={t("team.calendar.next")}
                onClick={() => {
                  setCalendar(null);
                  setAnchor((a) => shiftMonth(a, 1));
                }}
              >
                <ChevronRight size={15} aria-hidden="true" />
              </Button>
            </div>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => {
                // Clearing the calendar without changing `anchor` leaves
                // the skeleton up forever — the reload is keyed on the
                // anchor. Today is a no-op when it is already the view.
                const today = todayBiz();
                if (today === anchor) return;
                setCalendar(null);
                setAnchor(today);
              }}
            >
              {t("team.calendar.today")}
            </Button>
          </div>

          <Card>
            {calendarError !== null ? (
              <EmptyState
                icon={CalendarDays}
                title={friendlyErrorWithCode(calendarError).message}
                description={friendlyErrorWithCode(calendarError).code}
                action={
                  <Button variant="secondary" size="sm" onClick={loadCalendar}>
                    {t("common.retry")}
                  </Button>
                }
              />
            ) : calendar === null ? (
              <div className="divide-y divide-border">
                {[0, 1, 2].map((i) => (
                  <div key={i} className="flex gap-3 px-4 py-3.5">
                    <div className="flex-1 space-y-1.5">
                      <div className="h-4 w-32 animate-pulse rounded bg-muted" />
                      <div className="h-3 w-24 animate-pulse rounded bg-muted" />
                    </div>
                  </div>
                ))}
              </div>
            ) : calendar.length === 0 ? (
              <EmptyState
                icon={CalendarDays}
                title={t("team.calendar.empty.title")}
                description={t("team.calendar.empty.description")}
              />
            ) : (
              <div className="divide-y divide-border">
                {calendar.map((entry, i) => (
                  <CalendarRow
                    key={`${entry.employeeId}-${entry.leaveType.code}-${i}`}
                    entry={entry}
                  />
                ))}
              </div>
            )}
          </Card>
        </TabsContent>

        {/* ── Balances — per-employee tables, same columns as self ── */}
        <TabsContent value="balances" className="mt-4">
          {balancesError !== null ? (
            <Card>
              <EmptyState
                icon={Users}
                title={friendlyErrorWithCode(balancesError).message}
                description={friendlyErrorWithCode(balancesError).code}
                action={
                  <Button variant="secondary" size="sm" onClick={loadBalances}>
                    {t("common.retry")}
                  </Button>
                }
              />
            </Card>
          ) : balances === null ? (
            <Card className="overflow-hidden">
              <Table>
                <TableBody>
                  <TableSkeleton
                    rows={4}
                    cells={[
                      "h-4 w-24",
                      "h-4 w-24",
                      "h-4 w-12",
                      "h-4 w-12",
                      "h-4 w-12",
                      "h-4 w-12",
                      "h-4 w-12",
                    ]}
                  />
                </TableBody>
              </Table>
            </Card>
          ) : byEmployee.length === 0 ? (
            <Card>
              <EmptyState
                icon={Users}
                title={t("team.balances.empty.title")}
                description={t("team.balances.empty.description")}
              />
            </Card>
          ) : (
            <div className="space-y-5">
              {byEmployee.map(([employeeId, rows]) => (
                <Card key={employeeId} className="overflow-hidden">
                  <header className="border-b border-border px-4 py-3">
                    <b className="text-sm font-semibold">
                      {rows[0]?.name ?? t("common.unknownEmployee")}
                    </b>
                  </header>
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>{t("team.balances.col.type")}</TableHead>
                        <TableHead className="text-right">
                          {t("leave.balances.entitled")}
                        </TableHead>
                        <TableHead className="text-right">
                          {t("leave.balances.adjusted")}
                        </TableHead>
                        <TableHead className="text-right">
                          {t("leave.balances.taken")}
                        </TableHead>
                        <TableHead className="text-right">
                          {t("leave.balances.pending")}
                        </TableHead>
                        <TableHead className="text-right">
                          {t("leave.balances.available")}
                        </TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {rows.map((row) => (
                        <TableRow key={`${row.employeeId}-${row.type.id}`}>
                          <TableCell>
                            <LeaveTypeChip
                              color={row.type.color}
                              label={row.type.name}
                            />
                          </TableCell>
                          {[
                            row.entitled,
                            row.adjusted,
                            row.taken,
                            row.pending,
                            row.available,
                          ].map((v, i) => (
                            <TableCell
                              key={i}
                              className={cn(
                                "text-right tabular-nums",
                                i === 4 && "font-semibold",
                              )}
                            >
                              {v}
                            </TableCell>
                          ))}
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </Card>
              ))}
            </div>
          )}
        </TabsContent>
      </Tabs>
    </div>
  );
}
