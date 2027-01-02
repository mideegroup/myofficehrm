import type {
  ExpectedRowversion,
  RowversionActor,
  RowversionedView,
} from "./concurrency.js";

/**
 * Lookup Data wire shapes — spec `02` §10.2 / `03` §8 (D27). The tables
 * and repositories are implementation details; these are the stable
 * administration and runtime-picker shapes shared by api and clients.
 */
export type LookupDataLifecycleState = "active" | "inactive" | "archived";

/** One currently selectable option on the runtime picker surface. */
export interface LookupDataOption {
  id: string;
  label: string;
  position: number;
}

/** `GET /lookup-data/options/:listCode`. */
export interface LookupDataOptionsResult {
  listCode: string;
  listState: LookupDataLifecycleState;
  /** false for inactive/archived lists; unknown lists are a 404, never
   *  this payload. */
  selectable: boolean;
  items: LookupDataOption[];
}

/** `GET /lookup-data/child-options/:parentListCode`. */
export interface LookupDataChildOptionsResult {
  parentListCode: string;
  parentListState: LookupDataLifecycleState;
  /** null when the parent has no configured child list. */
  childListCode: string | null;
  /** null exactly when `childListCode` is null. */
  childListState: LookupDataLifecycleState | null;
  /** true only when BOTH parent and child are active/non-archived. */
  selectable: boolean;
  items: LookupDataOption[];
}

/** Central list administration read DTO. `state` is derived from
 *  `active` + `deletedAt`; it is never a writable column. */
export interface LookupDataList extends RowversionedView {
  id: string;
  code: string;
  name: string;
  description: string | null;
  module: string | null;
  childCode: string | null;
  isBuiltin: boolean;
  active: boolean;
  state: LookupDataLifecycleState;
  createdBy: string | null;
  createdAt: string;
  /** `02` §10.1's conflict/readback projection: null, or the writer's
   *  principal id + current display name. */
  updatedBy: RowversionActor | null;
  updatedAt: string;
  deletedAt: string | null;
}

/** Central value administration read DTO. Active values own dense ranks;
 *  inactive/archived values carry `position:null`. */
export interface LookupDataValue extends RowversionedView {
  id: string;
  listId: string;
  label: string;
  position: number | null;
  isSeeded: boolean;
  active: boolean;
  state: LookupDataLifecycleState;
  createdBy: string | null;
  createdAt: string;
  updatedBy: RowversionActor | null;
  updatedAt: string;
  deletedAt: string | null;
}

export interface LookupDataListPage {
  items: LookupDataList[];
  nextCursor: string | null;
}

/** `GET /lookup-data/modules` — distinct tenant classifications for the
 *  administration filter, independent of the currently filtered list page. */
export interface LookupDataModulesResult {
  items: string[];
}

export interface LookupDataValuePage {
  items: LookupDataValue[];
  nextCursor: string | null;
  /** Rows matching the same list/state/search filters, independent of
   *  cursor/limit. Administration uses `state=active&limit=1` as the
   *  bounded whole-list dense-rank count. */
  total: number;
}

export interface CreateLookupDataListBody {
  code: string;
  name: string;
  description?: string | null | undefined;
  module?: string | null | undefined;
  childCode?: string | null | undefined;
  /** Records are always created active — an explicit `false` is rejected. */
  active?: boolean | undefined;
}

export interface PatchLookupDataListBody extends ExpectedRowversion {
  name?: string | undefined;
  description?: string | null | undefined;
  module?: string | null | undefined;
  childCode?: string | null | undefined;
}

export interface CreateLookupDataValueBody {
  label: string;
  /** Optional dense insertion rank for an active value. When absent the API
   *  appends at `count(active)+1`; when present it must be inside
   *  `1..count(active)+1` and active siblings at/after it shift up one. */
  position?: number | undefined;
  /** Records are always created active — an explicit `false` is rejected. */
  active?: boolean | undefined;
}

export interface PatchLookupDataValueBody extends ExpectedRowversion {
  label?: string | undefined;
  /** Move an active value to dense rank `1..count(active)`; intervening
   *  active siblings shift by one. Position is not writable while the value
   *  is inactive or archived. */
  position?: number | undefined;
}

/** Activate/deactivate/archive/restore bodies carry only the optimistic
 *  concurrency precondition. */
export type LookupDataLifecycleBody = ExpectedRowversion;

/** Stable machine error codes emitted by the Lookup Data surface. */
export const LOOKUP_DATA_ERROR_CODES = {
  NOT_FOUND: "NOT_FOUND",
  LIST_CODE_IN_USE: "LOOKUP_DATA_LIST_CODE_IN_USE",
  VALUE_LABEL_IN_USE: "LOOKUP_DATA_VALUE_LABEL_IN_USE",
  IDEMPOTENCY_CONFLICT: "LOOKUP_DATA_IDEMPOTENCY_CONFLICT",
  CHILD_LIST_INVALID: "LOOKUP_DATA_CHILD_LIST_INVALID",
  INVALID_TRANSITION: "LOOKUP_DATA_INVALID_TRANSITION",
  LIST_NOT_ACTIVE: "LOOKUP_DATA_LIST_NOT_ACTIVE",
} as const;

export type LookupDataErrorCode =
  (typeof LOOKUP_DATA_ERROR_CODES)[keyof typeof LOOKUP_DATA_ERROR_CODES];

/** The holder identified by a duplicate-label conflict. Present only
 *  when the caller is authorized to read the value. */
export interface LookupDataExistingValueRef {
  id: string;
  state: LookupDataLifecycleState;
  label: string;
  rowversion: number;
}

/** `LOOKUP_DATA_VALUE_LABEL_IN_USE` details. The API never activates or
 *  restores the holder implicitly — the UI may offer those explicit
 *  lifecycle actions using this reference. */
export interface LookupDataValueLabelInUseDetails {
  existingValue?: LookupDataExistingValueRef | undefined;
}
