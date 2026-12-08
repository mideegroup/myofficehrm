import type { EssCapabilitiesData, MeData } from "@myofficehrm/contracts";
import { useCallback, useEffect, useState } from "react";

import type { AppNavGroup, NavSession } from "../config/nav";
import { authApi } from "../services/auth";
import { essApi } from "../services/ess";
import { studioApi } from "../services/studio";
import { tenancyApi, type TenancyContextData } from "../services/tenancy";
import type {
  LayoutDescriptor,
  MenuDescriptor,
  ThemeDescriptor,
} from "../types/studio";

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
  menuDescriptor: MenuDescriptor | null;
  themeDescriptor: ThemeDescriptor | null;
  layoutDescriptor: LayoutDescriptor | null;
  /** AppShell-computed session-gated nav shared by every chrome consumer. */
  navGroups?: AppNavGroup[];
  /** true when any read rejected — the header renders the retry
   *  affordance UserBadge established (P1-T9). A dead session never
   *  surfaces here: `onSessionCleared` drops to /login via the guard. */
  failed: boolean;
  retry(): void;
  /** Refetch ONLY the resolved menu descriptor — menu writes (renames,
   *  in-place published edits) change live navigation without touching
   *  me/tenancy/capabilities, which is what `retry` re-reads. */
  refreshMenu(): void;
}

/**
 * The shell's session data — `me` + `tenancy/context` +
 * `bff/v1/capabilities` on mount, then the three studio chrome resolves in
 * parallel once the session exists. Provided through `use-shell.ts` so every
 * chrome surface renders the same session. Nav modules/features stay
 * empty-mapped until capabilities land — fail-closed.
 */
export function useShellSession(): ShellSession {
  const [me, setMe] = useState<MeData | null>(null);
  const [tenant, setTenant] = useState<TenancyContextData["tenant"] | null>(
    null,
  );
  const [capabilities, setCapabilities] = useState<EssCapabilitiesData | null>(
    null,
  );
  const [menuDescriptor, setMenuDescriptor] = useState<MenuDescriptor | null>(
    null,
  );
  const [themeDescriptor, setThemeDescriptor] =
    useState<ThemeDescriptor | null>(null);
  const [layoutDescriptor, setLayoutDescriptor] =
    useState<LayoutDescriptor | null>(null);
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

  useEffect(() => {
    if (me === null || capabilities === null) return;
    let mounted = true;
    const settle = <T>(result: PromiseSettledResult<T>): T | null =>
      result.status === "fulfilled" ? result.value : null;
    void Promise.allSettled([
      studioApi.resolveMenu(),
      studioApi.resolveTheme(),
      studioApi.resolveLayout(),
    ]).then(([menu, theme, layout]) => {
      if (!mounted) return;
      setMenuDescriptor(settle(menu));
      setThemeDescriptor(settle(theme));
      setLayoutDescriptor(settle(layout));
    });
    return () => {
      mounted = false;
    };
  }, [me, capabilities, attempt]);

  const retry = useCallback(() => {
    setMe(null);
    setTenant(null);
    setCapabilities(null);
    setMenuDescriptor(null);
    setThemeDescriptor(null);
    setLayoutDescriptor(null);
    setAttempt((n) => n + 1);
  }, []);

  const refreshMenu = useCallback(() => {
    void studioApi.resolveMenu().then(setMenuDescriptor, (err: unknown) => {
      // Transient refetch failures leave the previous descriptor in
      // place — log so the silent stale-menu case is at least visible.
      console.warn("[session] menu refresh failed", err);
    });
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
    menuDescriptor,
    themeDescriptor,
    layoutDescriptor,
    failed,
    retry,
    refreshMenu,
  };
}
