import { Button, Input, StatusPill } from "@myofficehrm/ui";
import { Pencil } from "lucide-react";
import { useEffect, useState } from "react";

import { t } from "../../i18n";
import { authApi } from "../../services/auth";
import {
  SecurityRow,
  SecuritySheetShell,
  mapSecurityError,
  type SecurityErrorMap,
} from "./security-sheet";

/**
 * Change-password sheet (PR-D) — read row masks the credential; Edit
 * flips into current + new + confirm. The api revokes EVERY platform
 * session (tenant sessions die with them) and issues a fresh one, so
 * the success copy says exactly that; `authApi.changePassword` has
 * already moved this tab onto the fresh pair.
 */
export function ChangePasswordSheet({
  open,
  onClose,
  onChanged,
}: {
  open: boolean;
  onClose: () => void;
  /** Fires once after a successful change — the page re-enters the
   *  tenant on the fresh platform session. */
  onChanged: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [done, setDone] = useState(false);
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [pending, setPending] = useState(false);
  const [errors, setErrors] = useState<SecurityErrorMap>({});
  const [confirmError, setConfirmError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setEditing(false);
    setDone(false);
    setCurrent("");
    setNext("");
    setConfirm("");
    setErrors({});
    setConfirmError(null);
  }, [open]);

  const dirty =
    !done && editing && (current !== "" || next !== "" || confirm !== "");
  const mismatch = confirm !== "" && next !== confirm;
  const canSubmit =
    editing &&
    current !== "" &&
    next !== "" &&
    confirm !== "" &&
    !mismatch &&
    !pending;

  const submit = async (): Promise<void> => {
    if (!canSubmit) return;
    if (next !== confirm) {
      setConfirmError(t("accountSecurity.password.mismatch"));
      return;
    }
    setPending(true);
    setErrors({});
    setConfirmError(null);
    try {
      await authApi.changePassword({
        currentPassword: current,
        newPassword: next,
      });
      setDone(true);
      onChanged();
    } catch (error) {
      setErrors(mapSecurityError(error));
    } finally {
      setPending(false);
    }
  };

  const cancel = () => {
    setCurrent("");
    setNext("");
    setConfirm("");
    setErrors({});
    setConfirmError(null);
    setEditing(false);
  };

  return (
    <SecuritySheetShell
      open={open}
      dirty={dirty}
      onClose={onClose}
      title={t("accountSecurity.password.sheetTitle")}
      summary={
        <>
          <h2 className="text-lg font-semibold tracking-tight">
            {"••••••••••"}
          </h2>
          <p className="mt-0.5 text-sm text-muted-foreground">
            {t("accountSecurity.password.summary")}
          </p>
          <span className="mt-2.5">
            <StatusPill
              status={t("accountSecurity.password.set")}
              tone="success"
            />
          </span>
          {!editing && !done ? (
            <div className="mt-4 flex gap-2">
              <Button
                variant="secondary"
                className="h-9"
                onClick={() => setEditing(true)}
              >
                <Pencil size={15} aria-hidden="true" />
                {t("accountSecurity.password.edit")}
              </Button>
            </div>
          ) : null}
        </>
      }
      footer={
        done ? (
          <Button
            className="bg-accent-70 font-bold hover:bg-accent-90"
            onClick={onClose}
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
                : t("accountSecurity.password.submit")}
            </Button>
          </>
        ) : undefined
      }
    >
      {done ? (
        <div className="rounded-lg border border-border px-3.5 py-3 text-[13px] leading-relaxed">
          {t("accountSecurity.password.doneCopy")}
        </div>
      ) : (
        <div className="space-y-2.5">
          <span className="text-[10px] font-bold tracking-[0.12em] text-muted-foreground">
            {t("accountSecurity.password.details")}
          </span>
          <div className="mt-1 space-y-2.5">
            {!editing ? (
              <>
                <SecurityRow
                  label={t("accountSecurity.password.current")}
                  display={"••••••••••"}
                  editing={false}
                  control={<span />}
                />
                <p className="text-xs leading-relaxed text-muted-foreground">
                  {t("accountSecurity.password.revokeHint")}
                </p>
              </>
            ) : (
              <>
                <SecurityRow
                  label={t("accountSecurity.password.current")}
                  display=""
                  editing
                  required
                  control={
                    <Input
                      id="password-current"
                      type="password"
                      autoComplete="current-password"
                      value={current}
                      disabled={pending}
                      onChange={(event) => setCurrent(event.target.value)}
                      className="h-8 w-56 text-[13px]"
                      aria-invalid={errors.password !== undefined}
                    />
                  }
                />
                {errors.password !== undefined ? (
                  <p
                    role="alert"
                    className="text-xs font-medium text-destructive"
                  >
                    {errors.password}
                  </p>
                ) : null}
                <SecurityRow
                  label={t("accountSecurity.password.new")}
                  display=""
                  editing
                  required
                  control={
                    <Input
                      id="password-new"
                      type="password"
                      autoComplete="new-password"
                      value={next}
                      disabled={pending}
                      onChange={(event) => setNext(event.target.value)}
                      className="h-8 w-56 text-[13px]"
                      aria-invalid={errors.newPassword !== undefined}
                    />
                  }
                />
                {errors.newPassword !== undefined ? (
                  <p
                    role="alert"
                    className="text-xs font-medium text-destructive"
                  >
                    {errors.newPassword}
                  </p>
                ) : null}
                <SecurityRow
                  label={t("accountSecurity.password.confirm")}
                  display=""
                  editing
                  required
                  control={
                    <Input
                      id="password-confirm"
                      type="password"
                      autoComplete="new-password"
                      value={confirm}
                      disabled={pending}
                      onChange={(event) => setConfirm(event.target.value)}
                      className="h-8 w-56 text-[13px]"
                      aria-invalid={mismatch || confirmError !== null}
                    />
                  }
                />
                {mismatch || confirmError !== null ? (
                  <p
                    role="alert"
                    className="text-xs font-medium text-destructive"
                  >
                    {t("accountSecurity.password.mismatch")}
                  </p>
                ) : null}
                <p className="text-xs leading-relaxed text-muted-foreground">
                  {t("accountSecurity.password.revokeHint")}
                </p>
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
