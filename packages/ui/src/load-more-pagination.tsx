import type { ReactNode } from "react";
import { Button } from "./button";
import { cn } from "./lib/utils";

export interface LoadMorePaginationProps {
  /** null means the cursor sequence is exhausted. */
  nextCursor: string | null;
  loading?: boolean | undefined;
  onLoadMore: (cursor: string) => void;
  label?: string | undefined;
  loadingLabel?: string | undefined;
  className?: string | undefined;
}

/** Cursor continuation footer for append-style lists. The cursor itself is
 *  opaque to the scaffold; `null` means the sequence is exhausted and the
 *  lane disappears entirely. */
export function LoadMorePagination({
  nextCursor,
  loading = false,
  onLoadMore,
  label = "Load more",
  loadingLabel = "Loading…",
  className,
}: LoadMorePaginationProps): ReactNode {
  if (nextCursor === null) return null;
  return (
    <div
      className={cn(
        "flex justify-center border-t border-border px-4 py-3",
        className,
      )}
    >
      <Button
        type="button"
        variant="secondary"
        size="sm"
        disabled={loading}
        onClick={() => onLoadMore(nextCursor)}
      >
        {loading ? loadingLabel : label}
      </Button>
    </div>
  );
}
