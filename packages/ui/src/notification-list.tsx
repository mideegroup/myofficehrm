import { BellOff, type LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { EmptyState } from "./empty-state";
import { decorativeTints } from "./lib/tints";
import { cn } from "./lib/utils";

export interface AppNotification {
  icon: LucideIcon;
  text: string;
  time: string;
  unread?: boolean | undefined;
}

/** Notification list — shared by the header bell surface and any
 *  notifications page so both show identical structure. Adapted from
 *  the prototype: the mock `DEMO_NOTIFICATIONS` fixture is dropped
 *  (fake feed rows are dishonest data), the hardcoded "View all" router
 *  link became the `footer` slot (a package component cannot know the
 *  app's router or whether a notifications page exists), and the empty
 *  feed renders the canonical `EmptyState` rather than nothing. */
export function NotificationList({
  notifications,
  footer,
  className,
}: {
  notifications: AppNotification[];
  footer?: ReactNode | undefined;
  className?: string | undefined;
}) {
  if (notifications.length === 0) {
    return (
      <EmptyState
        icon={BellOff}
        title="No notifications yet"
        className={cn("py-8", className)}
      />
    );
  }
  return (
    <div className={cn("grid", className)}>
      {notifications.map((n) => (
        <div
          key={n.text}
          className="flex items-start gap-3 rounded-lg px-2.5 py-2.5 transition-colors hover:bg-muted"
        >
          <span
            className={cn(
              "grid size-8 shrink-0 place-items-center rounded-lg",
              decorativeTints.default,
            )}
          >
            <n.icon size={15} aria-hidden="true" />
          </span>
          <div className="min-w-0 flex-1">
            <p className="text-[13px] leading-snug">{n.text}</p>
            <p className="mt-0.5 text-[11px] text-muted-foreground">{n.time}</p>
          </div>
          {n.unread && (
            <i
              className="mt-1.5 size-2 shrink-0 rounded-full bg-accent"
              aria-label="Unread"
            />
          )}
        </div>
      ))}
      {footer}
    </div>
  );
}
