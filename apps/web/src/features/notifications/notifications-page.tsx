import type { EssNotificationItem } from "@myofficehrm/contracts";
import {
  Button,
  Card,
  EmptyState,
  PageIntro,
  Skeleton,
  Switch,
  cn,
} from "@myofficehrm/ui";
import { BellOff, Inbox } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

import { formatInstant, t } from "../../i18n";
import { friendlyErrorWithCode } from "../../lib/api-error";
import { emitNotificationsChanged, essApi } from "../../services/ess";

const PAGE_SIZE = 50;

/** One feed row — the payload ships rendered copy (`title`/`body`),
 *  so the row displays it verbatim; unread carries the dot + weight.
 *  `POST /{id}/read` fires on first click — idempotent, foreign →
 *  404 handled as a silent state drift (the row just stays). */
function NotificationRow({
  item,
  onRead,
}: {
  item: EssNotificationItem;
  onRead: (id: string) => void;
}) {
  const unread = item.readAt === null;
  return (
    <button
      type="button"
      onClick={() => {
        if (unread) onRead(item.id);
      }}
      className={cn(
        "flex w-full items-start gap-3 px-5 py-4 text-left transition-colors",
        unread ? "bg-card hover:bg-muted" : "hover:bg-muted/50",
      )}
    >
      <span
        aria-hidden="true"
        className={cn(
          "mt-1.5 size-2 shrink-0 rounded-full",
          unread ? "bg-accent" : "bg-transparent",
        )}
      />
      <span className="min-w-0 flex-1">
        <span
          className={cn(
            "block text-sm",
            unread ? "font-semibold" : "font-medium text-muted-foreground",
          )}
        >
          {item.payload.title}
        </span>
        <span className="mt-0.5 block text-[13px] text-muted-foreground">
          {item.payload.body}
        </span>
      </span>
      <span className="shrink-0 text-[11px] text-muted-foreground">
        {formatInstant(item.createdAt)}
      </span>
      <span className="sr-only">
        {unread ? t("notifications.unread") : t("notifications.read")}
      </span>
    </button>
  );
}

/**
 * `/notifications` — the inbox (P3-T9 §4). Newest-first; the
 * `?unread` toggle rides the partial-index read; mark-read is
 * click-to-read (no separate affordance — opening IS the read).
 * Read-state writes emit the changed event so the shell's badge +
 * the bell's list re-read without polling.
 */
export function NotificationsPage() {
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [page, setPage] = useState<{
    items: EssNotificationItem[];
    nextCursor: string | null;
  } | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  /** Reads already issued this mount — click-to-read fires once per
   *  row even if the user re-clicks before the response lands. */
  const readIssued = useRef(new Set<string>());

  const load = useCallback(
    (cursor?: string) => {
      setError(null);
      // Held for EVERY fetch, not just Load-more — the auto-fill
      // effect keys on it: a no-cursor Reload/Retry must not let the
      // effect fire a second fetch for the stale cursor, whose
      // response could append items the fresh first page already
      // carries (the unread list shrinks as reads land).
      setLoadingMore(true);
      essApi
        .listNotifications({
          limit: PAGE_SIZE,
          ...(unreadOnly ? { unread: true } : {}),
          ...(cursor === undefined ? {} : { cursor }),
        })
        .then((p) =>
          setPage((prev) =>
            cursor === undefined || prev === null
              ? p
              : {
                  items: [...prev.items, ...p.items],
                  nextCursor: p.nextCursor,
                },
          ),
        )
        .catch(setError)
        .finally(() => setLoadingMore(false));
    },
    [unreadOnly],
  );

  useEffect(() => {
    setPage(null);
    load();
  }, [load]);

  /** An empty loaded window with a live cursor isn't "all caught
   *  up" — under "Unread only" a read can drop the last loaded row
   *  while the next page still holds unread. Pull it automatically
   *  rather than show a false empty state. `error === null` gates
   *  the loop: a failed fetch leaves the Retry action visible
   *  instead of re-firing the same request forever. */
  useEffect(() => {
    if (
      error === null &&
      page !== null &&
      page.items.length === 0 &&
      page.nextCursor != null &&
      !loadingMore
    ) {
      load(page.nextCursor);
    }
  }, [error, page, loadingMore, load]);

  const markRead = useCallback(
    (id: string) => {
      if (readIssued.current.has(id)) return;
      readIssued.current.add(id);
      essApi
        .markNotificationRead(id)
        .then((item) => {
          setPage((prev) =>
            prev === null
              ? prev
              : {
                  ...prev,
                  // Under "Unread only" a read row no longer belongs — drop
                  // it (the cursor survives so Load-more still pages the
                  // remaining unread); in All mode the row updates in place.
                  items: unreadOnly
                    ? prev.items.filter((n) => n.id !== id)
                    : prev.items.map((n) => (n.id === id ? item : n)),
                },
          );
          emitNotificationsChanged();
        })
        .catch(() => {
          readIssued.current.delete(id);
        });
    },
    [unreadOnly],
  );

  return (
    <div className="space-y-6">
      <PageIntro
        eyebrow={t("notifications.eyebrow")}
        title={t("notifications.title")}
        description={t("notifications.description")}
        action={
          <label className="flex items-center gap-2 text-sm">
            <Switch checked={unreadOnly} onCheckedChange={setUnreadOnly} />
            {t("notifications.unreadOnly")}
          </label>
        }
      />

      <Card className="max-w-3xl overflow-hidden">
        {error !== null ? (
          <EmptyState
            icon={Inbox}
            title={friendlyErrorWithCode(error).message}
            description={friendlyErrorWithCode(error).code}
            action={
              <Button variant="secondary" size="sm" onClick={() => load()}>
                {t("common.retry")}
              </Button>
            }
          />
        ) : page === null ? (
          <div className="divide-y divide-border">
            {[0, 1, 2, 3].map((i) => (
              <div key={i} className="flex gap-3 px-5 py-4">
                <Skeleton className="mt-1.5 size-2 rounded-full" />
                <div className="flex-1 space-y-1.5">
                  <Skeleton className="h-4 w-56" />
                  <Skeleton className="h-3 w-96 max-w-full" />
                </div>
              </div>
            ))}
          </div>
        ) : page.items.length === 0 && page.nextCursor == null ? (
          <EmptyState
            icon={BellOff}
            title={
              unreadOnly
                ? t("notifications.emptyUnread.title")
                : t("notifications.empty.title")
            }
            description={
              unreadOnly
                ? t("notifications.emptyUnread.description")
                : t("notifications.empty.description")
            }
          />
        ) : page.items.length === 0 ? (
          <div className="flex gap-3 px-5 py-4">
            <Skeleton className="mt-1.5 size-2 rounded-full" />
            <div className="flex-1 space-y-1.5">
              <Skeleton className="h-4 w-56" />
              <Skeleton className="h-3 w-96 max-w-full" />
            </div>
          </div>
        ) : (
          <div
            role="feed"
            aria-label={t("notifications.title")}
            className="divide-y divide-border"
          >
            {page.items.map((item) => (
              <NotificationRow key={item.id} item={item} onRead={markRead} />
            ))}
          </div>
        )}
        {page?.nextCursor != null && (
          <div className="flex justify-center border-t border-border px-4 py-3">
            <Button
              variant="secondary"
              size="sm"
              disabled={loadingMore}
              onClick={() => load(page.nextCursor ?? undefined)}
            >
              {loadingMore ? t("common.loading") : t("common.loadMore")}
            </Button>
          </div>
        )}
      </Card>
    </div>
  );
}
