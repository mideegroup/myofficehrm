import type {
  AuthTokensData,
  AuthUserView,
  LoginResultData,
} from "@myofficehrm/contracts";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";
import type { ReactNode } from "react";

import { onSessionCleared } from "../../services/api";
import { authApi } from "../../services/auth";
import { BootScreen } from "./boot-screen";

/**
 * Session state machine (P1-T9): `booting` until the bootstrap refresh
 * settles (an unauthenticated first paint MUST NOT flash the shell),
 * then `unauthenticated` or `authenticated`. `onSessionCleared` drops
 * the state to unauthenticated when the refresh credential dies
 * mid-session — the route guard does the /login redirect.
 */
export type AuthStatus = "booting" | "unauthenticated" | "authenticated";

export interface AuthContextValue {
  status: AuthStatus;
  user: AuthUserView | null;
  /**
   * Password step. Resolves the wire union: `mfaRequired: false` marks
   * the session authenticated; `mfaRequired: true` returns the
   * challenge for `verifyMfa` — the page holds it, never the context.
   */
  signIn(email: string, password: string): Promise<LoginResultData>;
  /** Second-factor step — TOTP `code` or a `recoveryCode`. */
  verifyMfa(input: {
    challenge: string;
    code?: string;
    recoveryCode?: string;
  }): Promise<AuthTokensData>;
  signOut(): Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<{
    status: AuthStatus;
    user: AuthUserView | null;
  }>({ status: "booting", user: null });

  useEffect(() => {
    let mounted = true;
    const settle = (user: AuthUserView | null) => {
      if (!mounted) return;
      setState(
        user === null
          ? { status: "unauthenticated", user: null }
          : { status: "authenticated", user },
      );
    };
    authApi
      .refreshSession()
      .then((tokens) => settle(tokens?.user ?? null))
      .catch(() => settle(null));
    const unsubscribe = onSessionCleared(() => settle(null));
    return () => {
      mounted = false;
      unsubscribe();
    };
  }, []);

  const signIn = useCallback(
    async (email: string, password: string): Promise<LoginResultData> => {
      const result = await authApi.login({ email, password });
      if (!result.mfaRequired) {
        setState({ status: "authenticated", user: result.user });
      }
      return result;
    },
    [],
  );

  const verifyMfa = useCallback(
    async (input: {
      challenge: string;
      code?: string;
      recoveryCode?: string;
    }): Promise<AuthTokensData> => {
      const tokens = await authApi.verifyMfa(input);
      setState({ status: "authenticated", user: tokens.user });
      return tokens;
    },
    [],
  );

  const signOut = useCallback(async (): Promise<void> => {
    try {
      await authApi.logout();
    } finally {
      setState({ status: "unauthenticated", user: null });
    }
  }, []);

  const value = useMemo<AuthContextValue>(
    () => ({ ...state, signIn, verifyMfa, signOut }),
    [state, signIn, verifyMfa, signOut],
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
