import type {
  AccountView,
  LoginResultData,
  MembershipView,
  MfaStepUpDetails,
  PlatformTokensData,
  SelectTenantData,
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

import {
  ApiError,
  lastTenantHint,
  onSessionCleared,
  onTenantEntryChanged,
} from "../../services/api";
import { authApi } from "../../services/auth";
import { BootScreen } from "./boot-screen";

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
  /** The entered tenant — null until select-tenant succeeds. */
  tenant: SelectTenantData | null;
  entryGate: EntryGate | null;
  /** Password step — `mfaRequired: true` returns the challenge for
   *  `verifyMfa`; success auto-enters a single/fixed tenant. */
  signIn(email: string, password: string): Promise<LoginResultData>;
  verifyMfa(input: {
    challenge: string;
    code?: string;
    recoveryCode?: string;
  }): Promise<PlatformTokensData>;
  /** select-tenant — maps the entry error codes onto gates. */
  enterTenant(tenantId: string): Promise<EntryResult>;
  /** Leave the entered tenant → back to the picker (platform stays). */
  switchTenant(): void;
  /** Clear a satisfied/abandoned gate. */
  clearGate(): void;
  signOut(): Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

interface State {
  status: AuthStatus;
  account: AccountView | null;
  memberships: MembershipView[];
  tenant: SelectTenantData | null;
  entryGate: EntryGate | null;
}

const SIGNED_OUT: State = {
  status: "unauthenticated",
  account: null,
  memberships: [],
  tenant: null,
  entryGate: null,
};

/**
 * Which tenant to enter without asking: the server's auto-select (one
 * membership / fixed deployment), else the remembered last tenant when
 * it is still a membership (a UX hint — the server re-verifies).
 */
function preferredTenant(
  tokens: PlatformTokensData,
  restoreSelection: boolean,
): string | null {
  if (tokens.autoSelectTenantId !== null) return tokens.autoSelectTenantId;
  if (!restoreSelection) return null;
  const hint = lastTenantHint();
  return hint !== undefined &&
    tokens.memberships.some((m) => m.tenantId === hint && m.status === "active")
    ? hint
    : null;
}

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

  /** A fresh platform session — store it, then auto-enter if obvious. */
  const adoptPlatform = useCallback(
    async (
      tokens: PlatformTokensData,
      tenant?: SelectTenantData,
      restoreSelection = false,
    ) => {
      setState({
        status: "authenticated",
        account: tokens.account,
        memberships: tokens.memberships,
        tenant: tenant ?? null,
        entryGate: null,
      });
      if (tenant !== undefined) return;
      const target = preferredTenant(tokens, restoreSelection);
      if (target !== null) {
        await enterTenant(target).catch(() => undefined);
      }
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

  const switchTenant = useCallback(() => {
    authApi.leaveTenant();
    setState((s) => ({ ...s, tenant: null, entryGate: null }));
  }, []);

  const clearGate = useCallback(() => {
    setState((s) => ({ ...s, entryGate: null }));
  }, []);

  const signOut = useCallback(async (): Promise<void> => {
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
      switchTenant,
      clearGate,
      signOut,
    }),
    [state, signIn, verifyMfa, enterTenant, switchTenant, clearGate, signOut],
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
