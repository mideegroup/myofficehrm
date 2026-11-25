import type { MeData } from "@myofficehrm/contracts";
import { useCallback, useEffect, useState } from "react";

import type { NavSession } from "../config/nav";
import { authApi } from "../services/auth";
import { tenancyApi, type TenancyContextData } from "../services/tenancy";

export interface ShellSession {
  /** `GET /auth/me` — identity + resolved `resource:action` keys. */
  me: MeData | null;
  /** `GET /tenancy/context` — the resolved tenant (name/plan are not
   *  client-visible today; `slug` is the tenant's addressing name). */
  tenant: TenancyContextData["tenant"] | null;
  /** The nav-gating surface derived from `me` — empty permission set
   *  until the identity read lands, so gated items fail closed. */
  nav: NavSession;
  /** true when either read rejected — the header renders the retry
   *  affordance UserBadge established (P1-T9). A dead session never
   *  surfaces here: `onSessionCleared` drops to /login via the guard. */
  failed: boolean;
  retry(): void;
}

/**
 * The shell's session data — one `me` + one `tenancy/context` read on
 * mount, shared by the sidebar, header, user menu, and palette so each
 * chrome surface renders the same session (P2-T1). Supersedes the
 * per-component `authApi.me()` fetch the placeholder UserBadge ran.
 *
 * `nav.features` is the empty map on purpose: no authenticated read
 * exposes `TenantSetting` flags yet, and fail-closed on an unlisted
 * flag is `isFeatureEnabled`'s exact semantics — an item declaring a
 * `feature` key hides until the flags surface lands.
 */
export function useShellSession(): ShellSession {
  const [me, setMe] = useState<MeData | null>(null);
  const [tenant, setTenant] = useState<TenancyContextData["tenant"] | null>(
    null,
  );
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let mounted = true;
    setFailed(false);
    Promise.all([authApi.me(), tenancyApi.context()]).then(
      ([meData, context]) => {
        if (!mounted) return;
        setMe(meData);
        setTenant(context.tenant);
      },
      () => {
        if (mounted) setFailed(true);
      },
    );
    return () => {
      mounted = false;
    };
  }, [attempt]);

  const retry = useCallback(() => {
    setMe(null);
    setTenant(null);
    setAttempt((n) => n + 1);
  }, []);

  return {
    me,
    tenant,
    nav: {
      permissions: new Set(me?.permissions ?? []),
      features: {},
    },
    failed,
    retry,
  };
}
