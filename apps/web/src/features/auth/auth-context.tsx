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
  useRef,
  useState,
} from "react";
import type { ReactNode } from "react";

import {
  ApiError,
  applyTenantEntry,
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
  | { kind: "denied" }
  /** A newer attempt/session transition superseded this one before it
   *  settled; its credential answer and gate were never applied. */
  | { kind: "superseded" };

/**
 * A failed automatic entry attempted immediately after a platform session
 * was adopted. Manual picker failures stay local to the picker; this state
 * exists because the automatic attempt has no initiating click to own its
 * error lane.
 */
export type AutoEntryFailure =
  | { tenantId: string; kind: "denied" }
  | { tenantId: string; kind: "error"; error: unknown };

export interface AuthContextValue {
  status: AuthStatus;
  account: AccountView | null;
  memberships: MembershipView[];
  /** The entered tenant — null until select-tenant succeeds. */
  tenant: SelectTenantData | null;
  entryGate: EntryGate | null;
  /** The most recent failed automatic entry, until any entry attempt or
   *  session transition clears it. */
  autoEntryFailure: AutoEntryFailure | null;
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
  autoEntryFailure: AutoEntryFailure | null;
}

const SIGNED_OUT: State = {
  status: "unauthenticated",
  account: null,
  memberships: [],
  tenant: null,
  entryGate: null,
  autoEntryFailure: null,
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
  /** Monotonic entry-attempt generation — a late result must not resurrect
   *  a failure, install a gate, or swap the tenant credential after a newer
   *  manual attempt or session transition. */
  const entryAttemptRef = useRef(0);
  const invalidateEntryAttempts = useCallback((): void => {
    entryAttemptRef.current += 1;
  }, []);

  const enterTenant = useCallback(
    async (tenantId: string): Promise<EntryResult> => {
      entryAttemptRef.current += 1;
      const attempt = entryAttemptRef.current;
      const isCurrent = (): boolean => entryAttemptRef.current === attempt;
      // Every fresh manual/automatic attempt supersedes the previous
      // automatic failure lane. The automatic caller records a new failure
      // only after this attempt settles as denied/error.
      setState((s) =>
        s.autoEntryFailure === null ? s : { ...s, autoEntryFailure: null },
      );
      try {
        const tenant = await authApi.selectTenant(tenantId);
        // `authApi.selectTenant` deliberately returns the credential without
        // applying it. Prove this attempt is still current BEFORE the token
        // write/listener fan-out; otherwise a slow automatic entry can move
        // the shell back over a newer manual selection or signed-out state.
        if (!isCurrent()) return { kind: "superseded" };
        applyTenantEntry(tenant);
        setState((s) => ({
          ...s,
          tenant,
          entryGate: null,
          autoEntryFailure: null,
        }));
        return { kind: "entered", tenant };
      } catch (error) {
        // Gates are entry results too: a stale MFA challenge belongs to the
        // superseded attempt and must not replace the user's newer flow.
        if (!isCurrent()) return { kind: "superseded" };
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
      // A new platform session supersedes every entry attempt made under the
      // previous one — including a slow automatic select that settles later.
      invalidateEntryAttempts();
      setState({
        status: "authenticated",
        account: tokens.account,
        memberships: tokens.memberships,
        tenant: tenant ?? null,
        entryGate: null,
        autoEntryFailure: null,
      });
      if (tenant !== undefined) return;
      const target = preferredTenant(tokens, restoreSelection);
      if (target === null) return;

      // `enterTenant` increments the generation synchronously as its first
      // step, so the next value is this automatic attempt's generation. A
      // newer manual attempt/adoption makes a late result inert.
      const attempt = entryAttemptRef.current + 1;
      const recordFailure = (failure: AutoEntryFailure): void => {
        if (entryAttemptRef.current !== attempt) return;
        setState((s) => {
          // A refresh failure can clear the session while this attempt is in
          // flight. The unauthenticated transition wins — never resurrect a
          // picker error on top of a signed-out state.
          if (s.status !== "authenticated" || s.tenant !== null) return s;
          return { ...s, autoEntryFailure: failure };
        });
      };

      try {
        const result = await enterTenant(target);
        if (result.kind === "denied") {
          recordFailure({ tenantId: target, kind: "denied" });
        }
      } catch (error) {
        recordFailure({ tenantId: target, kind: "error", error });
      }
    },
    [enterTenant, invalidateEntryAttempts],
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
      invalidateEntryAttempts();
      if (mounted) setState(SIGNED_OUT);
    });
    const unsubscribeTenant = onTenantEntryChanged((tenant) => {
      // Successful entries are already written by their orchestrating path:
      // bootstrap adoption or the generation-checked `enterTenant` above.
      // Accepting every non-null fan-out here would let an older credential
      // application reorder a newer user selection. The externally owned
      // transition the provider must observe is refresh re-entry being
      // refused and clearing the tenant.
      if (!mounted || tenant !== null) return;
      setState((s) => ({ ...s, tenant }));
    });
    return () => {
      mounted = false;
      unsubscribe();
      unsubscribeTenant();
    };
  }, [adoptPlatform, invalidateEntryAttempts]);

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
    // The user's leave-picker transition supersedes any entry still in
    // flight; otherwise its late success would immediately re-enter the
    // workspace they just left.
    invalidateEntryAttempts();
    authApi.leaveTenant();
    setState((s) => ({ ...s, tenant: null, entryGate: null }));
  }, [invalidateEntryAttempts]);

  const clearGate = useCallback(() => {
    setState((s) => ({ ...s, entryGate: null }));
  }, []);

  const signOut = useCallback(async (): Promise<void> => {
    // Invalidate before the network write settles: a select already in
    // flight belongs to the session the user is leaving, never to the
    // signed-out state that follows.
    invalidateEntryAttempts();
    try {
      await authApi.logout();
    } finally {
      setState(SIGNED_OUT);
    }
  }, [invalidateEntryAttempts]);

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
