import type { AccountView } from "@myofficehrm/contracts";
import { Button, StatusPill } from "@myofficehrm/ui";
import { ShieldCheck, ShieldOff } from "lucide-react";
import { useEffect, useState } from "react";
import { useNavigate } from "react-router";

import { t } from "../../i18n";
import { authApi } from "../../services/auth";
import { ReauthFields, useReauth } from "./reauth-fields";
import {
  SecuritySheetShell,
  mapSecurityError,
  type SecurityErrorMap,
} from "./security-sheet";

/**
 * MFA sheet (PR-D) — read mode shows the enrollment state; an enabled
 * account disables through the re-authenticated form (password + the
 * factor being retired, per `POST /auth/mfa/disable`), a disabled one
 * links into the existing `/mfa-enroll` flow (voluntary mode — no
 * tenant gate involved).
 */
export function MfaSheet({
  open,
  onClose,
  account,
  onChanged,
}: {
  open: boolean;
  onClose: () => void;
  account: AccountView;
  onChanged: () => void;
}) {
  const navigate = useNavigate();
  const [disabling, setDisabling] = useState(false);
  const [done, setDone] = useState(false);
  const [pending, setPending] = useState(false);
  const [errors, setErrors] = useState<SecurityErrorMap>({});
  const reauth = useReauth();

  useEffect(() => {
    if (!open) return;
    setDisabling(false);
    setDone(false);
    setErrors({});
    reauth.reset();
  }, [open]);

  const dirty = !done && disabling && reauth.dirty;
  const canSubmit =
    disabling && reauth.complete(account.mfaEnabled) && !pending;

  const close = () => {
    if (done) onChanged();
    onClose();
  };

  const submit = async (): Promise<void> => {
    if (!canSubmit) return;
    setPending(true);
    setErrors({});
    try {
      await authApi.disableMfa(reauth.payload());
      setDone(true);
    } catch (error) {
      setErrors(mapSecurityError(error));
    } finally {
      setPending(false);
    }
  };

  const enroll = () => {
    onClose();
    navigate("/mfa-enroll", {
      state: { voluntary: true, returnTo: "/account/security" },
    });
  };

  return (
    <SecuritySheetShell
      open={open}
      dirty={dirty}
      onClose={close}
      title={t("accountSecurity.mfa.sheetTitle")}
      summary={
        <>
          <h2 className="text-lg font-semibold tracking-tight">
            {account.mfaEnabled
              ? t("accountSecurity.mfa.enabled")
              : t("accountSecurity.mfa.disabled")}
          </h2>
          <p className="mt-0.5 text-sm text-muted-foreground">
            {t("accountSecurity.mfa.summary")}
          </p>
          <span className="mt-2.5">
            <StatusPill
              status={
                account.mfaEnabled
                  ? t("accountSecurity.mfa.on")
                  : t("accountSecurity.mfa.off")
              }
              tone={account.mfaEnabled ? "success" : "neutral"}
            />
          </span>
          {!disabling && !done ? (
            <div className="mt-4 flex gap-2">
              {account.mfaEnabled ? (
                <Button
                  variant="secondary"
                  className="h-9"
                  onClick={() => setDisabling(true)}
                >
                  <ShieldOff size={15} aria-hidden="true" />
                  {t("accountSecurity.mfa.disable")}
                </Button>
              ) : (
                <Button variant="secondary" className="h-9" onClick={enroll}>
                  <ShieldCheck size={15} aria-hidden="true" />
                  {t("accountSecurity.mfa.enroll")}
                </Button>
              )}
            </div>
          ) : null}
        </>
      }
      footer={
        done ? (
          <Button
            className="bg-accent-70 font-bold hover:bg-accent-90"
            onClick={close}
          >
            {t("accountSecurity.done")}
          </Button>
        ) : disabling ? (
          <>
            <Button
              variant="ghost"
              onClick={() => {
                reauth.reset();
                setErrors({});
                setDisabling(false);
              }}
            >
              {t("accountSecurity.cancel")}
            </Button>
            <Button
              className="bg-destructive font-bold hover:bg-destructive/90"
              disabled={!canSubmit}
              aria-busy={pending}
              onClick={() => void submit()}
            >
              {pending
                ? t("accountSecurity.sending")
                : t("accountSecurity.mfa.confirmDisable")}
            </Button>
          </>
        ) : undefined
      }
    >
      {done ? (
        <div className="rounded-lg border border-border px-3.5 py-3 text-[13px] leading-relaxed">
          {t("accountSecurity.mfa.disabledCopy")}
        </div>
      ) : (
        <div className="space-y-2.5">
          <span className="text-[10px] font-bold tracking-[0.12em] text-muted-foreground">
            {t("accountSecurity.mfa.details")}
          </span>
          <div className="mt-1 space-y-2.5">
            {!disabling ? (
              <p className="text-xs leading-relaxed text-muted-foreground">
                {account.mfaEnabled
                  ? t("accountSecurity.mfa.enabledHint")
                  : t("accountSecurity.mfa.disabledHint")}
              </p>
            ) : (
              <>
                <p className="rounded-lg border border-destructive/30 bg-destructive/10 px-3.5 py-3 text-[13px] leading-relaxed">
                  {t("accountSecurity.mfa.disableWarning")}
                </p>
                <ReauthFields
                  reauth={reauth}
                  mfaEnabled={account.mfaEnabled}
                  idPrefix="mfa-disable"
                  passwordError={errors.password}
                  factorError={errors.factor}
                  disabled={pending}
                />
                {errors.form !== undefined ? (
                  <div
                    role="alert"
                    className="rounded-lg border border-destructive/30 bg-destructive/10 px-3.5 py-2.5 text-sm text-destructive"
                  >
                    {errors.form}
                  </div>
                ) : null}
              </>
            )}
          </div>
        </div>
      )}
    </SecuritySheetShell>
  );
}
