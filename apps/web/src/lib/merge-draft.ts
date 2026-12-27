/**
 * `02` §10.1's client merge — the three-way, per-field merge a 409
 * conflict runs over baseline (what the form loaded), draft (what the
 * user has now) and fresh (the 409 body's `current`):
 *
 * | draft vs baseline | fresh vs baseline | result                      |
 * | ----------------- | ----------------- | --------------------------- |
 * | untouched         | any               | take fresh                  |
 * | dirty             | unmoved           | auto-apply draft            |
 * | dirty             | moved, = draft    | take fresh (both agree)     |
 * | dirty             | moved, ≠ draft    | conflict (merged = draft)   |
 *
 * Granularity is the top-level field: a nested value (a Money DTO, an
 * id list) compares structurally as one unit. A true conflict keeps the
 * draft's value in `merged` provisionally — an edit is never dropped
 * until the user picks take-theirs for that field.
 *
 * LINKED fields only make sense together (an amount and its currency), so
 * a declared group merges as one unit: when one side alone changed it,
 * that side's whole group lands; when both did — even in different
 * fields — every field of the group is a conflict and one choice settles
 * them all.
 */

/** Groups of fields that resolve together. A field belongs to at most one. */
export type LinkedFields<T> = readonly (readonly (keyof T)[])[];

export type FieldConflict<T> = {
  [K in keyof T]-?: { field: K; baseline: T[K]; server: T[K]; draft: T[K] };
}[keyof T];

export interface MergeDraftResult<T> {
  merged: T;
  /** Dirty fields the server left alone — landed from the draft. */
  autoApplied: (keyof T)[];
  /** Fields both sides changed to different values. */
  conflicts: FieldConflict<T>[];
}

export type ConflictChoice = "mine" | "theirs";

export type ConflictResolutions<T> = Partial<Record<keyof T, ConflictChoice>>;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null) return false;
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/** Structural equality over JSON-shaped values (+ `Date` by instant). */
export function valuesEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (a instanceof Date && b instanceof Date) {
    return a.getTime() === b.getTime();
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((v, i) => valuesEqual(v, b[i]));
  }
  if (isPlainObject(a) && isPlainObject(b)) {
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    for (const key of keys) {
      if (!valuesEqual(a[key], b[key])) return false;
    }
    return true;
  }
  return false;
}

export function mergeDraft<T extends object>(
  baseline: T,
  draft: T,
  fresh: T,
  linked: LinkedFields<T> = [],
): MergeDraftResult<T> {
  const merged = { ...fresh };
  const autoApplied: (keyof T)[] = [];
  const conflicts: FieldConflict<T>[] = [];
  const keys = new Set([
    ...Object.keys(baseline),
    ...Object.keys(draft),
    ...Object.keys(fresh),
  ]) as Set<keyof T>;

  const grouped = new Set<keyof T>();
  for (const group of linked) {
    const moved = (side: T) =>
      group.some((field) => !valuesEqual(side[field], baseline[field]));
    const agreed = group.every((field) =>
      valuesEqual(draft[field], fresh[field]),
    );
    const mine = moved(draft) && !agreed;
    const theirs = moved(fresh);
    for (const field of group) {
      if (grouped.has(field)) {
        throw new Error(`'${String(field)}' is in more than one linked group`);
      }
      grouped.add(field);
      keys.delete(field);
      if (!mine) continue;
      merged[field] = draft[field];
      if (theirs) {
        conflicts.push({
          field,
          baseline: baseline[field],
          server: fresh[field],
          draft: draft[field],
        } as FieldConflict<T>);
      } else if (!valuesEqual(draft[field], baseline[field])) {
        autoApplied.push(field);
      }
    }
  }

  for (const field of keys) {
    const base = baseline[field];
    const mine = draft[field];
    const server = fresh[field];
    if (valuesEqual(mine, base) || valuesEqual(mine, server)) continue;
    merged[field] = mine;
    if (valuesEqual(server, base)) {
      autoApplied.push(field);
    } else {
      conflicts.push({
        field,
        baseline: base,
        server,
        draft: mine,
      } as FieldConflict<T>);
    }
  }
  return { merged, autoApplied, conflicts };
}

/** Applies per-field choices onto the merged record — an unset choice
 *  keeps mine (the provisional value `mergeDraft` already placed). */
export function applyResolutions<T extends object>(
  merged: T,
  conflicts: readonly FieldConflict<T>[],
  resolutions: ConflictResolutions<T>,
): T {
  const out = { ...merged };
  for (const conflict of conflicts) {
    if (resolutions[conflict.field] === "theirs") {
      out[conflict.field] = conflict.server;
    }
  }
  return out;
}
