import type {
  AccountView,
  LoginResultData,
  MembershipView,
  MfaStepUpDetails,
  PlatformTokensData,
  SelectTenantData,
  SetDefaultTenantData,
} from "@myofficehrm/contracts";
import { AUTH_ERROR_CODES } from "@myofficehrm/contracts";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";
import type { ReactNode } from "react";

import { beforeSessionExit } from "../../lib/session-exit";
import {
  ApiError,
  onSessionCleared,
  onTenantEntryChanged,
} from "../../services/api";
import { authApi } from "../../services/auth";
import { BootScreen } from "./boot-screen";
import { preferredTenant } from "./preferred-tenant";

/**
 * Session state machine (P1-T9, adr/0008): `booting` until the bootstrap
 * refresh settles (an unauthenticated first paint MUST NOT flash the
 * shell), then `unauthenticated` or `authenticated` (a live PLATFORM
 * session). Inside an authenticated session, `tenant` is the entered
 * tenant (null → the picker), and `entryGate` carries a tenant-entry
 * gate the UI must satisfy first (MFA enrollment / step-up).
 * `onSessionCleared` drops to unauthenticated when the refresh
 * credential dies mid-session — the route guard does the redirect.
 */
export type AuthStatus = "booting" | "unauthenticated" | "authenticated";

export type EntryGate =
  | { kind: "mfa-enrollment"; tenantId: string }
  | { kind: "mfa-step-up"; tenantId: string; challenge: string };

/** The tenant-entry outcome the picker / gates switch on. */
export type EntryResult =
  | { kind: "entered"; tenant: SelectTenantData }
  | { kind: "gated"; gate: EntryGate }
  | { kind: "denied" };

export interface AuthContextValue {
  status: AuthStatus;
  account: AccountView | null;
  memberships: MembershipView[];
  /** The pinned default-tenant preference from the latest platform token
   *  set — a UX hint only, never tenant authorization. */
  defaultTenantId: string | null;
  /** The entered tenant — null until select-tenant succeeds. */
  tenant: SelectTenantData | null;
  entryGate: EntryGate | null;
  /** Password step — `mfaRequired: true` returns the challenge for
   *  `verifyMfa`; success follows server auto-select (fixed/default/sole). */
  signIn(email: string, password: string): Promise<LoginResultData>;
  verifyMfa(input: {
    challenge: string;
    code?: string;
    recoveryCode?: string;
  }): Promise<PlatformTokensData>;
  /** select-tenant — maps the entry error codes onto gates. */
  enterTenant(tenantId: string): Promise<EntryResult>;
  /**
   * Write the default-tenant preference and update local state on success.
   * Rejection is deliberately left to the caller — a preference failure
   * never gates tenant entry.
   */
  pinDefaultTenant(tenantId: string): Promise<SetDefaultTenantData>;
  /** Leave the entered tenant → back to the picker (platform stays).
   *  Resolves once it is left; navigate to the picker after that — while a
   *  tenant is entered the picker sends the user straight back. */
  switchTenant(): Promise<void>;
  /** Clear a satisfied/abandoned gate. */
  clearGate(): void;
  signOut(): Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

interface State {
  status: AuthStatus;
  account: AccountView | null;
  memberships: MembershipView[];
  defaultTenantId: string | null;
  tenant: SelectTenantData | null;
  entryGate: EntryGate | null;
}

const SIGNED_OUT: State = {
  status: "unauthenticated",
  account: null,
  memberships: [],
  defaultTenantId: null,
  tenant: null,
  entryGate: null,
};

export function AuthProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<State>({
    ...SIGNED_OUT,
    status: "booting",
  });

  const enterTenant = useCallback(
    async (tenantId: string): Promise<EntryResult> => {
      try {
        const tenant = await authApi.selectTenant(tenantId);
        setState((s) => ({ ...s, tenant, entryGate: null }));
        return { kind: "entered", tenant };
      } catch (error) {
        if (error instanceof ApiError) {
          if (error.is(AUTH_ERROR_CODES.MFA_ENROLLMENT_REQUIRED)) {
            const gate: EntryGate = { kind: "mfa-enrollment", tenantId };
            setState((s) => ({ ...s, entryGate: gate }));
            return { kind: "gated", gate };
          }
          if (error.is(AUTH_ERROR_CODES.MFA_STEP_UP_REQUIRED)) {
            const details = error.details as MfaStepUpDetails | undefined;
            const gate: EntryGate = {
              kind: "mfa-step-up",
              tenantId,
              challenge: details?.mfaChallenge ?? "",
            };
            setState((s) => ({ ...s, entryGate: gate }));
            return { kind: "gated", gate };
          }
          if (error.is(AUTH_ERROR_CODES.TENANT_ACCESS_DENIED)) {
            return { kind: "denied" };
          }
        }
        throw error;
      }
    },
    [],
  );

  /** A fresh platform session — auto-enter if obvious, then expose it.
   *
   *  The authenticated picker must not appear while automatic entry is in
   *  flight: a manual click would start a second select-tenant request and
   *  network response order, rather than the user's later intent, would choose
   *  the workspace. `enterTenant` itself stays deliberately untouched; the
   *  serialization boundary is adoption. During sign-in the route remains
   *  unauthenticated until this settles; during F5/bootstrap the provider is
   *  already behind BootScreen. */
  const adoptPlatform = useCallback(
    async (
      tokens: PlatformTokensData,
      tenant?: SelectTenantData,
      restoreSelection = false,
    ) => {
      let outcome: EntryResult | undefined;
      if (tenant === undefined) {
        const target = preferredTenant(tokens, restoreSelection);
        if (target !== null) {
          outcome = await enterTenant(target).catch(() => undefined);
        }
      }
      setState({
        status: "authenticated",
        account: tokens.account,
        memberships: tokens.memberships,
        defaultTenantId: tokens.defaultTenantId,
        tenant: tenant ?? (outcome?.kind === "entered" ? outcome.tenant : null),
        entryGate: outcome?.kind === "gated" ? outcome.gate : null,
      });
    },
    [enterTenant],
  );

  useEffect(() => {
    let mounted = true;
    authApi
      .refreshSession()
      .then(async (session) => {
        if (!mounted) return;
        if (session === undefined) {
          setState(SIGNED_OUT);
          return;
        }
        await adoptPlatform(session.platform, session.tenant, true);
      })
      .catch(() => {
        if (mounted) setState(SIGNED_OUT);
      });
    const unsubscribe = onSessionCleared(() => {
      if (mounted) setState(SIGNED_OUT);
    });
    const unsubscribeTenant = onTenantEntryChanged((tenant) => {
      if (mounted) setState((s) => ({ ...s, tenant }));
    });
    return () => {
      mounted = false;
      unsubscribe();
      unsubscribeTenant();
    };
  }, [adoptPlatform]);

  const signIn = useCallback(
    async (email: string, password: string): Promise<LoginResultData> => {
      const result = await authApi.login({ email, password });
      if (!result.mfaRequired) await adoptPlatform(result);
      return result;
    },
    [adoptPlatform],
  );

  const verifyMfa = useCallback(
    async (input: {
      challenge: string;
      code?: string;
      recoveryCode?: string;
    }): Promise<PlatformTokensData> => {
      const tokens = await authApi.verifyMfa(input);
      await adoptPlatform(tokens);
      return tokens;
    },
    [adoptPlatform],
  );

  const pinDefaultTenant = useCallback(
    async (tenantId: string): Promise<SetDefaultTenantData> => {
      const pinned = await authApi.setDefaultTenant(tenantId);
      setState((s) => ({ ...s, defaultTenantId: pinned.defaultTenantId }));
      return pinned;
    },
    [],
  );

  const switchTenant = useCallback(async (): Promise<void> => {
    await beforeSessionExit();
    authApi.leaveTenant();
    setState((s) => ({ ...s, tenant: null, entryGate: null }));
  }, []);

  const clearGate = useCallback(() => {
    setState((s) => ({ ...s, entryGate: null }));
  }, []);

  const signOut = useCallback(async (): Promise<void> => {
    await beforeSessionExit();
    try {
      await authApi.logout();
    } finally {
      setState(SIGNED_OUT);
    }
  }, []);

  const value = useMemo<AuthContextValue>(
    () => ({
      ...state,
      signIn,
      verifyMfa,
      enterTenant,
      pinDefaultTenant,
      switchTenant,
      clearGate,
      signOut,
    }),
    [
      state,
      signIn,
      verifyMfa,
      enterTenant,
      pinDefaultTenant,
      switchTenant,
      clearGate,
      signOut,
    ],
  );

  // Gate the whole tree on bootstrap — no route renders (including
  // /login) until the refresh-cookie probe settles, so neither the
  // shell nor the login form flashes for a live session.
  if (state.status === "booting") return <BootScreen />;
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const context = useContext(AuthContext);
  if (context === null) {
    throw new Error("useAuth must be used inside <AuthProvider>");
  }
  return context;
}
