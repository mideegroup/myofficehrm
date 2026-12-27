import type { RecordLock } from "@myofficehrm/contracts";
import {
  Alert,
  Button,
  ConfirmDialog,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@myofficehrm/ui";
import { Lock } from "lucide-react";
import { useState } from "react";

import { useOptionalShell } from "../../hooks/use-shell";
import { formatInstant, t } from "../../i18n";
import { friendlyError } from "../../lib/api-error";
import { recordLocksApi } from "../../services/record-locks";

export const RECORD_UNLOCK_PERMISSION = "record-locks:unlock";

/** What an unlock does to the person who holds the lock — the same words
 *  here and on the Locked Records page. */
export function unlockConsequence(lock: RecordLock): string {
  return t("recordLocks.unlockConsequence", { name: lock.holder.name });
}

/**
 * Shown when the user pressed Edit and someone else holds the lock
 * (config-engine §7.5): who, since when, and — with the permission — a
 * confirmed Unlock. The record stays read-only behind it; there is no
 * banner.
 */
export function RecordLockDialog({
  lock,
  onClose,
  onUnlocked,
}: {
  lock: RecordLock | undefined;
  onClose: () => void;
  /** The lock is gone — the caller carries on with the edit. */
  onUnlocked: () => void;
}) {
  const session = useOptionalShell();
  const [confirming, setConfirming] = useState(false);
  const [unlocking, setUnlocking] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const canUnlock =
    session?.nav.permissions.has(RECORD_UNLOCK_PERMISSION) === true;

  const close = () => {
    setError(null);
    onClose();
  };
  const unlock = async () => {
    if (lock === undefined) return;
    setUnlocking(true);
    setError(null);
    try {
      await recordLocksApi.forceUnlock(lock.id);
      close();
      onUnlocked();
    } catch (failure) {
      setError(failure);
    } finally {
      setUnlocking(false);
    }
  };

  return (
    <>
      <Dialog
        open={lock !== undefined && !confirming}
        onOpenChange={(open) => {
          if (!open) close();
        }}
      >
        <DialogContent className="max-w-sm">
          <div className="flex items-start gap-3.5">
            <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-accent-10 text-accent">
              <Lock size={19} aria-hidden="true" />
            </span>
            <DialogHeader className="pr-4">
              <DialogTitle className="text-base">
                {t("recordLocks.lockedTitle")}
              </DialogTitle>
              <DialogDescription className="text-[13px] leading-relaxed text-muted-foreground">
                {lock === undefined
                  ? null
                  : t("recordLocks.lockedBy", {
                      name: lock.holder.name,
                      time: formatInstant(lock.lockedAt),
                    })}
              </DialogDescription>
            </DialogHeader>
          </div>
          {error === null ? null : (
            <Alert tone="danger" title={friendlyError(error)} />
          )}
          <DialogFooter className="mt-2">
            {canUnlock ? (
              <Button
                variant="secondary"
                disabled={unlocking}
                onClick={() => setConfirming(true)}
              >
                {t("recordLocks.unlock")}
              </Button>
            ) : null}
            <Button onClick={close}>{t("common.close")}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <ConfirmDialog
        open={lock !== undefined && confirming}
        onOpenChange={setConfirming}
        title={t("recordLocks.unlockTitle")}
        description={lock === undefined ? undefined : unlockConsequence(lock)}
        confirmLabel={t("recordLocks.unlock")}
        cancelLabel={t("common.cancel")}
        onConfirm={() => void unlock()}
      />
    </>
  );
}
