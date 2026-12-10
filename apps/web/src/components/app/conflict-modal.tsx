import type { RowversionedView } from "@myofficehrm/contracts";
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Label,
  RadioGroup,
  RadioGroupItem,
} from "@myofficehrm/ui";
import { GitMerge } from "lucide-react";
import type { ReactNode } from "react";

import type { ConcurrentRecordConflict } from "../../hooks/concurrent-record";
import { t } from "../../i18n";
import type { ConflictChoice } from "../../lib/merge-draft";

export interface ConflictModalProps<T extends RowversionedView> {
  open: boolean;
  conflict: ConcurrentRecordConflict<T> | undefined;
  /** Field key → display label; defaults to the key itself. */
  fieldLabel?: ((field: keyof T & string) => string) | undefined;
  /** Field value → display; defaults to a plain-text rendering. */
  formatValue?:
    ((field: keyof T & string, value: unknown) => ReactNode) | undefined;
  onResolveField: (field: keyof T, choice: ConflictChoice) => void;
  onTakeTheirs: () => void;
  onKeepMine: () => void;
  onDismiss: () => void;
}

function defaultFormat(value: unknown): ReactNode {
  if (value === null || value === undefined || value === "") {
    return t("common.notApplicable");
  }
  if (typeof value === "boolean") return t(value ? "common.yes" : "common.no");
  if (typeof value === "object") return JSON.stringify(value);
  return String(value as string | number | bigint);
}

/**
 * The host-rendered `02` §10.1 conflict dialog — `useConcurrentRecord`
 * renders it; surfaces never build their own. Names the last writer,
 * reports the clean auto-merge, and lists every both-sides-changed
 * field with a per-field keep-mine/take-theirs choice (default: mine —
 * an edit is never silently dropped). Record-level actions: discard my
 * changes (adopt `current`) or keep mine and save (retries with the
 * fresh rowversion). Esc/overlay closes without saving and keeps the
 * merged draft in the form.
 */
export function ConflictModal<T extends RowversionedView>({
  open,
  conflict,
  fieldLabel = (field) => field,
  formatValue = (_field, value) => defaultFormat(value),
  onResolveField,
  onTakeTheirs,
  onKeepMine,
  onDismiss,
}: ConflictModalProps<T>) {
  const writer = conflict?.current.updatedBy?.name;
  const autoApplied = conflict?.autoApplied.length ?? 0;
  const conflicts = conflict?.conflicts ?? [];
  return (
    <Dialog
      open={open && conflict !== undefined}
      onOpenChange={(next) => {
        if (!next) onDismiss();
      }}
    >
      <DialogContent className="max-w-lg">
        <div className="flex items-start gap-3.5">
          <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-accent-10 text-accent">
            <GitMerge size={19} aria-hidden="true" />
          </span>
          <DialogHeader>
            <DialogTitle className="text-base">
              {t("concurrency.title")}
            </DialogTitle>
            <DialogDescription className="text-[13px] leading-relaxed text-muted-foreground">
              {writer === undefined
                ? t("concurrency.changedByUnknown")
                : t("concurrency.changedBy", { name: writer })}
              {autoApplied > 0 &&
                ` ${t("concurrency.autoApplied", { count: autoApplied })}`}
            </DialogDescription>
          </DialogHeader>
        </div>

        {conflicts.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            {t("concurrency.noConflicts")}
          </p>
        ) : (
          <div className="grid gap-3">
            <p className="text-sm">
              {t("concurrency.conflictsIntro", { count: conflicts.length })}
            </p>
            <ul className="grid max-h-80 gap-3 overflow-y-auto">
              {conflicts.map((entry) => {
                const field = String(entry.field) as keyof T & string;
                const choice = conflict?.resolutions[entry.field] ?? "mine";
                const id = `conflict-${field}`;
                return (
                  <li
                    key={field}
                    className="grid gap-2 rounded-lg border border-border p-3"
                  >
                    <span className="text-sm font-medium">
                      {fieldLabel(field)}
                    </span>
                    <RadioGroup
                      value={choice}
                      onValueChange={(value) =>
                        onResolveField(entry.field, value as ConflictChoice)
                      }
                      aria-label={fieldLabel(field)}
                    >
                      <div className="flex items-start gap-2">
                        <RadioGroupItem value="mine" id={`${id}-mine`} />
                        <Label
                          htmlFor={`${id}-mine`}
                          className="grid gap-0.5 font-normal"
                        >
                          <span className="text-xs text-muted-foreground">
                            {t("concurrency.mine")}
                          </span>
                          <span className="break-words text-sm">
                            {formatValue(field, entry.draft)}
                          </span>
                        </Label>
                      </div>
                      <div className="flex items-start gap-2">
                        <RadioGroupItem value="theirs" id={`${id}-theirs`} />
                        <Label
                          htmlFor={`${id}-theirs`}
                          className="grid gap-0.5 font-normal"
                        >
                          <span className="text-xs text-muted-foreground">
                            {t("concurrency.theirs")}
                          </span>
                          <span className="break-words text-sm">
                            {formatValue(field, entry.server)}
                          </span>
                        </Label>
                      </div>
                    </RadioGroup>
                  </li>
                );
              })}
            </ul>
          </div>
        )}

        <DialogFooter className="mt-2">
          <Button variant="secondary" onClick={onTakeTheirs}>
            {t("concurrency.takeTheirs")}
          </Button>
          <Button onClick={onKeepMine}>{t("concurrency.keepMine")}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
