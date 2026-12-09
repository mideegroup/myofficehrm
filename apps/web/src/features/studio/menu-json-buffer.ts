/** The JSON editor buffer's ownership bookkeeping. The textarea content is
 *  only ever valid for the record it was seeded from: `applyJsonToTree`
 *  installs the buffer wholesale after grammar validation, so a stale
 *  buffer belonging to a different record would overwrite the displayed
 *  record's items with another record's content on save. Extracted as a
 *  pure decision function so the ownership rules are unit-testable without
 *  rendering the panel. */

export interface JsonBufferReseedArgs {
  /** The record the buffer was seeded from (null = never seeded). */
  readonly bufferRecordId: string | null;
  /** The currently displayed record. */
  readonly recordId: string | null;
  /** The current textarea content. */
  readonly bufferText: string;
  /** The text the buffer was last seeded with. */
  readonly seedText: string;
  /** The canonical serialization of the current record's items. */
  readonly itemsText: string;
}

/** Decides whether the JSON editor buffer must reseed when the underlying
 *  record or its items change underneath an open JSON view. Returns the
 *  replacement text, or null to preserve the user's buffer unchanged.
 *
 *  Rules:
 *  - a buffer belonging to a DIFFERENT record always reseeds — even one
 *    the user edited, because those edits describe another record's
 *    content and can never validly apply here;
 *  - an UNMODIFIED buffer reseeds even for the same record — there is no
 *    user-authored content to preserve, so the buffer follows refetches
 *    and save round-trips instead of going silently stale;
 *  - an EDITED buffer survives same-record updates — the user's unapplied
 *    edits are never clobbered by a refetch of the record they belong to.
 */
export function jsonBufferReseed(
  args: JsonBufferReseedArgs,
): { text: string } | null {
  if (args.bufferRecordId !== args.recordId) return { text: args.itemsText };
  if (args.bufferText === "" || args.bufferText === args.seedText)
    return { text: args.itemsText };
  return null;
}
