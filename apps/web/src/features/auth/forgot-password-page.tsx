import { AUTH_ERROR_CODES } from "@myofficehrm/contracts";
import { Button, Field, Input } from "@myofficehrm/ui";
import { ArrowLeft, CheckCircle2, Mail, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { Link } from "react-router";

import { ApiError, CLIENT_ERROR_CODES } from "../../services/api";
import { authApi } from "../../services/auth";
import { usePinLight } from "../../theme/use-pin-light";

/**
 * `/forgot-password` (P2-T2 — the prototype's `ForgotPassword.tsx`
 * adapted onto `POST /auth/password-reset/request`, closing the
 * carried Phase-1 gap: the `UserToken` api shipped in P1-T4 without
 * its UI).
 *
 * No-enumeration (`07` §1): the api answers `{ ok: true }` whether
 * the email resolves or not, so the sent state is ONE shape — the
 * page never branches on "user found", never displays the token, and
 * the echoed address is the caller's own input. Delivery exits
 * through the `AUTH_MAILER` port; the link it composes lands on
 * `/reset-password?token=…` (the confirm sibling).
 */
export function ForgotPasswordPage() {
  usePinLight();
  const [email, setEmail] = useState("");
  const [sent, setSent] = useState(false);
  const [sending, setSending] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [fieldError, setFieldError] = useState<string | undefined>(undefined);
  const [retryIn, setRetryIn] = useState(0);
  const headingRef = useRef<HTMLHeadingElement>(null);

  // The step swap replaces the form — move focus to the outcome
  // heading so the change is announced where it happens (`08` §7).
  useEffect(() => {
    if (sent) headingRef.current?.focus();
  }, [sent]);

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
    const trimmed = email.trim();
    if (trimmed === "" || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(trimmed)) {
      setFieldError("Enter a valid email address.");
      return;
    }
    setFieldError(undefined);
    setSending(true);
    setFormError(null);
    try {
      await authApi.requestPasswordReset({ email: trimmed });
      setSent(true);
    } catch (error) {
      applyError(error);
    } finally {
      setSending(false);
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
            {sent ? "Check your inbox" : "Reset your password"}
          </h1>
          <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
            {sent
              ? "If an account exists for that address, a reset link is on its way — it expires in 30 minutes."
              : "Enter your work email and we'll send a link to choose a new password."}
          </p>
        </div>

        {sent ? (
          <div className="mt-7 flex flex-col gap-4">
            <div className="flex items-start gap-3 rounded-xl border border-success-foreground/20 bg-success/60 px-4 py-3.5">
              <Mail
                size={17}
                aria-hidden="true"
                className="mt-0.5 shrink-0 text-success-foreground"
              />
              <p className="text-[13px] leading-relaxed">
                Reset link sent to{" "}
                <b className="font-semibold">{email.trim()}</b>. Didn't get it?
                Check spam, or{" "}
                <button
                  type="button"
                  onClick={() => {
                    setSent(false);
                    setFormError(null);
                  }}
                  className="font-semibold text-success-foreground underline-offset-2 hover:underline"
                >
                  try another address
                </button>
                .
              </p>
            </div>
            <Button
              asChild
              className="h-12 w-full bg-accent-70 font-bold hover:bg-accent-90"
            >
              <Link to="/login">Back to sign in</Link>
            </Button>
          </div>
        ) : (
          <form
            onSubmit={submit}
            className="mt-7 flex flex-col gap-4"
            noValidate
          >
            <Field
              label="Work email"
              htmlFor="reset-email"
              error={fieldError}
              required
            >
              <Input
                id="reset-email"
                type="email"
                required
                autoFocus
                autoComplete="email"
                placeholder="you@company.com"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                className="h-12"
                aria-invalid={fieldError !== undefined}
                aria-describedby={
                  fieldError === undefined ? undefined : "reset-email-err"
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
              disabled={sending || retryIn > 0}
              aria-busy={sending}
              className="h-12 w-full bg-accent-70 font-bold hover:bg-accent-90"
            >
              {retryIn > 0
                ? `Try again in ${retryIn}s`
                : sending
                  ? "Sending…"
                  : "Send reset link"}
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
