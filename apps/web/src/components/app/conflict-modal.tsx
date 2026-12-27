import {
  isMoneyDto,
  parseMoney,
  type RowversionedView,
} from "@myofficehrm/contracts";
import { formatCurrency, isLocalDate } from "@myofficehrm/types";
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

import {
  conflictAttribution,
  type ConcurrentRecordConflict,
} from "../../hooks/concurrent-record";
import { useOptionalShell } from "../../hooks/use-shell";
import { formatBizDate, formatInstant, locale, t } from "../../i18n";
import type { ConflictChoice, FieldConflict } from "../../lib/merge-draft";

export interface ConflictModalProps<T extends RowversionedView> {
  open: boolean;
  conflict: ConcurrentRecordConflict<T> | undefined;
  /** Field key → display label; defaults to the key itself. */
  fieldLabel?: ((field: keyof T & string) => string) | undefined;
  /** Field value → display; defaults to {@link formatRecordValue}. */
  formatValue?:
    ((field: keyof T & string, value: unknown) => ReactNode) | undefined;
  onResolveField: (field: keyof T, choice: ConflictChoice) => void;
  onTakeTheirs: () => void;
  onKeepMine: () => void;
  onDismiss: () => void;
  /** The signed-in user — defaults to the shell session's identity; a
   *  writer matching it is the user's own other window. */
  currentUserId?: string | null | undefined;
}

/** The plain-text value rendering — exported so a surface's
 *  `formatValue` falls back to it for fields it does not special-case. */
export function defaultFormat(value: unknown): ReactNode {
  if (value === null || value === undefined || value === "") {
    return t("common.notApplicable");
  }
  if (typeof value === "boolean") return t(value ? "common.yes" : "common.no");
  if (typeof value === "object") return JSON.stringify(value);
  return String(value as string | number | bigint);
}

const INSTANT = /^\d{4}-\d{2}-\d{2}T[\d:.]+(Z|[+-]\d{2}:\d{2})$/;

/** The dialogs' default rendering: money, calendar dates and instants read
 *  as such; everything else falls back to {@link defaultFormat}. */
export function formatRecordValue(value: unknown): ReactNode {
  if (isMoneyDto(value)) return formatCurrency(parseMoney(value), locale);
  if (typeof value === "string") {
    if (isLocalDate(value)) return formatBizDate(value);
    if (INSTANT.test(value) && !Number.isNaN(Date.parse(value)))
      return formatInstant(value);
  }
  return defaultFormat(value);
}

/** The choices the user makes: one per conflicting field, or one for all
 *  the fields of a linked group. */
function choicesOf<T>(
  conflict: ConcurrentRecordConflict<T> | undefined,
): FieldConflict<T>[][] {
  const choices = new Map<unknown, FieldConflict<T>[]>();
  for (const entry of conflict?.conflicts ?? []) {
    const key =
      conflict?.linkedFields?.find((group) => group.includes(entry.field)) ??
      entry.field;
    choices.set(key, [...(choices.get(key) ?? []), entry]);
  }
  return [...choices.values()];
}

/**
 * The host-rendered `02` §10.1 conflict dialog — `useConcurrentRecord`
 * renders it; surfaces never build their own. Names the last writer,
 * reports the clean auto-merge, and lists every both-sides-changed
 * field with a per-field keep-mine/take-theirs choice (default: mine —
 * an edit is never silently dropped); linked fields share one choice.
 * Record-level actions: discard my changes (adopt `current`) or keep mine
 * and save (retries with the fresh rowversion). Esc/overlay closes without
 * saving and keeps the merged draft in the form.
 */
export function ConflictModal<T extends RowversionedView>({
  open,
  conflict,
  fieldLabel = (field) => field,
  formatValue = (_field, value) => formatRecordValue(value),
  onResolveField,
  onTakeTheirs,
  onKeepMine,
  onDismiss,
  currentUserId,
}: ConflictModalProps<T>) {
  const session = useOptionalShell();
  const attribution = conflictAttribution(
    conflict?.current.updatedBy,
    currentUserId ?? session?.me?.user.id,
  );
  const autoApplied = conflict?.autoApplied.length ?? 0;
  const choices = choicesOf(conflict);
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
              {attribution.kind === "self"
                ? t("concurrency.changedBySelf")
                : attribution.kind === "other"
                  ? t("concurrency.changedBy", { name: attribution.name })
                  : t("concurrency.changedByUnknown")}
              {autoApplied > 0 &&
                ` ${t("concurrency.autoApplied", { count: autoApplied })}`}
            </DialogDescription>
          </DialogHeader>
        </div>

        {choices.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            {t("concurrency.noConflicts")}
          </p>
        ) : (
          <div className="grid gap-3">
            <p className="text-sm">
              {t("concurrency.conflictsIntro", { count: choices.length })}
            </p>
            <ul className="grid max-h-80 gap-3 overflow-y-auto">
              {choices.map((entries) => {
                const [entry] = entries as [FieldConflict<T>];
                const field = String(entry.field) as keyof T & string;
                const choice = conflict?.resolutions[entry.field] ?? "mine";
                const id = `conflict-${field}`;
                const label = entries
                  .map(({ field }) => fieldLabel(field as keyof T & string))
                  .join(", ");
                const side = (key: "draft" | "server") =>
                  entries.length === 1 ? (
                    <span className="break-words text-sm">
                      {formatValue(field, entry[key])}
                    </span>
                  ) : (
                    entries.map((linked) => {
                      const name = linked.field as keyof T & string;
                      return (
                        <span key={name} className="break-words text-sm">
                          {fieldLabel(name)}: {formatValue(name, linked[key])}
                        </span>
                      );
                    })
                  );
                return (
                  <li
                    key={field}
                    className="grid gap-2 rounded-lg border border-border p-3"
                  >
                    <span className="text-sm font-medium">{label}</span>
                    <RadioGroup
                      value={choice}
                      onValueChange={(value) =>
                        onResolveField(entry.field, value as ConflictChoice)
                      }
                      aria-label={label}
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
                          {side("draft")}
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
                          {side("server")}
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
