import type {
  AuthTokensData,
  LoginResultData,
  MeData,
} from "@myofficehrm/contracts";
import { api, applyTokens, clearTokens, refreshSession } from "./api";

/**
 * The `/auth` surface (`13` §4, adr/0006) — thin wrappers over the api
 * transport in `./api.ts`. Credential routes pass
 * `refreshOnUnauthenticated: false`: their 401s are answers, not
 * session-expiry signals.
 *
 * Tenant context is entirely server-side (adr/0004) — nothing here
 * sends anything tenant-related (`00` §3 forbids trusting
 * browser-supplied tenant ids).
 */
export const authApi = {
  /**
   * Password login. `mfaRequired: false` stores the session pair and
   * resolves the full token set; `mfaRequired: true` resolves only the
   * challenge — `verifyMfa` completes the session.
   */
  async login(input: {
    email: string;
    password: string;
  }): Promise<LoginResultData> {
    const { data } = await api<LoginResultData>("/auth/login", {
      method: "POST",
      body: { email: input.email, password: input.password },
      refreshOnUnauthenticated: false,
    });
    if (!data.mfaRequired) applyTokens(data);
    return data;
  },

  /** Second-factor step — TOTP code or a one-time recovery code. */
  async verifyMfa(input: {
    challenge: string;
    code?: string;
    recoveryCode?: string;
  }): Promise<AuthTokensData> {
    const { data } = await api<AuthTokensData>("/auth/mfa/verify", {
      method: "POST",
      body: {
        challenge: input.challenge,
        ...(input.code === undefined ? {} : { code: input.code }),
        ...(input.recoveryCode === undefined
          ? {}
          : { recoveryCode: input.recoveryCode }),
      },
      refreshOnUnauthenticated: false,
    });
    applyTokens(data);
    return data;
  },

  /**
   * Session bootstrap AND mid-session refresh — one shared single-flight
   * call over the httpOnly refresh cookie (it also re-mints the csrf
   * pair when a fresh page load has the cookie but no in-memory token).
   * Resolves `undefined` when no live session exists.
   */
  refreshSession,

  /**
   * Ends the session server-side (the refresh credential is its own
   * authority — the call is unauthenticated by design) and always
   * clears the memory-held pair. Failure is swallowed: an unreachable
   * or already-dead credential still dies with the cookie's max-age.
   */
  async logout(): Promise<void> {
    try {
      await api("/auth/logout", {
        method: "POST",
        body: {},
        refreshOnUnauthenticated: false,
      });
    } catch {
      // Local sign-out is the honest end state regardless.
    } finally {
      clearTokens();
    }
  },

  /** Authenticated identity read — proves the session end-to-end. */
  async me(): Promise<MeData> {
    const { data } = await api<MeData>("/auth/me");
    return data;
  },
};
