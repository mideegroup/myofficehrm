import type { LookupDataLifecycleState } from "@myofficehrm/contracts";
import { StatusPill, UnsavedChangesDialog } from "@myofficehrm/ui";
import { useState } from "react";

import { t } from "../../../i18n";
import { ApiError } from "../../../services/api";

/** Product-area suggestions only. `module` stays unrestricted plain
 *  classification text — these values never become an ownership or
 *  availability registry. */
export const MODULE_SUGGESTIONS = [
  "hr",
  "time-leave",
  "payroll",
  "reports",
  "administration",
] as const;

export function moduleLabel(module: string | null): string {
  if (module === null) return t("lookupData.unclassified");
  const key = `lookupData.modules.${module}`;
  const label = t(key);
  return label === key ? module : label;
}

export function stateLabel(state: LookupDataLifecycleState): string {
  return t(`lookupData.state.${state}`);
}

export function StateBadge({ state }: { state: LookupDataLifecycleState }) {
  /* `Badge`'s status-colour text variants are intentionally not the status
   *  primitive: StatusPill keeps the hue in the dot and the label AA-legible
   *  on the tint (DESIGN.md — enumerated statuses use StatusPill). */
  return (
    <StatusPill
      status={stateLabel(state)}
      tone={state === "active" ? "success" : "neutral"}
    />
  );
}

export interface DuplicateValueHolder {
  id: string;
  state: LookupDataLifecycleState;
  label: string;
  rowversion: number;
}

/** The duplicate-label conflict's optional read-authorized holder ref. */
export function duplicateValueHolder(
  error: unknown,
): DuplicateValueHolder | undefined {
  if (
    !(error instanceof ApiError) ||
    !error.is("LOOKUP_DATA_VALUE_LABEL_IN_USE")
  ) {
    return undefined;
  }
  const details = error.details as
    { existingValue?: Partial<DuplicateValueHolder> | undefined } | undefined;
  const holder = details?.existingValue;
  if (
    holder === undefined ||
    typeof holder.id !== "string" ||
    typeof holder.label !== "string" ||
    typeof holder.rowversion !== "number" ||
    (holder.state !== "active" &&
      holder.state !== "inactive" &&
      holder.state !== "archived")
  ) {
    return undefined;
  }
  return {
    id: holder.id,
    state: holder.state,
    label: holder.label,
    rowversion: holder.rowversion,
  };
}

/** Sheet-close interception for the feature's lightweight editors. This is
 *  deliberately local to close actions; navigation away from the page is
 *  separately reported through `useUnsavedChangesGuard` (spec `18` §8 —
 *  close ≠ leave). */
export function useDirtySheetClose(
  dirty: boolean,
  onClose: () => void,
  busy = false,
) {
  const [pendingLeave, setPendingLeave] = useState<(() => void) | null>(null);
  const requestClose = () => {
    if (busy) return;
    if (dirty) setPendingLeave(() => onClose);
    else onClose();
  };
  const dialog = (
    <UnsavedChangesDialog
      open={pendingLeave !== null}
      onDiscard={() => {
        const leave = pendingLeave;
        setPendingLeave(null);
        leave?.();
      }}
      onCancel={() => setPendingLeave(null)}
    />
  );
  return { requestClose, dialog };
}
