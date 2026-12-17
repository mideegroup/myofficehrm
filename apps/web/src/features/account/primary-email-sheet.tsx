import { isValidEmailAddress, type AccountView } from "@myofficehrm/contracts";
import { Button, Input, StatusPill } from "@myofficehrm/ui";
import { Pencil } from "lucide-react";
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

/**
 * Primary (sign-in) email sheet — read-by-default with the verified
 * StatusPill; Edit flips into the re-authenticated change form
 * (new address + password + fresh factor when enrolled). A successful
 * request explains the two emails the api sent: the verification link
 * to the NEW address and the informational security notice to the OLD
 * one (no reversal link exists — the notice advises contacting an
 * administrator); the surface row then shows the pending state until
 * confirm.
 */
export function PrimaryEmailSheet({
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
  const [editing, setEditing] = useState(false);
  const [sent, setSent] = useState(false);
  const [newEmail, setNewEmail] = useState("");
  const [pending, setPending] = useState(false);
  const [errors, setErrors] = useState<SecurityErrorMap>({});
  const reauth = useReauth();

  useEffect(() => {
    if (!open) return;
    setEditing(false);
    setSent(false);
    setNewEmail("");
    setErrors({});
    reauth.reset();
  }, [open]);

  const emailTrimmed = newEmail.trim();
  const emailValid = isValidEmailAddress(emailTrimmed);
  const dirty = !sent && editing && (newEmail !== "" || reauth.dirty);
  const canSubmit =
    editing && emailValid && reauth.complete(account.mfaEnabled) && !pending;

  const submit = async (): Promise<void> => {
    if (!canSubmit) return;
    setPending(true);
    setErrors({});
    try {
      await authApi.requestEmailChange({
        newEmail: emailTrimmed,
        ...reauth.payload(),
      });
      setSent(true);
    } catch (error) {
      setErrors(mapSecurityError(error));
    } finally {
      setPending(false);
    }
  };

  const close = () => {
    if (sent) onChanged();
    onClose();
  };

  const cancel = () => {
    reauth.reset();
    setNewEmail("");
    setErrors({});
    setEditing(false);
  };

  return (
    <SecuritySheetShell
      open={open}
      dirty={dirty}
      onClose={close}
      title={t("accountSecurity.primaryEmail.sheetTitle")}
      summary={
        <>
          <h2 className="text-lg font-semibold tracking-tight">
            {account.email}
          </h2>
          <p className="mt-0.5 text-sm text-muted-foreground">
            {t("accountSecurity.primaryEmail.summary")}
          </p>
          <span className="mt-2.5 flex gap-2">
            <StatusPill
              status={
                account.emailVerified
                  ? t("accountSecurity.verified")
                  : t("accountSecurity.unverified")
              }
              tone={account.emailVerified ? "success" : "warning"}
            />
            {account.pendingPrimaryEmail !== null ? (
              <StatusPill
                status={t("accountSecurity.pendingChange")}
                tone="info"
              />
            ) : null}
          </span>
          {!editing && !sent ? (
            <div className="mt-4 flex gap-2">
              <Button
                variant="secondary"
                className="h-9"
                onClick={() => setEditing(true)}
              >
                <Pencil size={15} aria-hidden="true" />
                {t("accountSecurity.primaryEmail.edit")}
              </Button>
            </div>
          ) : null}
        </>
      }
      footer={
        sent ? (
          <Button
            className="bg-accent-70 font-bold hover:bg-accent-90"
            onClick={close}
          >
            {t("accountSecurity.done")}
          </Button>
        ) : editing ? (
          <>
            <Button variant="ghost" onClick={cancel}>
              {t("accountSecurity.cancel")}
            </Button>
            <Button
              className="bg-accent-70 font-bold hover:bg-accent-90"
              disabled={!canSubmit}
              aria-busy={pending}
              onClick={() => void submit()}
            >
              {pending
                ? t("accountSecurity.sending")
                : t("accountSecurity.primaryEmail.submit")}
            </Button>
          </>
        ) : undefined
      }
    >
      {sent ? (
        <div className="space-y-2.5">
          <div className="rounded-lg border border-border px-3.5 py-3 text-[13px] leading-relaxed">
            {t("accountSecurity.primaryEmail.sentVerify", {
              email: emailTrimmed,
            })}
          </div>
          <div className="rounded-lg border border-border px-3.5 py-3 text-[13px] leading-relaxed text-muted-foreground">
            {t("accountSecurity.primaryEmail.sentRevoke", {
              email: account.email,
            })}
          </div>
        </div>
      ) : (
        <div className="space-y-2.5">
          <span className="text-[10px] font-bold tracking-[0.12em] text-muted-foreground">
            {t("accountSecurity.primaryEmail.details")}
          </span>
          <div className="mt-1 space-y-2.5">
            <SecurityRow
              label={t("accountSecurity.primaryEmail.current")}
              display={account.email}
              editing={false}
              control={<span />}
            />
            {account.pendingPrimaryEmail !== null ? (
              <>
                <SecurityRow
                  label={t("accountSecurity.primaryEmail.pending")}
                  display={account.pendingPrimaryEmail}
                  editing={false}
                  control={<span />}
                />
                {!editing ? (
                  <p className="text-xs leading-relaxed text-muted-foreground">
                    {t("accountSecurity.primaryEmail.pendingHint")}
                  </p>
                ) : null}
              </>
            ) : null}
            {editing ? (
              <>
                <SecurityRow
                  label={t("accountSecurity.primaryEmail.new")}
                  display=""
                  editing
                  required
                  control={
                    <Input
                      id="primary-email-new"
                      type="email"
                      autoComplete="email"
                      value={newEmail}
                      disabled={pending}
                      onChange={(event) => setNewEmail(event.target.value)}
                      className="h-8 w-56 text-[13px]"
                      aria-invalid={errors.email !== undefined}
                    />
                  }
                />
                {newEmail !== "" && !emailValid ? (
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
                  {t("accountSecurity.primaryEmail.reauthHint")}
                </p>
                <ReauthFields
                  reauth={reauth}
                  mfaEnabled={account.mfaEnabled}
                  idPrefix="primary-email"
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
