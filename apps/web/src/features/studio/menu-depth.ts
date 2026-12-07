import { appNavGroups } from "../../config/nav";

export interface MenuEditorRow {
  index: number;
  key: string;
  label: string;
  parentKey: string | null;
  /** True when the row lands at depth 2 (or lower) after the builtin merge. */
  leaf: boolean;
  /** True when the editor row is serialized as a child of another editor row. */
  child: boolean;
}

export interface MenuLeafIssue {
  index: number;
  key: string;
  label: string;
  parentKey: string;
}

export interface MenuDepthAnalysis {
  rows: MenuEditorRow[];
  issues: MenuLeafIssue[];
}

const BUILTIN_ITEM_DEPTHS = new Map<string, number>();
for (const group of appNavGroups) {
  for (const item of group.items) {
    if (item.key !== undefined) BUILTIN_ITEM_DEPTHS.set(item.key, 1);
    for (const child of item.children ?? []) {
      if (child.key !== undefined) BUILTIN_ITEM_DEPTHS.set(child.key, 2);
    }
  }
}

type Candidate = {
  index: number;
  key: string;
  label: string;
  parentKey: string | null;
};

function candidates(value: unknown): Candidate[] {
  if (!Array.isArray(value)) return [];
  const rows: Candidate[] = [];
  for (const [index, entry] of value.entries()) {
    if (typeof entry !== "object" || entry === null || Array.isArray(entry))
      continue;
    const row = entry as Record<string, unknown>;
    const key = row["key"];
    if (typeof key !== "string") continue;
    const label = row["label"];
    const parentKey = row["parentKey"];
    rows.push({
      index,
      key,
      label: typeof label === "string" ? label : key,
      parentKey: typeof parentKey === "string" ? parentKey : null,
    });
  }
  return rows;
}

function rowsByKey(rows: readonly Candidate[]): Map<string, Candidate> {
  const byKey = new Map<string, Candidate>();
  for (const row of rows) {
    if (!byKey.has(row.key)) byKey.set(row.key, row);
  }
  return byKey;
}

function parentIsMergedLeaf(
  parentKey: string,
  byKey: ReadonlyMap<string, Candidate>,
): boolean {
  const builtinDepth = BUILTIN_ITEM_DEPTHS.get(parentKey);
  if (builtinDepth !== undefined) return builtinDepth >= 2;
  const parent = byKey.get(parentKey);
  return (
    parent !== undefined &&
    parent.parentKey !== null &&
    byKey.has(parent.parentKey)
  );
}

/** Client-side projection of the API's merged-menu leaf rule. Group labels
 * are chrome: builtin/tenant root rows are depth 1 and may receive children;
 * every child row is a depth-2 page/destination leaf. This is a prevention
 * aid only — the API remains the authoritative write gate. */
export function analyzeMenuDepth(value: unknown): MenuDepthAnalysis {
  const rows = candidates(value);
  const byKey = rowsByKey(rows);
  return {
    rows: rows.map((row) => {
      const builtinDepth = BUILTIN_ITEM_DEPTHS.get(row.key);
      const child = row.parentKey !== null && byKey.has(row.parentKey);
      return {
        ...row,
        child,
        leaf: builtinDepth !== undefined ? builtinDepth >= 2 : child,
      };
    }),
    issues: rows
      .filter(
        (row) =>
          row.parentKey !== null && parentIsMergedLeaf(row.parentKey, byKey),
      )
      .map((row) => ({
        index: row.index,
        key: row.key,
        label: row.label,
        parentKey: row.parentKey as string,
      })),
  };
}
