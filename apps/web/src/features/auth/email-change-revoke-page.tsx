import { Button } from "@myofficehrm/ui";
import { ArrowLeft, CheckCircle2, ShieldAlert, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router";

import { ApiError, CLIENT_ERROR_CODES } from "../../services/api";
import { authApi } from "../../services/auth";
import { usePinLight } from "../../theme/use-pin-light";

/**
 * `/email-change/revoke?token=…` (PR-D) — the 7-day "not me" link the
 * api mails to the OLD address. Reverting restores the old sign-in
 * email and revokes EVERY platform session (attacker remediation —
 * tenant sessions die via psid). The api answers constant-shape: a
 * consumed/expired/unknown token looks exactly like a live one, so
 * the outcome copy is deliberately conditional — the click is never a
 * token-validity oracle.
 */
export function EmailChangeRevokePage() {
  usePinLight();
  const [searchParams] = useSearchParams();
  const token = searchParams.get("token") ?? "";

  const [done, setDone] = useState(false);
  const [pending, setPending] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    if (done) headingRef.current?.focus();
  }, [done]);

  const missing = token === "";

  const revoke = async (): Promise<void> => {
    setPending(true);
    setFormError(null);
    try {
      await authApi.revokeEmailChange({ token });
      setDone(true);
    } catch (error) {
      if (error instanceof ApiError) {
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
            {done ? "Email change reverted" : "Reverse an email change"}
          </h1>
          <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
            {done
              ? "If this link was still valid, your previous sign-in email was restored and every session was signed out — sign in again with your previous address."
              : missing
                ? "This page needs the token from the notification email — follow the link in that email rather than typing the address."
                : "If you did not ask to change your sign-in email, revert it here. This restores your previous address, signs out every session on every device, and the change link stops working."}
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
                Every session was signed out — anyone signed in with the changed
                address lost access.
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
              disabled={pending || missing}
              aria-busy={pending}
              onClick={() => void revoke()}
              className="h-12 w-full bg-destructive font-bold hover:bg-destructive/90"
            >
              <ShieldAlert size={17} aria-hidden="true" />
              {pending ? "Reverting…" : "Revert the email change"}
            </Button>
          </div>
        )}

        <p className="mt-10 flex items-center gap-1.5 text-[11px] text-muted-foreground">
          <CheckCircle2 size={12} aria-hidden="true" className="text-accent" />
          Revoke links stay valid for 7 days after the change request.
        </p>
      </div>
    </main>
  );
}
