import { AUTH_ERROR_CODES } from "@myofficehrm/contracts";
import { Button, Field, Input } from "@myofficehrm/ui";
import {
  ArrowLeft,
  CheckCircle2,
  Eye,
  EyeOff,
  LockKeyhole,
  X,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { Link, useSearchParams } from "react-router";

import { ApiError, CLIENT_ERROR_CODES } from "../../services/api";
import { authApi } from "../../services/auth";
import { usePinLight } from "../../theme/use-pin-light";

/**
 * `/reset-password` (P2-T2) — the confirm sibling of `/forgot-password`
 * and the URL the `AUTH_MAILER` delivery composes:
 * `/reset-password?token=<raw UserToken>`. Consumes
 * `POST /auth/password-reset/confirm`; success revokes every session
 * server-side, so the only path forward is sign-in.
 *
 * The token is the credential — it rides the query param when the
 * link is followed and the field is only rendered for the pasted /
 * manual-entry case (no token in the URL → the link wasn't followed).
 * `INVALID_USER_TOKEN` means the link is dead, used, or expired —
 * the recovery is a fresh request, not a retry.
 */
const VIOLATION_TEXT: Record<string, string> = {
  "min-length": "meet the minimum length",
  "require-uppercase": "include an uppercase letter",
  "require-lowercase": "include a lowercase letter",
  "require-digit": "include a digit",
  "require-special": "include a symbol",
  "history-reuse": "not be a recently used password",
};

export function ResetPasswordPage() {
  usePinLight();
  const [searchParams] = useSearchParams();
  const urlToken = searchParams.get("token") ?? "";

  const [token, setToken] = useState(urlToken);
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [done, setDone] = useState(false);
  const [pending, setPending] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [linkDead, setLinkDead] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<{
    token?: string | undefined;
    password?: string | undefined;
    confirm?: string | undefined;
  }>({});
  const [retryIn, setRetryIn] = useState(0);
  const headingRef = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    if (done) headingRef.current?.focus();
  }, [done]);

  useEffect(() => {
    if (retryIn <= 0) return;
    const timer = setTimeout(() => setRetryIn((s) => s - 1), 1000);
    return () => clearTimeout(timer);
  }, [retryIn]);

  const applyError = (error: unknown): void => {
    if (error instanceof ApiError) {
      if (error.is(AUTH_ERROR_CODES.RATE_LIMITED)) {
        const seconds = error.retryAfterSeconds ?? 60;
        setRetryIn(seconds);
        setFormError(`Too many attempts — try again in ${seconds} seconds.`);
        return;
      }
      if (error.is(AUTH_ERROR_CODES.INVALID_USER_TOKEN)) {
        // The token is dead (invalid, used, revoked, or past the
        // 30-minute TTL) — the recovery is a fresh request, so the
        // form collapses to the dead-link state.
        setLinkDead(true);
        return;
      }
      if (error.is(AUTH_ERROR_CODES.PASSWORD_POLICY_VIOLATION)) {
        const violations =
          (error.details as { violations?: unknown } | undefined)?.violations ??
          [];
        const list = Array.isArray(violations)
          ? violations.map((v) => VIOLATION_TEXT[String(v)] ?? String(v))
          : [];
        setFieldErrors((previous) => ({
          ...previous,
          password: `The new password must ${
            list.length > 0 ? list.join(", ") : "satisfy the password policy"
          }.`,
        }));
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

  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    const errors: typeof fieldErrors = {};
    const trimmedToken = token.trim();
    if (trimmedToken === "") {
      errors.token = "Enter the reset token from your email.";
    }
    if (password === "") {
      errors.password = "Enter a new password.";
    }
    if (confirm === "") {
      errors.confirm = "Confirm the new password.";
    } else if (password !== "" && confirm !== password) {
      errors.confirm = "The passwords don't match.";
    }
    setFieldErrors(errors);
    if (
      errors.token !== undefined ||
      errors.password !== undefined ||
      errors.confirm !== undefined
    ) {
      return;
    }

    setPending(true);
    setFormError(null);
    try {
      await authApi.confirmPasswordReset({
        token: trimmedToken,
        newPassword: password,
      });
      setDone(true);
    } catch (error) {
      applyError(error);
    } finally {
      setPending(false);
    }
  };

  return (
    <main className="grid min-h-screen place-items-center bg-background px-6">
      <div className="w-full max-w-[400px]">
        <Link
          to="/login"
          className="inline-flex items-center gap-1.5 text-sm font-medium text-muted-foreground transition-colors hover:text-foreground"
        >
          <ArrowLeft size={15} aria-hidden="true" /> Back to sign in
        </Link>

        <div className="mt-8">
          <span className="flex items-center gap-2 text-[11px] font-bold tracking-[0.1em] text-accent">
            <i className="size-1.5 rounded-full bg-accent" aria-hidden="true" />
            SECURE SIGN-IN
          </span>
          <h1
            ref={headingRef}
            tabIndex={-1}
            className="mt-3 text-[30px] font-semibold leading-tight tracking-tight outline-none"
          >
            {done ? "Password updated" : "Choose a new password"}
          </h1>
          <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
            {done
              ? "Your password has been reset — every previous session was signed out."
              : linkDead
                ? "That reset link is invalid or has expired — links are single-use and last 30 minutes."
                : "Enter a new password for your account."}
          </p>
        </div>

        {done ? (
          <div className="mt-7 flex flex-col gap-4">
            <div className="flex items-start gap-3 rounded-xl border border-success-foreground/20 bg-success/60 px-4 py-3.5">
              <CheckCircle2
                size={17}
                aria-hidden="true"
                className="mt-0.5 shrink-0 text-success-foreground"
              />
              <p className="text-[13px] leading-relaxed">
                Sign in with your new password — it works everywhere your old
                one did.
              </p>
            </div>
            <Button
              asChild
              className="h-12 w-full bg-accent-70 font-bold hover:bg-accent-90"
            >
              <Link to="/login">Back to sign in</Link>
            </Button>
          </div>
        ) : linkDead ? (
          <div className="mt-7 flex flex-col gap-4">
            <div
              role="alert"
              className="flex items-center gap-2 rounded-lg border border-destructive/30 bg-destructive/10 px-3.5 py-2.5 text-sm text-destructive"
            >
              <X size={15} className="shrink-0" aria-hidden="true" />
              This reset link is invalid or has expired.
            </div>
            <Button
              asChild
              className="h-12 w-full bg-accent-70 font-bold hover:bg-accent-90"
            >
              <Link to="/forgot-password">Request a new link</Link>
            </Button>
          </div>
        ) : (
          <form
            onSubmit={submit}
            className="mt-7 flex flex-col gap-4"
            noValidate
          >
            {urlToken === "" && (
              <Field
                label="Reset token"
                htmlFor="reset-token"
                error={fieldErrors.token}
                description="The token from the reset link in your email."
                required
              >
                <Input
                  id="reset-token"
                  type="text"
                  autoFocus
                  autoComplete="off"
                  required
                  value={token}
                  onChange={(event) => setToken(event.target.value)}
                  className="h-12 font-mono"
                  aria-invalid={fieldErrors.token !== undefined}
                  aria-describedby={
                    [
                      "reset-token-desc",
                      fieldErrors.token !== undefined
                        ? "reset-token-err"
                        : undefined,
                    ]
                      .filter(Boolean)
                      .join(" ") || undefined
                  }
                />
              </Field>
            )}

            <Field
              label="New password"
              htmlFor="reset-password"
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
                  id="reset-password"
                  type={showPassword ? "text" : "password"}
                  autoFocus={urlToken !== ""}
                  autoComplete="new-password"
                  required
                  placeholder="Enter a new password"
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  className="h-12 pl-10 pr-11"
                  aria-invalid={fieldErrors.password !== undefined}
                  aria-describedby={
                    fieldErrors.password === undefined
                      ? undefined
                      : "reset-password-err"
                  }
                />
                <button
                  type="button"
                  aria-label={showPassword ? "Hide password" : "Show password"}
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

            <Field
              label="Confirm new password"
              htmlFor="reset-confirm"
              error={fieldErrors.confirm}
              required
            >
              <Input
                id="reset-confirm"
                type={showPassword ? "text" : "password"}
                autoComplete="new-password"
                required
                placeholder="Re-enter the new password"
                value={confirm}
                onChange={(event) => setConfirm(event.target.value)}
                className="h-12"
                aria-invalid={fieldErrors.confirm !== undefined}
                aria-describedby={
                  fieldErrors.confirm === undefined
                    ? undefined
                    : "reset-confirm-err"
                }
              />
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
              disabled={pending || retryIn > 0}
              aria-busy={pending}
              className="h-12 w-full bg-accent-70 font-bold hover:bg-accent-90"
            >
              {retryIn > 0
                ? `Try again in ${retryIn}s`
                : pending
                  ? "Resetting…"
                  : "Reset password"}
            </Button>
          </form>
        )}

        <p className="mt-10 flex items-center gap-1.5 text-[11px] text-muted-foreground">
          <CheckCircle2 size={12} aria-hidden="true" className="text-accent" />
          Reset links are single-use and expire in 30 minutes.
        </p>
      </div>
    </main>
  );
}
