import * as SheetPrimitive from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import type { ComponentProps, HTMLAttributes } from "react";
import { cn } from "./lib/utils";

export const Sheet = SheetPrimitive.Root;
export const SheetTrigger = SheetPrimitive.Trigger;
export const SheetClose = SheetPrimitive.Close;

/** Slide-over panel on the Dialog primitive — Esc, overlay dismiss,
 *  focus trap and scroll-lock come free from Radix. `side` chooses the
 *  edge. The prototype's `animate-drawer-in` keyframe is ported as the
 *  Tailwind `starting:` variant (`@starting-style` on first render →
 *  slide-in from the owning edge) — no bespoke keyframes, no CSS file. */
export function SheetContent({
  className,
  children,
  side = "right",
  ...props
}: ComponentProps<typeof SheetPrimitive.Content> & {
  side?: "right" | "left" | undefined;
}) {
  return (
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
  );
}

export function SheetHeader({
  className,
  ...props
}: HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn(
        "flex items-center justify-between border-b border-border px-5 py-3.5",
        className,
      )}
      {...props}
    />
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
  return (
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
}
