import { useCallback, useEffect, useState } from "react";

import { essApi, NOTIFICATIONS_CHANGED_EVENT } from "../services/ess";

/**
 * The unread-notification count driving the nav badge + bell dot
 * (P3-T9). Fetched once the session reports `modules.notifications`;
 * re-reads on `moh:notifications-changed` (dispatched by every
 * read-state write) and on window focus — no polling loop.
 *
 * The feed's keyset page carries no total — the count is the first
 * unread page's length (bounded at 100; `99+` displays past that).
 */
export function useUnreadNotificationsCount(enabled: boolean): {
  count: number;
  refresh: () => void;
} {
  const [count, setCount] = useState(0);
  const [tick, setTick] = useState(0);

  const refresh = useCallback(() => setTick((n) => n + 1), []);

  useEffect(() => {
    if (!enabled) {
      setCount(0);
      return;
    }
    let mounted = true;
    essApi
      .listNotifications({ unread: true, limit: 100 })
      .then((page) => {
        if (mounted) setCount(page.items.length);
      })
      .catch(() => {
        // A failed count read shows no badge — the inbox itself still
        // retries independently; a wrong count is worse than none.
      });
    return () => {
      mounted = false;
    };
  }, [enabled, tick]);

  useEffect(() => {
    if (!enabled) return;
    const onChanged = () => setTick((n) => n + 1);
    const onFocus = () => setTick((n) => n + 1);
    window.addEventListener(NOTIFICATIONS_CHANGED_EVENT, onChanged);
    window.addEventListener("focus", onFocus);
    return () => {
      window.removeEventListener(NOTIFICATIONS_CHANGED_EVENT, onChanged);
      window.removeEventListener("focus", onFocus);
    };
  }, [enabled]);

  return { count, refresh };
}
