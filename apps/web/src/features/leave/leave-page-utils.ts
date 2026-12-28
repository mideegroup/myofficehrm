import type { EssLeaveBalanceEntry, LeaveRequestDto } from "../../types/leave";

export const BALANCE_MOBILE_CAP = 4;
export const BALANCE_DESKTOP_CAP = 8;

export function prioritizeEntitledBalances(
  entries: readonly EssLeaveBalanceEntry[],
): EssLeaveBalanceEntry[] {
  if (entries.length <= BALANCE_DESKTOP_CAP) return [...entries];
  return entries
    .map((entry, index) => ({ entry, index }))
    .sort((a, b) => {
      const entitledDelta =
        Number(b.entry.entitled > 0) - Number(a.entry.entitled > 0);
      return entitledDelta === 0 ? a.index - b.index : entitledDelta;
    })
    .map(({ entry }) => entry);
}

export function overlapsCalendarYear(
  startDate: string,
  endDate: string,
  year: number,
): boolean {
  const yearStart = `${year}-01-01`;
  const yearEnd = `${year}-12-31`;
  return startDate <= yearEnd && endDate >= yearStart;
}

export function filterLeaveRequests(
  requests: readonly LeaveRequestDto[],
  filters: { year: number | null; leaveTypeId: string | null },
): LeaveRequestDto[] {
  return requests.filter((request) => {
    const yearMatches =
      filters.year === null ||
      overlapsCalendarYear(request.startDate, request.endDate, filters.year);
    const typeMatches =
      filters.leaveTypeId === null ||
      request.leaveTypeId === filters.leaveTypeId;
    return yearMatches && typeMatches;
  });
}

export interface LeaveTypeFilterOption {
  id: string;
  label: string;
  color: string | null;
}

export function collectLeaveTypeFilterOptions(
  balances: readonly EssLeaveBalanceEntry[],
  requests: readonly LeaveRequestDto[],
  selectedLeaveTypeId: string | null = null,
): LeaveTypeFilterOption[] {
  const byId = new Map<string, LeaveTypeFilterOption>();
  const addId = (id: string) => {
    if (!byId.has(id)) {
      byId.set(id, { id, label: id.slice(0, 8), color: null });
    }
  };

  for (const balance of balances) {
    byId.set(balance.type.id, {
      id: balance.type.id,
      label: balance.type.name,
      color: balance.type.color,
    });
  }
  for (const request of requests) addId(request.leaveTypeId);
  if (selectedLeaveTypeId !== null) addId(selectedLeaveTypeId);
  return [...byId.values()];
}
