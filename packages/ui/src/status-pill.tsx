import { statusTone, type StatusTone } from "./lib/status";
import { cn } from "./lib/utils";

/** Tone → token classes. `success`/`warning`/`danger` use the 17 §4
 *  enumerated status-tint exception (`bg-<status>/10` fill + status
 *  foreground — status tokens are global and carry no step scale);
 *  `info` rides the accent scale's step-10 tint; `neutral` is the
 *  muted pair. The prototype's bespoke `--status-*` ramp does not
 *  exist here — these are the canon equivalents. */
const TONES: Record<StatusTone, string> = {
  success: "bg-success/10 text-success",
  warning: "bg-warning/10 text-warning",
  info: "bg-accent-10 text-accent",
  danger: "bg-destructive/10 text-destructive",
  neutral: "bg-muted text-muted-foreground",
};

/** Status badge — the canonical way to render any enumerated status.
 *  Tone resolves via `lib/status.ts`; pass `tone` only to override.
 *  The dot tracks the text colour (`bg-current`) so each tone keeps
 *  its vetted fill/foreground pairing. */
export function StatusPill({
  status,
  tone,
  className,
}: {
  status: string;
  tone?: StatusTone | undefined;
  className?: string | undefined;
}) {
  const t = tone ?? statusTone(status);
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-semibold",
        TONES[t],
        className,
      )}
    >
      <i className="size-1.5 rounded-full bg-current" aria-hidden="true" />
      {status}
    </span>
  );
}
