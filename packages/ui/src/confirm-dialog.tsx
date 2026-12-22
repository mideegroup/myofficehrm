import { AlertTriangle } from "lucide-react";
import type { ComponentProps, ReactNode } from "react";
import { Button } from "./button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "./dialog";
import { cn } from "./lib/utils";

/** Canonical destructive/irreversible confirmation — every "delete /
 *  disable / reset" action goes through this, never a bare onClick. */
export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  confirmLabel = "Confirm",
  cancelLabel = "Cancel",
  destructive = true,
  onConfirm,
  onCloseAutoFocus,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: ReactNode | undefined;
  confirmLabel?: string | undefined;
  cancelLabel?: string | undefined;
  destructive?: boolean | undefined;
  onConfirm: () => void;
  onCloseAutoFocus?:
    ComponentProps<typeof DialogContent>["onCloseAutoFocus"] | undefined;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-sm" onCloseAutoFocus={onCloseAutoFocus}>
        <div className="flex items-start gap-3.5">
          <span
            className={cn(
              "grid size-10 shrink-0 place-items-center rounded-xl",
              // The status-tint exception (17 §4) vs the accent step-10
              // tint — the same two legal fill shapes as StatusPill.
              destructive
                ? "bg-destructive/10 text-destructive"
                : "bg-accent-10 text-accent",
            )}
          >
            <AlertTriangle size={19} aria-hidden="true" />
          </span>
          <DialogHeader>
            <DialogTitle className="text-base">{title}</DialogTitle>
            {description && (
              <DialogDescription className="text-[13px] leading-relaxed text-muted-foreground">
                {description}
              </DialogDescription>
            )}
          </DialogHeader>
        </div>
        <DialogFooter className="mt-2">
          <Button variant="secondary" onClick={() => onOpenChange(false)}>
            {cancelLabel}
          </Button>
          <Button
            variant={destructive ? "destructive" : "primary"}
            onClick={() => {
              onConfirm();
              onOpenChange(false);
            }}
          >
            {confirmLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
