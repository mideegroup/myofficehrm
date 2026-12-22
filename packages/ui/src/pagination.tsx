import { ChevronLeft, ChevronRight } from "lucide-react";
import { cn } from "./lib/utils";
import { Skeleton } from "./skeleton";

/** Numbered-page window — first, last and current±1 always visible,
 *  single-page gaps filled rather than hidden behind an ellipsis
 *  (`1 2 3 … 20`, never `1 … 2 … 20`). At most two ellipses, so the
 *  lane stays one compact row at any page count. */
function pageWindow(page: number, totalPages: number): (number | "ellipsis")[] {
  if (totalPages <= 7)
    return Array.from({ length: totalPages }, (_, i) => i + 1);
  const visible = new Set(
    [1, totalPages, page - 1, page, page + 1].filter(
      (p) => p >= 1 && p <= totalPages,
    ),
  );
  const sorted = [...visible].sort((a, b) => a - b);
  const out: (number | "ellipsis")[] = [];
  let prev = 0;
  for (const p of sorted) {
    if (p - prev === 2) out.push(prev + 1);
    else if (p - prev > 2) out.push("ellipsis");
    out.push(p);
    prev = p;
  }
  return out;
}

/** List footer pagination — "Showing X–Y of N" + prev/pages/next.
 *  `itemLabel` is the noun ("employees", "requests"); `loading` renders
 *  the skeleton variant while data is in flight. */
export function Pagination({
  page,
  total,
  pageSize,
  onPage,
  itemLabel = "items",
  loading = false,
  className,
}: {
  page: number;
  total: number;
  pageSize: number;
  onPage: (page: number) => void;
  itemLabel?: string | undefined;
  loading?: boolean | undefined;
  className?: string | undefined;
}) {
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const from = total === 0 ? 0 : (page - 1) * pageSize + 1;
  const to = Math.min(page * pageSize, total);

  const navButtonCx =
    "grid size-7 place-items-center rounded-md border border-border text-muted-foreground transition-colors enabled:hover:bg-muted disabled:opacity-50 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring";

  return (
    <div
      className={cn(
        "flex items-center justify-between border-t border-border px-4 py-3 text-xs text-muted-foreground",
        className,
      )}
    >
      {loading ? (
        <Skeleton className="h-4 w-44" />
      ) : (
        <span className="tabular-nums">
          Showing{" "}
          <b className="text-foreground">
            {from}–{to}
          </b>{" "}
          of <b className="text-foreground">{total}</b> {itemLabel}
        </span>
      )}
      <div className="flex items-center gap-1">
        <button
          type="button"
          disabled={page === 1 || loading}
          onClick={() => onPage(page - 1)}
          aria-label="Previous page"
          className={navButtonCx}
        >
          <ChevronLeft size={16} />
        </button>
        {pageWindow(page, totalPages).map((item, i) =>
          item === "ellipsis" ? (
            <span
              key={`ellipsis-${i}`}
              aria-hidden="true"
              className="grid size-7 place-items-center text-xs text-muted-foreground"
            >
              …
            </span>
          ) : (
            <button
              key={item}
              type="button"
              disabled={loading}
              onClick={() => onPage(item)}
              aria-current={page === item ? "page" : undefined}
              className={cn(
                "grid size-7 place-items-center rounded-md border text-xs font-medium tabular-nums transition-colors",
                "disabled:opacity-50 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring",
                page === item
                  ? "border-accent-30 bg-accent-10 font-bold text-accent"
                  : "border-border text-muted-foreground enabled:hover:bg-muted",
              )}
            >
              {item}
            </button>
          ),
        )}
        <button
          type="button"
          disabled={page === totalPages || loading}
          onClick={() => onPage(page + 1)}
          aria-label="Next page"
          className={navButtonCx}
        >
          <ChevronRight size={16} />
        </button>
      </div>
    </div>
  );
}
