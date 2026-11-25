import { AUTH_ERROR_CODES } from "@myofficehrm/contracts";
import { Button, Field, Input } from "@myofficehrm/ui";
import {
  ArrowLeft,
  ArrowRight,
  Eye,
  EyeOff,
  KeyRound,
  LockKeyhole,
  ShieldCheck,
  UserRound,
  X,
} from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import type { FormEvent } from "react";
import { Link, Navigate, useLocation } from "react-router";

import { ApiError, CLIENT_ERROR_CODES } from "../../services/api";
import { usePinLight } from "../../theme/use-pin-light";
import { useAuth } from "./auth-context";
import { BrandPanel } from "./brand-panel";
import { mfaSecondsLeft } from "./mfa-countdown";

/**
 * Sign-in surface (P1-T9, reskinned in P2-T2 — the `feature/portal-ui`
 * prototype's `Login.tsx`/`TwoFactor.tsx` language adapted onto the
 * live flow): `BrandPanel` split layout, h-12 icon-led fields, the
 * boxed form-error alert, and the MFA challenge step's corrected
 * semantics — the challenge is a short-TTL credential (`adr/0006`,
 * `mfaChallengeExpiresIn` drives the countdown), not a session, so
 * expiry resets to the credentials step and nothing is ever "resent"
 * (there is no code to resend).
 *
 * The `13` §4/D7 response union drives the two-step page: password →
 * optional MFA challenge. Error mapping keeps the api's contracts
 * honest: `INVALID_CREDENTIALS` renders ONE generic message for every
 * credential failure (unknown user, wrong password, locked, non-active
 * — the no-enumeration oracle is the contract), `429` surfaces its
 * `Retry-After` as a submit-lock countdown, and a dead challenge
 * (`UNAUTHENTICATED` on verify) resets to the credentials step with
 * the P1-T10 copy — the same path the local TTL countdown takes.
 */
const SESSION_EXPIRED_MESSAGE = "Session expired — sign in again.";

export function LoginPage() {
  usePinLight();
  const { status, signIn, verifyMfa } = useAuth();
  const location = useLocation();
  const destination = redirectTarget(location.state);

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [challenge, setChallenge] = useState<string | null>(null);
  const [challengeExpiresAt, setChallengeExpiresAt] = useState(0);
  const [mfaMode, setMfaMode] = useState<"totp" | "recovery">("totp");
  const [mfaCode, setMfaCode] = useState("");
  const [challengeSecondsLeft, setChallengeSecondsLeft] = useState(0);

  const [pending, setPending] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<{
    email?: string | undefined;
    password?: string | undefined;
    mfa?: string | undefined;
  }>({});
  const [retryIn, setRetryIn] = useState(0);

  /**
   * Back to the credentials step — the P1-T10 reset: a dead challenge
   * (api-side `UNAUTHENTICATED`, or the local TTL countdown reaching
   * zero — the api would reject the next verify anyway) drops every
   * second-factor input so nothing can be submitted against a corpse.
   */
  const resetToCredentials = useCallback((message?: string) => {
    setChallenge(null);
    setMfaMode("totp");
    setMfaCode("");
    setFieldErrors({});
    setFormError(message ?? null);
  }, []);

  // Challenge TTL countdown — `mfaChallengeExpiresIn` from the login
  // response is the credential's real life. Reaching zero IS an
  // expired-challenge event, so it takes the same reset the api's
  // `UNAUTHENTICATED` answer takes (same copy, same step). Each tick
  // recomputes from the wall-clock deadline rather than decrementing:
  // a backgrounded tab's timers suspend, and a tick counter would show
  // time the credential no longer has — on resume the first tick
  // either shows the true remainder or fires the reset.
  useEffect(() => {
    if (challenge === null) return;
    const tick = () => {
      const left = mfaSecondsLeft(challengeExpiresAt);
      if (left <= 0) {
        resetToCredentials(SESSION_EXPIRED_MESSAGE);
        return;
      }
      setChallengeSecondsLeft(left);
    };
    tick();
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [challenge, challengeExpiresAt, resetToCredentials]);

  // Rate-limit countdown — a `429 RATE_LIMITED` locks the submit for
  // `Retry-After` seconds (envelope details + header both surface it).
  useEffect(() => {
    if (retryIn <= 0) return;
    const timer = setTimeout(() => setRetryIn((s) => s - 1), 1000);
    return () => clearTimeout(timer);
  }, [retryIn]);

  if (status === "authenticated") {
    return <Navigate to={destination} replace />;
  }

  const applyError = (error: unknown): void => {
    if (error instanceof ApiError) {
      if (error.is(AUTH_ERROR_CODES.RATE_LIMITED)) {
        const seconds = error.retryAfterSeconds ?? 60;
        setRetryIn(seconds);
        setFormError(`Too many attempts — try again in ${seconds} seconds.`);
        return;
      }
      if (error.is(AUTH_ERROR_CODES.INVALID_CREDENTIALS)) {
        // ONE shape for every credential failure — never branch on
        // detail (the no-enumeration oracle is the contract).
        setFormError("Invalid email or password.");
        return;
      }
      if (error.is(AUTH_ERROR_CODES.MFA_FAILED)) {
        setFieldErrors((previous) => ({
          ...previous,
          mfa: "That code didn't work — check it and try again.",
        }));
        return;
      }
      if (error.is(AUTH_ERROR_CODES.UNAUTHENTICATED)) {
        // The mfa challenge credential is dead (5-minute TTL expired or
        // otherwise invalid) — the session isn't just unverified, it
        // can't continue: drop back to the password step so the user
        // signs in fresh instead of re-typing codes against a corpse.
        resetToCredentials(SESSION_EXPIRED_MESSAGE);
        return;
      }
      if (error.is(AUTH_ERROR_CODES.CSRF_FAILED)) {
        setFormError("Session check failed — try again.");
        return;
      }
      if (error.is(CLIENT_ERROR_CODES.NETWORK_ERROR)) {
        setFormError("Can't reach the server — check the connection.");
        return;
      }
      setFormError(
        `Something went wrong.${
          error.requestId === undefined ? "" : ` Reference: ${error.requestId}`
        }`,
      );
      return;
    }
    setFormError("Something went wrong.");
  };

  const submitCredentials = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    const errors: typeof fieldErrors = {};
    const trimmedEmail = email.trim();
    if (trimmedEmail === "") {
      errors.email = "Enter your email address.";
    } else if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(trimmedEmail)) {
      errors.email = "Enter a valid email address.";
    }
    if (password === "") errors.password = "Enter your password.";
    setFieldErrors(errors);
    if (errors.email !== undefined || errors.password !== undefined) return;

    setPending(true);
    setFormError(null);
    try {
      const result = await signIn(trimmedEmail, password);
      if (result.mfaRequired) {
        setChallenge(result.mfaChallenge);
        setChallengeExpiresAt(Date.now() + result.mfaChallengeExpiresIn * 1000);
        setChallengeSecondsLeft(result.mfaChallengeExpiresIn);
        setMfaMode("totp");
        setMfaCode("");
        setPassword("");
      }
    } catch (error) {
      applyError(error);
    } finally {
      setPending(false);
    }
  };

  const submitMfa = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    const value = mfaCode.trim();
    if (value === "") {
      setFieldErrors((previous) => ({
        ...previous,
        mfa:
          mfaMode === "totp"
            ? "Enter the 6-digit code."
            : "Enter a recovery code.",
      }));
      return;
    }
    if (mfaMode === "totp" && !/^\d{6}$/.test(value)) {
      setFieldErrors((previous) => ({
        ...previous,
        mfa: "Enter the 6-digit code from your authenticator app.",
      }));
      return;
    }
    setFieldErrors((previous) => ({ ...previous, mfa: undefined }));
    if (challenge === null) return;
    setPending(true);
    setFormError(null);
    try {
      await verifyMfa({
        challenge,
        ...(mfaMode === "totp" ? { code: value } : { recoveryCode: value }),
      });
    } catch (error) {
      applyError(error);
    } finally {
      setPending(false);
    }
  };

  const submitLabel =
    retryIn > 0
      ? `Try again in ${retryIn}s`
      : pending
        ? "Signing in…"
        : "Sign in";

  const challengeClock = `${Math.floor(challengeSecondsLeft / 60)}:${String(
    challengeSecondsLeft % 60,
  ).padStart(2, "0")}`;

  return (
    <main className="grid min-h-screen lg:grid-cols-[minmax(460px,45%)_1fr]">
      <BrandPanel />

      <section className="flex items-center justify-center bg-background px-6 py-10">
        <div className="w-full max-w-[400px]">
          {challenge === null ? (
            <>
              <div>
                <span className="flex items-center gap-2 text-[11px] font-bold tracking-[0.1em] text-accent">
                  <i
                    className="size-1.5 rounded-full bg-accent"
                    aria-hidden="true"
                  />
                  YOUR WORKSPACE
                </span>
                <h1 className="mt-3 text-3xl font-semibold tracking-tight">
                  Welcome back
                </h1>
                <p className="mt-2 text-sm text-muted-foreground">
                  Please enter your details to sign in.
                </p>
              </div>

              <form
                onSubmit={submitCredentials}
                className="mt-8 space-y-5"
                noValidate
              >
                <Field
                  label="Email address"
                  htmlFor="login-email"
                  error={fieldErrors.email}
                  required
                >
                  <span className="relative block">
                    <UserRound
                      size={17}
                      aria-hidden="true"
                      className="absolute left-3.5 top-1/2 -translate-y-1/2 text-muted-foreground"
                    />
                    <Input
                      id="login-email"
                      type="email"
                      autoComplete="username"
                      autoFocus
                      required
                      placeholder="Enter your email"
                      value={email}
                      onChange={(event) => setEmail(event.target.value)}
                      className="h-12 pl-10"
                      aria-invalid={fieldErrors.email !== undefined}
                      aria-describedby={
                        fieldErrors.email === undefined
                          ? undefined
                          : "login-email-err"
                      }
                    />
                  </span>
                </Field>

                <Field
                  label="Password"
                  htmlFor="login-password"
                  error={fieldErrors.password}
                  required
                >
                  <span className="relative block">
                    <LockKeyhole
                      size={17}
                      aria-hidden="true"
                      className="absolute left-3.5 top-1/2 -translate-y-1/2 text-muted-foreground"
                    />
                    <Input
                      id="login-password"
                      type={showPassword ? "text" : "password"}
                      autoComplete="current-password"
                      required
                      placeholder="Enter your password"
                      value={password}
                      onChange={(event) => setPassword(event.target.value)}
                      className="h-12 pl-10 pr-11"
                      aria-invalid={fieldErrors.password !== undefined}
                      aria-describedby={
                        fieldErrors.password === undefined
                          ? undefined
                          : "login-password-err"
                      }
                    />
                    <button
                      type="button"
                      aria-label={
                        showPassword ? "Hide password" : "Show password"
                      }
                      aria-pressed={showPassword}
                      onClick={() => setShowPassword((show) => !show)}
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground transition-colors hover:text-foreground"
                    >
                      {showPassword ? (
                        <EyeOff size={17} aria-hidden="true" />
                      ) : (
                        <Eye size={17} aria-hidden="true" />
                      )}
                    </button>
                  </span>
                </Field>

                <div className="flex justify-end">
                  <Link
                    to="/forgot-password"
                    className="text-sm font-medium text-accent hover:underline"
                  >
                    Forgot password?
                  </Link>
                </div>

                {formError !== null && (
                  <div
                    role="alert"
                    className="flex items-center gap-2 rounded-lg border border-destructive/30 bg-destructive/10 px-3.5 py-2.5 text-sm text-destructive"
                  >
                    <X size={15} className="shrink-0" aria-hidden="true" />
                    {formError}
                  </div>
                )}

                <Button
                  type="submit"
                  disabled={pending || retryIn > 0}
                  aria-busy={pending}
                  className="h-12 w-full gap-3 bg-accent-70 font-bold hover:bg-accent-90"
                >
                  {pending ? (
                    <span
                      className="size-4 animate-spin rounded-full border-2 border-current border-t-transparent"
                      aria-hidden="true"
                    />
                  ) : null}
                  {submitLabel}
                  {!pending && retryIn <= 0 ? (
                    <ArrowRight size={17} aria-hidden="true" />
                  ) : null}
                </Button>
              </form>
            </>
          ) : (
            <div>
              <button
                type="button"
                onClick={() => resetToCredentials()}
                className="mb-6 inline-flex items-center gap-1.5 text-xs font-semibold text-muted-foreground transition-colors hover:text-foreground"
              >
                <ArrowLeft size={14} aria-hidden="true" /> Use a different
                account
              </button>
              <span className="flex items-center gap-2 text-[11px] font-bold tracking-[0.1em] text-accent">
                <i
                  className="size-1.5 rounded-full bg-accent"
                  aria-hidden="true"
                />
                SECURE SIGN-IN
              </span>
              <h1 className="mt-3 text-3xl font-semibold tracking-tight">
                Two-factor verification
              </h1>
              <p className="mt-2 text-sm text-muted-foreground">
                {mfaMode === "totp" ? (
                  <>
                    Enter the 6-digit code from your authenticator app for{" "}
                    <b className="font-medium text-foreground">{email}</b>.
                  </>
                ) : (
                  <>
                    Enter one of your one-time recovery codes for{" "}
                    <b className="font-medium text-foreground">{email}</b>.
                  </>
                )}
              </p>

              <form onSubmit={submitMfa} className="mt-8 space-y-5" noValidate>
                <Field
                  label={
                    mfaMode === "totp" ? "Verification code" : "Recovery code"
                  }
                  htmlFor="login-mfa"
                  error={fieldErrors.mfa}
                  description={
                    mfaMode === "recovery"
                      ? "One of the recovery codes saved when two-factor was set up."
                      : undefined
                  }
                  required
                >
                  <span className="relative block">
                    {mfaMode === "totp" ? (
                      <ShieldCheck
                        size={17}
                        aria-hidden="true"
                        className="absolute left-3.5 top-1/2 -translate-y-1/2 text-muted-foreground"
                      />
                    ) : (
                      <KeyRound
                        size={17}
                        aria-hidden="true"
                        className="absolute left-3.5 top-1/2 -translate-y-1/2 text-muted-foreground"
                      />
                    )}
                    <Input
                      id="login-mfa"
                      type="text"
                      autoFocus
                      inputMode={mfaMode === "totp" ? "numeric" : "text"}
                      autoComplete="one-time-code"
                      {...(mfaMode === "totp" ? { maxLength: 6 } : {})}
                      required
                      placeholder={
                        mfaMode === "totp" ? "••••••" : "Recovery code"
                      }
                      value={mfaCode}
                      onChange={(event) =>
                        setMfaCode(
                          mfaMode === "totp"
                            ? event.target.value.replace(/\D/g, "")
                            : event.target.value,
                        )
                      }
                      className={
                        mfaMode === "totp"
                          ? "h-14 pl-10 font-mono text-xl tracking-[0.5em]"
                          : "h-12 pl-10 font-mono tracking-[0.2em]"
                      }
                      aria-invalid={fieldErrors.mfa !== undefined}
                      aria-describedby={
                        [
                          mfaMode === "recovery" ? "login-mfa-desc" : undefined,
                          fieldErrors.mfa !== undefined
                            ? "login-mfa-err"
                            : undefined,
                        ]
                          .filter(Boolean)
                          .join(" ") || undefined
                      }
                    />
                  </span>
                </Field>

                {formError !== null && (
                  <div
                    role="alert"
                    className="flex items-center gap-2 rounded-lg border border-destructive/30 bg-destructive/10 px-3.5 py-2.5 text-sm text-destructive"
                  >
                    <X size={15} className="shrink-0" aria-hidden="true" />
                    {formError}
                  </div>
                )}

                <Button
                  type="submit"
                  disabled={
                    pending ||
                    retryIn > 0 ||
                    mfaCode.trim() === "" ||
                    (mfaMode === "totp" && mfaCode.length !== 6)
                  }
                  aria-busy={pending}
                  className="h-12 w-full gap-3 bg-accent-70 font-bold hover:bg-accent-90"
                >
                  {pending ? (
                    <>
                      <span
                        className="size-4 animate-spin rounded-full border-2 border-current border-t-transparent"
                        aria-hidden="true"
                      />
                      Verifying…
                    </>
                  ) : retryIn > 0 ? (
                    `Try again in ${retryIn}s`
                  ) : (
                    <>
                      Verify <ArrowRight size={17} aria-hidden="true" />
                    </>
                  )}
                </Button>

                <p className="text-center text-sm text-muted-foreground">
                  This sign-in expires in{" "}
                  <b className="font-medium tabular-nums text-foreground">
                    {challengeClock}
                  </b>
                </p>
              </form>

              <div className="mt-5 text-center">
                <button
                  type="button"
                  className="text-sm font-medium text-muted-foreground underline-offset-4 transition-colors hover:text-foreground hover:underline"
                  onClick={() => {
                    setMfaMode((mode) =>
                      mode === "totp" ? "recovery" : "totp",
                    );
                    setMfaCode("");
                    setFieldErrors((previous) => ({
                      ...previous,
                      mfa: undefined,
                    }));
                  }}
                >
                  {mfaMode === "totp"
                    ? "Use a recovery code"
                    : "Use an authenticator code"}
                </button>
              </div>
            </div>
          )}

          <div className="mt-10 flex items-center justify-between text-[11px] text-muted-foreground">
            <span>© {new Date().getFullYear()} myOfficeHRM</span>
          </div>
        </div>
      </section>
    </main>
  );
}

/** Post-login target — only same-app paths are honored (never an
 *  absolute URL smuggled through location.state). */
function redirectTarget(state: unknown): string {
  const from = (state as { from?: unknown } | null)?.from;
  return typeof from === "string" &&
    from.startsWith("/") &&
    !from.startsWith("//")
    ? from
    : "/";
}
