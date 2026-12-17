import { isValidEmailAddress, type AccountView } from "@myofficehrm/contracts";
import { Button, Input, StatusPill } from "@myofficehrm/ui";
import { Pencil, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";

import { t } from "../../i18n";
import { authApi } from "../../services/auth";
import { ReauthFields, useReauth } from "./reauth-fields";
import {
  SecurityRow,
  SecuritySheetShell,
  mapSecurityError,
  type SecurityErrorMap,
} from "./security-sheet";

type Mode = "read" | "edit" | "remove";

/**
 * Recovery email sheet — empty state (straight into add), read mode
 * with the Verified/Unverified StatusPill + resend action for an
 * unverified row, replace through the same re-authenticated form, and
 * removal behind its own re-auth step. Every write notifies the
 * PRIMARY address server-side; the row starts unverified and the
 * verification link rides the ordinary emailVerify flow.
 */
export function RecoveryEmailSheet({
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
  const [mode, setMode] = useState<Mode>("read");
  const [sent, setSent] = useState(false);
  const [removed, setRemoved] = useState(false);
  const [resent, setResent] = useState(false);
  const [email, setEmail] = useState("");
  const [pending, setPending] = useState(false);
  const [errors, setErrors] = useState<SecurityErrorMap>({});
  const reauth = useReauth();

  const configured = account.recoveryEmail !== null;

  useEffect(() => {
    if (!open) return;
    // Nothing to inspect when no recovery exists — straight into the
    // add form (the menu sheet's new-item pattern).
    setMode(configured ? "read" : "edit");
    setSent(false);
    setRemoved(false);
    setResent(false);
    setEmail("");
    setErrors({});
    reauth.reset();
  }, [open]);

  const emailTrimmed = email.trim();
  const emailValid = isValidEmailAddress(emailTrimmed);
  const inForm = mode !== "read" && !sent && !removed;
  const dirty = inForm && (email !== "" || reauth.dirty);
  const canSubmit =
    inForm &&
    reauth.complete(account.mfaEnabled) &&
    !pending &&
    (mode === "remove" || emailValid);

  const close = () => {
    if (sent || removed) onChanged();
    onClose();
  };

  const cancel = () => {
    reauth.reset();
    setEmail("");
    setErrors({});
    setMode(configured ? "read" : "edit");
    if (!configured) close();
  };

  const submit = async (): Promise<void> => {
    if (!canSubmit) return;
    setPending(true);
    setErrors({});
    try {
      if (mode === "remove") {
        await authApi.removeRecoveryEmail(reauth.payload());
        setRemoved(true);
      } else {
        await authApi.setRecoveryEmail({
          email: emailTrimmed,
          ...reauth.payload(),
        });
        setSent(true);
      }
    } catch (error) {
      setErrors(mapSecurityError(error));
    } finally {
      setPending(false);
    }
  };

  const resend = async (): Promise<void> => {
    setPending(true);
    setErrors({});
    try {
      await authApi.requestEmailVerify();
      setResent(true);
    } catch (error) {
      setErrors(mapSecurityError(error));
    } finally {
      setPending(false);
    }
  };

  const summaryEmail =
    account.recoveryEmail ?? t("accountSecurity.recovery.none");

  return (
    <SecuritySheetShell
      open={open}
      dirty={dirty}
      onClose={close}
      title={t("accountSecurity.recovery.sheetTitle")}
      summary={
        <>
          <h2 className="text-lg font-semibold tracking-tight">
            {summaryEmail}
          </h2>
          <p className="mt-0.5 text-sm text-muted-foreground">
            {t("accountSecurity.recovery.summary")}
          </p>
          {configured ? (
            <span className="mt-2.5">
              <StatusPill
                status={
                  account.recoveryEmailVerified
                    ? t("accountSecurity.verified")
                    : t("accountSecurity.unverified")
                }
                tone={account.recoveryEmailVerified ? "success" : "warning"}
              />
            </span>
          ) : null}
          {mode === "read" && !removed ? (
            <div className="mt-4 flex gap-2">
              <Button
                variant="secondary"
                className="h-9"
                onClick={() => setMode("edit")}
              >
                <Pencil size={15} aria-hidden="true" />
                {t("accountSecurity.recovery.edit")}
              </Button>
              <Button
                variant="secondary"
                className="h-9"
                onClick={() => setMode("remove")}
              >
                <Trash2 size={15} aria-hidden="true" />
                {t("accountSecurity.recovery.remove")}
              </Button>
            </div>
          ) : null}
        </>
      }
      footer={
        sent || removed ? (
          <Button
            className="bg-accent-70 font-bold hover:bg-accent-90"
            onClick={close}
          >
            {t("accountSecurity.done")}
          </Button>
        ) : inForm ? (
          <>
            <Button variant="ghost" onClick={cancel}>
              {t("accountSecurity.cancel")}
            </Button>
            <Button
              className={
                mode === "remove"
                  ? "bg-destructive font-bold hover:bg-destructive/90"
                  : "bg-accent-70 font-bold hover:bg-accent-90"
              }
              disabled={!canSubmit}
              aria-busy={pending}
              onClick={() => void submit()}
            >
              {pending
                ? t("accountSecurity.sending")
                : mode === "remove"
                  ? t("accountSecurity.recovery.confirmRemove")
                  : t("accountSecurity.recovery.submit")}
            </Button>
          </>
        ) : undefined
      }
    >
      {sent ? (
        <div className="space-y-2.5">
          <div className="rounded-lg border border-border px-3.5 py-3 text-[13px] leading-relaxed">
            {account.recoveryEmailVerified
              ? t("accountSecurity.recovery.sentVerifyStaged", {
                  email: emailTrimmed,
                })
              : t("accountSecurity.recovery.sentVerify", {
                  email: emailTrimmed,
                })}
          </div>
          <div className="rounded-lg border border-border px-3.5 py-3 text-[13px] leading-relaxed text-muted-foreground">
            {t("accountSecurity.recovery.sentNotice", {
              email: account.email,
            })}
          </div>
        </div>
      ) : removed ? (
        <div className="rounded-lg border border-border px-3.5 py-3 text-[13px] leading-relaxed">
          {t("accountSecurity.recovery.removedCopy", {
            email: account.email,
          })}
        </div>
      ) : (
        <div className="space-y-2.5">
          <span className="text-[10px] font-bold tracking-[0.12em] text-muted-foreground">
            {t("accountSecurity.recovery.details")}
          </span>
          <div className="mt-1 space-y-2.5">
            {mode === "read" && configured ? (
              <>
                <SecurityRow
                  label={t("accountSecurity.recovery.current")}
                  display={account.recoveryEmail}
                  editing={false}
                  control={<span />}
                />
                <p className="text-xs leading-relaxed text-muted-foreground">
                  {t("accountSecurity.recovery.purpose")}
                </p>
                {account.pendingRecoveryEmail !== null ? (
                  <div className="rounded-lg border border-border px-3.5 py-3">
                    <p className="text-[13px] leading-relaxed">
                      {t("accountSecurity.recovery.pendingHint", {
                        email: account.pendingRecoveryEmail,
                      })}
                    </p>
                    <Button
                      variant="secondary"
                      className="mt-2.5 h-8"
                      disabled={pending || resent}
                      onClick={() => void resend()}
                    >
                      {resent
                        ? t("accountSecurity.recovery.resent")
                        : t("accountSecurity.recovery.resend")}
                    </Button>
                  </div>
                ) : null}
                {!account.recoveryEmailVerified ? (
                  <div className="rounded-lg border border-border px-3.5 py-3">
                    <p className="text-[13px] leading-relaxed">
                      {t("accountSecurity.recovery.unverifiedHint")}
                    </p>
                    <Button
                      variant="secondary"
                      className="mt-2.5 h-8"
                      disabled={pending || resent}
                      onClick={() => void resend()}
                    >
                      {resent
                        ? t("accountSecurity.recovery.resent")
                        : t("accountSecurity.recovery.resend")}
                    </Button>
                  </div>
                ) : null}
                {errors.form !== undefined ? (
                  <div
                    role="alert"
                    className="rounded-lg border border-destructive/30 bg-destructive/10 px-3.5 py-2.5 text-sm text-destructive"
                  >
                    {errors.form}
                  </div>
                ) : null}
              </>
            ) : null}
            {mode === "edit" ? (
              <>
                {configured ? (
                  <SecurityRow
                    label={t("accountSecurity.recovery.current")}
                    display={account.recoveryEmail}
                    editing={false}
                    control={<span />}
                  />
                ) : null}
                <SecurityRow
                  label={t("accountSecurity.recovery.new")}
                  display=""
                  editing
                  required
                  control={
                    <Input
                      id="recovery-email-new"
                      type="email"
                      autoComplete="off"
                      value={email}
                      disabled={pending}
                      onChange={(event) => setEmail(event.target.value)}
                      className="h-8 w-56 text-[13px]"
                      aria-invalid={errors.email !== undefined}
                    />
                  }
                />
                {email !== "" && !emailValid ? (
                  <p
                    role="alert"
                    className="text-xs font-medium text-destructive"
                  >
                    {t("accountSecurity.errors.emailInvalid")}
                  </p>
                ) : null}
                {errors.email !== undefined ? (
                  <p
                    role="alert"
                    className="text-xs font-medium text-destructive"
                  >
                    {errors.email}
                  </p>
                ) : null}
                <p className="text-xs leading-relaxed text-muted-foreground">
                  {t("accountSecurity.recovery.reauthHint")}
                </p>
              </>
            ) : null}
            {mode === "remove" ? (
              <p className="rounded-lg border border-destructive/30 bg-destructive/10 px-3.5 py-3 text-[13px] leading-relaxed">
                {t("accountSecurity.recovery.removeWarning", {
                  email: account.recoveryEmail ?? "",
                })}
              </p>
            ) : null}
            {inForm ? (
              <>
                <ReauthFields
                  reauth={reauth}
                  mfaEnabled={account.mfaEnabled}
                  idPrefix="recovery-email"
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
            ) : null}
          </div>
        </div>
      )}
    </SecuritySheetShell>
  );
}
