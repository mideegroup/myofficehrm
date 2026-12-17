import { AUTH_ERROR_CODES } from "@myofficehrm/contracts";
import { Button } from "@myofficehrm/ui";
import { ArrowLeft, CheckCircle2, MailCheck, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router";

import { ApiError, CLIENT_ERROR_CODES } from "../../services/api";
import { authApi } from "../../services/auth";
import { usePinLight } from "../../theme/use-pin-light";

/**
 * `/email-change/confirm?token=…` (PR-D) — the verification link the
 * api mails to the NEW address. Consumption is an explicit click, not
 * a page-load side effect: mail scanners prefetch links, and a
 * prefetched confirm would complete a change nobody looked at. The
 * token is single-use — `INVALID_USER_TOKEN` means the link is dead,
 * used, or expired, and the recovery is a fresh request from the
 * account-security surface.
 */
export function EmailChangeConfirmPage() {
  usePinLight();
  const [searchParams] = useSearchParams();
  const token = searchParams.get("token") ?? "";

  const [state, setState] = useState<"ready" | "done" | "dead">(
    token === "" ? "dead" : "ready",
  );
  const [pending, setPending] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    if (state !== "ready") headingRef.current?.focus();
  }, [state]);

  const confirm = async (): Promise<void> => {
    setPending(true);
    setFormError(null);
    try {
      await authApi.confirmEmailChange({ token });
      setState("done");
    } catch (error) {
      if (error instanceof ApiError) {
        if (error.is(AUTH_ERROR_CODES.INVALID_USER_TOKEN)) {
          setState("dead");
          return;
        }
        if (error.is(CLIENT_ERROR_CODES.NETWORK_ERROR)) {
          setFormError("Can't reach the server — check the connection.");
          return;
        }
        setFormError(
          `Something went wrong.${
            error.requestId === undefined
              ? ""
              : ` Reference: ${error.requestId}`
          }`,
        );
        return;
      }
      setFormError("Something went wrong.");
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
            {state === "done"
              ? "Email address updated"
              : state === "dead"
                ? "Link no longer valid"
                : "Confirm your new email"}
          </h1>
          <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
            {state === "done"
              ? "Your sign-in email has changed. All existing sessions were signed out — sign in again with the new address."
              : state === "dead"
                ? "That confirmation link is invalid or has expired — links are single-use. Request a fresh change from your account security settings."
                : "Confirming makes this address your new sign-in email. Your old address stops working for sign-in immediately."}
          </p>
        </div>

        {state === "done" ? (
          <div className="mt-7 flex flex-col gap-4">
            <div className="flex items-start gap-3 rounded-xl border border-success-foreground/20 bg-success/60 px-4 py-3.5">
              <CheckCircle2
                size={17}
                aria-hidden="true"
                className="mt-0.5 shrink-0 text-success-foreground"
              />
              <p className="text-[13px] leading-relaxed">
                For your security, all existing sessions were signed out — sign
                in again with your new address.
              </p>
            </div>
            <Button
              asChild
              className="h-12 w-full bg-accent-70 font-bold hover:bg-accent-90"
            >
              <Link to="/login">Back to sign in</Link>
            </Button>
          </div>
        ) : state === "dead" ? (
          <div className="mt-7 flex flex-col gap-4">
            <div
              role="alert"
              className="flex items-center gap-2 rounded-lg border border-destructive/30 bg-destructive/10 px-3.5 py-2.5 text-sm text-destructive"
            >
              <X size={15} className="shrink-0" aria-hidden="true" />
              This confirmation link is invalid or has expired.
            </div>
            <Button
              asChild
              className="h-12 w-full bg-accent-70 font-bold hover:bg-accent-90"
            >
              <Link to="/login">Back to sign in</Link>
            </Button>
          </div>
        ) : (
          <div className="mt-7 flex flex-col gap-4">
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
              disabled={pending}
              aria-busy={pending}
              onClick={() => void confirm()}
              className="h-12 w-full bg-accent-70 font-bold hover:bg-accent-90"
            >
              <MailCheck size={17} aria-hidden="true" />
              {pending ? "Confirming…" : "Confirm email change"}
            </Button>
          </div>
        )}

        <p className="mt-10 flex items-center gap-1.5 text-[11px] text-muted-foreground">
          <CheckCircle2 size={12} aria-hidden="true" className="text-accent" />
          Confirmation links are single-use and expire in 24 hours.
        </p>
      </div>
    </main>
  );
}
