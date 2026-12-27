import type { RecordLock, RecordLockPage } from "@myofficehrm/contracts";
import {
  Button,
  ListSurface,
  LoadMorePagination,
  toast,
  type ListSurfaceColumn,
} from "@myofficehrm/ui";
import { Lock, Search } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import {
  RECORD_UNLOCK_PERMISSION,
  unlockConsequence,
} from "../../components/app/record-lock-dialog";
import { useShell } from "../../hooks/use-shell";
import { formatInstant, t } from "../../i18n";
import { friendlyError } from "../../lib/api-error";
import { recordLocksApi } from "../../services/record-locks";

const SEARCH_DELAY_MS = 250;

/** `recordTypes.<name>` in the dictionary, else the registered name — a
 *  module that is no longer installed still has to be recognizable. */
function recordTypeLabel(recordType: string): string {
  const key = `recordTypes.${recordType}`;
  const label = t(key);
  return label === key ? recordType : label;
}

/** The type and id are all the platform knows about a locked record — its
 *  contents are never shown here. */
const COLUMNS: readonly ListSurfaceColumn<RecordLock>[] = [
  {
    key: "type",
    label: t("recordLocks.colType"),
    skeletonClassName: "h-4 w-28",
    renderCell: (lock) => (
      <span className="text-[13px] font-semibold">
        {recordTypeLabel(lock.recordType)}
      </span>
    ),
  },
  {
    key: "record",
    label: t("recordLocks.colRecord"),
    skeletonClassName: "h-3.5 w-56",
    renderCell: (lock) => (
      <span className="font-mono text-xs text-muted-foreground">
        {lock.recordId}
      </span>
    ),
  },
  {
    key: "holder",
    label: t("recordLocks.colHolder"),
    skeletonClassName: "h-4 w-28",
    renderCell: (lock) => (
      <span className="text-[13px]">{lock.holder.name}</span>
    ),
  },
  {
    key: "lockedAt",
    label: t("recordLocks.colLockedAt"),
    skeletonClassName: "h-3.5 w-32",
    renderCell: (lock) => (
      <span className="text-xs text-muted-foreground">
        {formatInstant(lock.lockedAt)}
      </span>
    ),
  },
];

/**
 * Administration → Maintenance → Locked records (config-engine §7.5):
 * every record lock in the tenant, whichever module it belongs to —
 * including one that is no longer installed. Studio workspace locks are
 * a different mechanism and are not listed.
 */
export function LockedRecordsPage() {
  const canUnlock = useShell().nav.permissions.has(RECORD_UNLOCK_PERMISSION);
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  const [page, setPage] = useState<RecordLockPage | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [reload, setReload] = useState(0);
  /** Only the newest request may write the list. */
  const request = useRef(0);

  useEffect(() => {
    const timer = setTimeout(() => setQuery(search.trim()), SEARCH_DELAY_MS);
    return () => clearTimeout(timer);
  }, [search]);

  useEffect(() => {
    const current = ++request.current;
    setPage(null);
    setError(null);
    recordLocksApi.list({ q: query }).then(
      (next) => {
        if (request.current === current) setPage(next);
      },
      (failure: unknown) => {
        if (request.current === current) setError(failure);
      },
    );
    return () => {
      request.current += 1;
    };
  }, [query, reload]);

  const refresh = () => setReload((count) => count + 1);

  const loadMore = async (cursor: string) => {
    const current = request.current;
    setLoadingMore(true);
    try {
      const next = await recordLocksApi.list({ q: query, cursor });
      if (request.current === current)
        setPage((shown) => ({
          items: [...(shown?.items ?? []), ...next.items],
          nextCursor: next.nextCursor,
        }));
    } catch (failure) {
      if (request.current === current) setError(failure);
    } finally {
      setLoadingMore(false);
    }
  };

  const unlock = async (lock: RecordLock) => {
    try {
      await recordLocksApi.forceUnlock(lock.id);
      toast.success(t("recordLocks.unlocked"), {
        description: t("recordLocks.unlockedDescription", {
          name: lock.holder.name,
        }),
      });
    } catch (failure) {
      toast.error(t("recordLocks.unlockFailed"), {
        description: friendlyError(failure),
      });
    }
    refresh();
  };

  return (
    <ListSurface<RecordLock>
      eyebrow={t("recordLocks.eyebrow")}
      title={t("recordLocks.title")}
      description={t("recordLocks.description")}
      search={{
        value: search,
        onChange: setSearch,
        label: t("recordLocks.search"),
        placeholder: t("recordLocks.searchPlaceholder"),
      }}
      tableTitle={t("recordLocks.tableTitle")}
      tableSubtitle={t("recordLocks.tableSubtitle")}
      columns={COLUMNS}
      rows={page?.items ?? []}
      rowKey={(lock) => lock.id}
      state={
        error !== null
          ? {
              kind: "error",
              title: t("recordLocks.loadFailed"),
              description: friendlyError(error),
              retry: { label: t("common.retry"), onRetry: refresh },
            }
          : page === null
            ? { kind: "loading" }
            : { kind: "ready" }
      }
      emptyState={
        query === ""
          ? {
              icon: Lock,
              title: t("recordLocks.empty"),
              description: t("recordLocks.emptyDescription"),
            }
          : {
              icon: Search,
              title: t("recordLocks.noMatch"),
              action: (
                <Button variant="secondary" onClick={() => setSearch("")}>
                  {t("recordLocks.clearSearch")}
                </Button>
              ),
            }
      }
      {...(canUnlock
        ? {
            rowActionsLabel: t("recordLocks.rowActions"),
            rowActions: (lock: RecordLock) => [
              {
                key: "unlock",
                label: t("recordLocks.unlock"),
                destructive: true as const,
                confirmation: {
                  kind: "confirm" as const,
                  title: t("recordLocks.unlockTitle"),
                  description: unlockConsequence(lock),
                  confirmLabel: t("recordLocks.unlock"),
                  cancelLabel: t("common.cancel"),
                },
                onSelect: unlock,
              },
            ],
          }
        : {})}
      pagination={
        page === null || error !== null ? undefined : (
          <LoadMorePagination
            nextCursor={page.nextCursor}
            loading={loadingMore}
            onLoadMore={(cursor) => void loadMore(cursor)}
            label={t("common.loadMore")}
            loadingLabel={t("common.loading")}
          />
        )
      }
    />
  );
}
