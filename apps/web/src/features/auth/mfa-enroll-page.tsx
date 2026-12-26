import type { MfaEnrollData } from "@myofficehrm/contracts";
import { Button, Field, Input } from "@myofficehrm/ui";
import { ShieldCheck, X } from "lucide-react";
import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import { Navigate, useLocation, useNavigate } from "react-router";

import { t } from "../../i18n";
import { authApi } from "../../services/auth";
import { usePinLight } from "../../theme/use-pin-light";
import { useAuth } from "./auth-context";

/**
 * `/mfa-enroll` — the MFA enrollment gate (adr/0008): a tenant answered
 * `MFA_ENROLLMENT_REQUIRED`. MFA is an ACCOUNT property — enrolling here
 * enables it for every tenant. Confirming marks this platform session
 * MFA-verified, so the retried entry passes without a second prompt.
 * The gate belongs to the attempted tenant, not the session: clearing it
 * returns to the picker (the redirect below), so a pinned default that
 * requires MFA never blocks entering another organization.
 *
 * PR-D adds the voluntary path: the account-security surface links here
 * with `{ voluntary: true, returnTo }` location state — no tenant gate
 * involved, an entered tenant is fine, and confirming returns to the
 * surface instead of entering a tenant.
 */
export function MfaEnrollPage() {
  usePinLight();
  const { status, tenant, entryGate, enterTenant, clearGate } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();
  const state = (location.state ?? {}) as {
    voluntary?: boolean;
    returnTo?: string;
  };
  const voluntary = state.voluntary === true;
  const [material, setMaterial] = useState<MfaEnrollData | null>(null);
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  useEffect(() => {
    if (status !== "authenticated") return;
    if (!voluntary && entryGate?.kind !== "mfa-enrollment") {
      return;
    }
    let mounted = true;
    authApi.enrollMfa().then(
      (data) => {
        if (mounted) setMaterial(data);
      },
      () => {
        if (mounted) setError("Couldn't start enrollment — try again.");
      },
    );
    return () => {
      mounted = false;
    };
  }, [status, entryGate, voluntary]);

  if (status !== "authenticated") return <Navigate to="/login" replace />;
  if (!voluntary) {
    if (tenant !== null) return <Navigate to="/" replace />;
    if (entryGate?.kind !== "mfa-enrollment") {
      return <Navigate to="/select-tenant" replace state={location.state} />;
    }
  }

  const confirm = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    if (!/^\d{6}$/.test(code.trim())) {
      setError("Enter the 6-digit code from your authenticator app.");
      return;
    }
    setPending(true);
    setError(null);
    try {
      await authApi.confirmMfa(code.trim());
      if (voluntary) {
        navigate(state.returnTo ?? "/account/security", { replace: true });
        return;
      }
      // Gate mode — the render-time redirect guarantees the gate.
      if (entryGate?.kind !== "mfa-enrollment") return;
      const target = entryGate.tenantId;
      clearGate();
      await enterTenant(target);
    } catch {
      setError("That code didn't work — try again.");
    } finally {
      setPending(false);
    }
  };

  return (
    <main className="grid min-h-screen place-items-center bg-background px-6">
      <div className="w-full max-w-[440px]">
        <h1 className="flex items-center gap-2 text-[28px] font-semibold leading-tight tracking-tight">
          <ShieldCheck size={24} aria-hidden="true" /> Set up two-factor
        </h1>
        <p className="mt-2 text-sm text-muted-foreground">
          {voluntary
            ? "Add your account to an authenticator app, then enter the code it shows. Two-factor applies to every organization you belong to."
            : "This organization requires two-factor authentication. Add your account to an authenticator app, then enter the code it shows."}
        </p>
        {material !== null && (
          <div className="mt-6 flex flex-col gap-3 text-sm">
            <p>
              Setup key:{" "}
              <code className="rounded bg-muted px-1.5 py-0.5">
                {material.secret}
              </code>
            </p>
            <a className="underline" href={material.otpauthUrl}>
              Open in authenticator app
            </a>
            <details>
              <summary className="cursor-pointer font-medium">
                Recovery codes (save these now — shown once)
              </summary>
              <ul className="mt-2 grid grid-cols-2 gap-1 font-mono">
                {material.recoveryCodes.map((c) => (
                  <li key={c}>{c}</li>
                ))}
              </ul>
            </details>
          </div>
        )}
        <form
          onSubmit={confirm}
          className="mt-6 flex flex-col gap-4"
          noValidate
        >
          <Field label="Authentication code" htmlFor="enroll-code" required>
            <Input
              id="enroll-code"
              inputMode="numeric"
              autoComplete="one-time-code"
              value={code}
              onChange={(event) => setCode(event.target.value)}
              className="h-12"
            />
          </Field>
          {error !== null && (
            <div
              role="alert"
              className="flex items-center gap-2 rounded-lg border border-destructive/30 bg-destructive/10 px-3.5 py-2.5 text-sm text-destructive"
            >
              <X size={15} className="shrink-0" aria-hidden="true" />
              {error}
            </div>
          )}
          <Button
            type="submit"
            disabled={pending || material === null}
            className="h-12 w-full font-bold"
          >
            Enable and continue
          </Button>
          {!voluntary && (
            <Button
              type="button"
              variant="ghost"
              className="w-full"
              disabled={pending}
              onClick={clearGate}
            >
              {t("tenantPicker.stepUp.back")}
            </Button>
          )}
        </form>
      </div>
    </main>
  );
}
