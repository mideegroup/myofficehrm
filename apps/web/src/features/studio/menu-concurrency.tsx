import type { RowversionedView } from "@myofficehrm/contracts";
import { useRef, useState, useSyncExternalStore } from "react";
import type { ReactNode } from "react";

import {
  ConflictModal,
  defaultFormat,
} from "../../components/app/conflict-modal";
import { StaleActionDialog } from "../../components/app/stale-action-dialog";
import {
  createConcurrentRecord,
  type ConcurrentRecordController,
  type ConcurrentRecordOptions,
  type ConcurrentRecordState,
} from "../../hooks/concurrent-record";
import { formatInstant, t } from "../../i18n";
import { valuesEqual } from "../../lib/merge-draft";
import {
  ConcurrentModificationApiError,
  isConcurrentModificationApiError,
} from "../../services/api";
import type {
  MenuItemInput,
  MenuVersionSummary,
  StudioMenuDefinition,
} from "../../types/studio";
import {
  detailItemsToInput,
  displayStatus,
  itemsToTree,
  treeToItems,
} from "./menu-write-path";

/**
 * `02` §10.1 adoption for the Menu Builder — the menus surface is the
 * contract's first consumer. Its direct writes do not map onto ONE
 * load/save pair: the grid runs a verb per canonical row, and the
 * hierarchy panel edits whichever row (workspace or draft canonical) is
 * loaded. Each surface therefore drives the bare controller over the
 * record shape it actually edits, re-projecting the endpoint's read DTO
 * (and a 409's `current`) through {@link viewWrite}, and renders the
 * shared `ConflictModal` with its own resolution callbacks.
 *
 * Publish and discard are decisions about the content the user saw, so
 * they run through the controller's `act`: never merged, never retried,
 * and {@link MenuStaleActionDialog} asks for a fresh look.
 */

/** The controller bound to React — the surface owns the modal callbacks
 *  (sync a working tree, close a dialog) that `useConcurrentRecord`
 *  would otherwise hide. `load`/`save` may be fresh closures. */
export function useConcurrentController<T extends RowversionedView>(
  options: ConcurrentRecordOptions<T>,
): {
  controller: ConcurrentRecordController<T>;
  state: ConcurrentRecordState<T>;
} {
  const optionsRef = useRef(options);
  optionsRef.current = options;
  const [controller] = useState(() =>
    createConcurrentRecord<T>({
      load: () => optionsRef.current.load(),
      save: (draft, expectedRowversion) =>
        optionsRef.current.save(draft, expectedRowversion),
    }),
  );
  const state = useSyncExternalStore(
    controller.subscribe,
    controller.getState,
    controller.getState,
  );
  return { controller, state };
}

/** Projects a write's read-DTO result — and a 409's `current`, which is
 *  that same DTO — into the controller's record shape, so the merge
 *  compares like with like. A BARE conflict (no `current` — the caller
 *  lost read authorization, `02` §10.1 v0.14) has no DTO to project:
 *  the original error rethrows untouched so the controller's fallback
 *  surfaces the server's conflict message instead of a TypeError from
 *  reading the missing record. */
export async function viewWrite<Dto, T>(
  write: Promise<Dto>,
  view: (dto: Dto) => T,
): Promise<T> {
  try {
    return view(await write);
  } catch (error) {
    if (!isConcurrentModificationApiError(error) || error.current === undefined)
      throw error;
    throw new ConcurrentModificationApiError({
      code: error.code,
      message: error.message,
      status: error.status,
      requestId: error.requestId,
      details: error.details,
      current: view(error.current as Dto),
    });
  }
}

/** The hierarchy panel's record: the addressed row's token + its items in
 *  the PATCH input shape, normalized exactly as the working tree
 *  serializes them (so an untouched tree compares equal). */
export interface MenuContentRecord extends RowversionedView {
  id: string;
  items: MenuItemInput[];
}

export function normalizedItems(detail: StudioMenuDefinition): MenuItemInput[] {
  return treeToItems(itemsToTree(detailItemsToInput(detail.items)));
}

export function menuContentRecord(
  detail: StudioMenuDefinition,
): MenuContentRecord {
  return {
    id: detail.id,
    rowversion: detail.rowversion,
    updatedBy: detail.updatedBy ?? null,
    items: normalizedItems(detail),
  };
}

/** The grid verbs' record: the canonical row's identity + lifecycle
 *  fields — what rename/unpublish/visibility flips write. */
export interface MenuIdentityRecord extends RowversionedView {
  id: string;
  name: string;
  status: string;
  deletedAt: string | null;
  purgedAt: string | null;
}

export function menuIdentityRecord(
  row: MenuVersionSummary | StudioMenuDefinition,
): MenuIdentityRecord {
  return {
    id: row.id,
    rowversion: row.rowversion,
    updatedBy: row.updatedBy ?? null,
    name: row.name,
    status: String(row.status ?? ""),
    deletedAt: row.deletedAt,
    purgedAt: row.purgedAt ?? null,
  };
}

/** Conflict-modal field labels — the menu builder's own vocabulary. */
export function menuFieldLabel(field: string): string {
  switch (field) {
    case "name":
      return t("studio.menuBuilder.menuNameLabel");
    case "items":
      return t("studio.menuBuilder.fieldItems");
    case "status":
      return t("studio.menuBuilder.colStatus");
    case "deletedAt":
      return t("studio.menuBuilder.viewArchived");
    case "purgedAt":
      return t("studio.menuBuilder.fieldPurged");
    default:
      return field;
  }
}

const SUMMARY_LABELS = 5;

export function formatMenuValue(field: string, value: unknown): ReactNode {
  if (field === "items" && Array.isArray(value)) {
    const labels = (value as MenuItemInput[]).map((item) => item.label);
    const shown = labels.slice(0, SUMMARY_LABELS).join(", ");
    return t("studio.menuBuilder.itemsSummary", {
      count: labels.length,
      labels: labels.length > SUMMARY_LABELS ? `${shown}, …` : shown,
    });
  }
  if (field === "status" && typeof value === "string")
    return displayStatus({ status: value, deletedAt: null, purgedAt: null });
  if (
    (field === "deletedAt" || field === "purgedAt") &&
    typeof value === "string"
  )
    return formatInstant(value);
  return defaultFormat(value);
}

/** Runs publish or discard against the version the user is looking at.
 *  Resolves with the resulting menu, or `undefined` when the record had
 *  changed first and nothing happened. */
export async function actOnMenu<T extends RowversionedView>(
  controller: ConcurrentRecordController<T>,
  view: (dto: StudioMenuDefinition) => T,
  perform: (expectedRowversion: number) => Promise<StudioMenuDefinition>,
): Promise<StudioMenuDefinition | undefined> {
  let result: StudioMenuDefinition | undefined;
  controller.revertDraft();
  const outcome = await controller.act((expectedRowversion) =>
    viewWrite(
      perform(expectedRowversion).then((dto) => (result = dto)),
      view,
    ),
  );
  if (outcome.status === "error") throw outcome.error;
  return result;
}

const RECORD_FACTS: readonly string[] = ["id", "rowversion", "updatedBy"];

export function MenuStaleActionDialog<T extends RowversionedView>({
  controller,
  state: { staleAction },
}: {
  controller: ConcurrentRecordController<T>;
  state: ConcurrentRecordState<T>;
}) {
  const changed =
    staleAction === undefined
      ? []
      : (Object.keys(staleAction.current) as (keyof T & string)[]).filter(
          (field) =>
            !RECORD_FACTS.includes(field) &&
            !valuesEqual(
              staleAction.previous[field],
              staleAction.current[field],
            ),
        );
  return (
    <StaleActionDialog<T>
      stale={staleAction}
      changedFields={changed}
      fieldLabel={menuFieldLabel}
      formatValue={formatMenuValue}
      onReview={controller.dismissStaleAction}
    />
  );
}

/** The shared modal over a menu controller; the host supplies the
 *  resolution callbacks (the controller transitions run first). */
export function MenuConflictDialog<T extends RowversionedView>({
  controller,
  state,
  onTakeTheirs,
  onKeepMine,
  onDismiss,
}: {
  controller: ConcurrentRecordController<T>;
  state: ConcurrentRecordState<T>;
  onTakeTheirs: () => void;
  onKeepMine: () => void;
  onDismiss: () => void;
}) {
  return (
    <ConflictModal<T>
      open={state.status === "conflict"}
      conflict={state.conflict}
      fieldLabel={menuFieldLabel}
      formatValue={formatMenuValue}
      onResolveField={controller.resolveField}
      onTakeTheirs={onTakeTheirs}
      onKeepMine={onKeepMine}
      onDismiss={onDismiss}
    />
  );
}
