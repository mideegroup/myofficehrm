import * as SheetPrimitive from "@radix-ui/react-dialog";
import { Maximize2, X } from "lucide-react";
import {
  createContext,
  useContext,
  type ComponentProps,
  type HTMLAttributes,
} from "react";
import { cn } from "./lib/utils";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "./tooltip";

export const Sheet = SheetPrimitive.Root;
export const SheetTrigger = SheetPrimitive.Trigger;
export const SheetClose = SheetPrimitive.Close;

type SheetExpandProps = {
  /** Standalone route the record can expand into. Pair with `onExpand`
   *  for SPA navigation; the href remains the semantic fallback. */
  expandHref?: string | undefined;
  /** SPA expand action. When present, it owns unmodified primary clicks;
   *  modified/middle clicks keep the href's browser semantics. */
  onExpand?: (() => void) | undefined;
  /** Accessible name and tooltip for the expand control. */
  expandLabel?: string | undefined;
  /** Temporarily removes every expand path, including modified-click
   *  native navigation, while a mutation must not be abandoned. */
  expandDisabled?: boolean | undefined;
};

const SheetExpandContext = createContext<SheetExpandProps | null>(null);

function SheetExpandButton({
  expandHref,
  onExpand,
  expandLabel,
  expandDisabled = false,
}: SheetExpandProps) {
  const label = expandLabel ?? "Open full page";
  const control = expandDisabled ? (
    <button
      type="button"
      disabled
      aria-label={label}
      className="grid size-8 place-items-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50"
    >
      <Maximize2 size={16} aria-hidden="true" />
    </button>
  ) : expandHref === undefined ? (
    <button
      type="button"
      aria-label={label}
      onClick={onExpand}
      className="grid size-8 place-items-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
    >
      <Maximize2 size={16} aria-hidden="true" />
    </button>
  ) : (
    <a
      href={expandHref}
      aria-label={label}
      onClick={(event) => {
        if (onExpand === undefined) return;
        // Match the app's guarded-link contract: SPA handling owns only
        // unmodified primary clicks; browser affordances keep the href.
        if (
          event.defaultPrevented ||
          event.button !== 0 ||
          event.metaKey ||
          event.ctrlKey ||
          event.shiftKey ||
          event.altKey
        ) {
          return;
        }
        event.preventDefault();
        onExpand();
      }}
      className="grid size-8 place-items-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
    >
      <Maximize2 size={16} aria-hidden="true" />
    </a>
  );

  const interactive =
    !expandDisabled && onExpand === undefined && expandHref !== undefined ? (
      <SheetPrimitive.Close asChild>{control}</SheetPrimitive.Close>
    ) : (
      control
    );

  return (
    <TooltipProvider>
      <Tooltip>
        <TooltipTrigger asChild>{interactive}</TooltipTrigger>
        <TooltipContent>{label}</TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}

/** Slide-over panel on the Dialog primitive — Esc, overlay dismiss,
 *  focus trap and scroll-lock come free from Radix. `side` chooses the
 *  edge. The prototype's `animate-drawer-in` keyframe is ported as the
 *  Tailwind `starting:` variant (`@starting-style` on first render →
 *  slide-in from the owning edge) — no bespoke keyframes, no CSS file. */
export function SheetContent({
  className,
  children,
  side = "right",
  expandHref,
  onExpand,
  expandLabel,
  expandDisabled,
  ...props
}: ComponentProps<typeof SheetPrimitive.Content> &
  SheetExpandProps & {
    side?: "right" | "left" | undefined;
  }) {
  return (
    <SheetExpandContext.Provider
      value={{ expandHref, onExpand, expandLabel, expandDisabled }}
    >
      <SheetPrimitive.Portal>
        <SheetPrimitive.Overlay className="fixed inset-0 z-40 bg-foreground/40" />
        <SheetPrimitive.Content
          className={cn(
            "fixed top-0 z-50 flex h-screen w-[min(470px,100%)] flex-col bg-card shadow-lg transition-transform duration-200 ease-out",
            side === "right"
              ? "right-0 starting:translate-x-full"
              : "left-0 starting:-translate-x-full",
            className,
          )}
          {...props}
        >
          {children}
        </SheetPrimitive.Content>
      </SheetPrimitive.Portal>
    </SheetExpandContext.Provider>
  );
}

export function SheetHeader({
  className,
  children,
  expandHref,
  onExpand,
  expandLabel,
  expandDisabled,
  ...props
}: HTMLAttributes<HTMLDivElement> & SheetExpandProps) {
  const inherited = useContext(SheetExpandContext);
  return (
    <SheetExpandContext.Provider
      value={{
        expandHref: expandHref ?? inherited?.expandHref,
        onExpand: onExpand ?? inherited?.onExpand,
        expandLabel: expandLabel ?? inherited?.expandLabel,
        expandDisabled: expandDisabled ?? inherited?.expandDisabled,
      }}
    >
      <div
        className={cn(
          "flex items-center justify-between border-b border-border px-5 py-3.5",
          className,
        )}
        {...props}
      >
        {children}
      </div>
    </SheetExpandContext.Provider>
  );
}

export function SheetTitle({
  className,
  ...props
}: ComponentProps<typeof SheetPrimitive.Title>) {
  return (
    <SheetPrimitive.Title
      className={cn(
        "text-[11px] font-bold uppercase tracking-[0.12em] text-muted-foreground",
        className,
      )}
      {...props}
    />
  );
}

export function SheetDescription({
  className,
  ...props
}: ComponentProps<typeof SheetPrimitive.Description>) {
  return (
    <SheetPrimitive.Description
      className={cn("sr-only", className)}
      {...props}
    />
  );
}

/** Standard header close button — place inside SheetHeader. Ordinary Radix
 *  close props pass through so a surface can disable the lane or localize the
 *  label while keeping the canonical chrome. */
export function SheetCloseButton({
  className,
  children,
  ...props
}: ComponentProps<typeof SheetPrimitive.Close>) {
  const expand = useContext(SheetExpandContext);
  const close = (
    <SheetPrimitive.Close
      aria-label="Close"
      className={cn(
        "grid size-8 place-items-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50",
        className,
      )}
      {...props}
    >
      {children ?? <X size={19} aria-hidden="true" />}
    </SheetPrimitive.Close>
  );

  if (
    expand === null ||
    (expand.expandHref === undefined && expand.onExpand === undefined)
  ) {
    return close;
  }

  return (
    <span className="inline-flex items-center gap-1">
      <SheetExpandButton {...expand} />
      {close}
    </span>
  );
}
