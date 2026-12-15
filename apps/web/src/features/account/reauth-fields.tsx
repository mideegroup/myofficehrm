import { Input, cn } from "@myofficehrm/ui";
import { useState } from "react";

import { t } from "../../i18n";
import { SecurityRow } from "./security-sheet";

/**
 * The re-authentication block every sensitive Account-security write
 * shares (adr/0008 — password re-auth plus a fresh second factor when
 * the Account is MFA-enrolled). `useReauth` owns the field state and
 * produces the API payload; `ReauthFields` renders the in-row inputs
 * inside the sheet's edit mode.
 */
export function useReauth() {
  const [password, setPassword] = useState("");
  const [factorMode, setFactorMode] = useState<"code" | "recovery">("code");
  const [code, setCode] = useState("");
  const [recoveryCode, setRecoveryCode] = useState("");

  const reset = () => {
    setPassword("");
    setCode("");
    setRecoveryCode("");
    setFactorMode("code");
  };

  const dirty = password !== "" || code !== "" || recoveryCode !== "";

  /** Client-side gate — the server re-checks authoritatively; this only
   *  saves a round trip on an obviously incomplete form. */
  const complete = (mfaEnabled: boolean): boolean => {
    if (password === "") return false;
    if (!mfaEnabled) return true;
    return factorMode === "code"
      ? /^\d{6}$/.test(code.trim())
      : recoveryCode.trim() !== "";
  };

  const payload = (): {
    password: string;
    code?: string;
    recoveryCode?: string;
  } => ({
    password,
    ...(factorMode === "code" && code.trim() !== ""
      ? { code: code.trim() }
      : {}),
    ...(factorMode === "recovery" && recoveryCode.trim() !== ""
      ? { recoveryCode: recoveryCode.trim() }
      : {}),
  });

  return {
    password,
    setPassword,
    factorMode,
    setFactorMode,
    code,
    setCode,
    recoveryCode,
    setRecoveryCode,
    reset,
    dirty,
    complete,
    payload,
  };
}

export type Reauth = ReturnType<typeof useReauth>;

export function ReauthFields({
  reauth,
  mfaEnabled,
  idPrefix,
  passwordError,
  factorError,
  disabled = false,
}: {
  reauth: Reauth;
  mfaEnabled: boolean;
  idPrefix: string;
  passwordError?: string | undefined;
  factorError?: string | undefined;
  disabled?: boolean;
}) {
  return (
    <>
      <SecurityRow
        label={t("accountSecurity.reauth.currentPassword")}
        display=""
        editing
        required
        control={
          <Input
            id={`${idPrefix}-password`}
            type="password"
            autoComplete="current-password"
            value={reauth.password}
            disabled={disabled}
            onChange={(event) => reauth.setPassword(event.target.value)}
            className="h-8 w-56 text-[13px]"
            aria-invalid={passwordError !== undefined}
          />
        }
      />
      {passwordError !== undefined ? (
        <p role="alert" className="text-xs font-medium text-destructive">
          {passwordError}
        </p>
      ) : null}
      {mfaEnabled ? (
        <>
          <div className="flex items-center justify-end gap-1 pt-1">
            <button
              type="button"
              disabled={disabled}
              onClick={() => reauth.setFactorMode("code")}
              className={cn(
                "rounded-md px-2.5 py-1 text-xs font-semibold transition-colors",
                reauth.factorMode === "code"
                  ? "bg-accent-10 text-accent"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              {t("accountSecurity.reauth.authenticatorTab")}
            </button>
            <button
              type="button"
              disabled={disabled}
              onClick={() => reauth.setFactorMode("recovery")}
              className={cn(
                "rounded-md px-2.5 py-1 text-xs font-semibold transition-colors",
                reauth.factorMode === "recovery"
                  ? "bg-accent-10 text-accent"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              {t("accountSecurity.reauth.recoveryTab")}
            </button>
          </div>
          {reauth.factorMode === "code" ? (
            <SecurityRow
              label={t("accountSecurity.reauth.totpCode")}
              display=""
              editing
              required
              control={
                <Input
                  id={`${idPrefix}-code`}
                  type="text"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  placeholder="000000"
                  value={reauth.code}
                  disabled={disabled}
                  onChange={(event) => reauth.setCode(event.target.value)}
                  className="h-8 w-56 font-mono text-[13px]"
                  aria-invalid={factorError !== undefined}
                />
              }
            />
          ) : (
            <SecurityRow
              label={t("accountSecurity.reauth.recoveryCode")}
              display=""
              editing
              required
              control={
                <Input
                  id={`${idPrefix}-recovery`}
                  type="text"
                  autoComplete="off"
                  value={reauth.recoveryCode}
                  disabled={disabled}
                  onChange={(event) =>
                    reauth.setRecoveryCode(event.target.value)
                  }
                  className="h-8 w-56 font-mono text-[13px]"
                  aria-invalid={factorError !== undefined}
                />
              }
            />
          )}
          {factorError !== undefined ? (
            <p role="alert" className="text-xs font-medium text-destructive">
              {factorError}
            </p>
          ) : null}
        </>
      ) : null}
    </>
  );
}
