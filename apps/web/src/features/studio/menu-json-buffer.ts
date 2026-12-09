/** The JSON editor buffer as an atomic state machine: ownership, seed, and
 *  text transition TOGETHER so they can never partially update. The
 *  textarea content is only ever valid for the record it was seeded from —
 *  `applyJsonToTree` installs the buffer wholesale after grammar
 *  validation, so a stale or mis-owned buffer would overwrite the
 *  displayed record's items with another record's content on save.
 *  Extracted as pure transitions so the ownership rules are unit-testable
 *  without rendering the panel. */

export interface JsonBufferState {
  /** The record the buffer belongs to (null = never seeded). */
  readonly ownerId: string | null;
  /** The text the buffer was seeded with — the cleanliness baseline. */
  readonly seed: string;
  /** The current textarea content. */
  readonly text: string;
}

export const EMPTY_JSON_BUFFER: JsonBufferState = {
  ownerId: null,
  seed: "",
  text: "",
};

/** Seeds the buffer for a record — JSON view entry. */
export function seedJsonBuffer(
  recordId: string | null,
  itemsText: string,
): JsonBufferState {
  return { ownerId: recordId, seed: itemsText, text: itemsText };
}

/** Records a user edit — ownership and seed are the edit's identity and
 *  baseline, so they never move with the text. */
export function editJsonBuffer(
  state: JsonBufferState,
  text: string,
): JsonBufferState {
  if (text === state.text) return state;
  return { ...state, text };
}

/** Reconciles the buffer against the displayed record and its latest
 *  items. Returns the SAME object when nothing changes so callers can bail
 *  out cheaply. Rules:
 *
 *  - a buffer belonging to a DIFFERENT record always reseeds — even when
 *    the replacement text is byte-identical to the current buffer
 *    (identical menus), because ownership must follow the displayed
 *    record: leaving the old owner stamped would present edits typed on
 *    one record as the other's when the user switches back. This rule
 *    also covers initialization (an unstamped buffer never matches);
 *  - an EDITED same-record buffer is preserved — including EMPTY text:
 *    seeds are always non-empty serializations, so a blank buffer is
 *    necessarily user-authored (Select All–Delete) and must survive;
 *  - a CLEAN same-record buffer (text byte-identical to seed — including
 *    after the user reverts their edits back to the seed) carries no
 *    user-authored divergence, so it follows the record: it reseeds to
 *    the latest items rather than going silently stale behind saves and
 *    refetches.
 */
export function reconcileJsonBuffer(
  state: JsonBufferState,
  recordId: string | null,
  itemsText: string,
): JsonBufferState {
  if (state.ownerId !== recordId)
    return { ownerId: recordId, seed: itemsText, text: itemsText };
  if (state.text !== state.seed) return state;
  if (itemsText === state.text) return state;
  return { ownerId: recordId, seed: itemsText, text: itemsText };
}
