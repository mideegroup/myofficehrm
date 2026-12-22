import { ArrowDown, ArrowUp, ArrowUpDown } from "lucide-react";
import { cn } from "./lib/utils";
import { TableHead } from "./table";

export type SortDir = "asc" | "desc";

/** Sortable column header — the pattern for every data table. `sortKey`
 *  identifies the column; the parent owns `{key, dir}` state. */
export function SortableHead({
  label,
  sortKey,
  sort,
  onSort,
  className,
}: {
  label: string;
  sortKey: string;
  sort: { key: string; dir: SortDir } | undefined;
  onSort: (key: string) => void;
  className?: string | undefined;
}) {
  const active = sort?.key === sortKey;
  const Icon = active
    ? sort?.dir === "asc"
      ? ArrowUp
      : ArrowDown
    : ArrowUpDown;
  return (
    <TableHead
      className={cn("text-[10px] font-bold tracking-[0.08em]", className)}
      aria-sort={
        active ? (sort?.dir === "asc" ? "ascending" : "descending") : "none"
      }
    >
      <button
        type="button"
        onClick={() => onSort(sortKey)}
        className={cn(
          "inline-flex items-center gap-1 transition-colors",
          active
            ? "text-foreground"
            : "text-muted-foreground hover:text-foreground",
        )}
      >
        {label}
        <Icon
          size={12}
          aria-hidden="true"
          className={cn(active && "text-accent")}
        />
      </button>
    </TableHead>
  );
}
