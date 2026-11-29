import type { EssCapabilitiesData, MeData } from "@myofficehrm/contracts";
import { useCallback, useEffect, useState } from "react";

import type { NavSession } from "../config/nav";
import { authApi } from "../services/auth";
import { essApi } from "../services/ess";
import { tenancyApi, type TenancyContextData } from "../services/tenancy";

export interface ShellSession {
  /** `GET /auth/me` — identity + resolved `resource:action` keys. */
  me: MeData | null;
  /** `GET /tenancy/context` — the resolved tenant (`name` is the
   *  catalog display name; plan is still not client-visible). */
  tenant: TenancyContextData["tenant"] | null;
  /** `GET /bff/v1/capabilities` — the `13` §3 session negotiation:
   *  `modules` is the build's ship-list (nav + route gates degrade on
   *  it), `features` the tenant's `TenantSetting` flag map verbatim. */
  capabilities: EssCapabilitiesData | null;
  /** The nav-gating surface derived from `me` + `capabilities` —
   *  empty permission set and module map until the reads land, so
   *  gated items fail closed. */
  nav: NavSession;
  /** true when any read rejected — the header renders the retry
   *  affordance UserBadge established (P1-T9). A dead session never
   *  surfaces here: `onSessionCleared` drops to /login via the guard. */
  failed: boolean;
  retry(): void;
}

/**
 * The shell's session data — one `me` + `tenancy/context` +
 * `bff/v1/capabilities` read on mount (the `13` §3 session-start
 * negotiation, joined here because nav gating consumes it), shared by
 * the sidebar, header, user menu, palette and route gates so every
 * chrome surface renders the same session (P2-T1). Provided to pages
 * through `use-shell.ts`'s context — pages read `useShell()`.
 *
 * `nav.modules`/`nav.features` stay empty-mapped until the
 * capabilities read lands — fail-closed, matching `isFeatureEnabled`
 * (an unlisted flag/module is not entitled, never assumed on).
 */
export function useShellSession(): ShellSession {
  const [me, setMe] = useState<MeData | null>(null);
  const [tenant, setTenant] = useState<TenancyContextData["tenant"] | null>(
    null,
  );
  const [capabilities, setCapabilities] = useState<EssCapabilitiesData | null>(
    null,
  );
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let mounted = true;
    setFailed(false);
    Promise.all([
      authApi.me(),
      tenancyApi.context(),
      essApi.capabilities(),
    ]).then(
      ([meData, context, caps]) => {
        if (!mounted) return;
        setMe(meData);
        setTenant(context.tenant);
        setCapabilities(caps);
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
    setCapabilities(null);
    setAttempt((n) => n + 1);
  }, []);

  return {
    me,
    tenant,
    capabilities,
    nav: {
      permissions: new Set(me?.permissions ?? []),
      features: capabilities?.features ?? {},
      modules: { ...(capabilities?.modules ?? {}) } as Record<string, boolean>,
    },
    failed,
    retry,
  };
}
