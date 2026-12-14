import type {
  LoginResultData,
  MeData,
  MembershipView,
  MfaEnrollData,
  PlatformTokensData,
  SelectTenantData,
} from "@myofficehrm/contracts";
import {
  api,
  applyTenantEntry,
  applyTokens,
  clearTenantEntry,
  clearTokens,
  refreshSession,
} from "./api";

/**
 * The `/auth` surface (`13` §4, adr/0006 as amended by adr/0008) — thin
 * wrappers over the api transport in `./api.ts`, in the two-step
 * exchange: global login → platform token + memberships; then
 * `select-tenant` → the tenant token for one tenant. Credential routes
 * pass `refreshOnUnauthenticated: false`: their 401s are answers, not
 * session-expiry signals.
 *
 * The tenant id sent to `select-tenant` is a REQUEST, never a
 * resolution source: the api re-verifies membership authoritatively and
 * answers one constant-shape `TENANT_ACCESS_DENIED` otherwise.
 */
export const authApi = {
  /**
   * Password login. `mfaRequired: false` stores the platform pair and
   * resolves the full token set (memberships + autoSelectTenantId);
   * `mfaRequired: true` resolves only the challenge.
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
  }): Promise<PlatformTokensData> {
    const { data } = await api<PlatformTokensData>("/auth/mfa/verify", {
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

  /** Enter one tenant — stores the tenant token in memory. */
  async selectTenant(tenantId: string): Promise<SelectTenantData> {
    const { data } = await api<SelectTenantData>("/auth/select-tenant", {
      method: "POST",
      body: { tenantId },
      refreshOnUnauthenticated: false,
    });
    applyTenantEntry(data);
    return data;
  },

  /** Leave the entered tenant (the user-menu tenant switch). */
  leaveTenant(): void {
    clearTenantEntry();
  },

  async memberships(): Promise<MembershipView[]> {
    const { data } = await api<MembershipView[]>("/auth/memberships");
    return data;
  },

  /** The MFA enrollment gate (MFA_ENROLLMENT_REQUIRED). */
  async enrollMfa(): Promise<MfaEnrollData> {
    const { data } = await api<MfaEnrollData>("/auth/mfa/enroll", {
      method: "POST",
      body: {},
    });
    return data;
  },

  async confirmMfa(code: string): Promise<void> {
    await api("/auth/mfa/confirm", {
      method: "POST",
      body: { code },
      refreshOnUnauthenticated: false,
    });
  },

  /** MFA_STEP_UP_REQUIRED — verify the factor on THIS platform session. */
  async stepUpMfa(input: {
    challenge: string;
    code?: string;
    recoveryCode?: string;
  }): Promise<void> {
    await api("/auth/mfa/step-up", {
      method: "POST",
      body: input,
      refreshOnUnauthenticated: false,
    });
  },

  /**
   * Session bootstrap AND mid-session refresh — one shared single-flight
   * call over the httpOnly refresh cookie (it also re-mints the csrf
   * pair, and re-enters the entered tenant). Resolves `undefined` when
   * no live session exists.
   */
  refreshSession,

  /**
   * Global sign-out (every tenant session dies with the platform
   * session) and always clears the memory-held tokens. Failure is
   * swallowed: an already-dead credential still dies with the cookie.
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

  /** Tenant identity read — proves the tenant session end-to-end. */
  async me(): Promise<MeData> {
    const { data } = await api<MeData>("/auth/me");
    return data;
  },

  /**
   * `POST /auth/password-reset/request` — oracle-free by contract: the
   * api answers `{ ok: true }` whether or not the address belongs to a
   * verified Account address (`07` §1).
   */
  async requestPasswordReset(input: { email: string }): Promise<void> {
    await api("/auth/password-reset/request", {
      method: "POST",
      body: { email: input.email },
      refreshOnUnauthenticated: false,
    });
  },

  /**
   * `POST /auth/password-reset/confirm` — the Account token from the
   * emailed link plus the new password (`PASSWORD_POLICY_VIOLATION`
   * carries `details.violations`).
   */
  async confirmPasswordReset(input: {
    token: string;
    newPassword: string;
  }): Promise<void> {
    await api("/auth/password-reset/confirm", {
      method: "POST",
      body: { token: input.token, newPassword: input.newPassword },
      refreshOnUnauthenticated: false,
    });
  },
};
