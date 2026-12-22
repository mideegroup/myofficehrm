import { AlertTriangle } from "lucide-react";
import {
  useEffect,
  useState,
  type ComponentProps,
  type ReactNode,
} from "react";
import { Button } from "./button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "./dialog";
import { Label } from "./label";
import { Textarea } from "./textarea";
import { cn } from "./lib/utils";

/** Confirmation-with-reason dialog — the `ConfirmDialog` chrome plus a
 *  required, bounded reason field. Every auditable lifecycle action that
 *  needs a justification (purge, rejection) goes through this so the
 *  copy, required marker and confirm gating never drift. The reason is
 *  handed back trimmed via `onConfirm`. */
export function ReasonDialog({
  open,
  onOpenChange,
  title,
  description,
  reasonLabel = "Reason",
  reasonPlaceholder,
  confirmLabel = "Confirm",
  cancelLabel = "Cancel",
  destructive = true,
  maxLength = 2000,
  onConfirm,
  onCloseAutoFocus,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: ReactNode | undefined;
  reasonLabel?: string | undefined;
  reasonPlaceholder?: string | undefined;
  confirmLabel?: string | undefined;
  cancelLabel?: string | undefined;
  destructive?: boolean | undefined;
  maxLength?: number | undefined;
  onConfirm: (reason: string) => void;
  onCloseAutoFocus?:
    ComponentProps<typeof DialogContent>["onCloseAutoFocus"] | undefined;
}) {
  const [reason, setReason] = useState("");
  // Re-opening always starts empty — a stale reason must never leak
  // into the next confirmation.
  useEffect(() => {
    if (open) setReason("");
  }, [open]);
  const trimmed = reason.trim();
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-sm" onCloseAutoFocus={onCloseAutoFocus}>
        <div className="flex items-start gap-3.5">
          <span
            className={cn(
              "grid size-10 shrink-0 place-items-center rounded-xl",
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
        <div className="mt-3 grid gap-1.5">
          <Label htmlFor="reason-dialog-input">
            {reasonLabel}
            <span className="ml-0.5 text-destructive" aria-hidden="true">
              *
            </span>
          </Label>
          <Textarea
            id="reason-dialog-input"
            value={reason}
            maxLength={maxLength}
            placeholder={reasonPlaceholder}
            onChange={(event) => setReason(event.target.value)}
            className="min-h-24"
          />
          <p className="text-xs tabular-nums text-muted-foreground">
            {reason.length}/{maxLength}
          </p>
        </div>
        <DialogFooter className="mt-2">
          <Button variant="secondary" onClick={() => onOpenChange(false)}>
            {cancelLabel}
          </Button>
          <Button
            variant={destructive ? "destructive" : "primary"}
            disabled={trimmed === ""}
            onClick={() => {
              onConfirm(trimmed);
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
