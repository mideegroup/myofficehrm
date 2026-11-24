import { AUTH_ERROR_CODES } from "@myofficehrm/contracts";
import {
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Field,
  Input,
} from "@myofficehrm/ui";
import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import { Navigate, useLocation } from "react-router";

import { ApiError, CLIENT_ERROR_CODES } from "../../services/api";
import { useAuth } from "./auth-context";

/**
 * Sign-in surface (P1-T9) — the `13` §4/D7 response union drives a
 * two-step page: password → optional MFA challenge. Error mapping keeps
 * the api's contracts honest: `INVALID_CREDENTIALS` renders ONE generic
 * message for every credential failure (unknown user, wrong password,
 * locked, non-active — the no-enumeration oracle is the contract), and
 * `429` surfaces its `Retry-After` as a submit-lock countdown.
 */
export function LoginPage() {
  const { status, signIn, verifyMfa } = useAuth();
  const location = useLocation();
  const destination = redirectTarget(location.state);

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [challenge, setChallenge] = useState<string | null>(null);
  const [mfaMode, setMfaMode] = useState<"totp" | "recovery">("totp");
  const [mfaCode, setMfaCode] = useState("");

  const [pending, setPending] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<{
    email?: string | undefined;
    password?: string | undefined;
    mfa?: string | undefined;
  }>({});
  const [retryIn, setRetryIn] = useState(0);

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
        setChallenge(null);
        setMfaCode("");
        setFormError("Session expired — sign in again.");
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

  return (
    <div className="flex min-h-screen items-center justify-center bg-background p-4 text-foreground">
      <Card className="w-full max-w-sm">
        <CardHeader>
          <CardTitle className="text-xl">myOfficeHRM</CardTitle>
          <CardDescription>
            {challenge === null
              ? "Sign in to your workspace"
              : "Two-factor verification"}
          </CardDescription>
        </CardHeader>
        <CardContent>
          {challenge === null ? (
            <form
              className="grid gap-4"
              onSubmit={submitCredentials}
              noValidate
            >
              <Field
                label="Email"
                htmlFor="login-email"
                error={fieldErrors.email}
                required
              >
                <Input
                  id="login-email"
                  type="email"
                  autoComplete="email"
                  autoFocus
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                  aria-invalid={fieldErrors.email !== undefined}
                  aria-describedby={
                    fieldErrors.email === undefined
                      ? undefined
                      : "login-email-err"
                  }
                />
              </Field>
              <Field
                label="Password"
                htmlFor="login-password"
                error={fieldErrors.password}
                required
              >
                <Input
                  id="login-password"
                  type="password"
                  autoComplete="current-password"
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  aria-invalid={fieldErrors.password !== undefined}
                  aria-describedby={
                    fieldErrors.password === undefined
                      ? undefined
                      : "login-password-err"
                  }
                />
              </Field>
              {formError !== null && (
                <p role="alert" className="text-sm text-destructive">
                  {formError}
                </p>
              )}
              <Button
                type="submit"
                disabled={pending || retryIn > 0}
                aria-busy={pending}
                className="w-full"
              >
                {submitLabel}
              </Button>
            </form>
          ) : (
            <form className="grid gap-4" onSubmit={submitMfa} noValidate>
              <Field
                label={
                  mfaMode === "totp" ? "Authenticator code" : "Recovery code"
                }
                htmlFor="login-mfa"
                error={fieldErrors.mfa}
                description={
                  mfaMode === "totp"
                    ? "Enter the 6-digit code from your authenticator app."
                    : "Enter one of your one-time recovery codes."
                }
                required
              >
                <Input
                  id="login-mfa"
                  type="text"
                  inputMode={mfaMode === "totp" ? "numeric" : "text"}
                  autoComplete="one-time-code"
                  autoFocus
                  {...(mfaMode === "totp" ? { maxLength: 6 } : {})}
                  value={mfaCode}
                  onChange={(event) => setMfaCode(event.target.value)}
                  aria-invalid={fieldErrors.mfa !== undefined}
                  aria-describedby={
                    fieldErrors.mfa === undefined ? undefined : "login-mfa-err"
                  }
                />
              </Field>
              {formError !== null && (
                <p role="alert" className="text-sm text-destructive">
                  {formError}
                </p>
              )}
              <Button
                type="submit"
                disabled={pending || retryIn > 0}
                aria-busy={pending}
                className="w-full"
              >
                {retryIn > 0
                  ? `Try again in ${retryIn}s`
                  : pending
                    ? "Verifying…"
                    : "Verify"}
              </Button>
              <div className="flex items-center justify-between text-sm">
                <button
                  type="button"
                  className="text-muted-foreground underline-offset-4 hover:underline"
                  onClick={() => {
                    setChallenge(null);
                    setMfaCode("");
                    setFormError(null);
                  }}
                >
                  Back to sign in
                </button>
                <button
                  type="button"
                  className="text-muted-foreground underline-offset-4 hover:underline"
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
            </form>
          )}
        </CardContent>
      </Card>
    </div>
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
