import { Button, Field, Input } from "@myofficehrm/ui";
import { Building2, ChevronRight, ShieldCheck, X } from "lucide-react";
import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import { Navigate, useLocation, useNavigate } from "react-router";

import { ApiError } from "../../services/api";
import { authApi } from "../../services/auth";
import { usePinLight } from "../../theme/use-pin-light";
import { useAuth } from "./auth-context";

function redirectTarget(state: unknown): string {
  const from = (state as { from?: unknown } | null)?.from;
  return typeof from === "string" && from.startsWith("/") ? from : "/";
}

/**
 * `/select-tenant` (adr/0008) — the second step of the token exchange:
 * the Account's memberships (from the derived index; the server
 * re-verifies on entry) as a picker. Also hosts the MFA step-up prompt
 * when a tenant answers `MFA_STEP_UP_REQUIRED` — the factor is verified
 * ONCE for the platform session, then entry is retried.
 */
export function TenantPickerPage() {
  usePinLight();
  const {
    status,
    memberships,
    tenant,
    entryGate,
    enterTenant,
    clearGate,
    signOut,
  } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const destination = redirectTarget(location.state);
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [code, setCode] = useState("");

  useEffect(() => {
    if (entryGate?.kind === "mfa-enrollment") {
      navigate("/mfa-enroll", { replace: true, state: location.state });
    }
  }, [entryGate, navigate, location.state]);

  if (status !== "authenticated") return <Navigate to="/login" replace />;
  if (tenant !== null) return <Navigate to={destination} replace />;

  const choose = async (tenantId: string): Promise<void> => {
    setPendingId(tenantId);
    setError(null);
    try {
      const result = await enterTenant(tenantId);
      if (result.kind === "denied") {
        setError("That organization is not available to your account.");
      }
    } catch {
      setError("Something went wrong — try again.");
    } finally {
      setPendingId(null);
    }
  };

  const stepUp = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    if (entryGate?.kind !== "mfa-step-up") return;
    const value = code.trim();
    setError(null);
    try {
      await authApi.stepUpMfa({
        challenge: entryGate.challenge,
        ...(/^\d{6}$/.test(value) ? { code: value } : { recoveryCode: value }),
      });
      setCode("");
      const target = entryGate.tenantId;
      clearGate();
      await choose(target);
    } catch (err) {
      setError(
        err instanceof ApiError && err.status === 401
          ? "That code didn't work — try again."
          : "Something went wrong — try again.",
      );
    }
  };

  return (
    <main className="grid min-h-screen place-items-center bg-background px-6">
      <div className="w-full max-w-[440px]">
        <h1 className="text-[28px] font-semibold leading-tight tracking-tight">
          Choose an organization
        </h1>
        <p className="mt-2 text-sm text-muted-foreground">
          Your account belongs to more than one organization.
        </p>

        {entryGate?.kind === "mfa-step-up" ? (
          <form
            onSubmit={stepUp}
            className="mt-6 flex flex-col gap-4"
            noValidate
          >
            <div className="flex items-center gap-2 text-sm font-medium">
              <ShieldCheck size={16} aria-hidden="true" />
              This organization requires two-factor verification.
            </div>
            <Field label="Authentication code" htmlFor="step-up-code" required>
              <Input
                id="step-up-code"
                autoFocus
                inputMode="numeric"
                autoComplete="one-time-code"
                value={code}
                onChange={(event) => setCode(event.target.value)}
                className="h-12"
              />
            </Field>
            <Button type="submit" className="h-12 w-full font-bold">
              Verify and continue
            </Button>
            <Button type="button" variant="ghost" onClick={clearGate}>
              Back to organizations
            </Button>
          </form>
        ) : (
          <ul className="mt-6 flex flex-col gap-2" aria-label="Organizations">
            {memberships.length === 0 && (
              <li className="text-sm text-muted-foreground">
                Your account is not a member of any organization yet — accept an
                invitation to get started.
              </li>
            )}
            {memberships.map((m) => (
              <li key={m.tenantId}>
                <button
                  type="button"
                  disabled={pendingId !== null}
                  onClick={() => void choose(m.tenantId)}
                  aria-busy={pendingId === m.tenantId}
                  className="flex w-full items-center gap-3 rounded-xl border border-border px-4 py-3 text-left transition-colors hover:bg-muted disabled:opacity-60"
                >
                  <Building2 size={18} aria-hidden="true" />
                  <span className="flex-1">
                    <span className="block font-medium">{m.name}</span>
                    <span className="block text-xs text-muted-foreground">
                      {m.slug}
                    </span>
                  </span>
                  <ChevronRight size={16} aria-hidden="true" />
                </button>
              </li>
            ))}
          </ul>
        )}

        {error !== null && (
          <div
            role="alert"
            className="mt-4 flex items-center gap-2 rounded-lg border border-destructive/30 bg-destructive/10 px-3.5 py-2.5 text-sm text-destructive"
          >
            <X size={15} className="shrink-0" aria-hidden="true" />
            {error}
          </div>
        )}

        <div className="mt-6 flex items-center gap-4">
          <Button type="button" variant="ghost" onClick={() => void signOut()}>
            Sign out
          </Button>
          {/* Global credentials live outside any workspace — the only
              path here for a user with no usable membership. */}
          <Button
            type="button"
            variant="ghost"
            onClick={() => navigate("/account/security")}
          >
            Account security
          </Button>
        </div>
      </div>
    </main>
  );
}
