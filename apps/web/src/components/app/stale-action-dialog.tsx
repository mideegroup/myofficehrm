import type { RowversionedView } from "@myofficehrm/contracts";
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@myofficehrm/ui";
import type { ReactNode } from "react";

import {
  conflictAttribution,
  type StaleAction,
} from "../../hooks/concurrent-record";
import { useOptionalShell } from "../../hooks/use-shell";
import { t } from "../../i18n";
import { formatRecordValue } from "./conflict-modal";

/**
 * The no-merge counterpart of `ConflictModal` (`02` §10.1): an action such
 * as approve was refused because the record had changed. It names the last
 * writer, lists what is different now, and offers only to review — the
 * user repeats the action from the refreshed record, or not at all.
 */
export function StaleActionDialog<T extends RowversionedView>({
  stale,
  changedFields,
  fieldLabel = (field) => field,
  formatValue = (_field, value) => formatRecordValue(value),
  onReview,
}: {
  stale: StaleAction<T> | undefined;
  /** The fields to list — those that differ and that the surface shows. */
  changedFields: readonly (keyof T & string)[];
  fieldLabel?: ((field: keyof T & string) => string) | undefined;
  formatValue?:
    ((field: keyof T & string, value: unknown) => ReactNode) | undefined;
  onReview: () => void;
}) {
  const session = useOptionalShell();
  const attribution = conflictAttribution(
    stale?.current.updatedBy,
    session?.me?.user.id,
  );
  return (
    <Dialog
      open={stale !== undefined}
      onOpenChange={(next) => {
        if (!next) onReview();
      }}
    >
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle className="text-base">
            {t("concurrency.staleTitle")}
          </DialogTitle>
          <DialogDescription className="text-[13px] leading-relaxed text-muted-foreground">
            {attribution.kind === "self"
              ? t("concurrency.changedBySelf")
              : attribution.kind === "other"
                ? t("concurrency.changedBy", { name: attribution.name })
                : t("concurrency.changedByUnknown")}{" "}
            {t("concurrency.staleIntro")}
          </DialogDescription>
        </DialogHeader>
        {stale === undefined || changedFields.length === 0 ? null : (
          <dl className="grid max-h-80 gap-3 overflow-y-auto">
            {changedFields.map((field) => (
              <div
                key={field}
                className="grid gap-1 rounded-lg border border-border p-3"
              >
                <dt className="text-sm font-medium">{fieldLabel(field)}</dt>
                <dd className="break-words text-sm">
                  {formatValue(field, stale.current[field])}
                </dd>
              </div>
            ))}
          </dl>
        )}
        <DialogFooter className="mt-2">
          <Button onClick={onReview}>{t("concurrency.staleReview")}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
